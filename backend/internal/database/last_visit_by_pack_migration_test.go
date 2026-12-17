package database_test

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/glebarez/sqlite"
	"github.com/l5s1/health-registry/internal/database"
	"github.com/l5s1/health-registry/internal/models"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

// preLastVisitByPackDB builds a database that already has client_key applied
// but predates users.last_visit_by_pack.
func preLastVisitByPackDB(t *testing.T) string {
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
		`CREATE TABLE health_logs (id integer PRIMARY KEY AUTOINCREMENT, user_id text NOT NULL, author_id text NOT NULL, pain_level smallint, short_notes text, tags varchar(255), is_observation numeric DEFAULT false, client_key text, created_at datetime)`,
		`CREATE UNIQUE INDEX idx_health_logs_user_client_key ON health_logs (user_id, client_key) WHERE client_key IS NOT NULL`,
		`CREATE TABLE migration_state (name text PRIMARY KEY, applied_at datetime NOT NULL)`,
		`INSERT INTO migration_state (name, applied_at) VALUES ('beta36-restore-patient-roles', '2026-12-15T00:00:00Z'), ('beta37-health-log-client-key', '2026-12-15T00:00:01Z')`,
		`INSERT INTO users (id,username,email,display_name,role,enabled_packs,last_visit_at) VALUES ('tom','tom','tom@t','Tom','patient','stenosis,heart','2026-11-10T00:00:00Z'),('jess','jess','jess@t','Jess','patient','stenosis',NULL)`,
		`INSERT INTO credentials (id,user_id,public_key,sign_count,backup_eligible) VALUES (x'01','tom',x'aa',0,0)`,
	}
	for _, s := range stmts {
		require.NoError(t, raw.Exec(s).Error, s)
	}
	sqlDB, _ := raw.DB()
	require.NoError(t, sqlDB.Close())
	return path
}

func TestLastVisitByPackMigrationBackupAndIdempotence(t *testing.T) {
	path := preLastVisitByPackDB(t)
	dsn := "file:" + path + "?mode=rwc"

	db, err := database.Connect(dsn)
	require.NoError(t, err)

	// Verify .bak created with 0600 and holds PRE-migration schema (no last_visit_by_pack) & data
	baks, err := filepath.Glob(path + ".pre-migrate-*.bak")
	require.NoError(t, err)
	require.Len(t, baks, 1)
	st, err := os.Stat(baks[0])
	require.NoError(t, err)
	require.Equal(t, os.FileMode(0o600), st.Mode().Perm())

	bak, err := gorm.Open(sqlite.Open("file:"+baks[0]+"?mode=ro"), &gorm.Config{})
	require.NoError(t, err)
	require.False(t, bak.Migrator().HasColumn("users", "last_visit_by_pack"), "backup must predate last_visit_by_pack")
	var oldVisit string
	require.NoError(t, bak.Raw("SELECT last_visit_at FROM users WHERE id='tom'").Row().Scan(&oldVisit))
	require.Contains(t, oldVisit, "2026-11-10")
	bsql, _ := bak.DB()
	require.NoError(t, bsql.Close())

	// Verify migrated DB has nullable column, existing data untouched, migration recorded
	require.True(t, db.Migrator().HasColumn(&models.User{}, "last_visit_by_pack"))
	var tom models.User
	require.NoError(t, db.First(&tom, "id = ?", "tom").Error)
	require.NotNil(t, tom.LastVisitAt)
	require.Equal(t, "2026-11-10", tom.LastVisitAt.UTC().Format("2006-01-02"))
	require.Nil(t, tom.LastVisitByPack, "no backfill; fallback covers existing data")
	require.Equal(t, int64(1), countRows(t, db, "credentials"))

	var migCount int64
	require.NoError(t, db.Model(&database.MigrationState{}).Where("name = ?", database.MigrationUserLastVisitByPack).Count(&migCount).Error)
	require.Equal(t, int64(1), migCount)

	// Store a per-pack value and confirm subsequent Connect() calls keep it and write no new backup
	enc, err := models.EncodeLastVisitByPack(map[string]string{"heart": "2026-12-01"})
	require.NoError(t, err)
	require.NoError(t, db.Model(&models.User{}).Where("id = ?", "tom").Update("last_visit_by_pack", enc).Error)
	sqlDB, _ := db.DB()
	require.NoError(t, sqlDB.Close())

	for i := 0; i < 2; i++ {
		db2, err := database.Connect(dsn)
		require.NoError(t, err)
		var u models.User
		require.NoError(t, db2.First(&u, "id = ?", "tom").Error)
		require.Equal(t, map[string]string{"heart": "2026-12-01"}, models.ParseLastVisitByPack(u.LastVisitByPack))
		s2, _ := db2.DB()
		require.NoError(t, s2.Close())
	}
	baks, err = filepath.Glob(path + ".pre-migrate-*.bak")
	require.NoError(t, err)
	require.Len(t, baks, 1, "no new backup once migrated")
}

func TestFreshDBHasLastVisitByPackWithoutBackup(t *testing.T) {
	dsn, p := fileDSN(t)
	db, err := database.Connect(dsn)
	require.NoError(t, err)
	require.True(t, db.Migrator().HasColumn(&models.User{}, "last_visit_by_pack"))
	var migCount int64
	require.NoError(t, db.Model(&database.MigrationState{}).Where("name = ?", database.MigrationUserLastVisitByPack).Count(&migCount).Error)
	require.Equal(t, int64(1), migCount)
	sqlDB, _ := db.DB()
	require.NoError(t, sqlDB.Close())

	baks, _ := filepath.Glob(p + ".pre-migrate-*.bak")
	require.Empty(t, baks)
}
