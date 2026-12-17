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

// preQuickWinsDB builds a database with all beta37 migrations applied,
// predating users.favorite_tags and users.doctor_questions.
func preQuickWinsDB(t *testing.T) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "l5s1.db")
	raw, err := gorm.Open(sqlite.Open("file:"+path+"?mode=rwc"), &gorm.Config{})
	require.NoError(t, err)
	stmts := []string{
		`CREATE TABLE users (id text PRIMARY KEY, username text NOT NULL DEFAULT '', email text, display_name text NOT NULL DEFAULT '', role text DEFAULT 'patient', is_active numeric DEFAULT true, force_re_reg numeric DEFAULT false, enabled_packs text NOT NULL DEFAULT 'stenosis', last_visit_at datetime, last_visit_by_pack text, created_at datetime)`,
		`CREATE UNIQUE INDEX idx_users_username ON users(username)`,
		`CREATE UNIQUE INDEX idx_users_email ON users(email)`,
		`CREATE TABLE credentials (id blob PRIMARY KEY, user_id text NOT NULL, public_key blob NOT NULL, attestation text, sign_count integer, use_count integer DEFAULT 0, last_used_at datetime, device_type text, aaguid blob, user_present numeric, user_verified numeric, backup_eligible numeric, backup_state numeric, created_at datetime)`,
		`CREATE TABLE partner_accesses (id text PRIMARY KEY, patient_id text NOT NULL, partner_id text NOT NULL, can_write numeric DEFAULT false, created_at datetime)`,
		`CREATE TABLE health_logs (id integer PRIMARY KEY AUTOINCREMENT, user_id text NOT NULL, author_id text NOT NULL, pain_level smallint, short_notes text, tags varchar(255), is_observation numeric DEFAULT false, client_key text, created_at datetime)`,
		`CREATE UNIQUE INDEX idx_health_logs_user_client_key ON health_logs (user_id, client_key) WHERE client_key IS NOT NULL`,
		`CREATE TABLE tags (id text PRIMARY KEY, key text NOT NULL, label text NOT NULL, sort_order integer DEFAULT 0, is_active numeric DEFAULT true, is_system numeric NOT NULL DEFAULT false, pack_key text, created_at datetime)`,
		`CREATE UNIQUE INDEX idx_tags_key ON tags(key)`,
		`CREATE TABLE migration_state (name text PRIMARY KEY, applied_at datetime NOT NULL)`,
		`INSERT INTO migration_state (name, applied_at) VALUES ('beta36-restore-patient-roles', '2026-12-15T00:00:00Z'), ('beta36-tags-pack-key', '2026-12-15T00:00:01Z'), ('beta37-health-log-client-key', '2026-12-15T00:00:02Z'), ('beta37-user-last-visit-by-pack', '2026-12-15T00:00:03Z')`,
		`INSERT INTO users (id,username,email,display_name,role,enabled_packs,last_visit_at,last_visit_by_pack) VALUES ('tom','tom','tom@t','Tom','patient','stenosis,heart','2026-11-10T00:00:00Z','{"heart":"2026-12-01"}'),('jess','jess','jess@t','Jess','patient','stenosis',NULL,NULL)`,
		`INSERT INTO credentials (id,user_id,public_key,sign_count,backup_eligible) VALUES (x'01','tom',x'aa',0,0)`,
		`INSERT INTO health_logs (id,user_id,author_id,pain_level,short_notes,tags,is_observation,created_at) VALUES (1,'tom','tom',6,'back tight','lower-back,left',0,'2026-12-10T10:00:00Z')`,
	}
	for _, s := range stmts {
		require.NoError(t, raw.Exec(s).Error, s)
	}
	sqlDB, _ := raw.DB()
	require.NoError(t, sqlDB.Close())
	return path
}

func TestQuickWinsMigrationsBackupAndIdempotence(t *testing.T) {
	path := preQuickWinsDB(t)
	dsn := "file:" + path + "?mode=rwc"

	db, err := database.Connect(dsn)
	require.NoError(t, err)

	// Pre-migration backup exists (0600) and predates both new columns
	baks, err := filepath.Glob(path + ".pre-migrate-*.bak")
	require.NoError(t, err)
	require.Len(t, baks, 1)
	st, err := os.Stat(baks[0])
	require.NoError(t, err)
	require.Equal(t, os.FileMode(0o600), st.Mode().Perm())

	bak, err := gorm.Open(sqlite.Open("file:"+baks[0]+"?mode=ro"), &gorm.Config{})
	require.NoError(t, err)
	require.False(t, bak.Migrator().HasColumn("users", "favorite_tags"))
	require.False(t, bak.Migrator().HasColumn("users", "doctor_questions"))
	require.Equal(t, int64(1), countRows(t, bak, "health_logs"))
	bsql, _ := bak.DB()
	require.NoError(t, bsql.Close())

	// Migrated DB has both nullable columns, preserves existing data, and records migrations
	require.True(t, db.Migrator().HasColumn(&models.User{}, "favorite_tags"))
	require.True(t, db.Migrator().HasColumn(&models.User{}, "doctor_questions"))

	var tom models.User
	require.NoError(t, db.First(&tom, "id = ?", "tom").Error)
	require.Equal(t, "stenosis,heart", tom.EnabledPacks)
	require.Equal(t, map[string]string{"heart": "2026-12-01"}, models.ParseLastVisitByPack(tom.LastVisitByPack))
	require.Nil(t, tom.FavoriteTags)
	require.Nil(t, tom.DoctorQuestions)
	require.Equal(t, int64(1), countRows(t, db, "health_logs"))
	require.Equal(t, int64(1), countRows(t, db, "credentials"))

	for _, name := range []string{database.MigrationUserFavoriteTags, database.MigrationUserDoctorQuestions} {
		var n int64
		require.NoError(t, db.Model(&database.MigrationState{}).Where("name = ?", name).Count(&n).Error)
		require.Equal(t, int64(1), n, "migration %s must be recorded", name)
	}

	// Write values to both columns and verify two subsequent Connect() calls preserve them with no new backup
	favEnc, err := models.EncodeFavoriteTags([]string{"lower-back", "left"})
	require.NoError(t, err)
	qEnc, err := models.EncodeDoctorQuestions([]string{"Should I adjust PT exercises?"})
	require.NoError(t, err)
	require.NoError(t, db.Model(&models.User{}).Where("id = ?", "tom").Updates(map[string]interface{}{
		"favorite_tags":    favEnc,
		"doctor_questions": qEnc,
	}).Error)
	sqlDB, _ := db.DB()
	require.NoError(t, sqlDB.Close())

	for i := 0; i < 2; i++ {
		db2, err := database.Connect(dsn)
		require.NoError(t, err)
		var u models.User
		require.NoError(t, db2.First(&u, "id = ?", "tom").Error)
		require.Equal(t, []string{"lower-back", "left"}, models.ParseFavoriteTags(u.FavoriteTags))
		require.Equal(t, []string{"Should I adjust PT exercises?"}, models.ParseDoctorQuestions(u.DoctorQuestions))
		s2, _ := db2.DB()
		require.NoError(t, s2.Close())
	}

	baks2, err := filepath.Glob(path + ".pre-migrate-*.bak")
	require.NoError(t, err)
	require.Len(t, baks2, 1, "no new backup once migrated")
}

func TestFreshDBHasQuickWinsColumnsWithoutBackup(t *testing.T) {
	dsn, p := fileDSN(t)
	db, err := database.Connect(dsn)
	require.NoError(t, err)
	require.True(t, db.Migrator().HasColumn(&models.User{}, "favorite_tags"))
	require.True(t, db.Migrator().HasColumn(&models.User{}, "doctor_questions"))
	for _, name := range []string{database.MigrationUserFavoriteTags, database.MigrationUserDoctorQuestions} {
		var n int64
		require.NoError(t, db.Model(&database.MigrationState{}).Where("name = ?", name).Count(&n).Error)
		require.Equal(t, int64(1), n)
	}
	sqlDB, _ := db.DB()
	require.NoError(t, sqlDB.Close())

	baks, err := filepath.Glob(p + ".pre-migrate-*.bak")
	require.NoError(t, err)
	require.Empty(t, baks)
}
