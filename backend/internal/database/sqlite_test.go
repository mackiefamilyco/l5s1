package database_test

import (
	"bytes"
	"context"
	"log"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/glebarez/sqlite"
	"github.com/l5s1/health-registry/internal/database"
	"github.com/l5s1/health-registry/internal/models"
	"github.com/l5s1/health-registry/internal/version"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

// legacyDB builds a pre-beta.36 style database with plain SQL: no FK
// constraints, no migration_state table, flipped roles, orphans optional.
func legacyDB(t *testing.T, orphans bool) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "l5s1.db")
	raw, err := gorm.Open(sqlite.Open("file:"+path+"?mode=rwc"), &gorm.Config{})
	require.NoError(t, err)
	stmts := []string{
		`CREATE TABLE users (id text PRIMARY KEY, username text NOT NULL DEFAULT '', email text, display_name text NOT NULL DEFAULT '', role text DEFAULT 'patient', is_active numeric DEFAULT true, force_re_reg numeric DEFAULT false, enabled_packs text NOT NULL DEFAULT 'stenosis', last_visit_at datetime, created_at datetime)`,
		`CREATE UNIQUE INDEX idx_users_username ON users(username)`,
		`CREATE UNIQUE INDEX idx_users_email ON users(email)`,
		`CREATE TABLE credentials (id blob PRIMARY KEY, user_id text NOT NULL, public_key blob NOT NULL, attestation text, sign_count integer, use_count integer DEFAULT 0, last_used_at datetime, device_type text, aaguid blob, user_present numeric, user_verified numeric, backup_eligible numeric, backup_state numeric, created_at datetime)`,
		`CREATE TABLE partner_accesses (id text PRIMARY KEY, patient_id text NOT NULL, partner_id text NOT NULL, can_write numeric DEFAULT false, created_at datetime)`,
		`CREATE TABLE health_logs (id integer PRIMARY KEY AUTOINCREMENT, user_id text NOT NULL, author_id text NOT NULL, pain_level smallint, short_notes text, tags varchar(255), is_observation numeric DEFAULT false, created_at datetime)`,
		// tom: flipped by old GrantAccess (owns logs); jess: flipped (patient-side row); pat: genuine partner; adm: admin
		`INSERT INTO users (id,username,email,display_name,role) VALUES ('tom','tom','tom@t','Tom','partner'),('jess','jess','jess@t','Jess','partner'),('pat','pat','pat@t','Pat','partner'),('adm','adm','adm@t','Adm','admin')`,
		`INSERT INTO credentials (id,user_id,public_key,sign_count,backup_eligible) VALUES (x'01','tom',x'aa',0,0),(x'02','jess',x'bb',0,NULL)`,
		`INSERT INTO health_logs (user_id,author_id,pain_level,short_notes,is_observation) VALUES ('tom','tom',3,'x',0),('jess','tom',2,'obs',1)`,
		`INSERT INTO partner_accesses (id,patient_id,partner_id,can_write) VALUES ('a1','jess','tom',1),('a2','tom','jess',1),('a3','tom','pat',0),('a4','adm','pat',0)`,
	}
	if orphans {
		stmts = append(stmts, `INSERT INTO credentials (id,user_id,public_key,sign_count) VALUES (x'09','ghost',x'cc',0)`)
	}
	for _, s := range stmts {
		require.NoError(t, raw.Exec(s).Error, s)
	}
	sqlDB, _ := raw.DB()
	require.NoError(t, sqlDB.Close())
	return path
}

func pragma(t *testing.T, db *gorm.DB, name string) string {
	t.Helper()
	var v string
	require.NoError(t, db.Raw("PRAGMA "+name).Row().Scan(&v))
	return strings.ToLower(v)
}

func countRows(t *testing.T, db *gorm.DB, table string) int64 {
	var n int64
	require.NoError(t, db.Table(table).Count(&n).Error)
	return n
}

func TestConnectPragmasOnEveryPooledConnection(t *testing.T) {
	dsn, _ := fileDSN(t)
	db, err := database.Connect(dsn + "&cache=shared")
	require.NoError(t, err)
	sqlDB, _ := db.DB()
	ctx := context.Background()
	var conns []interface{ Close() error }
	for i := 0; i < 3; i++ {
		c, err := sqlDB.Conn(ctx)
		require.NoError(t, err)
		conns = append(conns, c)
		for pragma, want := range map[string]string{"journal_mode": "wal", "busy_timeout": "5000", "synchronous": "1", "foreign_keys": "1"} {
			var got string
			require.NoError(t, c.QueryRowContext(ctx, "PRAGMA "+pragma).Scan(&got))
			require.Equal(t, want, strings.ToLower(got), "%s on conn %d", pragma, i)
		}
	}
	for _, c := range conns {
		_ = c.Close()
	}
}

func TestConnectLegacyDBCleanEnablesFKAndKeepsData(t *testing.T) {
	path := legacyDB(t, false)
	db, err := database.Connect("file:" + path + "?mode=rwc")
	require.NoError(t, err)
	require.Equal(t, "1", pragma(t, db, "foreign_keys"))
	require.Equal(t, int64(2), countRows(t, db, "credentials"))
	require.Equal(t, int64(2), countRows(t, db, "health_logs"))
	require.Equal(t, int64(4), countRows(t, db, "partner_accesses"))
	require.Equal(t, int64(4), countRows(t, db, "users"))
}

func TestConnectOrphansKeepFKOffAndDeleteNothing(t *testing.T) {
	path := legacyDB(t, true)
	var buf bytes.Buffer
	log.SetOutput(&buf)
	defer log.SetOutput(os.Stderr)

	db, err := database.Connect("file:" + path + "?mode=rwc")
	require.NoError(t, err)
	require.Equal(t, "0", pragma(t, db, "foreign_keys"))
	require.Equal(t, int64(3), countRows(t, db, "credentials"), "orphan row must not be deleted")
	out := buf.String()
	require.Contains(t, out, "WARNING foreign key violation: table=credentials parent=users rows=1")
	require.Contains(t, out, "foreign_keys=OFF")
	require.NotContains(t, out, "ghost")
	// Ordinary writes keep working as before
	require.NoError(t, db.Create(&models.Credential{ID: []byte{7}, UserID: "nobody", PublicKey: []byte{1}}).Error)
}

func TestMigrationsIdempotentBackupAndRoleRestore(t *testing.T) {
	path := legacyDB(t, false)
	dsn := "file:" + path + "?mode=rwc"
	db, err := database.Connect(dsn)
	require.NoError(t, err)

	role := func(id string) string {
		var u models.User
		require.NoError(t, db.First(&u, "id = ?", id).Error)
		return u.Role
	}
	require.Equal(t, models.RolePatient, role("tom"))  // self-authored logs + patient-side row
	require.Equal(t, models.RolePatient, role("jess")) // patient-side row (a1)
	require.Equal(t, models.RolePartner, role("pat"))  // no evidence: untouched
	require.Equal(t, models.RoleAdmin, role("adm"))    // admin untouched

	baks, _ := filepath.Glob(path + ".pre-migrate-*.bak")
	require.Len(t, baks, 1)
	st, err := os.Stat(baks[0])
	require.NoError(t, err)
	require.Equal(t, os.FileMode(0o600), st.Mode().Perm())
	// Backup holds the PRE-migration data (roles still flipped, no migration_state)
	bak, err := gorm.Open(sqlite.Open("file:"+baks[0]+"?mode=ro"), &gorm.Config{})
	require.NoError(t, err)
	var oldRole string
	require.NoError(t, bak.Raw("SELECT role FROM users WHERE id='tom'").Row().Scan(&oldRole))
	require.Equal(t, models.RolePartner, oldRole)
	bsql, _ := bak.DB()
	_ = bsql.Close()

	// A deliberate later demotion must survive reboots (migration never re-runs).
	require.NoError(t, db.Exec("UPDATE users SET role='partner' WHERE id='tom'").Error)
	sqlDB, _ := db.DB()
	require.NoError(t, sqlDB.Close())
	for i := 0; i < 2; i++ {
		db, err = database.Connect(dsn)
		require.NoError(t, err)
		require.Equal(t, models.RolePartner, role("tom"), "migration must not rerun")
		sqlDB, _ = db.DB()
		require.NoError(t, sqlDB.Close())
	}
	baks, _ = filepath.Glob(path + ".pre-migrate-*.bak")
	require.Len(t, baks, 1, "no new backup once migrated")
}

func TestFreshDBNoBackup(t *testing.T) {
	dsn, p := fileDSN(t)
	db, err := database.Connect(dsn)
	require.NoError(t, err)
	sqlDB, _ := db.DB()
	_ = sqlDB.Close()
	baks, _ := filepath.Glob(p + ".pre-migrate-*.bak")
	require.Empty(t, baks)
}

func TestSanitizeBackupVersion(t *testing.T) {
	cases := map[string]string{
		"0.0.1-beta.38":          "0.0.1-beta.38",
		"0.0.1-beta.39+abc1234":  "0.0.1-beta.39-abc1234",
		"  v0.0.1 beta/39  ":     "v0.0.1-beta-39",
		"../etc/passwd":          "etc-passwd",
		"..\\win\\path":          "win-path",
		"a..b...c":               "a.b.c",
		"":                       "unknown",
		"   ":                    "unknown",
		"...":                    "unknown",
		"///":                    "unknown",
		"0.0.1_rc.1":             "0.0.1_rc.1",
	}
	for in, want := range cases {
		require.Equal(t, want, database.SanitizeBackupVersion(in), "input=%q", in)
	}
}

func TestPreMigrationBackupUsesRunningVersionAndKeepsExistingBackups(t *testing.T) {
	oldVer := version.Version
	t.Cleanup(func() { version.Version = oldVer })
	version.Version = "0.0.1-beta.39+bad/chars"

	path := legacyDB(t, false)
	// Simulate an existing pre-beta36 backup from an earlier release; it must stay untouched.
	legacyBak := path + ".pre-beta36-20261215T000000Z.bak"
	require.NoError(t, os.WriteFile(legacyBak, []byte("older-backup"), 0o600))

	db, err := database.Connect("file:" + path + "?mode=rwc")
	require.NoError(t, err)
	sqlDB, _ := db.DB()
	require.NoError(t, sqlDB.Close())

	// New backup uses sanitized running version
	wantPattern := path + ".pre-migrate-0.0.1-beta.39-bad-chars-*.bak"
	baks, err := filepath.Glob(wantPattern)
	require.NoError(t, err)
	require.Len(t, baks, 1)
	require.Equal(t, filepath.Dir(path), filepath.Dir(baks[0]))

	// No new pre-beta36 backups were created, and the pre-existing one is untouched
	gotLegacy, err := os.ReadFile(legacyBak)
	require.NoError(t, err)
	require.Equal(t, []byte("older-backup"), gotLegacy)
	oldBaks, err := filepath.Glob(path + ".pre-beta36-*.bak")
	require.NoError(t, err)
	require.Len(t, oldBaks, 1)
}

func TestBackupIntoRefusesOverwriteAndIsValid(t *testing.T) {
	dsn, _ := fileDSN(t)
	db, err := database.Connect(dsn)
	require.NoError(t, err)
	require.NoError(t, db.Create(&models.User{Username: "b", Email: "b@t", DisplayName: "B", Role: "patient", IsActive: true}).Error)
	dest := filepath.Join(t.TempDir(), "snap.db")
	require.NoError(t, database.BackupInto(db, dest))
	st, _ := os.Stat(dest)
	require.Equal(t, os.FileMode(0o600), st.Mode().Perm())
	require.Error(t, database.BackupInto(db, dest))

	snap, err := gorm.Open(sqlite.Open("file:"+dest+"?mode=ro"), &gorm.Config{})
	require.NoError(t, err)
	var n int64
	require.NoError(t, snap.Model(&models.User{}).Where("username = ?", "b").Count(&n).Error)
	require.Equal(t, int64(1), n)
}

// Documents the risk we avoid by migrating with foreign_keys OFF: even if
// AutoMigrate ran with enforcement ON on a clean legacy DB, no rows are lost.
func TestAutoMigrateWithFKOnLosesNothingOnCleanLegacyDB(t *testing.T) {
	path := legacyDB(t, false)
	db, err := gorm.Open(sqlite.Open("file:"+path+"?mode=rwc&_pragma=foreign_keys(1)"), &gorm.Config{})
	require.NoError(t, err)
	require.Equal(t, "1", pragma(t, db, "foreign_keys"))
	require.NoError(t, database.Migrate(db))
	for table, want := range map[string]int64{"users": 4, "credentials": 2, "health_logs": 2, "partner_accesses": 4} {
		require.Equal(t, want, countRows(t, db, table), table)
	}
}
