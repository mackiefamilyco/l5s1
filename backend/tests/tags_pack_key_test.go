package tests

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/l5s1/health-registry/internal/auth"
	"github.com/l5s1/health-registry/internal/handlers"
	"github.com/l5s1/health-registry/internal/middleware"
	"github.com/l5s1/health-registry/internal/models"
	"github.com/stretchr/testify/require"
)

func TestCustomTagPackKeyAdminCatalogAndSummary(t *testing.T) {
	gin.SetMode(gin.TestMode)
	db := openTestDB(t)

	patient := models.User{
		Username: "pkpat", Email: "pkpat@example.test", DisplayName: "Pack Pat",
		Role: models.RolePatient, IsActive: true, EnabledPacks: "stenosis,heart",
	}
	partner := models.User{
		Username: "pkpar", Email: "pkpar@example.test", DisplayName: "Pack Par",
		Role: models.RolePartner, IsActive: true,
	}
	require.NoError(t, db.Create(&patient).Error)
	require.NoError(t, db.Create(&partner).Error)
	require.NoError(t, db.Create(&models.PartnerAccess{
		PatientID: patient.ID, PartnerID: partner.ID, CanWrite: true,
	}).Error)

	store := auth.NewStore()
	patTok, err := store.CreateAppSession(patient.ID, patient.Username, patient.Role, "")
	require.NoError(t, err)
	parTok, err := store.CreateAppSession(partner.ID, partner.Username, partner.Role, "")
	require.NoError(t, err)

	adminH := &handlers.AdminHandler{DB: db}
	tagsH := &handlers.TagsHandler{DB: db}
	partnerH := &handlers.PartnerHandler{DB: db}
	healthH := &handlers.HealthHandler{DB: db}
	mw := &middleware.AuthDeps{Store: store, CookieName: "l5s1_session", DB: db}

	r := gin.New()
	r.POST("/api/admin/tags", adminH.CreateTag)
	r.PATCH("/api/admin/tags/:id", adminH.PatchTag)
	r.GET("/api/admin/tags", adminH.ListTagsAdmin)
	r.GET("/api/tags", mw.RequireAuth(), tagsH.ListActive)
	r.GET("/api/packs", mw.RequireAuth(), tagsH.ListPacks)
	r.PUT("/api/packs", mw.RequireAuth(), tagsH.PutPacks)
	r.GET("/api/partner/patients/:id/tags", mw.RequireAuth(), partnerH.PatientTags)
	r.GET("/api/logs/summary", mw.RequireAuth(), healthH.Summary)

	// 1. Invalid pack_key rejected on create
	badReq := httptest.NewRequest(http.MethodPost, "/api/admin/tags", bytes.NewBufferString(`{"key":"bad-pack-tag","label":"Bad","pack_key":"unknown-pack"}`))
	badReq.Header.Set("Content-Type", "application/json")
	badW := httptest.NewRecorder()
	r.ServeHTTP(badW, badReq)
	require.Equal(t, http.StatusBadRequest, badW.Code)

	// 2. Create custom tag assigned to "heart"
	mkTag := func(body string) models.Tag {
		req := httptest.NewRequest(http.MethodPost, "/api/admin/tags", bytes.NewBufferString(body))
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		require.Equal(t, http.StatusCreated, w.Code, w.Body.String())
		var tg models.Tag
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &tg))
		return tg
	}
	heartCustom := mkTag(`{"key":"ekg-abnormal","label":"EKG abnormal","pack_key":"heart"}`)
	require.NotNil(t, heartCustom.PackKey)
	require.Equal(t, "heart", *heartCustom.PackKey)

	genCustom := mkTag(`{"key":"meds-taken","label":"Meds taken","pack_key":"general"}`)
	require.NotNil(t, genCustom.PackKey)
	require.Equal(t, "general", *genCustom.PackKey)

	moreCustom := mkTag(`{"key":"weather-change","label":"Weather change","pack_key":""}`)
	require.Nil(t, moreCustom.PackKey)

	// 3. System tag pack_key cannot be changed
	var sysLeft models.Tag
	require.NoError(t, db.Where("key = ?", "left").First(&sysLeft).Error)
	sysPatch := httptest.NewRequest(http.MethodPatch, "/api/admin/tags/"+sysLeft.ID, bytes.NewBufferString(`{"pack_key":"heart"}`))
	sysPatch.Header.Set("Content-Type", "application/json")
	sysPatchW := httptest.NewRecorder()
	r.ServeHTTP(sysPatchW, sysPatch)
	require.Equal(t, http.StatusForbidden, sysPatchW.Code)

	// 4. GET /api/tags shows ekg-abnormal in Heart group (not More), meds-taken in General, weather-change in More
	fetchGroups := func(path, tok string) map[string][]string {
		req := httptest.NewRequest(http.MethodGet, path, nil)
		req.AddCookie(&http.Cookie{Name: "l5s1_session", Value: tok})
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		require.Equal(t, http.StatusOK, w.Code, w.Body.String())
		var resp struct {
			Groups []struct {
				Key  string `json:"key"`
				Tags []struct {
					Key string `json:"key"`
				} `json:"tags"`
			} `json:"groups"`
		}
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &resp))
		m := map[string][]string{}
		for _, g := range resp.Groups {
			for _, tg := range g.Tags {
				m[g.Key] = append(m[g.Key], tg.Key)
			}
		}
		return m
	}

	groups := fetchGroups("/api/tags", patTok)
	require.Contains(t, groups["heart"], "ekg-abnormal")
	require.NotContains(t, groups["other"], "ekg-abnormal")
	require.Contains(t, groups["general"], "meds-taken")
	require.NotContains(t, groups["other"], "meds-taken")
	require.Contains(t, groups["other"], "weather-change")

	// Partner patient tags endpoint matches the exact same grouping
	pGroups := fetchGroups("/api/partner/patients/"+patient.ID+"/tags", parTok)
	require.Contains(t, pGroups["heart"], "ekg-abnormal")
	require.NotContains(t, pGroups["other"], "ekg-abnormal")
	require.Contains(t, pGroups["general"], "meds-taken")
	require.Contains(t, pGroups["other"], "weather-change")

	// GET /api/packs includes custom tag in heart's tag_keys
	packsReq := httptest.NewRequest(http.MethodGet, "/api/packs", nil)
	packsReq.AddCookie(&http.Cookie{Name: "l5s1_session", Value: patTok})
	packsW := httptest.NewRecorder()
	r.ServeHTTP(packsW, packsReq)
	require.Equal(t, http.StatusOK, packsW.Code)
	var packsResp struct {
		Packs []struct {
			Key      string   `json:"key"`
			TagKeys  []string `json:"tag_keys"`
			TagCount int      `json:"tag_count"`
		} `json:"packs"`
	}
	require.NoError(t, json.Unmarshal(packsW.Body.Bytes(), &packsResp))
	for _, p := range packsResp.Packs {
		if p.Key == "heart" {
			require.Contains(t, p.TagKeys, "ekg-abnormal")
			require.Equal(t, len(p.TagKeys), p.TagCount)
		}
	}

	// 5. Log tagged ONLY with custom Heart tag matches summary ?pack=heart AND groups under heart
	now := time.Now().UTC()
	require.NoError(t, db.Create(&models.HealthLog{
		UserID: patient.ID, AuthorID: patient.ID, PainLevel: 4,
		Tags: "ekg-abnormal", ShortNotes: "flutter", IsObservation: false, CreatedAt: now.Add(-time.Hour),
	}).Error)
	require.NoError(t, db.Create(&models.HealthLog{
		UserID: patient.ID, AuthorID: patient.ID, PainLevel: 6,
		Tags: "foot", ShortNotes: "spine", IsObservation: false, CreatedAt: now.Add(-30 * time.Minute),
	}).Error)

	// Disable heart pack on user: custom heart tag disappears from /api/tags,
	// while summary ?pack=heart still finds the historical entry!
	putReq := httptest.NewRequest(http.MethodPut, "/api/packs", bytes.NewBufferString(`{"packs":["stenosis"]}`))
	putReq.Header.Set("Content-Type", "application/json")
	putReq.AddCookie(&http.Cookie{Name: "l5s1_session", Value: patTok})
	putW := httptest.NewRecorder()
	r.ServeHTTP(putW, putReq)
	require.Equal(t, http.StatusOK, putW.Code)

	groupsNoHeart := fetchGroups("/api/tags", patTok)
	require.NotContains(t, groupsNoHeart, "heart")
	require.NotContains(t, groupsNoHeart["other"], "ekg-abnormal")
	require.Contains(t, groupsNoHeart["general"], "meds-taken")

	sumReq := httptest.NewRequest(http.MethodGet, "/api/logs/summary?pack=heart", nil)
	sumReq.AddCookie(&http.Cookie{Name: "l5s1_session", Value: patTok})
	sumW := httptest.NewRecorder()
	r.ServeHTTP(sumW, sumReq)
	require.Equal(t, http.StatusOK, sumW.Code)
	var sumBody struct {
		Count     int            `json:"count"`
		TagCounts map[string]int `json:"tag_counts"`
		TagGroups []struct {
			Key  string `json:"key"`
			Tags []struct {
				Key   string `json:"key"`
				Count int    `json:"count"`
			} `json:"tags"`
		} `json:"tag_groups"`
	}
	require.NoError(t, json.Unmarshal(sumW.Body.Bytes(), &sumBody))
	require.Equal(t, 1, sumBody.Count)
	require.Equal(t, 1, sumBody.TagCounts["ekg-abnormal"])
	require.Len(t, sumBody.TagGroups, 1)
	require.Equal(t, "heart", sumBody.TagGroups[0].Key)
	require.Equal(t, "ekg-abnormal", sumBody.TagGroups[0].Tags[0].Key)

	// 6. PATCH pack_key to null clears it back to unassigned (moves tag to More)
	clearReq := httptest.NewRequest(http.MethodPatch, "/api/admin/tags/"+heartCustom.ID, bytes.NewBufferString(`{"pack_key":null}`))
	clearReq.Header.Set("Content-Type", "application/json")
	clearW := httptest.NewRecorder()
	r.ServeHTTP(clearW, clearReq)
	require.Equal(t, http.StatusOK, clearW.Code)
	var cleared models.Tag
	require.NoError(t, json.Unmarshal(clearW.Body.Bytes(), &cleared))
	require.Nil(t, cleared.PackKey)

	groupsAfterClear := fetchGroups("/api/tags", patTok)
	require.Contains(t, groupsAfterClear["other"], "ekg-abnormal")

	// Omitting pack_key during label edit preserves pack_key
	setUC := httptest.NewRequest(http.MethodPatch, "/api/admin/tags/"+heartCustom.ID, bytes.NewBufferString(`{"pack_key":"uc"}`))
	setUC.Header.Set("Content-Type", "application/json")
	setUCW := httptest.NewRecorder()
	r.ServeHTTP(setUCW, setUC)
	require.Equal(t, http.StatusOK, setUCW.Code)

	renameOnly := httptest.NewRequest(http.MethodPatch, "/api/admin/tags/"+heartCustom.ID, bytes.NewBufferString(`{"label":"EKG updated"}`))
	renameOnly.Header.Set("Content-Type", "application/json")
	renameW := httptest.NewRecorder()
	r.ServeHTTP(renameW, renameOnly)
	require.Equal(t, http.StatusOK, renameW.Code)
	var renamed models.Tag
	require.NoError(t, json.Unmarshal(renameW.Body.Bytes(), &renamed))
	require.Equal(t, "EKG updated", renamed.Label)
	require.NotNil(t, renamed.PackKey)
	require.Equal(t, "uc", *renamed.PackKey)
}
