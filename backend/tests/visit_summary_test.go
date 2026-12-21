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

func TestSummaryTagPainStatsDedupPainZeroAndPackFilter(t *testing.T) {
	e := newEnv(t, nil)
	pat := e.user(t, "tps_pat", models.RolePatient)
	pat.EnabledPacks = "stenosis,heart"
	require.NoError(t, e.db.Save(&pat).Error)
	tok := e.login(t, pat, "")

	now := time.Now().UTC()

	// Empty period returns [] (non-nil slice) for tag_pain_stats
	wEmpty := e.do(http.MethodGet, "/api/logs/summary", tok, "", nil)
	require.Equal(t, http.StatusOK, wEmpty.Code)
	var emptyBody struct {
		TagPainStats []handlers.TagPainStat `json:"tag_pain_stats"`
	}
	require.NoError(t, json.Unmarshal(wEmpty.Body.Bytes(), &emptyBody))
	require.NotNil(t, emptyBody.TagPainStats)
	require.Empty(t, emptyBody.TagPainStats)

	// Seed entries in the last 10 days:
	// 1. pain=8, tags="burning, burning, lower-back" (duplicate "burning" in one entry must dedup!)
	// 2. pain=7, tags="burning, lower-back"
	// 3. pain=9, tags="burning, lower-back"
	// 4. pain=3, tags="leg, lower-back"
	// 5. pain=4, tags="leg, lower-back"
	// 6. pain=2, tags="leg, bp-high, lower-back"
	// 7. pain=0, tags="burning, bp-ok" (non-pain check-in: counted in Count, excluded from pain stats)
	// 8. pain=6, tags="bp-high, lower-back"
	logs := []models.HealthLog{
		{UserID: pat.ID, AuthorID: pat.ID, PainLevel: 8, Tags: "burning, burning, lower-back", CreatedAt: now.AddDate(0, 0, -7)},
		{UserID: pat.ID, AuthorID: pat.ID, PainLevel: 7, Tags: "burning, lower-back", CreatedAt: now.AddDate(0, 0, -6)},
		{UserID: pat.ID, AuthorID: pat.ID, PainLevel: 9, Tags: "burning, lower-back", CreatedAt: now.AddDate(0, 0, -5)},
		{UserID: pat.ID, AuthorID: pat.ID, PainLevel: 3, Tags: "leg, lower-back", CreatedAt: now.AddDate(0, 0, -4)},
		{UserID: pat.ID, AuthorID: pat.ID, PainLevel: 4, Tags: "leg, lower-back", CreatedAt: now.AddDate(0, 0, -3)},
		{UserID: pat.ID, AuthorID: pat.ID, PainLevel: 2, Tags: "leg, bp-high, lower-back", CreatedAt: now.AddDate(0, 0, -2)},
		{UserID: pat.ID, AuthorID: pat.ID, PainLevel: 0, Tags: "burning, bp-ok", CreatedAt: now.AddDate(0, 0, -2).Add(time.Hour)},
		{UserID: pat.ID, AuthorID: pat.ID, PainLevel: 6, Tags: "bp-high, lower-back", CreatedAt: now.AddDate(0, 0, -1)},
	}
	for _, l := range logs {
		require.NoError(t, e.db.Create(&l).Error)
	}

	w := e.do(http.MethodGet, "/api/logs/summary", tok, "", nil)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())

	var body struct {
		Count        int                    `json:"count"`
		PainCount    int                    `json:"pain_count"`
		TagPainStats []handlers.TagPainStat `json:"tag_pain_stats"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &body))
	require.Equal(t, 8, body.Count)
	require.Equal(t, 7, body.PainCount)

	byKey := map[string]handlers.TagPainStat{}
	for _, st := range body.TagPainStats {
		byKey[st.Key] = st
	}

	// burning: 4 distinct entries (3 pain: 8,7,9 -> avg 8.0; 1 pain=0); without: 4 pain entries (3,4,2,6 -> avg 3.75); delta=+4.25
	burning, ok := byKey["burning"]
	require.True(t, ok)
	require.Equal(t, 4, burning.Count)
	require.Equal(t, 3, burning.PainCount)
	require.NotNil(t, burning.AvgPain)
	require.InDelta(t, 8.0, *burning.AvgPain, 0.001)
	require.Equal(t, 4, burning.WithoutPainCount)
	require.NotNil(t, burning.AvgPainWithout)
	require.InDelta(t, 3.75, *burning.AvgPainWithout, 0.001)
	require.NotNil(t, burning.Delta)
	require.InDelta(t, 4.25, *burning.Delta, 0.001)

	// leg: 3 pain entries (3,4,2 -> avg 3.0); without: 4 pain entries (8,7,9,6 -> avg 7.5); delta=-4.5
	leg, ok := byKey["leg"]
	require.True(t, ok)
	require.Equal(t, 3, leg.Count)
	require.Equal(t, 3, leg.PainCount)
	require.InDelta(t, 3.0, *leg.AvgPain, 0.001)
	require.Equal(t, 4, leg.WithoutPainCount)
	require.InDelta(t, 7.5, *leg.AvgPainWithout, 0.001)
	require.InDelta(t, -4.5, *leg.Delta, 0.001)

	// lower-back: present on ALL 7 pain entries -> without_pain_count=0, avg_pain_without=nil, delta=nil
	lb, ok := byKey["lower-back"]
	require.True(t, ok)
	require.Equal(t, 7, lb.Count)
	require.Equal(t, 7, lb.PainCount)
	require.Equal(t, 0, lb.WithoutPainCount)
	require.Nil(t, lb.AvgPainWithout)
	require.Nil(t, lb.Delta)

	// bp-ok: only on pain=0 check-in -> count=1, pain_count=0, avg_pain=nil, delta=nil, without_pain_count=7
	bpOk, ok := byKey["bp-ok"]
	require.True(t, ok)
	require.Equal(t, 1, bpOk.Count)
	require.Equal(t, 0, bpOk.PainCount)
	require.Nil(t, bpOk.AvgPain)
	require.Equal(t, 7, bpOk.WithoutPainCount)
	require.NotNil(t, bpOk.AvgPainWithout)
	require.Nil(t, bpOk.Delta)

	// Pack filter (?pack=heart) restricts both logs and tag_pain_stats to heart tags only
	wHeart := e.do(http.MethodGet, "/api/logs/summary?pack=heart", tok, "", nil)
	require.Equal(t, http.StatusOK, wHeart.Code)
	var heartBody struct {
		Count        int                    `json:"count"`
		PainCount    int                    `json:"pain_count"`
		TagPainStats []handlers.TagPainStat `json:"tag_pain_stats"`
	}
	require.NoError(t, json.Unmarshal(wHeart.Body.Bytes(), &heartBody))
	require.Equal(t, 3, heartBody.Count)
	require.Equal(t, 2, heartBody.PainCount)
	heartKeys := map[string]handlers.TagPainStat{}
	for _, st := range heartBody.TagPainStats {
		heartKeys[st.Key] = st
	}
	require.Contains(t, heartKeys, "bp-high")
	require.Contains(t, heartKeys, "bp-ok")
	require.NotContains(t, heartKeys, "lower-back")
	require.NotContains(t, heartKeys, "burning")
	require.InDelta(t, 4.0, *heartKeys["bp-high"].AvgPain, 0.001)
}

func TestSummaryPreviousPeriodRangesPackAndBoundaries(t *testing.T) {
	e := newEnv(t, nil)
	pat := e.user(t, "prev_pat", models.RolePatient)
	partner := e.user(t, "prev_partner", models.RolePartner)
	lastVisit := time.Now().UTC().AddDate(0, 0, -10).Truncate(24 * time.Hour)
	pat.LastVisitAt = &lastVisit
	pat.EnabledPacks = "stenosis,heart"
	require.NoError(t, e.db.Save(&pat).Error)
	tok := e.login(t, pat, "")

	now := time.Now().UTC()
	since30 := now.AddDate(0, 0, -30)

	// Entries in current 30d window [-30d, now]: 2 stenosis pain (4, 6), 1 heart pain (5)
	// Entries in prior 30d window [-60d, -30d):
	//   - 3 stenosis pain (7, 8, 3) -> severe_count=2, avg=6.0
	//   - 1 pain=0 check-in (stenosis) -> included in count, excluded from pain_count
	//   - 1 heart pain (9) -> severe_count=1 in heart filter
	//   - 1 partner observation (pain=10) -> must be EXCLUDED from previous_period
	// Entries before prior window (<-60d): pain=10 -> must be EXCLUDED
	logs := []models.HealthLog{
		{UserID: pat.ID, AuthorID: pat.ID, PainLevel: 4, Tags: "lower-back", CreatedAt: now.AddDate(0, 0, -5)},
		{UserID: pat.ID, AuthorID: pat.ID, PainLevel: 6, Tags: "lower-back", CreatedAt: now.AddDate(0, 0, -12)},
		{UserID: pat.ID, AuthorID: pat.ID, PainLevel: 5, Tags: "bp-high", CreatedAt: now.AddDate(0, 0, -8)},

		// Prior 30d window
		{UserID: pat.ID, AuthorID: pat.ID, PainLevel: 7, Tags: "lower-back", CreatedAt: now.AddDate(0, 0, -35)},
		{UserID: pat.ID, AuthorID: pat.ID, PainLevel: 8, Tags: "lower-back", CreatedAt: now.AddDate(0, 0, -40)},
		{UserID: pat.ID, AuthorID: pat.ID, PainLevel: 3, Tags: "lower-back", CreatedAt: now.AddDate(0, 0, -45)},
		{UserID: pat.ID, AuthorID: pat.ID, PainLevel: 0, Tags: "lower-back", CreatedAt: now.AddDate(0, 0, -46)},
		{UserID: pat.ID, AuthorID: pat.ID, PainLevel: 9, Tags: "bp-high", CreatedAt: now.AddDate(0, 0, -50)},
		{UserID: pat.ID, AuthorID: partner.ID, PainLevel: 10, Tags: "lower-back", IsObservation: true, CreatedAt: now.AddDate(0, 0, -38)},

		// Too old (< -60d)
		{UserID: pat.ID, AuthorID: pat.ID, PainLevel: 10, Tags: "lower-back", CreatedAt: now.AddDate(0, 0, -75)},
	}
	for _, l := range logs {
		require.NoError(t, e.db.Create(&l).Error)
	}

	// 1. Custom 30d window
	w := e.do(http.MethodGet, "/api/logs/summary?since="+since30.Format(time.RFC3339), tok, "", nil)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	var body struct {
		Count          int                          `json:"count"`
		PreviousPeriod *handlers.PreviousPeriodStat `json:"previous_period"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &body))
	require.Equal(t, 3, body.Count)
	require.NotNil(t, body.PreviousPeriod)
	// Prior window has 5 patient entries (7,8,3,0,9): pain_count=4, avg=(7+8+3+9)/4=6.75, min=3, max=9, severe=3
	require.Equal(t, 5, body.PreviousPeriod.Count)
	require.Equal(t, 4, body.PreviousPeriod.PainCount)
	require.InDelta(t, 6.75, body.PreviousPeriod.AvgPain, 0.001)
	require.Equal(t, 3, body.PreviousPeriod.MinPain)
	require.Equal(t, 9, body.PreviousPeriod.MaxPain)
	require.Equal(t, 3, body.PreviousPeriod.SevereCount)
	require.Greater(t, body.PreviousPeriod.EntriesPerWeek, 0.0)
	require.True(t, body.PreviousPeriod.Since.Before(body.PreviousPeriod.Until))

	// 2. Pack filter (?pack=heart) filters previous_period too
	wHeart := e.do(http.MethodGet, "/api/logs/summary?since="+since30.Format(time.RFC3339)+"&pack=heart", tok, "", nil)
	require.Equal(t, http.StatusOK, wHeart.Code)
	var heartBody struct {
		Count          int                          `json:"count"`
		PreviousPeriod *handlers.PreviousPeriodStat `json:"previous_period"`
	}
	require.NoError(t, json.Unmarshal(wHeart.Body.Bytes(), &heartBody))
	require.Equal(t, 1, heartBody.Count)
	require.NotNil(t, heartBody.PreviousPeriod)
	require.Equal(t, 1, heartBody.PreviousPeriod.Count)
	require.Equal(t, 1, heartBody.PreviousPeriod.PainCount)
	require.InDelta(t, 9.0, heartBody.PreviousPeriod.AvgPain, 0.001)
	require.Equal(t, 1, heartBody.PreviousPeriod.SevereCount)

	// 3. since_last_visit=1 uses equal-length prior window [lastVisit - span, lastVisit)
	// lastVisit is ~10d ago, so prior window is ~[-20d, -10d), which captures the -12d entry (pain=6)
	wLV := e.do(http.MethodGet, "/api/logs/summary?since_last_visit=1", tok, "", nil)
	require.Equal(t, http.StatusOK, wLV.Code)
	var lvBody struct {
		Count          int                          `json:"count"`
		PreviousPeriod *handlers.PreviousPeriodStat `json:"previous_period"`
	}
	require.NoError(t, json.Unmarshal(wLV.Body.Bytes(), &lvBody))
	require.Equal(t, 2, lvBody.Count) // -5d and -8d
	require.NotNil(t, lvBody.PreviousPeriod)
	require.Equal(t, 1, lvBody.PreviousPeriod.Count) // -12d
	require.Equal(t, 1, lvBody.PreviousPeriod.PainCount)
	require.InDelta(t, 6.0, lvBody.PreviousPeriod.AvgPain, 0.001)

	// 4. Empty current period (last 1 day) still returns previous_period stats
	w1d := e.do(http.MethodGet, "/api/logs/summary?since="+now.AddDate(0, 0, -4).Format(time.RFC3339), tok, "", nil)
	require.Equal(t, http.StatusOK, w1d.Code)
	var emptyCur struct {
		Count          int                          `json:"count"`
		PreviousPeriod *handlers.PreviousPeriodStat `json:"previous_period"`
	}
	require.NoError(t, json.Unmarshal(w1d.Body.Bytes(), &emptyCur))
	require.Equal(t, 0, emptyCur.Count)
	require.NotNil(t, emptyCur.PreviousPeriod)
	require.Equal(t, 2, emptyCur.PreviousPeriod.Count) // -5d and -8d fall in [-8d, -4d)

	// 5. Future since (undefined/non-positive span) -> previous_period is nil
	future := now.Add(2 * time.Hour).Format(time.RFC3339)
	wFut := e.do(http.MethodGet, "/api/logs/summary?since="+future, tok, "", nil)
	require.Equal(t, http.StatusOK, wFut.Code)
	var futBody struct {
		PreviousPeriod *handlers.PreviousPeriodStat `json:"previous_period"`
	}
	require.NoError(t, json.Unmarshal(wFut.Body.Bytes(), &futBody))
	require.Nil(t, futBody.PreviousPeriod)
}
