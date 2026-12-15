package tests

import (
	"bytes"
	"encoding/json"
	"log"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/l5s1/health-registry/internal/auth"
	"github.com/l5s1/health-registry/internal/handlers"
	"github.com/l5s1/health-registry/internal/middleware"
	"github.com/l5s1/health-registry/internal/models"
	"github.com/l5s1/health-registry/internal/services"
	"github.com/stretchr/testify/require"
)

func TestPushDeviceStatus(t *testing.T) {
	gin.SetMode(gin.TestMode)
	db := openTestDB(t)
	pushSvc := services.NewPush(db)
	require.True(t, pushSvc.Enabled)

	userA := models.User{Username: "pusha", Email: "pusha@example.test", DisplayName: "Push A", Role: models.RolePatient, IsActive: true}
	userB := models.User{Username: "pushb", Email: "pushb@example.test", DisplayName: "Push B", Role: models.RolePatient, IsActive: true}
	require.NoError(t, db.Create(&userA).Error)
	require.NoError(t, db.Create(&userB).Error)

	epA1 := "https://push.example.test/secret-token-alpha-1111"
	epA2 := "https://push.example.test/secret-token-beta-2222"
	epB1 := "https://push.example.test/secret-token-gamma-3333"
	require.NoError(t, pushSvc.UpsertSubscription(userA.ID, epA1, "p1", "a1", "UA1"))
	require.NoError(t, pushSvc.UpsertSubscription(userA.ID, epA2, "p2", "a2", "UA2"))
	require.NoError(t, pushSvc.UpsertSubscription(userB.ID, epB1, "p3", "a3", "UA3"))

	store := auth.NewStore()
	tokA, err := store.CreateAppSession(userA.ID, userA.Username, userA.Role, "")
	require.NoError(t, err)
	tokB, err := store.CreateAppSession(userB.ID, userB.Username, userB.Role, "")
	require.NoError(t, err)

	pushH := &handlers.PushHandler{Push: pushSvc}
	mw := &middleware.AuthDeps{Store: store, CookieName: "l5s1_session", DB: db}
	r := gin.New()
	g := r.Group("/api/push", mw.RequireAuth())
	g.GET("/status", pushH.Status)
	g.POST("/status", pushH.DeviceStatus)

	// Capture stdlib logs to ensure endpoint secret is never logged.
	var logBuf bytes.Buffer
	log.SetOutput(&logBuf)
	defer log.SetOutput(os.Stderr)

	postStatus := func(tok string, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "/api/push/status", bytes.NewBufferString(body))
		req.Header.Set("Content-Type", "application/json")
		if tok != "" {
			req.AddCookie(&http.Cookie{Name: "l5s1_session", Value: tok})
		}
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		return w
	}

	// Auth required
	unauthW := postStatus("", `{"endpoint":"`+epA1+`"}`)
	require.Equal(t, http.StatusUnauthorized, unauthW.Code)

	// Subscribed device for userA -> subscribed:true, total:2
	w1 := postStatus(tokA, `{"endpoint":"`+epA1+`"}`)
	require.Equal(t, http.StatusOK, w1.Code)
	var out1 struct {
		Enabled           bool  `json:"enabled"`
		Subscribed        bool  `json:"subscribed"`
		Total             int64 `json:"total"`
		SubscriptionCount int64 `json:"subscription_count"`
	}
	require.NoError(t, json.Unmarshal(w1.Body.Bytes(), &out1))
	require.True(t, out1.Enabled)
	require.True(t, out1.Subscribed)
	require.Equal(t, int64(2), out1.Total)
	require.Equal(t, int64(2), out1.SubscriptionCount)

	// Unsubscribed device for userA -> subscribed:false, total:2
	w2 := postStatus(tokA, `{"endpoint":"https://push.example.test/other-device"}`)
	require.Equal(t, http.StatusOK, w2.Code)
	var out2 struct {
		Subscribed bool  `json:"subscribed"`
		Total      int64 `json:"total"`
	}
	require.NoError(t, json.Unmarshal(w2.Body.Bytes(), &out2))
	require.False(t, out2.Subscribed)
	require.Equal(t, int64(2), out2.Total)

	// Prefix/substring of subscribed endpoint must NOT match (exact compare)
	wPrefix := postStatus(tokA, `{"endpoint":"https://push.example.test/secret-token-alpha"}`)
	require.Equal(t, http.StatusOK, wPrefix.Code)
	var outPrefix struct {
		Subscribed bool `json:"subscribed"`
	}
	require.NoError(t, json.Unmarshal(wPrefix.Body.Bytes(), &outPrefix))
	require.False(t, outPrefix.Subscribed)

	// Another user's endpoint returns subscribed:false and userB's own total:1
	wCross := postStatus(tokB, `{"endpoint":"`+epA1+`"}`)
	require.Equal(t, http.StatusOK, wCross.Code)
	var outCross struct {
		Subscribed bool  `json:"subscribed"`
		Total      int64 `json:"total"`
	}
	require.NoError(t, json.Unmarshal(wCross.Body.Bytes(), &outCross))
	require.False(t, outCross.Subscribed)
	require.Equal(t, int64(1), outCross.Total)

	// Empty endpoint returns subscribed:false, total:2
	wEmpty := postStatus(tokA, `{"endpoint":""}`)
	require.Equal(t, http.StatusOK, wEmpty.Code)
	var outEmpty struct {
		Subscribed bool  `json:"subscribed"`
		Total      int64 `json:"total"`
	}
	require.NoError(t, json.Unmarshal(wEmpty.Body.Bytes(), &outEmpty))
	require.False(t, outEmpty.Subscribed)
	require.Equal(t, int64(2), outEmpty.Total)

	// Existing GET /api/push/status remains unchanged
	getReq := httptest.NewRequest(http.MethodGet, "/api/push/status", nil)
	getReq.AddCookie(&http.Cookie{Name: "l5s1_session", Value: tokA})
	getW := httptest.NewRecorder()
	r.ServeHTTP(getW, getReq)
	require.Equal(t, http.StatusOK, getW.Code)
	var getOut struct {
		Enabled           bool  `json:"enabled"`
		Subscribed        bool  `json:"subscribed"`
		SubscriptionCount int64 `json:"subscription_count"`
	}
	require.NoError(t, json.Unmarshal(getW.Body.Bytes(), &getOut))
	require.True(t, getOut.Enabled)
	require.True(t, getOut.Subscribed)
	require.Equal(t, int64(2), getOut.SubscriptionCount)

	// Endpoint secret must never appear in logs
	require.NotContains(t, logBuf.String(), "secret-token-alpha")
	require.NotContains(t, logBuf.String(), "secret-token-gamma")
}
