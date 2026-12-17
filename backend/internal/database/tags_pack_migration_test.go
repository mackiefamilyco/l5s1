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

// legacyBeta36DB builds a DB that already ran beta36-restore-patient-roles
// and has a tags table WITHOUT the pack_key column.
func legacyBeta36DB(t *testing.T) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "l5s1.db")
	raw, err := gorm.Open(sqlite.Open("file:"+path+"?mode=rwc"), &gorm.Config{})
	require.NoError(t, err)
	stmts := []string{
		`CREATE TABLE users (id text PRIMARY KEY, username text NOT NULL DEFAULT '', email text, display_name text NOT NULL DEFAULT '', role text DEFAULT 'patient', is_active numeric DEFAULT true, force_re_reg numeric DEFAULT false, enabled_packs text NOT NULL DEFAULT 'stenosis', last_visit_at datetime, created_at datetime)`,
		`CREATE UNIQUE INDEX idx_users_username ON users(username)`,
		`CREATE UNIQUE INDEX idx_users_email ON users(email)`,
		`CREATE TABLE tags (id text PRIMARY KEY, key text NOT NULL, label text NOT NULL, sort_order integer DEFAULT 0, is_active numeric DEFAULT true, is_system numeric NOT NULL DEFAULT false, created_at datetime)`,
		`CREATE UNIQUE INDEX idx_tags_key ON tags(key)`,
		`CREATE TABLE migration_state (name text PRIMARY KEY, applied_at datetime NOT NULL)`,
		`INSERT INTO migration_state (name, applied_at) VALUES ('beta36-restore-patient-roles', '2026-12-15T00:00:00Z')`,
		`INSERT INTO users (id,username,email,display_name,role) VALUES ('u1','tom','tom@t','Tom','patient')`,
		`INSERT INTO tags (id,key,label,sort_order,is_active,is_system) VALUES ('t-sys','left','Left',10,1,1),('t-custom','my-custom','My Custom',900,1,0)`,
	}
	for _, s := range stmts {
		require.NoError(t, raw.Exec(s).Error, s)
	}
	sqlDB, _ := raw.DB()
	require.NoError(t, sqlDB.Close())
	return path
}

func TestTagsPackKeyMigrationBackupAndIdempotent(t *testing.T) {
	path := legacyBeta36DB(t)
	dsn := "file:" + path + "?mode=rwc"

	db, err := database.Connect(dsn)
	require.NoError(t, err)

	// Pre-migration backup must exist and hold the legacy schema (no pack_key column) + legacy custom tag.
	baks, err := filepath.Glob(path + ".pre-migrate-*.bak")
	require.NoError(t, err)
	require.Len(t, baks, 1)
	st, err := os.Stat(baks[0])
	require.NoError(t, err)
	require.Equal(t, os.FileMode(0o600), st.Mode().Perm())

	bak, err := gorm.Open(sqlite.Open("file:"+baks[0]+"?mode=ro"), &gorm.Config{})
	require.NoError(t, err)
	require.False(t, bak.Migrator().HasColumn(&models.Tag{}, "pack_key"), "backup must reflect pre-migration schema without pack_key")
	var bakCustomLabel string
	require.NoError(t, bak.Raw("SELECT label FROM tags WHERE key='my-custom'").Row().Scan(&bakCustomLabel))
	require.Equal(t, "My Custom", bakCustomLabel)
	bsql, _ := bak.DB()
	_ = bsql.Close()

	// Migrated DB has nullable pack_key, existing tags preserved with NULL pack_key, and migration recorded.
	require.True(t, db.Migrator().HasColumn(&models.Tag{}, "pack_key"))
	var custom models.Tag
	require.NoError(t, db.Where("key = ?", "my-custom").First(&custom).Error)
	require.Equal(t, "My Custom", custom.Label)
	require.Nil(t, custom.PackKey)

	var sys models.Tag
	require.NoError(t, db.Where("key = ?", "left").First(&sys).Error)
	require.Nil(t, sys.PackKey)

	var migCount int64
	require.NoError(t, db.Model(&database.MigrationState{}).Where("name = ?", database.MigrationTagsPackKey).Count(&migCount).Error)
	require.Equal(t, int64(1), migCount)

	// Assign a pack_key to the custom tag and verify repeated Connect() calls are idempotent and create no extra backups.
	heart := "heart"
	require.NoError(t, db.Model(&models.Tag{}).Where("key = ?", "my-custom").Update("pack_key", heart).Error)
	sqlDB, _ := db.DB()
	require.NoError(t, sqlDB.Close())

	for i := 0; i < 2; i++ {
		db, err = database.Connect(dsn)
		require.NoError(t, err)
		var again models.Tag
		require.NoError(t, db.Where("key = ?", "my-custom").First(&again).Error)
		require.NotNil(t, again.PackKey)
		require.Equal(t, "heart", *again.PackKey)

		var sysAgain models.Tag
		require.NoError(t, db.Where("key = ?", "left").First(&sysAgain).Error)
		require.Nil(t, sysAgain.PackKey)

		sqlDB, _ = db.DB()
		require.NoError(t, sqlDB.Close())
	}

	baks, err = filepath.Glob(path + ".pre-migrate-*.bak")
	require.NoError(t, err)
	require.Len(t, baks, 1, "no new backup after migration is recorded")
}
