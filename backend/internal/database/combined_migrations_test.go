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

func buildCombinedLegacyFixture(t *testing.T, withBeta36RoleMig bool) string {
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
		`CREATE TABLE tags (id text PRIMARY KEY, key text NOT NULL, label text NOT NULL, sort_order integer DEFAULT 0, is_active numeric DEFAULT true, is_system numeric NOT NULL DEFAULT false, created_at datetime)`,
		`CREATE UNIQUE INDEX idx_tags_key ON tags(key)`,
		`INSERT INTO credentials (id,user_id,public_key,sign_count,backup_eligible) VALUES (x'01','tom',x'aa',0,0),(x'02','jess',x'bb',0,NULL)`,
		`INSERT INTO health_logs (id,user_id,author_id,pain_level,short_notes,tags,is_observation,created_at) VALUES (10,'tom','tom',5,'legacy note','lower-back,custom-tag',0,'2026-11-20T10:00:00Z'),(11,'jess','tom',2,'partner obs','observation',1,'2026-11-21T10:00:00Z')`,
		`INSERT INTO partner_accesses (id,patient_id,partner_id,can_write) VALUES ('a1','jess','tom',1),('a2','tom','jess',1),('a3','tom','pat',0)`,
		`INSERT INTO tags (id,key,label,sort_order,is_active,is_system) VALUES ('t-sys','left','Left',10,1,1),('t-custom','custom-tag','Custom Tag',900,1,0)`,
	}
	if withBeta36RoleMig {
		stmts = append(stmts,
			`CREATE TABLE migration_state (name text PRIMARY KEY, applied_at datetime NOT NULL)`,
			`INSERT INTO migration_state (name, applied_at) VALUES ('beta36-restore-patient-roles', '2026-12-15T00:00:00Z')`,
			`INSERT INTO users (id,username,email,display_name,role,enabled_packs,last_visit_at) VALUES ('tom','tom','tom@t','Tom','patient','stenosis,heart','2026-11-01T00:00:00Z'),('jess','jess','jess@t','Jess','patient','stenosis',NULL),('pat','pat','pat@t','Pat','partner','stenosis',NULL),('adm','adm','adm@t','Adm','admin','stenosis',NULL)`,
		)
	} else {
		stmts = append(stmts,
			`INSERT INTO users (id,username,email,display_name,role,enabled_packs,last_visit_at) VALUES ('tom','tom','tom@t','Tom','partner','stenosis,heart','2026-11-01T00:00:00Z'),('jess','jess','jess@t','Jess','partner','stenosis',NULL),('pat','pat','pat@t','Pat','partner','stenosis',NULL),('adm','adm','adm@t','Adm','admin','stenosis',NULL)`,
		)
	}
	for _, s := range stmts {
		require.NoError(t, raw.Exec(s).Error, s)
	}
	sqlDB, _ := raw.DB()
	require.NoError(t, sqlDB.Close())
	return path
}

func TestCombinedMigrationsFromBeta35AndBeta36Fixtures(t *testing.T) {
	cases := []struct {
		name              string
		withBeta36RoleMig bool
	}{
		{name: "legacy_beta35_fixture", withBeta36RoleMig: false},
		{name: "beta36_with_pr5_migration_fixture", withBeta36RoleMig: true},
	}

	allMigs := []string{
		database.MigrationPartnerRoles,
		database.MigrationTagsPackKey,
		database.MigrationHealthLogClientKey,
		database.MigrationUserLastVisitByPack,
		database.MigrationUserFavoriteTags,
		database.MigrationUserDoctorQuestions,
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			path := buildCombinedLegacyFixture(t, tc.withBeta36RoleMig)
			dsn := "file:" + path + "?mode=rwc"

			// Boot #1: writes ONE pre-migration backup, applies all pending migrations
			db, err := database.Connect(dsn)
			require.NoError(t, err)

			baks, err := filepath.Glob(path + ".pre-migrate-*.bak")
			require.NoError(t, err)
			require.Len(t, baks, 1, "exactly one pre-migration backup on first boot")
			st, err := os.Stat(baks[0])
			require.NoError(t, err)
			require.Equal(t, os.FileMode(0o600), st.Mode().Perm())
			bakModTime := st.ModTime()
			bakSize := st.Size()

			// Verify .bak holds PRE-migration schema and data
			bak, err := gorm.Open(sqlite.Open("file:"+baks[0]+"?mode=ro"), &gorm.Config{})
			require.NoError(t, err)
			require.False(t, bak.Migrator().HasColumn("tags", "pack_key"))
			require.False(t, bak.Migrator().HasColumn("health_logs", "client_key"))
			require.False(t, bak.Migrator().HasColumn("users", "last_visit_by_pack"))
			require.Equal(t, int64(2), countRows(t, bak, "health_logs"))
			require.Equal(t, int64(2), countRows(t, bak, "credentials"))
			if tc.withBeta36RoleMig {
				require.Equal(t, int64(1), countRows(t, bak, "migration_state"))
			} else {
				require.False(t, bak.Migrator().HasTable("migration_state"))
				var oldRole string
				require.NoError(t, bak.Raw("SELECT role FROM users WHERE id='tom'").Row().Scan(&oldRole))
				require.Equal(t, models.RolePartner, oldRole)
			}
			bsql, _ := bak.DB()
			require.NoError(t, bsql.Close())

			// Verify all three new columns + partial unique index exist
			require.True(t, db.Migrator().HasColumn(&models.Tag{}, "pack_key"))
			require.True(t, db.Migrator().HasColumn(&models.HealthLog{}, "client_key"))
			require.True(t, db.Migrator().HasColumn(&models.User{}, "last_visit_by_pack"))
			require.True(t, db.Migrator().HasColumn(&models.User{}, "favorite_tags"))
			require.True(t, db.Migrator().HasColumn(&models.User{}, "doctor_questions"))
			var idxSQL string
			require.NoError(t, db.Raw(`SELECT sql FROM sqlite_master WHERE type='index' AND name='idx_health_logs_user_client_key'`).Row().Scan(&idxSQL))
			require.Contains(t, strings.ToLower(idxSQL), "where client_key is not null")

			// Verify all 4 one-time migrations are recorded in migration_state
			for _, name := range allMigs {
				var n int64
				require.NoError(t, db.Model(&database.MigrationState{}).Where("name = ?", name).Count(&n).Error)
				require.Equal(t, int64(1), n, "migration %s must be recorded", name)
			}

			// Verify data preserved and roles restored
			require.Equal(t, int64(4), countRows(t, db, "users"))
			require.Equal(t, int64(2), countRows(t, db, "credentials"))
			require.Equal(t, int64(2), countRows(t, db, "health_logs"))
			require.Equal(t, int64(3), countRows(t, db, "partner_accesses"))

			var tom models.User
			require.NoError(t, db.First(&tom, "id = ?", "tom").Error)
			require.Equal(t, models.RolePatient, tom.Role)
			require.NotNil(t, tom.LastVisitAt)
			require.Equal(t, "2026-11-01", tom.LastVisitAt.UTC().Format("2006-01-02"))
			require.Nil(t, tom.LastVisitByPack)

			var custom models.Tag
			require.NoError(t, db.Where("key = ?", "custom-tag").First(&custom).Error)
			require.Equal(t, "Custom Tag", custom.Label)
			require.Nil(t, custom.PackKey)

			// Exercise all three new features before Boot #2
			heart := "heart"
			require.NoError(t, db.Model(&models.Tag{}).Where("key = ?", "custom-tag").Update("pack_key", heart).Error)
			enc, err := models.EncodeLastVisitByPack(map[string]string{"heart": "2026-12-01"})
			require.NoError(t, err)
			require.NoError(t, db.Model(&models.User{}).Where("id = ?", "tom").Update("last_visit_by_pack", enc).Error)
			ck := "combined-key-1"
			require.NoError(t, db.Create(&models.HealthLog{
				UserID: "tom", AuthorID: "tom", PainLevel: 0, ShortNotes: "bp ok", ClientKey: &ck, CreatedAt: time.Now().UTC(),
			}).Error)

			sqlDB, _ := db.DB()
			require.NoError(t, sqlDB.Close())

			// Boot #2: idempotent, preserves mutations, writes NO new backup
			db2, err := database.Connect(dsn)
			require.NoError(t, err)

			require.Equal(t, int64(3), countRows(t, db2, "health_logs"))
			require.Equal(t, int64(2), countRows(t, db2, "credentials"))

			var custom2 models.Tag
			require.NoError(t, db2.Where("key = ?", "custom-tag").First(&custom2).Error)
			require.NotNil(t, custom2.PackKey)
			require.Equal(t, "heart", *custom2.PackKey)

			var tom2 models.User
			require.NoError(t, db2.First(&tom2, "id = ?", "tom").Error)
			require.Equal(t, map[string]string{"heart": "2026-12-01"}, models.ParseLastVisitByPack(tom2.LastVisitByPack))

			// Duplicate client_key still enforced on boot #2
			require.Error(t, db2.Create(&models.HealthLog{
				UserID: "tom", AuthorID: "tom", PainLevel: 1, ClientKey: &ck, CreatedAt: time.Now().UTC(),
			}).Error)

			s2, _ := db2.DB()
			require.NoError(t, s2.Close())

			baks2, err := filepath.Glob(path + ".pre-migrate-*.bak")
			require.NoError(t, err)
			require.Len(t, baks2, 1, "second boot must not create a new backup")
			st2, err := os.Stat(baks2[0])
			require.NoError(t, err)
			require.Equal(t, bakModTime, st2.ModTime())
			require.Equal(t, bakSize, st2.Size())
		})
	}
}
