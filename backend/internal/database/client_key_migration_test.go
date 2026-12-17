package database_test

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/glebarez/sqlite"
	"github.com/l5s1/health-registry/internal/database"
	"github.com/l5s1/health-registry/internal/models"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

// beta36FixtureDB builds a beta.36 database that already ran beta36-restore-patient-roles
// but predates health_logs.client_key and users.last_visit_by_pack.
func beta36FixtureDB(t *testing.T) string {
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
		`CREATE TABLE migration_state (name text PRIMARY KEY, applied_at datetime NOT NULL)`,
		`INSERT INTO migration_state (name, applied_at) VALUES ('beta36-restore-patient-roles', '2026-12-15T00:00:00Z')`,
		`INSERT INTO users (id,username,email,display_name,role,enabled_packs,last_visit_at) VALUES ('tom','tom','tom@t','Tom','patient','stenosis,heart','2026-11-01T00:00:00Z'),('jess','jess','jess@t','Jess','patient','stenosis',NULL)`,
		`INSERT INTO credentials (id,user_id,public_key,sign_count,backup_eligible) VALUES (x'01','tom',x'aa',0,0),(x'02','jess',x'bb',0,1)`,
		`INSERT INTO health_logs (id,user_id,author_id,pain_level,short_notes,tags,is_observation,created_at) VALUES (10,'tom','tom',5,'existing 1','lower-back',0,'2026-12-01T10:00:00Z'),(11,'tom','tom',3,'existing 2','leg',0,'2026-12-02T10:00:00Z')`,
	}
	for _, s := range stmts {
		require.NoError(t, raw.Exec(s).Error, s)
	}
	sqlDB, _ := raw.DB()
	require.NoError(t, sqlDB.Close())
	return path
}

func TestClientKeyMigrationBackupIdempotentAndPartialUnique(t *testing.T) {
	path := beta36FixtureDB(t)
	dsn := "file:" + path + "?mode=rwc"

	// First Connect: backs up pre-migration DB, adds column + partial unique index, preserves rows
	db, err := database.Connect(dsn)
	require.NoError(t, err)

	// Verify .bak exists (mode 0600) and contains PRE-migration schema (no client_key) + data
	baks, err := filepath.Glob(path + ".pre-migrate-*.bak")
	require.NoError(t, err)
	require.Len(t, baks, 1)
	st, err := os.Stat(baks[0])
	require.NoError(t, err)
	require.Equal(t, os.FileMode(0o600), st.Mode().Perm())

	bak, err := gorm.Open(sqlite.Open("file:"+baks[0]+"?mode=ro"), &gorm.Config{})
	require.NoError(t, err)
	require.False(t, bak.Migrator().HasColumn("health_logs", "client_key"), "backup must predate client_key column")
	require.Equal(t, int64(2), countRows(t, bak, "health_logs"))
	bsql, _ := bak.DB()
	require.NoError(t, bsql.Close())

	// Verify migrated DB kept exact row IDs, data, and credentials intact
	require.True(t, db.Migrator().HasColumn(&models.HealthLog{}, "client_key"))
	require.Equal(t, int64(2), countRows(t, db, "credentials"))
	var logs []models.HealthLog
	require.NoError(t, db.Order("id asc").Find(&logs).Error)
	require.Len(t, logs, 2)
	require.Equal(t, uint64(10), logs[0].ID)
	require.Equal(t, "existing 1", logs[0].ShortNotes)
	require.Nil(t, logs[0].ClientKey)
	require.Equal(t, uint64(11), logs[1].ID)
	require.Nil(t, logs[1].ClientKey)

	// Verify partial unique index exists with WHERE clause ignoring NULLs
	var idxSQL string
	require.NoError(t, db.Raw(`SELECT sql FROM sqlite_master WHERE type='index' AND name='idx_health_logs_user_client_key'`).Row().Scan(&idxSQL))
	require.Contains(t, strings.ToLower(idxSQL), "where client_key is not null")

	// Multiple NULL client_keys for same user allowed
	now := time.Now().UTC()
	require.NoError(t, db.Create(&models.HealthLog{UserID: "tom", AuthorID: "tom", PainLevel: 2, CreatedAt: now}).Error)
	require.NoError(t, db.Create(&models.HealthLog{UserID: "tom", AuthorID: "tom", PainLevel: 4, CreatedAt: now}).Error)

	// Duplicate non-NULL (user_id, client_key) rejected; same key for different user allowed
	k := "offline-key-1"
	require.NoError(t, db.Create(&models.HealthLog{UserID: "tom", AuthorID: "tom", PainLevel: 3, ClientKey: &k, CreatedAt: now}).Error)
	require.Error(t, db.Create(&models.HealthLog{UserID: "tom", AuthorID: "tom", PainLevel: 3, ClientKey: &k, CreatedAt: now}).Error)
	require.NoError(t, db.Create(&models.HealthLog{UserID: "jess", AuthorID: "jess", PainLevel: 3, ClientKey: &k, CreatedAt: now}).Error)

	sqlDB, _ := db.DB()
	require.NoError(t, sqlDB.Close())

	// Second Connect: idempotent, no second backup, rows intact
	db2, err := database.Connect(dsn)
	require.NoError(t, err)
	require.Equal(t, int64(6), countRows(t, db2, "health_logs"))
	s2, _ := db2.DB()
	require.NoError(t, s2.Close())

	baks, err = filepath.Glob(path + ".pre-migrate-*.bak")
	require.NoError(t, err)
	require.Len(t, baks, 1, "no new backup on subsequent starts")
}

func TestFreshDBHasClientKeyIndexWithoutBackup(t *testing.T) {
	dsn, p := fileDSN(t)
	db, err := database.Connect(dsn)
	require.NoError(t, err)
	require.True(t, db.Migrator().HasColumn(&models.HealthLog{}, "client_key"))
	var idxName string
	require.NoError(t, db.Raw(`SELECT name FROM sqlite_master WHERE type='index' AND name='idx_health_logs_user_client_key'`).Row().Scan(&idxName))
	require.Equal(t, "idx_health_logs_user_client_key", idxName)
	sqlDB, _ := db.DB()
	require.NoError(t, sqlDB.Close())

	baks, _ := filepath.Glob(p + ".pre-migrate-*.bak")
	require.Empty(t, baks)
}
