package tests

import (
	"encoding/csv"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/l5s1/health-registry/internal/models"
	"github.com/stretchr/testify/require"
)

func TestPainLevelZeroToTenCreateAndEdit(t *testing.T) {
	e := newEnv(t, nil)
	pat := e.user(t, "pz_pat", models.RolePatient)
	tok := e.login(t, pat, "")

	// Missing pain_level is rejected
	w := e.do(http.MethodPost, "/api/logs", tok, `{"short_notes":"BP 120/78","tags":"bp-ok"}`, nil)
	require.Equal(t, http.StatusBadRequest, w.Code, w.Body.String())

	// Out-of-range values rejected
	for _, bad := range []int{-1, -100, 11, 99} {
		w = e.do(http.MethodPost, "/api/logs", tok, fmt.Sprintf(`{"pain_level":%d,"short_notes":"x"}`, bad), nil)
		require.Equal(t, http.StatusBadRequest, w.Code, "pain=%d body=%s", bad, w.Body.String())
	}

	// pain_level 0 accepted (non-pain check-in)
	w = e.do(http.MethodPost, "/api/logs", tok, `{"pain_level":0,"short_notes":"BP 122/78","tags":"bp-ok"}`, nil)
	require.Equal(t, http.StatusCreated, w.Code, w.Body.String())
	var created models.HealthLog
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &created))
	require.Equal(t, 0, created.PainLevel)
	require.Equal(t, "BP 122/78", created.ShortNotes)
	require.Equal(t, "bp-ok", created.Tags)

	// pain_level 10 accepted
	w = e.do(http.MethodPost, "/api/logs", tok, `{"pain_level":10,"short_notes":"max"}`, nil)
	require.Equal(t, http.StatusCreated, w.Code, w.Body.String())
	var created10 models.HealthLog
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &created10))
	require.Equal(t, 10, created10.PainLevel)

	// PATCH to 0 and to 10 allowed; outside 0..10 rejected
	w = e.do(http.MethodPatch, fmt.Sprintf("/api/logs/%d", created10.ID), tok, `{"pain_level":0}`, nil)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	var patched models.HealthLog
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &patched))
	require.Equal(t, 0, patched.PainLevel)

	w = e.do(http.MethodPatch, fmt.Sprintf("/api/logs/%d", created10.ID), tok, `{"pain_level":10}`, nil)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())

	for _, bad := range []int{-1, 11} {
		w = e.do(http.MethodPatch, fmt.Sprintf("/api/logs/%d", created10.ID), tok, fmt.Sprintf(`{"pain_level":%d}`, bad), nil)
		require.Equal(t, http.StatusBadRequest, w.Code, "patch pain=%d", bad)
	}
}

func TestPartnerObservationAcceptsZeroAndRejectsOutOfRange(t *testing.T) {
	e := newEnv(t, nil)
	pat := e.user(t, "pzo_pat", models.RolePatient)
	par := e.user(t, "pzo_par", models.RolePartner)
	require.NoError(t, e.db.Create(&models.PartnerAccess{
		PatientID: pat.ID, PartnerID: par.ID, CanWrite: true, CreatedAt: time.Now().UTC(),
	}).Error)
	parTok := e.login(t, par, "")

	// Omitted pain_level stays 0 (no longer coerced to 1)
	w := e.do(http.MethodPost, "/api/partner/patients/"+pat.ID+"/observations", parTok, `{"short_notes":"slept well"}`, nil)
	require.Equal(t, http.StatusCreated, w.Code, w.Body.String())
	var obs models.HealthLog
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &obs))
	require.Equal(t, 0, obs.PainLevel)

	// Explicit 0 and 10 accepted
	w = e.do(http.MethodPost, "/api/partner/patients/"+pat.ID+"/observations", parTok, `{"short_notes":"bp ok","pain_level":0}`, nil)
	require.Equal(t, http.StatusCreated, w.Code, w.Body.String())
	w = e.do(http.MethodPost, "/api/partner/patients/"+pat.ID+"/observations", parTok, `{"short_notes":"rough","pain_level":10}`, nil)
	require.Equal(t, http.StatusCreated, w.Code, w.Body.String())

	// Out-of-range rejected
	for _, bad := range []int{-1, 11} {
		w = e.do(http.MethodPost, "/api/partner/patients/"+pat.ID+"/observations", parTok, fmt.Sprintf(`{"short_notes":"bad","pain_level":%d}`, bad), nil)
		require.Equal(t, http.StatusBadRequest, w.Code, "obs pain=%d", bad)
	}
}

func TestSummaryExcludesPainZeroFromPainStatsButKeepsEntries(t *testing.T) {
	e := newEnv(t, nil)
	pat := e.user(t, "pzs_pat", models.RolePatient)
	pat.EnabledPacks = "stenosis,heart"
	require.NoError(t, e.db.Save(&pat).Error)
	tok := e.login(t, pat, "")

	now := time.Now().UTC()
	entries := []models.HealthLog{
		{UserID: pat.ID, AuthorID: pat.ID, PainLevel: 0, ShortNotes: "BP 120/80", Tags: "bp-ok", CreatedAt: now.Add(-3 * time.Hour)},
		{UserID: pat.ID, AuthorID: pat.ID, PainLevel: 4, ShortNotes: "ache", Tags: "lower-back", CreatedAt: now.Add(-2 * time.Hour)},
		{UserID: pat.ID, AuthorID: pat.ID, PainLevel: 8, ShortNotes: "flare", Tags: "lower-back,burning", CreatedAt: now.Add(-1 * time.Hour)},
		{UserID: pat.ID, AuthorID: pat.ID, PainLevel: 0, ShortNotes: "glucose", Tags: "bp-high", CreatedAt: now.Add(-30 * time.Minute)},
	}
	for _, l := range entries {
		require.NoError(t, e.db.Create(&l).Error)
	}

	w := e.do(http.MethodGet, "/api/logs/summary", tok, "", nil)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	var body struct {
		Count         int              `json:"count"`
		PainCount     int              `json:"pain_count"`
		AvgPain       float64          `json:"avg_pain"`
		MinPain       int              `json:"min_pain"`
		MaxPain       int              `json:"max_pain"`
		PainHistogram []int            `json:"pain_histogram"`
		TagCounts     map[string]int   `json:"tag_counts"`
		Trend         []map[string]any `json:"trend"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &body))
	require.Equal(t, 4, body.Count, "count includes pain_level 0 entries")
	require.Equal(t, 2, body.PainCount, "pain_count excludes pain_level 0 entries")
	require.InDelta(t, 6.0, body.AvgPain, 0.001, "avg_pain excludes pain_level 0")
	require.Equal(t, 4, body.MinPain, "min_pain excludes pain_level 0")
	require.Equal(t, 8, body.MaxPain)
	require.Len(t, body.PainHistogram, 11)
	require.Equal(t, 0, body.PainHistogram[0], "histogram excludes 0")
	require.Equal(t, 1, body.PainHistogram[4])
	require.Equal(t, 1, body.PainHistogram[8])
	require.Equal(t, 1, body.TagCounts["bp-ok"], "tags from pain 0 entries are counted")
	require.Equal(t, 1, body.TagCounts["bp-high"])
	require.Len(t, body.Trend, 4, "timeline lists pain 0 entries too")

	// When filtered to pack=heart, ALL matching entries have pain_level 0
	w2 := e.do(http.MethodGet, "/api/logs/summary?pack=heart", tok, "", nil)
	require.Equal(t, http.StatusOK, w2.Code, w2.Body.String())
	var heartBody struct {
		Count         int              `json:"count"`
		PainCount     int              `json:"pain_count"`
		AvgPain       float64          `json:"avg_pain"`
		MinPain       int              `json:"min_pain"`
		MaxPain       int              `json:"max_pain"`
		PainHistogram []int            `json:"pain_histogram"`
		Trend         []map[string]any `json:"trend"`
	}
	require.NoError(t, json.Unmarshal(w2.Body.Bytes(), &heartBody))
	require.Equal(t, 2, heartBody.Count)
	require.Equal(t, 0, heartBody.PainCount)
	require.Equal(t, 0.0, heartBody.AvgPain)
	require.Equal(t, 0, heartBody.MinPain)
	require.Equal(t, 0, heartBody.MaxPain)
	for i, c := range heartBody.PainHistogram {
		require.Equal(t, 0, c, "histogram[%d] should be 0", i)
	}
	require.Len(t, heartBody.Trend, 2)
}

func TestExportIncludesPainLevelZero(t *testing.T) {
	e := newEnv(t, nil)
	pat := e.user(t, "pze_pat", models.RolePatient)
	tok := e.login(t, pat, "")
	require.NoError(t, e.db.Create(&models.HealthLog{
		UserID: pat.ID, AuthorID: pat.ID, PainLevel: 0,
		ShortNotes: "BP 118/76", Tags: "bp-ok", CreatedAt: time.Now().UTC(),
	}).Error)

	// JSON export preserves pain_level: 0
	w := e.do(http.MethodGet, "/api/logs/export?format=json", tok, "", nil)
	require.Equal(t, http.StatusOK, w.Code)
	var j struct {
		Count int `json:"count"`
		Logs  []struct {
			PainLevel  int    `json:"pain_level"`
			ShortNotes string `json:"short_notes"`
		} `json:"logs"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &j))
	require.Equal(t, 1, j.Count)
	require.Equal(t, 0, j.Logs[0].PainLevel)

	// CSV export writes "0" cleanly
	w2 := e.do(http.MethodGet, "/api/logs/export?format=csv", tok, "", nil)
	require.Equal(t, http.StatusOK, w2.Code)
	rows, err := csv.NewReader(strings.NewReader(w2.Body.String())).ReadAll()
	require.NoError(t, err)
	require.Len(t, rows, 2)
	require.Equal(t, "0", rows[1][2])
	require.Equal(t, "BP 118/76", rows[1][3])
}

func TestNotifyPainZeroUsesCheckInLabel(t *testing.T) {
	e := newEnv(t, nil)
	pat := e.user(t, "pzn_pat", models.RolePatient)
	par := e.user(t, "pzn_par", models.RolePartner)
	require.NoError(t, e.db.Create(&models.PartnerAccess{
		PatientID: pat.ID, PartnerID: par.ID, CanWrite: true, CreatedAt: time.Now().UTC(),
	}).Error)
	patTok := e.login(t, pat, "")

	w := e.do(http.MethodPost, "/api/logs", patTok, `{"pain_level":0,"short_notes":"BP 120/78"}`, nil)
	require.Equal(t, http.StatusCreated, w.Code, w.Body.String())

	var notes []models.Notification
	require.NoError(t, e.db.Where("user_id = ?", par.ID).Find(&notes).Error)
	require.Len(t, notes, 1)
	require.Equal(t, "Check-in · BP 120/78", notes[0].Body)
}
