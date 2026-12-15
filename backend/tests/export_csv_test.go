package tests

import (
	"encoding/csv"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/l5s1/health-registry/internal/auth"
	"github.com/l5s1/health-registry/internal/handlers"
	"github.com/l5s1/health-registry/internal/middleware"
	"github.com/l5s1/health-registry/internal/models"
	"github.com/stretchr/testify/require"
)

func TestExportCSVColumnsLabelsAndFormulaNeutralization(t *testing.T) {
	gin.SetMode(gin.TestMode)
	db := openTestDB(t)

	patient := models.User{
		Username: "csvpat", Email: "csvpat@example.test", DisplayName: "Tom",
		Role: models.RolePatient, IsActive: true,
	}
	// Malicious partner display name + dangerous-label custom tag
	partner := models.User{
		Username: "csvpar", Email: "csvpar@example.test", DisplayName: `=HYPERLINK("http://evil.test","Click")`,
		Role: models.RolePartner, IsActive: true,
	}
	require.NoError(t, db.Create(&patient).Error)
	require.NoError(t, db.Create(&partner).Error)

	require.NoError(t, db.Create(&models.Tag{
		Key: "alert-tag", Label: "@Alert+1", SortOrder: 900, IsActive: true, IsSystem: false,
	}).Error)

	baseTime := time.Date(2026, 12, 15, 10, 0, 0, 0, time.UTC)
	entries := []models.HealthLog{
		{
			// Plain normal entry + plain numbers/dates
			UserID: patient.ID, AuthorID: patient.ID, PainLevel: 4,
			Tags: "left,foot,uc-flare", ShortNotes: "Mild ache after walk 42", IsObservation: false,
			CreatedAt: baseTime,
		},
		{
			// Partner observation with malicious author_name and custom dangerous tag label
			UserID: patient.ID, AuthorID: partner.ID, PainLevel: 2,
			Tags: "alert-tag,observation", ShortNotes: "=1+1", IsObservation: true,
			CreatedAt: baseTime.Add(1 * time.Minute),
		},
		{
			UserID: patient.ID, AuthorID: patient.ID, PainLevel: 5,
			Tags: "", ShortNotes: "+cmd|' /C calc'!A0", IsObservation: false,
			CreatedAt: baseTime.Add(2 * time.Minute),
		},
		{
			UserID: patient.ID, AuthorID: patient.ID, PainLevel: 6,
			Tags: "", ShortNotes: "-2+3+cmd|' /C calc'!A0", IsObservation: false,
			CreatedAt: baseTime.Add(3 * time.Minute),
		},
		{
			UserID: patient.ID, AuthorID: patient.ID, PainLevel: 7,
			Tags: "", ShortNotes: "@SUM(1+1)*cmd|' /C calc'!A0", IsObservation: false,
			CreatedAt: baseTime.Add(4 * time.Minute),
		},
		{
			UserID: patient.ID, AuthorID: patient.ID, PainLevel: 8,
			Tags: "=raw-evil-tag", ShortNotes: "\t=1+1", IsObservation: false,
			CreatedAt: baseTime.Add(5 * time.Minute),
		},
		{
			UserID: patient.ID, AuthorID: patient.ID, PainLevel: 9,
			Tags: "", ShortNotes: "\r=1+1", IsObservation: false,
			CreatedAt: baseTime.Add(6 * time.Minute),
		},
	}
	for i := range entries {
		require.NoError(t, db.Create(&entries[i]).Error)
	}

	store := auth.NewStore()
	tok, err := store.CreateAppSession(patient.ID, patient.Username, patient.Role, "")
	require.NoError(t, err)

	h := &handlers.HealthHandler{DB: db}
	mw := &middleware.AuthDeps{Store: store, CookieName: "l5s1_session", DB: db}
	r := gin.New()
	r.GET("/api/logs/export", mw.RequireAuth(), h.ExportLogs)

	req := httptest.NewRequest(http.MethodGet, "/api/logs/export?format=csv", nil)
	req.AddCookie(&http.Cookie{Name: "l5s1_session", Value: tok})
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	require.Equal(t, http.StatusOK, w.Code)

	records, err := csv.NewReader(strings.NewReader(w.Body.String())).ReadAll()
	require.NoError(t, err)
	require.Len(t, records, 1+len(entries))

	// Existing 7 columns preserved in exact order, 2 new columns appended
	require.Equal(t,
		[]string{"id", "created_at", "pain_level", "short_notes", "tags", "is_observation", "author_id", "author_name", "tag_labels"},
		records[0],
	)

	// Row 1: plain text, numbers, ISO dates untouched; readable labels + author_name populated
	row1 := records[1]
	require.Equal(t, "2026-12-15T10:00:00Z", row1[1])
	require.Equal(t, "4", row1[2])
	require.Equal(t, "Mild ache after walk 42", row1[3])
	require.Equal(t, "left,foot,uc-flare", row1[4])
	require.Equal(t, "false", row1[5])
	require.Equal(t, patient.ID, row1[6])
	require.Equal(t, "Tom", row1[7])
	require.Equal(t, "Left, Foot, UC flare", row1[8])

	// Row 2: '=' in short_notes, '=' in author_name, '@' in tag_labels all neutralized
	row2 := records[2]
	require.Equal(t, "'=1+1", row2[3])
	require.Equal(t, "true", row2[5])
	require.Equal(t, `'`+`=HYPERLINK("http://evil.test","Click")`, row2[7])
	require.Equal(t, "'@Alert+1, Observation", row2[8])

	// Row 3: '+' neutralized
	require.Equal(t, "'+cmd|' /C calc'!A0", records[3][3])
	// Row 4: '-' neutralized
	require.Equal(t, "'-2+3+cmd|' /C calc'!A0", records[4][3])
	// Row 5: '@' neutralized
	require.Equal(t, "'@SUM(1+1)*cmd|' /C calc'!A0", records[5][3])
	// Row 6: tab in short_notes and '=' in tags + tag_labels fallback neutralized
	require.Equal(t, "'\t=1+1", records[6][3])
	require.Equal(t, "'=raw-evil-tag", records[6][4])
	require.Equal(t, "'=raw-evil-tag", records[6][8])
	// Row 7: CR in short_notes neutralized (encoding/csv preserves \r inside quoted fields)
	require.Equal(t, "'\r=1+1", records[7][3])
}
