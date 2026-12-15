package handlers

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/l5s1/health-registry/internal/middleware"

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

func TestParseLastVisitKeepsCalendarDate(t *testing.T) {
	got, err := parseLastVisit("2026-12-10")
	require.NoError(t, err)
	require.Equal(t, "2026-12-10T00:00:00Z", got.Format(time.RFC3339))

	got, err = parseLastVisit("2026-12-10T00:00:00Z")
	require.NoError(t, err)
	require.Equal(t, "2026-12-10T00:00:00Z", got.Format(time.RFC3339))

	_, err = parseLastVisit("12/10/2026")
	require.Error(t, err)
}

func TestPutPacksExplicitNoneIsNotDefault(t *testing.T) {
	gin.SetMode(gin.TestMode)
	db, err := gorm.Open(sqlite.Open("file:"+t.Name()+"?mode=memory&cache=shared"), &gorm.Config{})
	require.NoError(t, err)
	require.NoError(t, database.Migrate(db))
	require.NoError(t, db.Create(&models.User{ID: "u1", Username: "u1", Email: "u1@t", DisplayName: "U1", Role: models.RolePatient, IsActive: true, EnabledPacks: "stenosis"}).Error)
	h := &TagsHandler{DB: db}

	call := func(fn gin.HandlerFunc, method, body string) map[string]any {
		w := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(w)
		c.Set(middleware.ContextUserID, "u1")
		c.Request = httptest.NewRequest(method, "/api/packs", strings.NewReader(body))
		c.Request.Header.Set("Content-Type", "application/json")
		fn(c)
		require.Equal(t, 200, w.Code, w.Body.String())
		var out map[string]any
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &out))
		return out
	}
	stored := func() string {
		var u models.User
		require.NoError(t, db.First(&u, "id = ?", "u1").Error)
		return u.EnabledPacks
	}

	call(h.PutPacks, "PUT", `{"packs":[]}`)
	require.Equal(t, "none", stored())
	got := call(h.ListPacks, "GET", "")
	require.Empty(t, got["enabled_packs"], "general only, stenosis NOT re-enabled")

	// A later startup must not turn the explicit choice back into the default.
	require.NoError(t, database.Migrate(db))
	require.Equal(t, "none", stored())

	call(h.PutPacks, "PUT", `{"packs":["diabetes","stenosis"]}`)
	require.Equal(t, "diabetes,stenosis", stored())

	// never set (empty) still defaults
	require.NoError(t, db.Model(&models.User{}).Where("id = ?", "u1").Update("enabled_packs", "").Error)
	got = call(h.ListPacks, "GET", "")
	require.Equal(t, []any{"stenosis"}, got["enabled_packs"])
}
