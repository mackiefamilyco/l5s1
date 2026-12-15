package tests

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/l5s1/health-registry/internal/auth"
	"github.com/l5s1/health-registry/internal/database"
	"github.com/l5s1/health-registry/internal/handlers"
	"github.com/l5s1/health-registry/internal/middleware"
	"github.com/l5s1/health-registry/internal/models"
	"github.com/l5s1/health-registry/internal/services"
	"github.com/stretchr/testify/require"
)

func TestAdminRoleSelectorAndSafetyRails(t *testing.T) {
	gin.SetMode(gin.TestMode)
	db := openTestDB(t)

	admin1 := models.User{Username: "adm1", Email: "adm1@example.test", DisplayName: "Admin 1", Role: models.RoleAdmin, IsActive: true}
	admin2 := models.User{Username: "adm2", Email: "adm2@example.test", DisplayName: "Admin 2", Role: models.RoleAdmin, IsActive: true}
	inactiveAdmin := models.User{Username: "adm3", Email: "adm3@example.test", DisplayName: "Admin 3", Role: models.RoleAdmin, IsActive: true}
	patient := models.User{Username: "pat1", Email: "pat1@example.test", DisplayName: "Patient 1", Role: models.RolePatient, IsActive: true}
	require.NoError(t, db.Create(&admin1).Error)
	require.NoError(t, db.Create(&admin2).Error)
	require.NoError(t, db.Create(&inactiveAdmin).Error)
	require.NoError(t, db.Model(&inactiveAdmin).Update("is_active", false).Error)
	require.NoError(t, db.Create(&patient).Error)

	store := auth.NewStore()
	tok1, err := store.CreateAppSession(admin1.ID, admin1.Username, admin1.Role, "")
	require.NoError(t, err)
	tok2, err := store.CreateAppSession(admin2.ID, admin2.Username, admin2.Role, "")
	require.NoError(t, err)

	adminH := &handlers.AdminHandler{DB: db, Store: store}
	mw := &middleware.AuthDeps{Store: store, CookieName: "l5s1_session", DB: db}
	r := gin.New()
	r.PATCH("/api/admin/users/:id", mw.RequireAuth(), mw.RequireAdmin(), adminH.PatchUser)

	patch := func(tok, targetID, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPatch, "/api/admin/users/"+targetID, bytes.NewBufferString(body))
		req.Header.Set("Content-Type", "application/json")
		req.AddCookie(&http.Cookie{Name: "l5s1_session", Value: tok})
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		return w
	}

	// Invalid role rejected
	wBad := patch(tok1, patient.ID, `{"role":"superuser"}`)
	require.Equal(t, http.StatusBadRequest, wBad.Code)
	require.Contains(t, wBad.Body.String(), "patient, partner, or admin")

	// Set role patient -> partner -> admin -> patient
	for _, nextRole := range []string{models.RolePartner, models.RoleAdmin, models.RolePatient} {
		w := patch(tok1, patient.ID, `{"role":"`+nextRole+`"}`)
		require.Equal(t, http.StatusOK, w.Code, w.Body.String())
		var u models.User
		require.NoError(t, db.First(&u, "id = ?", patient.ID).Error)
		require.Equal(t, nextRole, u.Role)
	}

	// Cannot demote yourself out of admin (even while admin2 is active)
	wSelf := patch(tok1, admin1.ID, `{"role":"patient"}`)
	require.Equal(t, http.StatusBadRequest, wSelf.Code)
	require.Contains(t, wSelf.Body.String(), "cannot demote your own admin role")
	require.NotContains(t, wSelf.Body.String(), admin1.ID)

	// Cannot lock yourself
	wSelfLock := patch(tok1, admin1.ID, `{"is_active":false}`)
	require.Equal(t, http.StatusBadRequest, wSelfLock.Code)
	require.Contains(t, wSelfLock.Body.String(), "cannot lock your own account")

	// Admin1 CAN demote Admin2 while Admin1 remains an active admin
	wDemote2 := patch(tok1, admin2.ID, `{"role":"patient"}`)
	require.Equal(t, http.StatusOK, wDemote2.Code)
	// Admin2 immediately loses admin access on next request
	wDemotedAttempt := patch(tok2, patient.ID, `{"role":"partner"}`)
	require.Equal(t, http.StatusForbidden, wDemotedAttempt.Code)

	// Now Admin1 is the ONLY active admin (inactiveAdmin does not count!).
	// Direct handler call with a different actor ID simulating another actor trying
	// to demote or deactivate the last active admin must be blocked with 409.
	rDirect := gin.New()
	rDirect.PATCH("/api/admin/users/:id", func(c *gin.Context) {
		c.Set(middleware.ContextUserID, "other-actor")
		adminH.PatchUser(c)
	})

	reqLastDemote := httptest.NewRequest(http.MethodPatch, "/api/admin/users/"+admin1.ID, bytes.NewBufferString(`{"role":"patient"}`))
	reqLastDemote.Header.Set("Content-Type", "application/json")
	wLastDemote := httptest.NewRecorder()
	rDirect.ServeHTTP(wLastDemote, reqLastDemote)
	require.Equal(t, http.StatusConflict, wLastDemote.Code)
	require.Contains(t, wLastDemote.Body.String(), "cannot demote the last active admin")
	require.NotContains(t, wLastDemote.Body.String(), admin1.ID)

	reqLastDeact := httptest.NewRequest(http.MethodPatch, "/api/admin/users/"+admin1.ID, bytes.NewBufferString(`{"is_active":false}`))
	reqLastDeact.Header.Set("Content-Type", "application/json")
	wLastDeact := httptest.NewRecorder()
	rDirect.ServeHTTP(wLastDeact, reqLastDeact)
	require.Equal(t, http.StatusConflict, wLastDeact.Code)
	require.Contains(t, wLastDeact.Body.String(), "cannot deactivate the last active admin")
	require.NotContains(t, wLastDeact.Body.String(), admin1.ID)

	// Demoting an INACTIVE admin while Admin1 is active is permitted.
	wInactive := patch(tok1, inactiveAdmin.ID, `{"role":"patient"}`)
	require.Equal(t, http.StatusOK, wInactive.Code)
}

func TestAdminConfigAllowSignupsBoolValidationAndRedaction(t *testing.T) {
	gin.SetMode(gin.TestMode)
	db := openTestDB(t)
	require.NoError(t, database.SeedDefaults(db, "", database.SeedOptions{AllowSignups: false}))
	require.NoError(t, db.Create(&models.AppConfig{
		Key:   models.ConfigVAPIDPrivate,
		Value: "top-secret-vapid-private-value",
	}).Error)
	cache, err := services.NewConfigCache(db)
	require.NoError(t, err)

	adminH := &handlers.AdminHandler{DB: db, ConfigCache: cache}
	r := gin.New()
	r.GET("/api/admin/config", adminH.GetConfig)
	r.PUT("/api/admin/config", adminH.PutConfig)

	// GET returns allow_signups bool + config map with secret redacted
	getW := httptest.NewRecorder()
	r.ServeHTTP(getW, httptest.NewRequest(http.MethodGet, "/api/admin/config", nil))
	require.Equal(t, http.StatusOK, getW.Code)
	var getBody struct {
		Config       map[string]string `json:"config"`
		AllowSignups bool              `json:"allow_signups"`
	}
	require.NoError(t, json.Unmarshal(getW.Body.Bytes(), &getBody))
	require.False(t, getBody.AllowSignups)
	require.Equal(t, "false", getBody.Config[models.ConfigAllowSignups])
	require.Equal(t, "[redacted]", getBody.Config[models.ConfigVAPIDPrivate])
	require.NotContains(t, getW.Body.String(), "top-secret-vapid-private-value")

	// PUT with JSON boolean true + echoed [redacted] secret
	putReq := httptest.NewRequest(http.MethodPut, "/api/admin/config",
		bytes.NewBufferString(`{"ALLOW_SIGNUPS":true,"VAPID_PRIVATE_KEY":"[redacted]"}`))
	putReq.Header.Set("Content-Type", "application/json")
	putW := httptest.NewRecorder()
	r.ServeHTTP(putW, putReq)
	require.Equal(t, http.StatusOK, putW.Code, putW.Body.String())
	var putBody struct {
		Config       map[string]string `json:"config"`
		AllowSignups bool              `json:"allow_signups"`
	}
	require.NoError(t, json.Unmarshal(putW.Body.Bytes(), &putBody))
	require.True(t, putBody.AllowSignups)
	require.Equal(t, "true", putBody.Config[models.ConfigAllowSignups])
	require.Equal(t, "[redacted]", putBody.Config[models.ConfigVAPIDPrivate])
	require.True(t, cache.AllowSignups())
	// Secret was NOT overwritten by [redacted]
	gotSecret, ok := cache.Get(models.ConfigVAPIDPrivate)
	require.True(t, ok)
	require.Equal(t, "top-secret-vapid-private-value", gotSecret)

	// PUT with JSON boolean false
	putReq2 := httptest.NewRequest(http.MethodPut, "/api/admin/config",
		bytes.NewBufferString(`{"ALLOW_SIGNUPS":false}`))
	putReq2.Header.Set("Content-Type", "application/json")
	putW2 := httptest.NewRecorder()
	r.ServeHTTP(putW2, putReq2)
	require.Equal(t, http.StatusOK, putW2.Code)
	require.False(t, cache.AllowSignups())

	// PUT with invalid ALLOW_SIGNUPS values rejected without mutating state
	for _, bad := range []string{
		`{"ALLOW_SIGNUPS":"maybe"}`,
		`{"ALLOW_SIGNUPS":123}`,
		`{"ALLOW_SIGNUPS":null}`,
		`{"ALLOW_SIGNUPS":[]}`,
	} {
		reqBad := httptest.NewRequest(http.MethodPut, "/api/admin/config", bytes.NewBufferString(bad))
		reqBad.Header.Set("Content-Type", "application/json")
		wBad := httptest.NewRecorder()
		r.ServeHTTP(wBad, reqBad)
		require.Equal(t, http.StatusBadRequest, wBad.Code, bad)
		require.False(t, cache.AllowSignups())
	}
}
