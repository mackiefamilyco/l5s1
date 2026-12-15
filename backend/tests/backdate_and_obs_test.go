package tests

import (
	"encoding/json"
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/l5s1/health-registry/internal/models"
	"github.com/stretchr/testify/require"
)

func TestBackdateCreateAndPatchLog(t *testing.T) {
	e := newEnv(t, nil)
	pat := e.user(t, "bd_pat", models.RolePatient)
	tok := e.login(t, pat, "")

	// Omitted created_at defaults to ~now UTC
	before := time.Now().UTC().Add(-2 * time.Second)
	w := e.do(http.MethodPost, "/api/logs", tok, `{"pain_level":5,"short_notes":"now"}`, nil)
	require.Equal(t, http.StatusCreated, w.Code, w.Body.String())
	var nowLog models.HealthLog
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &nowLog))
	require.True(t, nowLog.CreatedAt.After(before))
	require.Equal(t, time.UTC, nowLog.CreatedAt.Location())

	// Backdated with non-UTC offset is stored in UTC
	w = e.do(http.MethodPost, "/api/logs", tok, `{"pain_level":3,"short_notes":"yesterday","created_at":"2026-12-10T08:30:00-07:00"}`, nil)
	require.Equal(t, http.StatusCreated, w.Code, w.Body.String())
	var backdated models.HealthLog
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &backdated))
	require.Equal(t, "2026-12-10T15:30:00Z", backdated.CreatedAt.UTC().Format(time.RFC3339))

	// Exact lower bound 2000-01-01T00:00:00Z accepted
	w = e.do(http.MethodPost, "/api/logs", tok, `{"pain_level":2,"created_at":"2000-01-01T00:00:00Z"}`, nil)
	require.Equal(t, http.StatusCreated, w.Code, w.Body.String())

	// Within 2-minute future clock skew (+30s) accepted
	skewOK := time.Now().UTC().Add(30 * time.Second).Format(time.RFC3339)
	w = e.do(http.MethodPost, "/api/logs", tok, fmt.Sprintf(`{"pain_level":2,"created_at":%q}`, skewOK), nil)
	require.Equal(t, http.StatusCreated, w.Code, w.Body.String())

	// Rejected: beyond 2-minute future skew, before 2000-01-01, malformed
	tooFuture := time.Now().UTC().Add(3 * time.Minute).Format(time.RFC3339)
	for _, bad := range []string{tooFuture, "1999-12-31T23:59:59Z", "1970-01-01T00:00:00Z", "2026-12-10", "not-a-date"} {
		w = e.do(http.MethodPost, "/api/logs", tok, fmt.Sprintf(`{"pain_level":4,"created_at":%q}`, bad), nil)
		require.Equal(t, http.StatusBadRequest, w.Code, "created_at=%s body=%s", bad, w.Body.String())
	}

	// PATCH without created_at preserves original timestamp
	origTS := backdated.CreatedAt.UTC().Format(time.RFC3339)
	w = e.do(http.MethodPatch, fmt.Sprintf("/api/logs/%d", backdated.ID), tok, `{"short_notes":"edited note"}`, nil)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	var patched models.HealthLog
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &patched))
	require.Equal(t, origTS, patched.CreatedAt.UTC().Format(time.RFC3339))
	require.Equal(t, "edited note", patched.ShortNotes)

	// PATCH with valid created_at updates it in UTC
	w = e.do(http.MethodPatch, fmt.Sprintf("/api/logs/%d", backdated.ID), tok, `{"created_at":"2026-12-09T22:00:00-05:00"}`, nil)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &patched))
	require.Equal(t, "2026-12-10T03:00:00Z", patched.CreatedAt.UTC().Format(time.RFC3339))

	// PATCH rejects bad created_at (including empty string, future, pre-2000)
	for _, bad := range []string{"", tooFuture, "1999-12-31T23:59:59Z", "bad"} {
		w = e.do(http.MethodPatch, fmt.Sprintf("/api/logs/%d", backdated.ID), tok, fmt.Sprintf(`{"created_at":%q}`, bad), nil)
		require.Equal(t, http.StatusBadRequest, w.Code, "patch created_at=%q", bad)
	}
}

func TestPartnerObservationEditDeleteAndAllDenyPaths(t *testing.T) {
	e := newEnv(t, nil)
	pat := e.user(t, "obs_pat", models.RolePatient)
	otherPat := e.user(t, "obs_pat2", models.RolePatient)
	author := e.user(t, "obs_author", models.RolePartner)
	otherPartner := e.user(t, "obs_other", models.RolePartner)
	admNoAccess := e.user(t, "obs_adm1", models.RoleAdmin)
	admWithAccess := e.user(t, "obs_adm2", models.RoleAdmin)

	now := time.Now().UTC()
	for _, a := range []models.PartnerAccess{
		{PatientID: pat.ID, PartnerID: author.ID, CanWrite: true, CreatedAt: now},
		{PatientID: otherPat.ID, PartnerID: author.ID, CanWrite: true, CreatedAt: now},
		{PatientID: pat.ID, PartnerID: otherPartner.ID, CanWrite: true, CreatedAt: now},
		{PatientID: pat.ID, PartnerID: admWithAccess.ID, CanWrite: true, CreatedAt: now},
	} {
		require.NoError(t, e.db.Create(&a).Error)
	}

	patTok := e.login(t, pat, "")
	authorTok := e.login(t, author, "")
	otherPartnerTok := e.login(t, otherPartner, "")
	admNoTok := e.login(t, admNoAccess, "")
	admWithTok := e.login(t, admWithAccess, "")

	// Patient creates a normal check-in (not an observation)
	w := e.do(http.MethodPost, "/api/logs", patTok, `{"pain_level":5,"short_notes":"patient own log"}`, nil)
	require.Equal(t, http.StatusCreated, w.Code)
	var patLog models.HealthLog
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &patLog))

	// Author creates a backdated observation on pat
	w = e.do(http.MethodPost, "/api/partner/patients/"+pat.ID+"/observations", authorTok,
		`{"short_notes":"limping on stairs","pain_level":4,"tags":"leg,limping","created_at":"2026-12-11T10:00:00-07:00"}`, nil)
	require.Equal(t, http.StatusCreated, w.Code, w.Body.String())
	var obs models.HealthLog
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &obs))
	require.True(t, obs.IsObservation)
	require.Equal(t, author.ID, obs.AuthorID)
	require.Equal(t, pat.ID, obs.UserID)
	require.Equal(t, "2026-12-11T17:00:00Z", obs.CreatedAt.UTC().Format(time.RFC3339))

	obsPath := fmt.Sprintf("/api/partner/patients/%s/observations/%d", pat.ID, obs.ID)

	// Deny paths (for both PATCH and DELETE):
	denyCases := []struct {
		name   string
		path   string
		tok    string
		expect int
	}{
		{"unauthenticated", obsPath, "", http.StatusUnauthorized},
		{"patient_cannot_edit_or_delete_partner_obs", obsPath, patTok, http.StatusForbidden},
		{"other_partner_with_write_access", obsPath, otherPartnerTok, http.StatusForbidden},
		{"admin_without_access", obsPath, admNoTok, http.StatusForbidden},
		{"admin_with_write_access_still_denied", obsPath, admWithTok, http.StatusForbidden},
		{"patient_own_non_observation_log", fmt.Sprintf("/api/partner/patients/%s/observations/%d", pat.ID, patLog.ID), authorTok, http.StatusForbidden},
		{"wrong_patient_id_for_obs", fmt.Sprintf("/api/partner/patients/%s/observations/%d", otherPat.ID, obs.ID), authorTok, http.StatusNotFound},
		{"nonexistent_obs_id", fmt.Sprintf("/api/partner/patients/%s/observations/999999", pat.ID), authorTok, http.StatusNotFound},
		{"invalid_obs_id", fmt.Sprintf("/api/partner/patients/%s/observations/abc", pat.ID), authorTok, http.StatusBadRequest},
	}
	for _, tc := range denyCases {
		wp := e.do(http.MethodPatch, tc.path, tc.tok, `{"short_notes":"hacked"}`, nil)
		require.Equal(t, tc.expect, wp.Code, "PATCH %s: %s", tc.name, wp.Body.String())
		wd := e.do(http.MethodDelete, tc.path, tc.tok, "", nil)
		require.Equal(t, tc.expect, wd.Code, "DELETE %s: %s", tc.name, wd.Body.String())
	}

	// Author validation errors on PATCH
	for _, badBody := range []string{
		`{}`,
		`{"short_notes":"   "}`,
		`{"pain_level":11}`,
		`{"pain_level":-1}`,
		`{"created_at":"1999-01-01T00:00:00Z"}`,
	} {
		wp := e.do(http.MethodPatch, obsPath, authorTok, badBody, nil)
		require.Equal(t, http.StatusBadRequest, wp.Code, "body=%s resp=%s", badBody, wp.Body.String())
	}

	// Author edits own observation successfully (preserves "observation" meta tag)
	w = e.do(http.MethodPatch, obsPath, authorTok,
		`{"short_notes":"walking much better","pain_level":0,"tags":"lower-back","created_at":"2026-12-12T09:00:00Z"}`, nil)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	var edited models.HealthLog
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &edited))
	require.Equal(t, "walking much better", edited.ShortNotes)
	require.Equal(t, 0, edited.PainLevel)
	require.Equal(t, "observation,lower-back", edited.Tags)
	require.Equal(t, "2026-12-12T09:00:00Z", edited.CreatedAt.UTC().Format(time.RFC3339))

	// Downgrade author to read-only (can_write=false) -> PATCH and DELETE denied
	require.NoError(t, e.db.Model(&models.PartnerAccess{}).
		Where("patient_id = ? AND partner_id = ?", pat.ID, author.ID).
		Update("can_write", false).Error)
	w = e.do(http.MethodPatch, obsPath, authorTok, `{"short_notes":"should fail"}`, nil)
	require.Equal(t, http.StatusForbidden, w.Code)
	w = e.do(http.MethodDelete, obsPath, authorTok, "", nil)
	require.Equal(t, http.StatusForbidden, w.Code)

	// Revoke author's access completely -> PATCH and DELETE denied
	require.NoError(t, e.db.Where("patient_id = ? AND partner_id = ?", pat.ID, author.ID).
		Delete(&models.PartnerAccess{}).Error)
	w = e.do(http.MethodPatch, obsPath, authorTok, `{"short_notes":"should fail"}`, nil)
	require.Equal(t, http.StatusForbidden, w.Code)
	w = e.do(http.MethodDelete, obsPath, authorTok, "", nil)
	require.Equal(t, http.StatusForbidden, w.Code)

	// Re-grant write access -> author can now DELETE own observation
	require.NoError(t, e.db.Create(&models.PartnerAccess{
		PatientID: pat.ID, PartnerID: author.ID, CanWrite: true, CreatedAt: time.Now().UTC(),
	}).Error)
	w = e.do(http.MethodDelete, obsPath, authorTok, "", nil)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())

	// Confirm row is gone
	var count int64
	require.NoError(t, e.db.Model(&models.HealthLog{}).Where("id = ?", obs.ID).Count(&count).Error)
	require.Equal(t, int64(0), count)
}
