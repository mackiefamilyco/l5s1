package database_test

import (
	"testing"

	"github.com/glebarez/sqlite"
	"github.com/l5s1/health-registry/internal/database"
	"github.com/l5s1/health-registry/internal/models"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

// Existing stored enabled_packs values must survive startup migrations (run
// twice), "none" must stay explicit, and truly unset rows still get the default.
func TestEnabledPacksBackfillKeepsExplicitValues(t *testing.T) {
	path := legacyDB(t, false)
	raw, err := gorm.Open(sqlite.Open("file:"+path+"?mode=rwc"), &gorm.Config{})
	require.NoError(t, err)
	require.NoError(t, raw.Exec(`UPDATE users SET enabled_packs='diabetes,stenosis' WHERE id='tom'`).Error)
	require.NoError(t, raw.Exec(`UPDATE users SET enabled_packs='none' WHERE id='jess'`).Error)
	require.NoError(t, raw.Exec(`UPDATE users SET enabled_packs='' WHERE id='pat'`).Error)
	sqlDB, _ := raw.DB()
	require.NoError(t, sqlDB.Close())

	for i := 0; i < 2; i++ { // idempotent
		db, err := database.Connect("file:" + path + "?mode=rwc")
		require.NoError(t, err)
		get := func(id string) string {
			var u models.User
			require.NoError(t, db.First(&u, "id = ?", id).Error)
			return u.EnabledPacks
		}
		require.Equal(t, "diabetes,stenosis", get("tom"))
		require.Equal(t, "none", get("jess"))
		require.Equal(t, "stenosis", get("pat"), "unset rows keep defaulting")
		require.Equal(t, "stenosis", get("adm"))
		s, _ := db.DB()
		_ = s.Close()
	}
}
