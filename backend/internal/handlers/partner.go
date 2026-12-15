package handlers

import (
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/l5s1/health-registry/internal/middleware"
	"github.com/l5s1/health-registry/internal/models"
	"github.com/l5s1/health-registry/internal/packs"
	"gorm.io/gorm"
)

// PartnerHandler serves partner observation dashboards.
type PartnerHandler struct {
	DB     *gorm.DB
	Notify interface {
		ObservationAdded(patientID, partnerID string, log models.HealthLog)
		PartnerGranted(patientID, partnerID string)
	}
}

type observationRequest struct {
	ShortNotes string  `json:"short_notes" binding:"required"`
	PainLevel  int     `json:"pain_level"` // optional observed pain proxy 0 = unset
	Tags       string  `json:"tags"`
	CreatedAt  *string `json:"created_at"`
	ClientKey  *string `json:"client_key"`
}

// ListPatients returns patients this partner may observe.
// GET /api/partner/patients
func (h *PartnerHandler) ListPatients(c *gin.Context) {
	partnerID := c.GetString(middleware.ContextUserID)
	var access []models.PartnerAccess
	if err := h.DB.Where("partner_id = ?", partnerID).Find(&access).Error; err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "query failed"})
		return
	}
	type row struct {
		models.PartnerAccess
		PatientEmail string `json:"patient_email"`
	}
	out := make([]row, 0, len(access))
	for _, a := range access {
		var u models.User
		label := ""
		if err := h.DB.Select("username", "email", "display_name").First(&u, "id = ?", a.PatientID).Error; err == nil {
			label = u.Display()
			if label == "" {
				label = u.Username
			}
		}
		out = append(out, row{PartnerAccess: a, PatientEmail: label})
	}
	c.JSON(http.StatusOK, gin.H{"patients": out})
}

// GrantAccess lets any signed-in user share their OWN logs with another
// account by username. The grantor is always the caller (never taken from the
// request), and neither account's role changes: two people can each grant the
// other and each be both patient and observer.
// POST /api/partner/grant
func (h *PartnerHandler) GrantAccess(c *gin.Context) {
	patientID := c.GetString(middleware.ContextUserID)
	var req struct {
		PartnerUsername string `json:"partner_username"`
		PartnerEmail    string `json:"partner_email"` // legacy alias
		CanWrite        bool   `json:"can_write"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "partner_username required"})
		return
	}
	login := strings.ToLower(strings.TrimSpace(req.PartnerUsername))
	if login == "" {
		login = strings.ToLower(strings.TrimSpace(req.PartnerEmail))
	}
	if login == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "partner_username required"})
		return
	}
	var partner models.User
	if err := h.DB.Where("username = ? OR email = ?", login, login).First(&partner).Error; err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "partner account not found; they must register first"})
		return
	}
	if partner.ID == patientID {
		c.JSON(http.StatusBadRequest, gin.H{"error": "you already have access to your own logs"})
		return
	}
	if !partner.IsActive {
		c.JSON(http.StatusNotFound, gin.H{"error": "partner account not found; they must register first"})
		return
	}

	var existing models.PartnerAccess
	err := h.DB.Where("patient_id = ? AND partner_id = ?", patientID, partner.ID).First(&existing).Error
	if err == nil {
		existing.CanWrite = req.CanWrite
		h.DB.Save(&existing)
		c.JSON(http.StatusOK, existing)
		return
	}
	access := models.PartnerAccess{
		PatientID: patientID,
		PartnerID: partner.ID,
		CanWrite:  req.CanWrite,
		CreatedAt: time.Now().UTC(),
	}
	if err := h.DB.Create(&access).Error; err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "grant failed"})
		return
	}
	if h.Notify != nil {
		h.Notify.PartnerGranted(patientID, partner.ID)
	}
	c.JSON(http.StatusCreated, access)
}

// ListGranted returns the people the caller has shared their own logs with.
// GET /api/partner/granted
func (h *PartnerHandler) ListGranted(c *gin.Context) {
	patientID := c.GetString(middleware.ContextUserID)
	var access []models.PartnerAccess
	if err := h.DB.Where("patient_id = ?", patientID).Order("created_at asc").Find(&access).Error; err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "query failed"})
		return
	}
	type row struct {
		PartnerID   string    `json:"partner_id"`
		Username    string    `json:"username"`
		DisplayName string    `json:"display_name"`
		CanWrite    bool      `json:"can_write"`
		CreatedAt   time.Time `json:"created_at"`
	}
	out := make([]row, 0, len(access))
	for _, a := range access {
		var u models.User
		_ = h.DB.Select("username", "display_name", "email").First(&u, "id = ?", a.PartnerID).Error
		out = append(out, row{PartnerID: a.PartnerID, Username: u.Username, DisplayName: u.Display(), CanWrite: a.CanWrite, CreatedAt: a.CreatedAt})
	}
	c.JSON(http.StatusOK, gin.H{"partners": out})
}

// RevokeGrant removes a partner's access to the caller's own logs.
// DELETE /api/partner/grant/:partnerId
func (h *PartnerHandler) RevokeGrant(c *gin.Context) {
	patientID := c.GetString(middleware.ContextUserID)
	res := h.DB.Where("patient_id = ? AND partner_id = ?", patientID, c.Param("partnerId")).Delete(&models.PartnerAccess{})
	if res.Error != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "revoke failed"})
		return
	}
	if res.RowsAffected == 0 {
		c.JSON(http.StatusNotFound, gin.H{"error": "no such grant"})
		return
	}
	c.JSON(http.StatusOK, gin.H{"status": "revoked"})
}

// PatientLogs returns timeline for an authorized patient.
// GET /api/partner/patients/:id/logs
func (h *PartnerHandler) PatientLogs(c *gin.Context) {
	partnerID := c.GetString(middleware.ContextUserID)
	patientID := c.Param("id")
	if !h.authorized(partnerID, patientID) {
		c.JSON(http.StatusForbidden, gin.H{"error": "no access to this patient"})
		return
	}
	var logs []models.HealthLog
	if err := h.DB.Where("user_id = ?", patientID).Order("created_at desc").Limit(200).Find(&logs).Error; err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "list failed"})
		return
	}
	c.JSON(http.StatusOK, gin.H{"logs": logs})
}

// PatientTags returns the patient's effective check-in tags (for partner observation chips).
// GET /api/partner/patients/:id/tags
func (h *PartnerHandler) PatientTags(c *gin.Context) {
	partnerID := c.GetString(middleware.ContextUserID)
	patientID := c.Param("id")
	if !h.authorized(partnerID, patientID) {
		c.JSON(http.StatusForbidden, gin.H{"error": "no access to this patient"})
		return
	}
	var patient models.User
	if err := h.DB.Select("id", "enabled_packs").First(&patient, "id = ?", patientID).Error; err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "patient not found"})
		return
	}
	enabled := packs.ResolveEnabled(patient.EnabledPacks)
	effective := packs.EffectiveKeys(enabled)
	assigned := packs.AssignedSystemKeys()

	var tags []models.Tag
	if err := h.DB.Where("is_active = ?", true).Order("sort_order asc, label asc").Find(&tags).Error; err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "list tags failed"})
		return
	}
	out := make([]models.Tag, 0, len(tags))
	byKey := map[string]models.Tag{}
	for _, t := range tags {
		if !t.IsSystem {
			out = append(out, t)
			byKey[t.Key] = t
			continue
		}
		if _, inPack := assigned[t.Key]; !inPack {
			out = append(out, t)
			byKey[t.Key] = t
			continue
		}
		if _, ok := effective[t.Key]; ok {
			out = append(out, t)
			byKey[t.Key] = t
		}
	}
	// Groups for UI (same shape as patient check-in)
	groups := buildTagGroups(enabled, byKey)
	c.JSON(http.StatusOK, gin.H{
		"tags":          out,
		"groups":        groups,
		"enabled_packs": enabled,
	})
}

// CreateObservation adds a partner "Observations for Doctor" note.
// POST /api/partner/patients/:id/observations
func (h *PartnerHandler) CreateObservation(c *gin.Context) {
	partnerID := c.GetString(middleware.ContextUserID)
	patientID := c.Param("id")
	access, ok := h.accessRow(partnerID, patientID)
	if !ok {
		c.JSON(http.StatusForbidden, gin.H{"error": "no access to this patient"})
		return
	}
	if !access.CanWrite {
		c.JSON(http.StatusForbidden, gin.H{"error": "write permission not granted"})
		return
	}
	var req observationRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "short_notes required"})
		return
	}
	if req.PainLevel < 0 || req.PainLevel > 10 {
		c.JSON(http.StatusBadRequest, gin.H{"error": "pain_level must be 0–10"})
		return
	}
	notes := strings.TrimSpace(req.ShortNotes)
	if notes == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "short_notes required"})
		return
	}
	clientKey, err := parseClientKey(req.ClientKey)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	now := time.Now().UTC()
	createdAt := now
	if req.CreatedAt != nil && strings.TrimSpace(*req.CreatedAt) != "" {
		parsed, err := parseLogCreatedAt(*req.CreatedAt, now)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}
		createdAt = parsed
	}
	if clientKey != nil {
		var existing models.HealthLog
		err := h.DB.Where("user_id = ? AND author_id = ? AND client_key = ? AND is_observation = ?", patientID, partnerID, *clientKey, true).First(&existing).Error
		if err == nil {
			c.JSON(http.StatusOK, existing)
			return
		}
		if !errors.Is(err, gorm.ErrRecordNotFound) {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "could not check idempotency key"})
			return
		}
	}
	pain := req.PainLevel
	// Always include meta "observation"; keep any condition tags the partner picked
	tags := normalizeObservationTags(req.Tags)
	log := models.HealthLog{
		UserID:        patientID,
		AuthorID:      partnerID,
		PainLevel:     pain,
		ShortNotes:    notes,
		Tags:          tags,
		IsObservation: true,
		ClientKey:     clientKey,
		CreatedAt:     createdAt,
	}
	if err := h.DB.Create(&log).Error; err != nil {
		if clientKey != nil && isUniqueConstraintErr(err) {
			var existing models.HealthLog
			if h.DB.Where("user_id = ? AND author_id = ? AND client_key = ? AND is_observation = ?", patientID, partnerID, *clientKey, true).First(&existing).Error == nil {
				c.JSON(http.StatusOK, existing)
				return
			}
			c.JSON(http.StatusConflict, gin.H{"error": "client_key already in use"})
			return
		}
		c.JSON(http.StatusInternalServerError, gin.H{"error": "save observation failed"})
		return
	}
	if h.Notify != nil {
		h.Notify.ObservationAdded(patientID, partnerID, log)
	}
	c.JSON(http.StatusCreated, log)
}

// UpdateObservation patches a partner's own observation while they still have
// write access to that patient. Strictly author-only (patient, other partners,
// and admins are denied).
// PATCH /api/partner/patients/:id/observations/:obsId
func (h *PartnerHandler) UpdateObservation(c *gin.Context) {
	callerID := c.GetString(middleware.ContextUserID)
	patientID := c.Param("id")
	obsID, err := strconv.ParseUint(c.Param("obsId"), 10, 64)
	if err != nil || obsID == 0 {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid observation id"})
		return
	}
	access, ok := h.accessRow(callerID, patientID)
	if !ok {
		c.JSON(http.StatusForbidden, gin.H{"error": "no access to this patient"})
		return
	}
	if !access.CanWrite {
		c.JSON(http.StatusForbidden, gin.H{"error": "write permission not granted"})
		return
	}
	var obs models.HealthLog
	if err := h.DB.First(&obs, "id = ?", obsID).Error; err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "observation not found"})
		return
	}
	if obs.UserID != patientID {
		c.JSON(http.StatusNotFound, gin.H{"error": "observation not found"})
		return
	}
	if !obs.IsObservation {
		c.JSON(http.StatusForbidden, gin.H{"error": "not an observation"})
		return
	}
	if obs.AuthorID != callerID {
		c.JSON(http.StatusForbidden, gin.H{"error": "only the author can edit this observation"})
		return
	}
	var req struct {
		ShortNotes *string `json:"short_notes"`
		PainLevel  *int    `json:"pain_level"`
		Tags       *string `json:"tags"`
		CreatedAt  *string `json:"created_at"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid body"})
		return
	}
	updates := map[string]interface{}{}
	if req.ShortNotes != nil {
		trimmed := strings.TrimSpace(*req.ShortNotes)
		if trimmed == "" {
			c.JSON(http.StatusBadRequest, gin.H{"error": "short_notes cannot be empty"})
			return
		}
		updates["short_notes"] = trimmed
	}
	if req.PainLevel != nil {
		if *req.PainLevel < 0 || *req.PainLevel > 10 {
			c.JSON(http.StatusBadRequest, gin.H{"error": "pain_level must be 0–10"})
			return
		}
		updates["pain_level"] = *req.PainLevel
	}
	if req.Tags != nil {
		updates["tags"] = normalizeObservationTags(*req.Tags)
	}
	if req.CreatedAt != nil {
		parsed, err := parseLogCreatedAt(*req.CreatedAt, time.Now().UTC())
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}
		updates["created_at"] = parsed
	}
	if len(updates) == 0 {
		c.JSON(http.StatusBadRequest, gin.H{"error": "no updates"})
		return
	}
	if err := h.DB.Model(&obs).Updates(updates).Error; err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "update observation failed"})
		return
	}
	h.DB.First(&obs, obsID)
	c.JSON(http.StatusOK, obs)
}

// DeleteObservation removes a partner's own observation while they still have
// write access to that patient. Strictly author-only.
// DELETE /api/partner/patients/:id/observations/:obsId
func (h *PartnerHandler) DeleteObservation(c *gin.Context) {
	callerID := c.GetString(middleware.ContextUserID)
	patientID := c.Param("id")
	obsID, err := strconv.ParseUint(c.Param("obsId"), 10, 64)
	if err != nil || obsID == 0 {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid observation id"})
		return
	}
	access, ok := h.accessRow(callerID, patientID)
	if !ok {
		c.JSON(http.StatusForbidden, gin.H{"error": "no access to this patient"})
		return
	}
	if !access.CanWrite {
		c.JSON(http.StatusForbidden, gin.H{"error": "write permission not granted"})
		return
	}
	var obs models.HealthLog
	if err := h.DB.First(&obs, "id = ?", obsID).Error; err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "observation not found"})
		return
	}
	if obs.UserID != patientID {
		c.JSON(http.StatusNotFound, gin.H{"error": "observation not found"})
		return
	}
	if !obs.IsObservation {
		c.JSON(http.StatusForbidden, gin.H{"error": "not an observation"})
		return
	}
	if obs.AuthorID != callerID {
		c.JSON(http.StatusForbidden, gin.H{"error": "only the author can delete this observation"})
		return
	}
	if err := h.DB.Delete(&obs).Error; err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "delete observation failed"})
		return
	}
	c.JSON(http.StatusOK, gin.H{"status": "deleted", "id": obsID})
}

func normalizeObservationTags(raw string) string {
	seen := map[string]struct{}{"observation": {}}
	parts := []string{"observation"}
	for _, t := range strings.Split(raw, ",") {
		t = strings.ToLower(strings.TrimSpace(t))
		if t == "" || t == "observation" {
			continue
		}
		if _, ok := seen[t]; ok {
			continue
		}
		seen[t] = struct{}{}
		parts = append(parts, t)
	}
	return strings.Join(parts, ",")
}

func (h *PartnerHandler) authorized(partnerID, patientID string) bool {
	_, ok := h.accessRow(partnerID, patientID)
	return ok
}

func (h *PartnerHandler) accessRow(partnerID, patientID string) (models.PartnerAccess, bool) {
	var a models.PartnerAccess
	err := h.DB.Where("partner_id = ? AND patient_id = ?", partnerID, patientID).First(&a).Error
	return a, err == nil
}
