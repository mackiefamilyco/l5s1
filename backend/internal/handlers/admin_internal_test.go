package handlers

import (
	"testing"

	"github.com/glebarez/sqlite"
	"github.com/l5s1/health-registry/internal/database"
	"github.com/l5s1/health-registry/internal/models"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

func TestReplaceCSVTag(t *testing.T) {
	got, changed := replaceCSVTag("left,my-flare,lower-back", "my-flare", "lower-back")
	require.True(t, changed)
	require.Equal(t, "left,lower-back", got, "duplicates collapse after rename")

	got, changed = replaceCSVTag("my-flare", "my-flare", "uc-flare")
	require.True(t, changed)
	require.Equal(t, "uc-flare", got)

	got, changed = replaceCSVTag(" left , ,right", "nope", "x")
	require.False(t, changed)
	require.Equal(t, "left,right", got, "whitespace and empty tokens are normalized")
}

func TestCSVHasTagMatchesWholeTokens(t *testing.T) {
	require.True(t, csvHasTag("a, b ,c", "b"))
	require.False(t, csvHasTag("flare-up", "flare"), "substring is not a match")
	require.False(t, csvHasTag("", "a"))
}

func TestSlugifyTagKeyAndPattern(t *testing.T) {
	require.Equal(t, "my-flare", slugifyTagKey("  My_Flare "))
	require.True(t, tagKeyRe.MatchString("my-flare-2"))
	for _, bad := range []string{"", "-a", "a-", "a--b", "A", "a b", "a;b", "a_b"} {
		require.False(t, tagKeyRe.MatchString(bad), bad)
	}
}

func TestAdminEmailOK(t *testing.T) {
	require.True(t, adminEmailOK("a@b.co"))
	for _, bad := range []string{"", "nope", "@b.co", "a@bco", "a@b.", "a@"} {
		require.False(t, adminEmailOK(bad), bad)
	}
}

func TestRedactConfigHidesSecrets(t *testing.T) {
	out := redactConfig(map[string]string{
		"ALLOW_SIGNUPS":     "true",
		"VAPID_PRIVATE_KEY": "s3cret",
		"api_token":         "t",
		"DB_PASSWORD":       "p",
		"CLIENT_SECRET":     "c",
		"VAPID_PUBLIC_KEY":  "pub",
	})
	require.Equal(t, "true", out["ALLOW_SIGNUPS"])
	require.Equal(t, "pub", out["VAPID_PUBLIC_KEY"])
	for _, k := range []string{"VAPID_PRIVATE_KEY", "api_token", "DB_PASSWORD", "CLIENT_SECRET"} {
		require.Equal(t, "[redacted]", out[k], k)
	}
}

func TestCountAndRewriteTagUsage(t *testing.T) {
	db, err := gorm.Open(sqlite.Open("file:"+t.Name()+"?mode=memory&cache=shared"), &gorm.Config{})
	require.NoError(t, err)
	require.NoError(t, database.Migrate(db))

	u := models.User{Username: "tagger", Email: "t@l5s1.test", DisplayName: "T", Role: models.RolePatient, IsActive: true}
	require.NoError(t, db.Create(&u).Error)
	for _, tags := range []string{"left,custom-a,stenosis", "custom-a-extra", "custom-a"} {
		require.NoError(t, db.Create(&models.HealthLog{UserID: u.ID, AuthorID: u.ID, PainLevel: 3, Tags: tags}).Error)
	}

	require.Equal(t, 2, countTagUsage(db, "custom-a"), "token match only, not prefix")
	require.Equal(t, 0, countTagUsage(db, "nope"))
	require.Equal(t, 0, countTagUsage(db, ""))

	require.NoError(t, rewriteTagKeyOnLogs(db, "custom-a", "uc-flare"))
	var logs []models.HealthLog
	require.NoError(t, db.Order("id").Find(&logs).Error)
	require.Equal(t, "left,uc-flare,stenosis", logs[0].Tags)
	require.Equal(t, "custom-a-extra", logs[1].Tags, "similar key untouched")
	require.Equal(t, "uc-flare", logs[2].Tags)
}
