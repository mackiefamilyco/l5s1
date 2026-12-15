package tests

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/l5s1/health-registry/internal/auth"
	"github.com/l5s1/health-registry/internal/database"
	"github.com/l5s1/health-registry/internal/models"
	"github.com/l5s1/health-registry/internal/router"
	"github.com/l5s1/health-registry/internal/services"
	"github.com/stretchr/testify/require"
)

func newFileEnv(t *testing.T) *env {
	t.Helper()
	gin.SetMode(gin.TestMode)
	path := filepath.Join(t.TempDir(), "l5s1.db")
	db, err := database.Connect("file:" + path + "?mode=rwc")
	require.NoError(t, err)
	t.Cleanup(func() {
		if sqlDB, err := db.DB(); err == nil {
			_ = sqlDB.Close()
		}
	})
	store := auth.NewStore()
	store.AttachDB(db)
	push := services.NewPush(db)
	cache, err := services.NewConfigCache(db)
	require.NoError(t, err)
	wa, err := auth.NewWebAuthn("L5S1", "localhost", []string{"http://localhost:8080"})
	require.NoError(t, err)
	r := router.New(router.Deps{DB: db, WA: wa, Store: store, ConfigCache: cache, Push: push, CookieName: "l5s1_session"})
	return &env{db, store, cache, push, r}
}

func TestClientKeyValidationAndReplay(t *testing.T) {
	e := newEnv(t, nil)
	pat1 := e.user(t, "idem_p1", models.RolePatient)
	pat2 := e.user(t, "idem_p2", models.RolePatient)
	par := e.user(t, "idem_par", models.RolePartner)
	require.NoError(t, e.db.Create(&models.PartnerAccess{
		PatientID: pat1.ID, PartnerID: par.ID, CanWrite: true, CreatedAt: time.Now().UTC(),
	}).Error)
	tok1 := e.login(t, pat1, "")
	tok2 := e.login(t, pat2, "")
	parTok := e.login(t, par, "")

	// Invalid client_keys rejected
	tooLong := strings.Repeat("a", 65)
	for _, bad := range []string{tooLong, "has space", "bad.dot", "bad/slash", "emoji😀", "a:b"} {
		w := e.do(http.MethodPost, "/api/logs", tok1, fmt.Sprintf(`{"pain_level":3,"client_key":%q}`, bad), nil)
		require.Equal(t, http.StatusBadRequest, w.Code, "key=%q body=%s", bad, w.Body.String())
	}

	// Empty string or omitted client_key stores NULL -> multiple posts create distinct rows
	w := e.do(http.MethodPost, "/api/logs", tok1, `{"pain_level":3,"client_key":""}`, nil)
	require.Equal(t, http.StatusCreated, w.Code)
	w = e.do(http.MethodPost, "/api/logs", tok1, `{"pain_level":4}`, nil)
	require.Equal(t, http.StatusCreated, w.Code)

	// Exact 64-char key accepted
	key64 := strings.Repeat("A", 32) + strings.Repeat("9_-z", 8)
	require.Len(t, key64, 64)
	w1 := e.do(http.MethodPost, "/api/logs", tok1, fmt.Sprintf(`{"pain_level":6,"short_notes":"queued","tags":"left","client_key":%q}`, key64), nil)
	require.Equal(t, http.StatusCreated, w1.Code, w1.Body.String())
	var first models.HealthLog
	require.NoError(t, json.Unmarshal(w1.Body.Bytes(), &first))
	require.NotNil(t, first.ClientKey)
	require.Equal(t, key64, *first.ClientKey)

	// Repeat POST with same key returns 200 OK with the exact same entry (and no duplicate notification)
	w2 := e.do(http.MethodPost, "/api/logs", tok1, fmt.Sprintf(`{"pain_level":9,"short_notes":"retry","client_key":%q}`, key64), nil)
	require.Equal(t, http.StatusOK, w2.Code, w2.Body.String())
	var replay models.HealthLog
	require.NoError(t, json.Unmarshal(w2.Body.Bytes(), &replay))
	require.Equal(t, first.ID, replay.ID)
	require.Equal(t, first.PainLevel, replay.PainLevel)
	require.Equal(t, first.ShortNotes, replay.ShortNotes)
	require.Equal(t, first.ClientKey, replay.ClientKey)

	// Partner received only 1 notification for the keyed post (plus 2 for the earlier unkeyed posts = 3 total)
	var notifCount int64
	require.NoError(t, e.db.Model(&models.Notification{}).Where("user_id = ? AND log_id = ?", par.ID, first.ID).Count(&notifCount).Error)
	require.Equal(t, int64(1), notifCount)

	// Another user can reuse the same client_key independently
	w3 := e.do(http.MethodPost, "/api/logs", tok2, fmt.Sprintf(`{"pain_level":2,"short_notes":"other user","client_key":%q}`, key64), nil)
	require.Equal(t, http.StatusCreated, w3.Code, w3.Body.String())
	var otherUserLog models.HealthLog
	require.NoError(t, json.Unmarshal(w3.Body.Bytes(), &otherUserLog))
	require.NotEqual(t, first.ID, otherUserLog.ID)

	// Partner observation idempotency
	obsKey := "obs_key-01"
	wo1 := e.do(http.MethodPost, "/api/partner/patients/"+pat1.ID+"/observations", parTok,
		fmt.Sprintf(`{"short_notes":"saw limp","pain_level":3,"client_key":%q}`, obsKey), nil)
	require.Equal(t, http.StatusCreated, wo1.Code, wo1.Body.String())
	var obsFirst models.HealthLog
	require.NoError(t, json.Unmarshal(wo1.Body.Bytes(), &obsFirst))

	wo2 := e.do(http.MethodPost, "/api/partner/patients/"+pat1.ID+"/observations", parTok,
		fmt.Sprintf(`{"short_notes":"retry limp","pain_level":5,"client_key":%q}`, obsKey), nil)
	require.Equal(t, http.StatusOK, wo2.Code, wo2.Body.String())
	var obsReplay models.HealthLog
	require.NoError(t, json.Unmarshal(wo2.Body.Bytes(), &obsReplay))
	require.Equal(t, obsFirst.ID, obsReplay.ID)
	require.Equal(t, "saw limp", obsReplay.ShortNotes)

	var obsNotifs int64
	require.NoError(t, e.db.Model(&models.Notification{}).Where("user_id = ? AND log_id = ?", pat1.ID, obsFirst.ID).Count(&obsNotifs).Error)
	require.Equal(t, int64(1), obsNotifs)

	// Invalid client_key on observation rejected
	woBad := e.do(http.MethodPost, "/api/partner/patients/"+pat1.ID+"/observations", parTok, `{"short_notes":"x","client_key":"bad key!"}`, nil)
	require.Equal(t, http.StatusBadRequest, woBad.Code)
}

func TestClientKeyConcurrentDuplicatePostsYieldSingleRow(t *testing.T) {
	e := newFileEnv(t)
	pat := e.user(t, "conc_pat", models.RolePatient)
	par := e.user(t, "conc_par", models.RolePartner)
	require.NoError(t, e.db.Create(&models.PartnerAccess{
		PatientID: pat.ID, PartnerID: par.ID, CanWrite: true, CreatedAt: time.Now().UTC(),
	}).Error)
	patTok := e.login(t, pat, "")
	parTok := e.login(t, par, "")

	const workers = 12

	// 1. Concurrent patient POST /api/logs
	t.Run("patient_logs", func(t *testing.T) {
		key := "race-log-key-01"
		body := fmt.Sprintf(`{"pain_level":5,"short_notes":"concurrent","client_key":%q}`, key)
		start := make(chan struct{})
		type res struct {
			code int
			id   uint64
			raw  string
		}
		results := make([]res, workers)
		var wg sync.WaitGroup
		wg.Add(workers)
		for i := 0; i < workers; i++ {
			go func(idx int) {
				defer wg.Done()
				<-start
				req := httptest.NewRequest(http.MethodPost, "/api/logs", strings.NewReader(body))
				req.Header.Set("Content-Type", "application/json")
				req.AddCookie(&http.Cookie{Name: "l5s1_session", Value: patTok})
				w := httptest.NewRecorder()
				e.r.ServeHTTP(w, req)
				var l models.HealthLog
				_ = json.Unmarshal(w.Body.Bytes(), &l)
				results[idx] = res{code: w.Code, id: l.ID, raw: w.Body.String()}
			}(i)
		}
		close(start)
		wg.Wait()

		createdCount := 0
		okCount := 0
		var sharedID uint64
		for _, r := range results {
			switch r.code {
			case http.StatusCreated:
				createdCount++
			case http.StatusOK:
				okCount++
			default:
				t.Fatalf("unexpected status %d: %s", r.code, r.raw)
			}
			require.NotZero(t, r.id, "response must contain created id: %s", r.raw)
			if sharedID == 0 {
				sharedID = r.id
			}
			require.Equal(t, sharedID, r.id)
		}
		require.Equal(t, 1, createdCount, "exactly one request creates the row")
		require.Equal(t, workers-1, okCount, "all other concurrent duplicates return 200")

		var rowCount int64
		require.NoError(t, e.db.Model(&models.HealthLog{}).Where("user_id = ? AND client_key = ?", pat.ID, key).Count(&rowCount).Error)
		require.Equal(t, int64(1), rowCount)
	})

	// 2. Concurrent partner POST /api/partner/patients/:id/observations
	t.Run("partner_observations", func(t *testing.T) {
		key := "race-obs-key-01"
		body := fmt.Sprintf(`{"short_notes":"concurrent obs","pain_level":2,"client_key":%q}`, key)
		path := "/api/partner/patients/" + pat.ID + "/observations"
		start := make(chan struct{})
		type res struct {
			code int
			id   uint64
			raw  string
		}
		results := make([]res, workers)
		var wg sync.WaitGroup
		wg.Add(workers)
		for i := 0; i < workers; i++ {
			go func(idx int) {
				defer wg.Done()
				<-start
				req := httptest.NewRequest(http.MethodPost, path, strings.NewReader(body))
				req.Header.Set("Content-Type", "application/json")
				req.AddCookie(&http.Cookie{Name: "l5s1_session", Value: parTok})
				w := httptest.NewRecorder()
				e.r.ServeHTTP(w, req)
				var l models.HealthLog
				_ = json.Unmarshal(w.Body.Bytes(), &l)
				results[idx] = res{code: w.Code, id: l.ID, raw: w.Body.String()}
			}(i)
		}
		close(start)
		wg.Wait()

		createdCount := 0
		okCount := 0
		var sharedID uint64
		for _, r := range results {
			switch r.code {
			case http.StatusCreated:
				createdCount++
			case http.StatusOK:
				okCount++
			default:
				t.Fatalf("unexpected status %d: %s", r.code, r.raw)
			}
			require.NotZero(t, r.id)
			if sharedID == 0 {
				sharedID = r.id
			}
			require.Equal(t, sharedID, r.id)
		}
		require.Equal(t, 1, createdCount)
		require.Equal(t, workers-1, okCount)

		var rowCount int64
		require.NoError(t, e.db.Model(&models.HealthLog{}).Where("user_id = ? AND client_key = ?", pat.ID, key).Count(&rowCount).Error)
		require.Equal(t, int64(1), rowCount)
	})
}
