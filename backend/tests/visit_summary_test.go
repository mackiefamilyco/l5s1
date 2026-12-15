package tests

import (
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/l5s1/health-registry/internal/handlers"
	"github.com/l5s1/health-registry/internal/models"
	"github.com/stretchr/testify/require"
)

func TestPartnerCanFetchPatientSummaryWithReadAccess(t *testing.T) {
	e := newEnv(t, nil)
	pat := e.user(t, "vs_pat", models.RolePatient)
	roPartner := e.user(t, "vs_ro", models.RolePatient) // role-agnostic mutual sharing
	rwPartner := e.user(t, "vs_rw", models.RolePartner)
	stranger := e.user(t, "vs_stranger", models.RolePartner)
	adm := e.user(t, "vs_adm", models.RoleAdmin)

	now := time.Now().UTC()
	require.NoError(t, e.db.Create(&models.PartnerAccess{
		PatientID: pat.ID, PartnerID: roPartner.ID, CanWrite: false, CreatedAt: now,
	}).Error)
	require.NoError(t, e.db.Create(&models.PartnerAccess{
		PatientID: pat.ID, PartnerID: rwPartner.ID, CanWrite: true, CreatedAt: now,
	}).Error)
	require.NoError(t, e.db.Create(&models.HealthLog{
		UserID: pat.ID, AuthorID: pat.ID, PainLevel: 6, Tags: "bp-high", ShortNotes: "high bp", CreatedAt: now.Add(-2 * time.Hour),
	}).Error)

	patTok := e.login(t, pat, "")
	roTok := e.login(t, roPartner, "")
	rwTok := e.login(t, rwPartner, "")
	strangerTok := e.login(t, stranger, "")
	admTok := e.login(t, adm, "")

	url := "/api/logs/summary?patient_id=" + pat.ID + "&pack=heart"

	// Read-only partner allowed
	w := e.do(http.MethodGet, url, roTok, "", nil)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	var body struct {
		PatientID string `json:"patient_id"`
		Count     int    `json:"count"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &body))
	require.Equal(t, pat.ID, body.PatientID)
	require.Equal(t, 1, body.Count)

	// Read-write partner allowed
	w = e.do(http.MethodGet, url, rwTok, "", nil)
	require.Equal(t, http.StatusOK, w.Code)

	// Self with explicit patient_id allowed
	w = e.do(http.MethodGet, url, patTok, "", nil)
	require.Equal(t, http.StatusOK, w.Code)

	// Admin without partner_access still allowed
	w = e.do(http.MethodGet, url, admTok, "", nil)
	require.Equal(t, http.StatusOK, w.Code)

	// Stranger without partner_access denied (403)
	w = e.do(http.MethodGet, url, strangerTok, "", nil)
	require.Equal(t, http.StatusForbidden, w.Code)

	// After revoking roPartner, access is denied (403)
	require.NoError(t, e.db.Where("patient_id = ? AND partner_id = ?", pat.ID, roPartner.ID).Delete(&models.PartnerAccess{}).Error)
	w = e.do(http.MethodGet, url, roTok, "", nil)
	require.Equal(t, http.StatusForbidden, w.Code)
}

func TestSummaryDailyAggregatesAndWorstDayExcludePainZero(t *testing.T) {
	e := newEnv(t, nil)
	pat := e.user(t, "daily_pat", models.RolePatient)
	tok := e.login(t, pat, "")

	day1 := time.Now().UTC().AddDate(0, 0, -5).Truncate(24 * time.Hour)
	day2 := day1.AddDate(0, 0, 1)
	day3 := day1.AddDate(0, 0, 2)

	// Day 1: non-pain check-ins only (pain_level=0)
	// Day 2: one non-pain (0) + two pain entries (4, 6) -> avg 5, min 4, max 6, count 3, pain_count 2
	// Day 3: two pain entries (2, 8) -> avg 5, min 2, max 8, count 2, pain_count 2 (worst day!)
	logs := []models.HealthLog{
		{UserID: pat.ID, AuthorID: pat.ID, PainLevel: 0, ShortNotes: "BP", Tags: "bp-ok", CreatedAt: day1.Add(9 * time.Hour)},
		{UserID: pat.ID, AuthorID: pat.ID, PainLevel: 0, ShortNotes: "glucose", Tags: "glucose-high", CreatedAt: day2.Add(8 * time.Hour)},
		{UserID: pat.ID, AuthorID: pat.ID, PainLevel: 4, ShortNotes: "mild", Tags: "lower-back", CreatedAt: day2.Add(12 * time.Hour)},
		{UserID: pat.ID, AuthorID: pat.ID, PainLevel: 6, ShortNotes: "worse", Tags: "lower-back", CreatedAt: day2.Add(18 * time.Hour)},
		{UserID: pat.ID, AuthorID: pat.ID, PainLevel: 8, ShortNotes: "peak", Tags: "burning", CreatedAt: day3.Add(10 * time.Hour)},
		{UserID: pat.ID, AuthorID: pat.ID, PainLevel: 2, ShortNotes: "calmer", Tags: "leg", CreatedAt: day3.Add(20 * time.Hour)},
	}
	for _, l := range logs {
		require.NoError(t, e.db.Create(&l).Error)
	}

	w := e.do(http.MethodGet, "/api/logs/summary", tok, "", nil)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())

	var body struct {
		Count     int                      `json:"count"`
		PainCount int                      `json:"pain_count"`
		AvgPain   float64                  `json:"avg_pain"`
		MinPain   int                      `json:"min_pain"`
		MaxPain   int                      `json:"max_pain"`
		Daily     []handlers.DailyPainStat `json:"daily"`
		WorstDay  *handlers.DailyPainStat  `json:"worst_day"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &body))
	require.Equal(t, 6, body.Count)
	require.Equal(t, 4, body.PainCount)
	require.InDelta(t, 5.0, body.AvgPain, 0.001)
	require.Equal(t, 2, body.MinPain)
	require.Equal(t, 8, body.MaxPain)

	require.Len(t, body.Daily, 3)

	// Day 1: count=1, pain_count=0, pain stats are nil
	require.Equal(t, day1.Format("2006-01-02"), body.Daily[0].Date)
	require.Equal(t, 1, body.Daily[0].Count)
	require.Equal(t, 0, body.Daily[0].PainCount)
	require.Nil(t, body.Daily[0].AvgPain)
	require.Nil(t, body.Daily[0].MinPain)
	require.Nil(t, body.Daily[0].MaxPain)

	// Day 2: count=3, pain_count=2, avg=5, min=4, max=6
	require.Equal(t, day2.Format("2006-01-02"), body.Daily[1].Date)
	require.Equal(t, 3, body.Daily[1].Count)
	require.Equal(t, 2, body.Daily[1].PainCount)
	require.NotNil(t, body.Daily[1].AvgPain)
	require.InDelta(t, 5.0, *body.Daily[1].AvgPain, 0.001)
	require.Equal(t, 4, *body.Daily[1].MinPain)
	require.Equal(t, 6, *body.Daily[1].MaxPain)

	// Day 3: count=2, pain_count=2, avg=5, min=2, max=8
	require.Equal(t, day3.Format("2006-01-02"), body.Daily[2].Date)
	require.Equal(t, 2, body.Daily[2].Count)
	require.Equal(t, 2, body.Daily[2].PainCount)
	require.InDelta(t, 5.0, *body.Daily[2].AvgPain, 0.001)
	require.Equal(t, 2, *body.Daily[2].MinPain)
	require.Equal(t, 8, *body.Daily[2].MaxPain)

	// Worst day is Day 3 (max_pain=8)
	require.NotNil(t, body.WorstDay)
	require.Equal(t, day3.Format("2006-01-02"), body.WorstDay.Date)
	require.Equal(t, 8, *body.WorstDay.MaxPain)

	// When filtered to pack=heart (only pain_level 0 entry), worst_day is nil
	w2 := e.do(http.MethodGet, "/api/logs/summary?pack=heart", tok, "", nil)
	require.Equal(t, http.StatusOK, w2.Code)
	var heart struct {
		Count    int                      `json:"count"`
		Daily    []handlers.DailyPainStat `json:"daily"`
		WorstDay *handlers.DailyPainStat  `json:"worst_day"`
	}
	require.NoError(t, json.Unmarshal(w2.Body.Bytes(), &heart))
	require.Equal(t, 1, heart.Count)
	require.Len(t, heart.Daily, 1)
	require.Equal(t, 0, heart.Daily[0].PainCount)
	require.Nil(t, heart.Daily[0].AvgPain)
	require.Nil(t, heart.WorstDay)
}

func TestPerPackLastVisitAPIAndSummaryFallback(t *testing.T) {
	e := newEnv(t, nil)
	globalVisit := time.Now().UTC().AddDate(0, 0, -20).Truncate(24 * time.Hour)
	heartVisit := time.Now().UTC().AddDate(0, 0, -5).Truncate(24 * time.Hour)

	pat := e.user(t, "packv_pat", models.RolePatient)
	pat.LastVisitAt = &globalVisit
	pat.EnabledPacks = "stenosis,heart,uc"
	require.NoError(t, e.db.Save(&pat).Error)
	tok := e.login(t, pat, "")

	// Logs across dates:
	// -10d: heart + uc (between globalVisit and heartVisit)
	// -2d:  heart + uc (after heartVisit)
	require.NoError(t, e.db.Create(&models.HealthLog{
		UserID: pat.ID, AuthorID: pat.ID, PainLevel: 4, Tags: "bp-high,uc-flare",
		CreatedAt: time.Now().UTC().AddDate(0, 0, -10),
	}).Error)
	require.NoError(t, e.db.Create(&models.HealthLog{
		UserID: pat.ID, AuthorID: pat.ID, PainLevel: 7, Tags: "bp-high,uc-flare",
		CreatedAt: time.Now().UTC().AddDate(0, 0, -2),
	}).Error)

	// Invalid pack keys rejected
	for _, badPack := range []string{"general", "unknown", "cardio"} {
		require.Equal(t, http.StatusBadRequest, e.do(http.MethodGet, "/api/auth/last-visits/"+badPack, tok, "", nil).Code)
		require.Equal(t, http.StatusBadRequest, e.do(http.MethodPut, "/api/auth/last-visits/"+badPack, tok, `{"date":"2026-12-01"}`, nil).Code)
		require.Equal(t, http.StatusBadRequest, e.do(http.MethodDelete, "/api/auth/last-visits/"+badPack, tok, "", nil).Code)
	}

	// Invalid date bodies rejected
	farFuture := time.Now().UTC().AddDate(0, 0, 10).Format("2006-01-02")
	for _, badBody := range []string{
		`{}`,
		`{"date":"12/01/2026"}`,
		`{"date":"not-a-date"}`,
		`{"date":"1899-12-31"}`,
		`{"date":"` + farFuture + `"}`,
	} {
		w := e.do(http.MethodPut, "/api/auth/last-visits/heart", tok, badBody, nil)
		require.Equal(t, http.StatusBadRequest, w.Code, "body=%s resp=%s", badBody, w.Body.String())
	}

	// Before setting heart date: GET /api/auth/last-visits/heart falls back to global last_visit_at
	w := e.do(http.MethodGet, "/api/auth/last-visits/heart", tok, "", nil)
	require.Equal(t, http.StatusOK, w.Code)
	var one struct {
		Pack          string  `json:"pack"`
		Date          *string `json:"date"`
		EffectiveDate *string `json:"effective_date"`
		Source        string  `json:"source"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &one))
	require.Equal(t, "heart", one.Pack)
	require.Nil(t, one.Date)
	require.NotNil(t, one.EffectiveDate)
	require.Equal(t, globalVisit.Format("2006-01-02"), *one.EffectiveDate)
	require.Equal(t, "default", one.Source)

	// Set heart last visit date (calendar YYYY-MM-DD, no TZ shift)
	heartDateStr := heartVisit.Format("2006-01-02")
	w = e.do(http.MethodPut, "/api/auth/last-visits/heart", tok, `{"date":"`+heartDateStr+`"}`, nil)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	var putResp struct {
		Pack            string            `json:"pack"`
		Date            *string           `json:"date"`
		LastVisitByPack map[string]string `json:"last_visit_by_pack"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &putResp))
	require.Equal(t, "heart", putResp.Pack)
	require.NotNil(t, putResp.Date)
	require.Equal(t, heartDateStr, *putResp.Date)
	require.Equal(t, map[string]string{"heart": heartDateStr}, putResp.LastVisitByPack)

	// GET /api/auth/me and GET /api/auth/last-visits reflect it
	w = e.do(http.MethodGet, "/api/auth/me", tok, "", nil)
	require.Equal(t, http.StatusOK, w.Code)
	var me struct {
		LastVisitByPack map[string]string `json:"last_visit_by_pack"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &me))
	require.Equal(t, heartDateStr, me.LastVisitByPack["heart"])

	w = e.do(http.MethodGet, "/api/auth/last-visits", tok, "", nil)
	require.Equal(t, http.StatusOK, w.Code)
	var all struct {
		LastVisitByPack map[string]string `json:"last_visit_by_pack"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &all))
	require.Equal(t, heartDateStr, all.LastVisitByPack["heart"])

	// Summary with pack=heart & since_last_visit=1 uses heartVisit (-5d) -> only 1 log (-2d)
	w = e.do(http.MethodGet, "/api/logs/summary?since_last_visit=1&pack=heart", tok, "", nil)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	var sumHeart struct {
		Count              int               `json:"count"`
		Since              time.Time         `json:"since"`
		SinceSource        string            `json:"since_source"`
		LastVisitSource    string            `json:"last_visit_source"`
		EffectiveLastVisit *time.Time        `json:"effective_last_visit_at"`
		LastVisitByPack    map[string]string `json:"last_visit_by_pack"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &sumHeart))
	require.Equal(t, 1, sumHeart.Count)
	require.Equal(t, "last_visit", sumHeart.SinceSource)
	require.Equal(t, "pack", sumHeart.LastVisitSource)
	require.Equal(t, heartDateStr+"T00:00:00Z", sumHeart.Since.UTC().Format(time.RFC3339))
	require.NotNil(t, sumHeart.EffectiveLastVisit)
	require.Equal(t, heartDateStr+"T00:00:00Z", sumHeart.EffectiveLastVisit.UTC().Format(time.RFC3339))
	require.Equal(t, heartDateStr, sumHeart.LastVisitByPack["heart"])

	// Summary with pack=uc & since_last_visit=1 falls back to global last_visit_at (-20d) -> 2 logs
	w = e.do(http.MethodGet, "/api/logs/summary?since_last_visit=1&pack=uc", tok, "", nil)
	require.Equal(t, http.StatusOK, w.Code)
	var sumUC struct {
		Count           int       `json:"count"`
		Since           time.Time `json:"since"`
		SinceSource     string    `json:"since_source"`
		LastVisitSource string    `json:"last_visit_source"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &sumUC))
	require.Equal(t, 2, sumUC.Count)
	require.Equal(t, "last_visit", sumUC.SinceSource)
	require.Equal(t, "default", sumUC.LastVisitSource)
	require.Equal(t, globalVisit.Format("2006-01-02")+"T00:00:00Z", sumUC.Since.UTC().Format(time.RFC3339))

	// Clear heart date via DELETE -> DB column returns to NULL and summary falls back to globalVisit
	w = e.do(http.MethodDelete, "/api/auth/last-visits/heart", tok, "", nil)
	require.Equal(t, http.StatusOK, w.Code)
	var reloaded models.User
	require.NoError(t, e.db.First(&reloaded, "id = ?", pat.ID).Error)
	require.Nil(t, reloaded.LastVisitByPack, "empty map stored as NULL")

	// Set and clear via PUT {"date":""}
	require.Equal(t, http.StatusOK, e.do(http.MethodPut, "/api/auth/last-visits/uc", tok, `{"date":"`+heartDateStr+`"}`, nil).Code)
	require.Equal(t, http.StatusOK, e.do(http.MethodPut, "/api/auth/last-visits/uc", tok, `{"date":""}`, nil).Code)
	require.NoError(t, e.db.First(&reloaded, "id = ?", pat.ID).Error)
	require.Nil(t, reloaded.LastVisitByPack)
}
