package handlers

import (
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/l5s1/health-registry/internal/middleware"
)

type deviceStatusRequest struct {
	Endpoint string `json:"endpoint"`
}

// DeviceStatus POST /api/push/status
// Checks whether the caller has an active subscription for the given endpoint
// (exact match, scoped to the signed-in user; endpoint is treated as a secret
// and never logged). Existing GET /api/push/status remains unchanged.
func (h *PushHandler) DeviceStatus(c *gin.Context) {
	uid := c.GetString(middleware.ContextUserID)
	var req deviceStatusRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid request body"})
		return
	}
	enabled := h.Push != nil && h.Push.Enabled
	if !enabled {
		c.JSON(http.StatusOK, gin.H{
			"enabled":            false,
			"subscribed":         false,
			"total":              int64(0),
			"subscription_count": int64(0),
		})
		return
	}
	endpoint := strings.TrimSpace(req.Endpoint)
	total := h.Push.CountForUser(uid)
	subscribed := endpoint != "" && h.Push.HasSubscription(uid, endpoint)
	c.JSON(http.StatusOK, gin.H{
		"enabled":            true,
		"subscribed":         subscribed,
		"total":              total,
		"subscription_count": total,
	})
}
