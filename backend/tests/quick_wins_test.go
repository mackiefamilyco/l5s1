package tests

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/l5s1/health-registry/internal/auth"
	"github.com/l5s1/health-registry/internal/models"
	"github.com/l5s1/health-registry/internal/router"
	"github.com/stretchr/testify/require"
)

func setupQuickWinsRouter(t *testing.T) (*gin.Engine, *auth.Store, models.User, models.User, string, string) {
	t.Helper()
	gin.SetMode(gin.TestMode)
	db := openTestDB(t)
	store := auth.NewStore()

	userA := models.User{
		Username: "alice", Email: "alice@example.test", DisplayName: "Alice",
		Role: models.RolePatient, IsActive: true, EnabledPacks: "stenosis,heart",
	}
	userB := models.User{
		Username: "bob", Email: "bob@example.test", DisplayName: "Bob",
		Role: models.RolePatient, IsActive: true, EnabledPacks: "stenosis",
	}
	require.NoError(t, db.Create(&userA).Error)
	require.NoError(t, db.Create(&userB).Error)

	tokA, err := store.CreateAppSession(userA.ID, userA.Username, userA.Role, "")
	require.NoError(t, err)
	tokB, err := store.CreateAppSession(userB.ID, userB.Username, userB.Role, "")
	require.NoError(t, err)

	r := router.New(router.Deps{
		DB:         db,
		Store:      store,
		CookieName: "l5s1_session",
	})
	return r, store, userA, userB, tokA, tokB
}

func doAuthedJSON(r http.Handler, method, path, tok, body string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	if tok != "" {
		req.AddCookie(&http.Cookie{Name: "l5s1_session", Value: tok})
	}
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	return w
}

func TestFavoriteTagsAuthScopingAndCRUD(t *testing.T) {
	r, _, _, _, tokA, tokB := setupQuickWinsRouter(t)

	// Unauthenticated requests are rejected
	require.Equal(t, http.StatusUnauthorized, doAuthedJSON(r, http.MethodGet, "/api/tags/favorites", "", "").Code)
	require.Equal(t, http.StatusUnauthorized, doAuthedJSON(r, http.MethodPut, "/api/tags/favorites", "", `{"tags":["left"]}`).Code)
	require.Equal(t, http.StatusUnauthorized, doAuthedJSON(r, http.MethodPost, "/api/tags/favorites/left", "", "").Code)
	require.Equal(t, http.StatusUnauthorized, doAuthedJSON(r, http.MethodDelete, "/api/tags/favorites/left", "", "").Code)

	// Initial favorites empty
	w := doAuthedJSON(r, http.MethodGet, "/api/tags/favorites", tokA, "")
	require.Equal(t, http.StatusOK, w.Code)
	var favResp struct {
		FavoriteTags []string `json:"favorite_tags"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &favResp))
	require.Empty(t, favResp.FavoriteTags)

	// Add via POST (idempotent)
	w = doAuthedJSON(r, http.MethodPost, "/api/tags/favorites/lower-back", tokA, "")
	require.Equal(t, http.StatusOK, w.Code)
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &favResp))
	require.Equal(t, []string{"lower-back"}, favResp.FavoriteTags)

	w = doAuthedJSON(r, http.MethodPost, "/api/tags/favorites/lower-back", tokA, "")
	require.Equal(t, http.StatusOK, w.Code)
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &favResp))
	require.Equal(t, []string{"lower-back"}, favResp.FavoriteTags)

	// Add a heart tag too
	w = doAuthedJSON(r, http.MethodPost, "/api/tags/favorites/bp-high", tokA, "")
	require.Equal(t, http.StatusOK, w.Code)

	// Unknown tag returns 404 on POST and 400 on PUT
	require.Equal(t, http.StatusNotFound, doAuthedJSON(r, http.MethodPost, "/api/tags/favorites/does-not-exist", tokA, "").Code)
	require.Equal(t, http.StatusBadRequest, doAuthedJSON(r, http.MethodPut, "/api/tags/favorites", tokA, `{"tags":["does-not-exist"]}`).Code)

	// Scoped to user A only: user B sees empty favourites
	w = doAuthedJSON(r, http.MethodGet, "/api/tags/favorites", tokB, "")
	require.Equal(t, http.StatusOK, w.Code)
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &favResp))
	require.Empty(t, favResp.FavoriteTags)

	// GET /api/tags returns favorite_tags alongside pack-grouped groups
	w = doAuthedJSON(r, http.MethodGet, "/api/tags", tokA, "")
	require.Equal(t, http.StatusOK, w.Code)
	var tagsResp struct {
		FavoriteTags []string `json:"favorite_tags"`
		Groups       []struct {
			Key string `json:"key"`
		} `json:"groups"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &tagsResp))
	require.Equal(t, []string{"lower-back", "bp-high"}, tagsResp.FavoriteTags)
	groupKeys := make([]string, 0, len(tagsResp.Groups))
	for _, g := range tagsResp.Groups {
		groupKeys = append(groupKeys, g.Key)
	}
	require.Contains(t, groupKeys, "general")
	require.Contains(t, groupKeys, "stenosis")
	require.Contains(t, groupKeys, "heart")

	// When Alice disables the heart pack, GET /api/tags hides bp-high from favorite_tags
	// while keeping lower-back (and keeping bp-high stored if heart is turned back on)
	w = doAuthedJSON(r, http.MethodPut, "/api/packs", tokA, `{"packs":["stenosis"]}`)
	require.Equal(t, http.StatusOK, w.Code)
	w = doAuthedJSON(r, http.MethodGet, "/api/tags", tokA, "")
	require.Equal(t, http.StatusOK, w.Code)
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &tagsResp))
	require.Equal(t, []string{"lower-back"}, tagsResp.FavoriteTags)

	// PUT replaces list with deduplication
	w = doAuthedJSON(r, http.MethodPut, "/api/tags/favorites", tokA, `{"tags":["left","lower-back","left"]}`)
	require.Equal(t, http.StatusOK, w.Code)
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &favResp))
	require.Equal(t, []string{"left", "lower-back"}, favResp.FavoriteTags)

	// DELETE removes one key (idempotent)
	w = doAuthedJSON(r, http.MethodDelete, "/api/tags/favorites/left", tokA, "")
	require.Equal(t, http.StatusOK, w.Code)
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &favResp))
	require.Equal(t, []string{"lower-back"}, favResp.FavoriteTags)

	w = doAuthedJSON(r, http.MethodDelete, "/api/tags/favorites/left", tokA, "")
	require.Equal(t, http.StatusOK, w.Code)
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &favResp))
	require.Equal(t, []string{"lower-back"}, favResp.FavoriteTags)
}

func TestDoctorQuestionsAuthScopingAndCRUD(t *testing.T) {
	r, _, _, _, tokA, tokB := setupQuickWinsRouter(t)

	// Unauthenticated requests are rejected
	require.Equal(t, http.StatusUnauthorized, doAuthedJSON(r, http.MethodGet, "/api/auth/doctor-questions", "", "").Code)
	require.Equal(t, http.StatusUnauthorized, doAuthedJSON(r, http.MethodPut, "/api/auth/doctor-questions", "", `{"questions":["Hi"]}`).Code)

	// Empty initially
	w := doAuthedJSON(r, http.MethodGet, "/api/auth/doctor-questions", tokA, "")
	require.Equal(t, http.StatusOK, w.Code)
	var qResp struct {
		Questions []string `json:"questions"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &qResp))
	require.Empty(t, qResp.Questions)

	// Save questions (trims, collapses newlines, drops blanks)
	w = doAuthedJSON(r, http.MethodPut, "/api/auth/doctor-questions", tokA,
		`{"questions":["  Ask about PT\nfrequency  ", "", "   ", "Check MRI results"]}`)
	require.Equal(t, http.StatusOK, w.Code)
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &qResp))
	require.Equal(t, []string{"Ask about PT frequency", "Check MRI results"}, qResp.Questions)

	// Persists on GET for user A, stays empty for user B
	w = doAuthedJSON(r, http.MethodGet, "/api/auth/doctor-questions", tokA, "")
	require.Equal(t, http.StatusOK, w.Code)
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &qResp))
	require.Equal(t, []string{"Ask about PT frequency", "Check MRI results"}, qResp.Questions)

	w = doAuthedJSON(r, http.MethodGet, "/api/auth/doctor-questions", tokB, "")
	require.Equal(t, http.StatusOK, w.Code)
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &qResp))
	require.Empty(t, qResp.Questions)

	// Reject > 300 chars and > 20 items and missing array
	tooLong := strings.Repeat("a", 301)
	require.Equal(t, http.StatusBadRequest, doAuthedJSON(r, http.MethodPut, "/api/auth/doctor-questions", tokA,
		`{"questions":["`+tooLong+`"]}`).Code)
	many := make([]string, 21)
	for i := range many {
		many[i] = `"q"`
	}
	require.Equal(t, http.StatusBadRequest, doAuthedJSON(r, http.MethodPut, "/api/auth/doctor-questions", tokA,
		`{"questions":[`+strings.Join(many, ",")+`]}`).Code)
	require.Equal(t, http.StatusBadRequest, doAuthedJSON(r, http.MethodPut, "/api/auth/doctor-questions", tokA, `{}`).Code)

	// Clear with empty array
	w = doAuthedJSON(r, http.MethodPut, "/api/auth/doctor-questions", tokA, `{"questions":[]}`)
	require.Equal(t, http.StatusOK, w.Code)
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &qResp))
	require.Empty(t, qResp.Questions)
}

func TestSummaryDoctorQuestionsForPartnerReadOnly(t *testing.T) {
	e := newEnv(t, nil)
	pat := e.user(t, "dq_pat", models.RolePatient)
	roPartner := e.user(t, "dq_ro", models.RolePatient)
	rwPartner := e.user(t, "dq_rw", models.RolePartner)
	stranger := e.user(t, "dq_stranger", models.RolePartner)
	adm := e.user(t, "dq_adm", models.RoleAdmin)

	require.NoError(t, e.db.Create(&models.PartnerAccess{
		PatientID: pat.ID, PartnerID: roPartner.ID, CanWrite: false,
	}).Error)
	require.NoError(t, e.db.Create(&models.PartnerAccess{
		PatientID: pat.ID, PartnerID: rwPartner.ID, CanWrite: true,
	}).Error)

	patTok := e.login(t, pat, "")
	roTok := e.login(t, roPartner, "")
	rwTok := e.login(t, rwPartner, "")
	strangerTok := e.login(t, stranger, "")
	admTok := e.login(t, adm, "")

	wantQuestions := []string{"Ask about MRI results", "Check PT frequency"}
	w := e.do(http.MethodPut, "/api/auth/doctor-questions", patTok,
		`{"questions":["Ask about MRI results","Check PT frequency"]}`, nil)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())

	parseQuestions := func(body []byte) []string {
		var resp struct {
			DoctorQuestions []string `json:"doctor_questions"`
		}
		require.NoError(t, json.Unmarshal(body, &resp))
		return resp.DoctorQuestions
	}

	// Own summary includes saved questions even with 0 logs
	w = e.do(http.MethodGet, "/api/logs/summary", patTok, "", nil)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	require.Equal(t, wantQuestions, parseQuestions(w.Body.Bytes()))

	// Read-only partner sees the patient's questions (0 logs case)
	url := "/api/logs/summary?patient_id=" + pat.ID
	w = e.do(http.MethodGet, url, roTok, "", nil)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	require.Equal(t, wantQuestions, parseQuestions(w.Body.Bytes()))

	// Add a patient log so non-empty summary branch is also exercised
	require.NoError(t, e.db.Create(&models.HealthLog{
		UserID: pat.ID, AuthorID: pat.ID, PainLevel: 5, ShortNotes: "ache", Tags: "lower-back",
	}).Error)

	// Read-only partner, read-write partner, and admin all see the patient's questions
	for _, tok := range []string{roTok, rwTok, admTok} {
		w = e.do(http.MethodGet, url, tok, "", nil)
		require.Equal(t, http.StatusOK, w.Code, w.Body.String())
		require.Equal(t, wantQuestions, parseQuestions(w.Body.Bytes()))
	}

	// Unlinked user is denied (403) and never sees the patient's questions
	w = e.do(http.MethodGet, url, strangerTok, "", nil)
	require.Equal(t, http.StatusForbidden, w.Code)
	require.NotContains(t, w.Body.String(), "Ask about MRI results")

	// Partner attempting PUT /api/auth/doctor-questions (even with patient_id)
	// only updates their own record and cannot modify the patient's questions
	w = e.do(http.MethodPut, "/api/auth/doctor-questions?patient_id="+pat.ID, rwTok,
		`{"patient_id":"`+pat.ID+`","questions":["Partner overwrite attempt"]}`, nil)
	require.Equal(t, http.StatusOK, w.Code)

	w = e.do(http.MethodGet, url, rwTok, "", nil)
	require.Equal(t, http.StatusOK, w.Code)
	require.Equal(t, wantQuestions, parseQuestions(w.Body.Bytes()))

	// Revoking partner access removes access to summary and doctor_questions
	require.NoError(t, e.db.Where("patient_id = ? AND partner_id = ?", pat.ID, roPartner.ID).
		Delete(&models.PartnerAccess{}).Error)
	w = e.do(http.MethodGet, url, roTok, "", nil)
	require.Equal(t, http.StatusForbidden, w.Code)
}
