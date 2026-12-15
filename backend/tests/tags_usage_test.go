package tests

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/l5s1/health-registry/internal/handlers"
	"github.com/l5s1/health-registry/internal/models"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

func TestListTagsAdminSinglePassUsageCount(t *testing.T) {
	gin.SetMode(gin.TestMode)
	db := openTestDB(t)

	user := models.User{
		Username: "bulk", Email: "bulk@example.test", DisplayName: "Bulk",
		Role: models.RolePatient, IsActive: true,
	}
	require.NoError(t, db.Create(&user).Error)

	// Custom tag whose key has an existing tag as prefix ("foot" vs "foot-cramp")
	require.NoError(t, db.Create(&models.Tag{
		Key: "foot-cramp", Label: "Foot cramp", SortOrder: 950, IsActive: true, IsSystem: false,
	}).Error)

	now := time.Now().UTC()
	logs := make([]models.HealthLog, 0, 360)
	for i := 0; i < 360; i++ {
		var tags string
		switch {
		case i < 120:
			tags = "left,foot"
		case i < 200:
			// Duplicate token inside one log must count as 1 log usage
			tags = "foot-cramp, foot-cramp , burning"
		case i < 300:
			tags = "left,burning,bp-high"
		default:
			tags = "" // untagged
		}
		logs = append(logs, models.HealthLog{
			UserID: user.ID, AuthorID: user.ID, PainLevel: 3,
			Tags: tags, CreatedAt: now.Add(-time.Duration(i) * time.Minute),
		})
	}
	require.NoError(t, db.CreateInBatches(&logs, 100).Error)

	// Track queries executed during ListTagsAdmin to confirm no N+1 on health_logs.
	healthLogQueries := 0
	likeQueries := 0
	require.NoError(t, db.Callback().Query().After("gorm:query").Register("test:count_health_log_queries", func(tx *gorm.DB) {
		sqlStr := strings.ToLower(tx.Statement.SQL.String())
		if strings.Contains(sqlStr, "health_logs") {
			healthLogQueries++
			if strings.Contains(sqlStr, "like") {
				likeQueries++
			}
		}
	}))
	// Also count raw Rows() queries via gorm:row callback
	require.NoError(t, db.Callback().Row().After("gorm:row").Register("test:count_health_log_rows", func(tx *gorm.DB) {
		sqlStr := strings.ToLower(tx.Statement.SQL.String())
		if strings.Contains(sqlStr, "health_logs") {
			healthLogQueries++
			if strings.Contains(sqlStr, "like") {
				likeQueries++
			}
		}
	}))

	adminH := &handlers.AdminHandler{DB: db}
	r := gin.New()
	r.GET("/api/admin/tags", adminH.ListTagsAdmin)

	req := httptest.NewRequest(http.MethodGet, "/api/admin/tags", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	require.Equal(t, http.StatusOK, w.Code)

	var body struct {
		Tags []struct {
			Key        string `json:"key"`
			UsageCount int    `json:"usage_count"`
			CanDelete  bool   `json:"can_delete"`
			IsSystem   bool   `json:"is_system"`
		} `json:"tags"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &body))
	require.Greater(t, len(body.Tags), 40)

	byKey := map[string]int{}
	canDelete := map[string]bool{}
	for _, tg := range body.Tags {
		byKey[tg.Key] = tg.UsageCount
		canDelete[tg.Key] = tg.CanDelete
	}

	require.Equal(t, 220, byKey["left"])       // 120 + 100
	require.Equal(t, 120, byKey["foot"])       // exact token, not matched by foot-cramp
	require.Equal(t, 80, byKey["foot-cramp"])  // 80 rows (duplicate in row counted once)
	require.Equal(t, 180, byKey["burning"])    // 80 + 100
	require.Equal(t, 100, byKey["bp-high"])    // 100
	require.Equal(t, 0, byKey["glucose-high"]) // unused
	require.False(t, canDelete["left"])
	require.True(t, canDelete["foot-cramp"])

	require.Equal(t, 1, healthLogQueries, "expected exactly 1 query against health_logs")
	require.Equal(t, 0, likeQueries, "expected zero LIKE scans against health_logs")
}
