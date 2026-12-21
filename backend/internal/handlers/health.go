package handlers

import (
	"encoding/csv"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/l5s1/health-registry/internal/middleware"
	"github.com/l5s1/health-registry/internal/models"
	"github.com/l5s1/health-registry/internal/packs"
	"gorm.io/gorm"
)

var (
	minLogCreatedAt  = time.Date(2000, 1, 1, 0, 0, 0, 0, time.UTC)
	maxLogFutureSkew = 2 * time.Minute
	clientKeyRe      = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)
)

// parseClientKey validates an optional client idempotency key.
// Nil or empty string resolves to nil (stored as SQL NULL).
func parseClientKey(raw *string) (*string, error) {
	if raw == nil || *raw == "" {
		return nil, nil
	}
	if !clientKeyRe.MatchString(*raw) {
		return nil, errors.New("client_key must be 1–64 chars: letters, numbers, _ or -")
	}
	v := *raw
	return &v, nil
}

func isUniqueConstraintErr(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, gorm.ErrDuplicatedKey) {
		return true
	}
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "unique constraint failed") || strings.Contains(msg, "constraint failed: unique")
}

// parseLogCreatedAt parses an RFC3339 timestamp for log/observation backdating,
// normalizes it to UTC, and rejects timestamps before 2000-01-01 or more than
// 2 minutes in the future.
func parseLogCreatedAt(raw string, now time.Time) (time.Time, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return time.Time{}, errors.New("invalid created_at (use RFC3339)")
	}
	t, err := time.Parse(time.RFC3339, s)
	if err != nil {
		return time.Time{}, errors.New("invalid created_at (use RFC3339)")
	}
	utc := t.UTC()
	if utc.Before(minLogCreatedAt) {
		return time.Time{}, errors.New("created_at must be on or after 2000-01-01")
	}
	if utc.After(now.UTC().Add(maxLogFutureSkew)) {
		return time.Time{}, errors.New("created_at cannot be in the future")
	}
	return utc, nil
}

// HealthHandler manages patient health logs and clinician summaries.
type HealthHandler struct {
	DB     *gorm.DB
	Notify interface {
		PatientLoggedIn(patientID string, log models.HealthLog)
	}
}

type createLogRequest struct {
	PainLevel  *int    `json:"pain_level"`
	ShortNotes string  `json:"short_notes"`
	Tags       string  `json:"tags"`
	CreatedAt  *string `json:"created_at"`
	ClientKey  *string `json:"client_key"`
}

// CreateLog records a patient self-entry.
// POST /api/logs
func (h *HealthHandler) CreateLog(c *gin.Context) {
	userID := c.GetString(middleware.ContextUserID)
	var req createLogRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid request body"})
		return
	}
	if req.PainLevel == nil || *req.PainLevel < 0 || *req.PainLevel > 10 {
		c.JSON(http.StatusBadRequest, gin.H{"error": "pain_level 0-10 required"})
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
		err := h.DB.Where("user_id = ? AND author_id = ? AND client_key = ?", userID, userID, *clientKey).First(&existing).Error
		if err == nil {
			c.JSON(http.StatusOK, existing)
			return
		}
		if !errors.Is(err, gorm.ErrRecordNotFound) {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "could not check idempotency key"})
			return
		}
	}
	log := models.HealthLog{
		UserID:        userID,
		AuthorID:      userID,
		PainLevel:     *req.PainLevel,
		ShortNotes:    strings.TrimSpace(req.ShortNotes),
		Tags:          strings.TrimSpace(req.Tags),
		IsObservation: false,
		ClientKey:     clientKey,
		CreatedAt:     createdAt,
	}
	if err := h.DB.Create(&log).Error; err != nil {
		if clientKey != nil && isUniqueConstraintErr(err) {
			var existing models.HealthLog
			if h.DB.Where("user_id = ? AND author_id = ? AND client_key = ?", userID, userID, *clientKey).First(&existing).Error == nil {
				c.JSON(http.StatusOK, existing)
				return
			}
			c.JSON(http.StatusConflict, gin.H{"error": "client_key already in use"})
			return
		}
		c.JSON(http.StatusInternalServerError, gin.H{"error": "could not save log"})
		return
	}
	// Notify care partners (soft — does not fail the save)
	if h.Notify != nil {
		h.Notify.PatientLoggedIn(userID, log)
	}
	c.JSON(http.StatusCreated, log)
}

// UpdateLog patches a patient's own check-in (not partner observations).
// PATCH /api/logs/:id
func (h *HealthHandler) UpdateLog(c *gin.Context) {
	userID := c.GetString(middleware.ContextUserID)
	id, err := strconv.ParseUint(c.Param("id"), 10, 64)
	if err != nil || id == 0 {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid log id"})
		return
	}
	var log models.HealthLog
	if err := h.DB.First(&log, "id = ?", id).Error; err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "log not found"})
		return
	}
	if log.UserID != userID {
		c.JSON(http.StatusForbidden, gin.H{"error": "not your log"})
		return
	}
	if log.IsObservation {
		c.JSON(http.StatusForbidden, gin.H{"error": "cannot edit partner observations"})
		return
	}
	var req struct {
		PainLevel  *int    `json:"pain_level"`
		ShortNotes *string `json:"short_notes"`
		Tags       *string `json:"tags"`
		CreatedAt  *string `json:"created_at"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid body"})
		return
	}
	updates := map[string]interface{}{}
	if req.PainLevel != nil {
		if *req.PainLevel < 0 || *req.PainLevel > 10 {
			c.JSON(http.StatusBadRequest, gin.H{"error": "pain_level must be 0–10"})
			return
		}
		updates["pain_level"] = *req.PainLevel
	}
	if req.ShortNotes != nil {
		updates["short_notes"] = strings.TrimSpace(*req.ShortNotes)
	}
	if req.Tags != nil {
		updates["tags"] = strings.TrimSpace(*req.Tags)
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
	if err := h.DB.Model(&log).Updates(updates).Error; err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "update failed"})
		return
	}
	h.DB.First(&log, id)
	c.JSON(http.StatusOK, log)
}

// DeleteLog removes a patient's own check-in (not partner observations).
// DELETE /api/logs/:id
func (h *HealthHandler) DeleteLog(c *gin.Context) {
	userID := c.GetString(middleware.ContextUserID)
	id, err := strconv.ParseUint(c.Param("id"), 10, 64)
	if err != nil || id == 0 {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid log id"})
		return
	}
	var log models.HealthLog
	if err := h.DB.First(&log, "id = ?", id).Error; err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "log not found"})
		return
	}
	if log.UserID != userID {
		c.JSON(http.StatusForbidden, gin.H{"error": "not your log"})
		return
	}
	if log.IsObservation {
		c.JSON(http.StatusForbidden, gin.H{"error": "cannot delete partner observations"})
		return
	}
	if err := h.DB.Delete(&log).Error; err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "delete failed"})
		return
	}
	c.JSON(http.StatusOK, gin.H{"status": "deleted", "id": id})
}

// ExportLogs downloads the caller's logs as JSON or CSV.
// GET /api/logs/export?format=json|csv
func (h *HealthHandler) ExportLogs(c *gin.Context) {
	userID := c.GetString(middleware.ContextUserID)
	format := strings.ToLower(strings.TrimSpace(c.DefaultQuery("format", "json")))
	if format != "json" && format != "csv" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "format must be json or csv"})
		return
	}

	var user models.User
	_ = h.DB.Select("id", "username", "display_name", "email").First(&user, "id = ?", userID)

	var logs []models.HealthLog
	if err := h.DB.Where("user_id = ?", userID).Order("created_at asc").Find(&logs).Error; err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "export failed"})
		return
	}

	authorNames := loadAuthorNames(h.DB, logs)
	tagLabelMap := loadTagLabelMap(h.DB)

	stamp := time.Now().UTC().Format("20060102")
	if format == "csv" {
		c.Header("Content-Type", "text/csv; charset=utf-8")
		c.Header("Content-Disposition", fmt.Sprintf(`attachment; filename="l5s1-logs-%s.csv"`, stamp))
		w := csv.NewWriter(c.Writer)
		_ = w.Write([]string{"id", "created_at", "pain_level", "short_notes", "tags", "is_observation", "author_id", "author_name", "tag_labels"})
		for _, l := range logs {
			_ = w.Write([]string{
				strconv.FormatUint(l.ID, 10),
				l.CreatedAt.UTC().Format(time.RFC3339),
				strconv.Itoa(l.PainLevel),
				neutralizeCSVCell(l.ShortNotes),
				neutralizeCSVCell(l.Tags),
				strconv.FormatBool(l.IsObservation),
				neutralizeCSVCell(l.AuthorID),
				neutralizeCSVCell(authorNames[l.AuthorID]),
				neutralizeCSVCell(formatTagLabels(l.Tags, tagLabelMap)),
			})
		}
		w.Flush()
		return
	}

	type row struct {
		ID            uint64    `json:"id"`
		CreatedAt     time.Time `json:"created_at"`
		PainLevel     int       `json:"pain_level"`
		ShortNotes    string    `json:"short_notes"`
		Tags          string    `json:"tags"`
		TagLabels     string    `json:"tag_labels,omitempty"`
		IsObservation bool      `json:"is_observation"`
		AuthorID      string    `json:"author_id,omitempty"`
		AuthorName    string    `json:"author_name,omitempty"`
	}
	out := make([]row, 0, len(logs))
	for _, l := range logs {
		out = append(out, row{
			ID: l.ID, CreatedAt: l.CreatedAt, PainLevel: l.PainLevel,
			ShortNotes: l.ShortNotes, Tags: l.Tags, TagLabels: formatTagLabels(l.Tags, tagLabelMap),
			IsObservation: l.IsObservation, AuthorID: l.AuthorID, AuthorName: authorNames[l.AuthorID],
		})
	}
	c.Header("Content-Disposition", fmt.Sprintf(`attachment; filename="l5s1-logs-%s.json"`, stamp))
	c.JSON(http.StatusOK, gin.H{
		"exported_at": time.Now().UTC(),
		"user": gin.H{
			"id": user.ID, "username": user.Username, "display_name": user.DisplayName, "email": user.Email,
		},
		"count": len(out),
		"logs":  out,
	})
}

// ListLogs returns the caller's own logs (patient view).
// GET /api/logs
func (h *HealthHandler) ListLogs(c *gin.Context) {
	userID := c.GetString(middleware.ContextUserID)
	limit := 100
	if v := c.Query("limit"); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n > 0 && n <= 500 {
			limit = n
		}
	}
	var logs []models.HealthLog
	q := h.DB.Where("user_id = ?", userID).Order("created_at desc").Limit(limit)
	if since := c.Query("since"); since != "" {
		if t, err := time.Parse(time.RFC3339, since); err == nil {
			q = q.Where("created_at >= ?", t)
		}
	}
	if err := q.Find(&logs).Error; err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "list failed"})
		return
	}
	c.JSON(http.StatusOK, gin.H{"logs": logs})
}

// DailyPainStat aggregates entries for one UTC calendar day (YYYY-MM-DD).
// AvgPain, MinPain, and MaxPain exclude pain_level 0 and are nil when PainCount == 0.
type DailyPainStat struct {
	Date      string   `json:"date"`
	Count     int      `json:"count"`
	PainCount int      `json:"pain_count"`
	AvgPain   *float64 `json:"avg_pain"`
	MinPain   *int     `json:"min_pain"`
	MaxPain   *int     `json:"max_pain"`
}

// TagPainStat summarizes pain on entries with vs. without a given tag.
// Entries with pain_level == 0 are included in Count but excluded from pain
// counts and averages; repeated tags within a single entry are deduplicated.
type TagPainStat struct {
	Key              string   `json:"key"`
	Count            int      `json:"count"`
	PainCount        int      `json:"pain_count"`
	AvgPain          *float64 `json:"avg_pain"`
	WithoutPainCount int      `json:"without_pain_count"`
	AvgPainWithout   *float64 `json:"avg_pain_without"`
	Delta            *float64 `json:"delta"`
}

// PreviousPeriodStat summarizes the immediately preceding equal-length window
// [since - span, since) under the same pack filter (patient entries only).
type PreviousPeriodStat struct {
	Since          time.Time `json:"since"`
	Until          time.Time `json:"until"`
	Count          int       `json:"count"`
	PainCount      int       `json:"pain_count"`
	AvgPain        float64   `json:"avg_pain"`
	MinPain        int       `json:"min_pain"`
	MaxPain        int       `json:"max_pain"`
	SevereCount    int       `json:"severe_count"`
	EntriesPerWeek float64   `json:"entries_per_week"`
}

// Summary computes clinician-style aggregates since a date (default 90d).
// GET /api/logs/summary?since=&since_last_visit=1&pack=&patient_id=
// pack= filters to entries that include any tag from that condition pack (e.g. heart).
// Partners with a partner_access row for patient_id may fetch that patient's summary.
func (h *HealthHandler) Summary(c *gin.Context) {
	userID := c.GetString(middleware.ContextUserID)
	subjectID := userID
	if pid := c.Query("patient_id"); pid != "" {
		subjectID = pid
		role := c.GetString(middleware.ContextRole)
		if subjectID != userID && role != models.RoleAdmin {
			var n int64
			if err := h.DB.Model(&models.PartnerAccess{}).
				Where("partner_id = ? AND patient_id = ?", userID, subjectID).
				Count(&n).Error; err != nil {
				c.JSON(http.StatusInternalServerError, gin.H{"error": "access check failed"})
				return
			}
			if n == 0 {
				c.JSON(http.StatusForbidden, gin.H{"error": "no access to this patient"})
				return
			}
		}
	}

	// Custom tags assigned to a condition pack via pack_key (include inactive
	// tags so historical entries remain searchable under their pack focus).
	customByPack := map[string][]string{}
	var packAssignedTags []models.Tag
	if err := h.DB.Select("key", "pack_key").Where("pack_key IS NOT NULL AND pack_key != ?", "").Find(&packAssignedTags).Error; err == nil {
		for _, t := range packAssignedTags {
			if t.PackKey != nil && *t.PackKey != "" {
				customByPack[*t.PackKey] = append(customByPack[*t.PackKey], t.Key)
			}
		}
	}

	// Specialty / pack filter (cardiologist → heart, etc.) — validated before
	// resolving since_last_visit so a pack-specific last-visit date can be used.
	packFilter := strings.ToLower(strings.TrimSpace(c.Query("pack")))
	if packFilter == "all" {
		packFilter = ""
	}
	var packKeys map[string]struct{}
	packFilterLabel := ""
	if packFilter != "" {
		p, ok := packs.ByKey(packFilter)
		if !ok || p.AlwaysOn {
			c.JSON(http.StatusBadRequest, gin.H{"error": "invalid pack filter"})
			return
		}
		// Allow filter even if pack not currently enabled (history may still have tags)
		packKeys = packs.TagKeysForPack(packFilter)
		for _, ck := range customByPack[packFilter] {
			packKeys[ck] = struct{}{}
		}
		packFilterLabel = p.Label
	}

	var subject models.User
	_ = h.DB.Select("id", "username", "display_name", "enabled_packs", "last_visit_at", "last_visit_by_pack", "doctor_questions").
		First(&subject, "id = ?", subjectID)

	lastVisitByPack := models.ParseLastVisitByPack(subject.LastVisitByPack)
	var effectiveLastVisit *time.Time
	lastVisitSource := "none"
	if packFilter != "" {
		if rawDate, ok := lastVisitByPack[packFilter]; ok && rawDate != "" {
			if t, err := parseLastVisit(rawDate); err == nil {
				utc := t.UTC()
				effectiveLastVisit = &utc
				lastVisitSource = "pack"
			}
		}
	}
	if effectiveLastVisit == nil && subject.LastVisitAt != nil {
		utc := subject.LastVisitAt.UTC()
		effectiveLastVisit = &utc
		lastVisitSource = "default"
	}

	since := time.Now().UTC().AddDate(0, 0, -90)
	sinceSource := "default_90d"
	if s := c.Query("since"); s != "" {
		if t, err := time.Parse(time.RFC3339, s); err == nil {
			since = t.UTC()
			sinceSource = "query"
		}
	} else if c.Query("since_last_visit") == "1" && effectiveLastVisit != nil {
		since = effectiveLastVisit.UTC()
		sinceSource = "last_visit"
	}

	until := time.Now().UTC()
	enabled := packs.ResolveEnabled(subject.EnabledPacks)

	// Summary focus chips: all condition packs (not only currently enabled),
	// so a visit can still filter to Heart/UC history even if that pack is off for check-in.
	filterOut := make([]gin.H, 0, len(packs.Catalog())+1)
	filterOut = append(filterOut, gin.H{"key": "all", "label": "All conditions"})
	for _, p := range packs.Catalog() {
		if p.AlwaysOn {
			continue
		}
		filterOut = append(filterOut, gin.H{"key": p.Key, "label": p.Label})
	}

	var logs []models.HealthLog
	if err := h.DB.Where("user_id = ? AND created_at >= ? AND is_observation = ?", subjectID, since, false).
		Order("created_at asc").Find(&logs).Error; err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "summary query failed"})
		return
	}
	if packKeys != nil {
		filtered := logs[:0]
		for _, l := range logs {
			if packs.LogHasAnyTag(l.Tags, packKeys) {
				filtered = append(filtered, l)
			}
		}
		logs = filtered
	}

	var observations []models.HealthLog
	_ = h.DB.Where("user_id = ? AND created_at >= ? AND is_observation = ?", subjectID, since, true).
		Order("created_at desc").Limit(80).Find(&observations)
	if packKeys != nil {
		filtered := observations[:0]
		for _, o := range observations {
			if packs.LogHasAnyTag(o.Tags, packKeys) {
				filtered = append(filtered, o)
			}
		}
		observations = filtered
	}

	authorIDs := map[string]struct{}{}
	for _, o := range observations {
		if o.AuthorID != "" {
			authorIDs[o.AuthorID] = struct{}{}
		}
	}
	authorNames := map[string]string{}
	if len(authorIDs) > 0 {
		ids := make([]string, 0, len(authorIDs))
		for id := range authorIDs {
			ids = append(ids, id)
		}
		var authors []models.User
		_ = h.DB.Select("id", "username", "display_name").Where("id IN ?", ids).Find(&authors)
		for _, a := range authors {
			authorNames[a.ID] = a.Display()
		}
	}

	obsOut := make([]gin.H, 0, len(observations))
	for _, o := range observations {
		obsOut = append(obsOut, gin.H{
			"id":          o.ID,
			"pain_level":  o.PainLevel,
			"created_at":  o.CreatedAt,
			"tags":        o.Tags,
			"short_notes": o.ShortNotes,
			"author_id":   o.AuthorID,
			"author_name": authorNames[o.AuthorID],
		})
	}

	emptyHist := make([]int, 11)
	// Tag groups: when filtering one pack, only show that pack's counts
	groupEnabled := enabled
	if packFilter != "" {
		groupEnabled = []string{packFilter}
	}

	previousPeriod := h.computePreviousPeriod(subjectID, since, until, packKeys)

	base := gin.H{
		"since":                   since,
		"until":                   until,
		"since_source":            sinceSource,
		"last_visit_at":           subject.LastVisitAt,
		"last_visit_by_pack":      lastVisitByPack,
		"effective_last_visit_at": effectiveLastVisit,
		"last_visit_source":       lastVisitSource,
		"patient_id":              subjectID,
		"patient_name":            subject.Display(),
		"pack_filter":             packFilter,
		"pack_filter_label":       packFilterLabel,
		"pack_filters":            filterOut,
		"enabled_packs":           enabled,
		"days_covered":            0,
		"entries_per_week":        0,
		"observations":            obsOut,
		"observation_count":       len(obsOut),
		"doctor_questions":        models.ParseDoctorQuestions(subject.DoctorQuestions),
		"previous_period":         previousPeriod,
	}

	if len(logs) == 0 {
		base["count"] = 0
		base["pain_count"] = 0
		base["avg_pain"] = 0
		base["min_pain"] = 0
		base["max_pain"] = 0
		base["tag_counts"] = map[string]int{}
		base["tag_groups"] = []gin.H{}
		base["tag_pain_stats"] = []TagPainStat{}
		base["pain_histogram"] = emptyHist
		base["trend"] = []gin.H{}
		base["daily"] = []DailyPainStat{}
		base["worst_day"] = nil
		spanDays := until.Sub(since).Hours() / 24
		if spanDays < 1 {
			spanDays = 1
		}
		base["days_covered"] = int(spanDays + 0.5)
		c.JSON(http.StatusOK, base)
		return
	}

	type dayBucket struct {
		date      string
		count     int
		painCount int
		painSum   int
		minPain   int
		maxPain   int
	}
	dayBuckets := map[string]*dayBucket{}
	var dayOrder []string

	type tagPainAcc struct {
		count     int
		painCount int
		painSum   int
	}
	tagAcc := map[string]*tagPainAcc{}

	painSum, painCount, minP, maxP := 0, 0, 0, 0
	tagCounts := map[string]int{}
	hist := make([]int, 11)
	trend := make([]gin.H, 0, len(logs))
	for _, l := range logs {
		dayKey := l.CreatedAt.UTC().Format("2006-01-02")
		b, exists := dayBuckets[dayKey]
		if !exists {
			b = &dayBucket{date: dayKey}
			dayBuckets[dayKey] = b
			dayOrder = append(dayOrder, dayKey)
		}
		b.count++
		hasPain := l.PainLevel >= 1 && l.PainLevel <= 10
		if hasPain {
			painSum += l.PainLevel
			if painCount == 0 || l.PainLevel < minP {
				minP = l.PainLevel
			}
			if painCount == 0 || l.PainLevel > maxP {
				maxP = l.PainLevel
			}
			painCount++
			hist[l.PainLevel]++

			b.painSum += l.PainLevel
			if b.painCount == 0 || l.PainLevel < b.minPain {
				b.minPain = l.PainLevel
			}
			if b.painCount == 0 || l.PainLevel > b.maxPain {
				b.maxPain = l.PainLevel
			}
			b.painCount++
		}
		seenInEntry := map[string]struct{}{}
		for _, t := range strings.Split(l.Tags, ",") {
			t = strings.TrimSpace(t)
			if t == "" {
				continue
			}
			// When pack-filtered, only count tags in that pack
			if packKeys != nil {
				if _, ok := packKeys[t]; !ok {
					continue
				}
			}
			tagCounts[t]++
			if _, dup := seenInEntry[t]; dup {
				continue
			}
			seenInEntry[t] = struct{}{}
			acc, ok := tagAcc[t]
			if !ok {
				acc = &tagPainAcc{}
				tagAcc[t] = acc
			}
			acc.count++
			if hasPain {
				acc.painCount++
				acc.painSum += l.PainLevel
			}
		}
		trend = append(trend, gin.H{
			"id":          l.ID,
			"pain_level":  l.PainLevel,
			"created_at":  l.CreatedAt,
			"tags":        l.Tags,
			"short_notes": l.ShortNotes,
		})
	}

	tagPainStats := make([]TagPainStat, 0, len(tagAcc))
	for k, acc := range tagAcc {
		withoutCount := painCount - acc.painCount
		withoutSum := painSum - acc.painSum
		st := TagPainStat{
			Key:              k,
			Count:            acc.count,
			PainCount:        acc.painCount,
			WithoutPainCount: withoutCount,
		}
		if acc.painCount > 0 {
			avg := float64(acc.painSum) / float64(acc.painCount)
			st.AvgPain = &avg
		}
		if withoutCount > 0 {
			avgW := float64(withoutSum) / float64(withoutCount)
			st.AvgPainWithout = &avgW
		}
		if st.AvgPain != nil && st.AvgPainWithout != nil {
			d := *st.AvgPain - *st.AvgPainWithout
			st.Delta = &d
		}
		tagPainStats = append(tagPainStats, st)
	}
	sort.Slice(tagPainStats, func(i, j int) bool {
		a, b := tagPainStats[i], tagPainStats[j]
		if (a.AvgPain != nil) != (b.AvgPain != nil) {
			return a.AvgPain != nil
		}
		if a.AvgPain != nil && b.AvgPain != nil && *a.AvgPain != *b.AvgPain {
			return *a.AvgPain > *b.AvgPain
		}
		if a.PainCount != b.PainCount {
			return a.PainCount > b.PainCount
		}
		if a.Count != b.Count {
			return a.Count > b.Count
		}
		return a.Key < b.Key
	})

	sort.Strings(dayOrder)
	daily := make([]DailyPainStat, 0, len(dayOrder))
	var worstDay *DailyPainStat
	for _, dk := range dayOrder {
		b := dayBuckets[dk]
		st := DailyPainStat{
			Date:      b.date,
			Count:     b.count,
			PainCount: b.painCount,
		}
		if b.painCount > 0 {
			avg := float64(b.painSum) / float64(b.painCount)
			mn := b.minPain
			mx := b.maxPain
			st.AvgPain = &avg
			st.MinPain = &mn
			st.MaxPain = &mx

			if worstDay == nil ||
				*st.MaxPain > *worstDay.MaxPain ||
				(*st.MaxPain == *worstDay.MaxPain && *st.AvgPain > *worstDay.AvgPain) ||
				(*st.MaxPain == *worstDay.MaxPain && *st.AvgPain == *worstDay.AvgPain && st.Date > worstDay.Date) {
				cp := st
				worstDay = &cp
			}
		}
		daily = append(daily, st)
	}

	spanDays := until.Sub(since).Hours() / 24
	if spanDays < 1 {
		spanDays = 1
	}
	perWeek := float64(len(logs)) / spanDays * 7
	avgPain := 0.0
	if painCount > 0 {
		avgPain = float64(painSum) / float64(painCount)
	}

	base["count"] = len(logs)
	base["pain_count"] = painCount
	base["avg_pain"] = avgPain
	base["min_pain"] = minP
	base["max_pain"] = maxP
	base["tag_counts"] = tagCounts
	base["tag_groups"] = groupTagCountsByPack(tagCounts, groupEnabled, customByPack)
	base["tag_pain_stats"] = tagPainStats
	base["pain_histogram"] = hist
	base["days_covered"] = int(spanDays + 0.5)
	base["entries_per_week"] = perWeek
	base["trend"] = trend
	base["daily"] = daily
	base["worst_day"] = worstDay
	c.JSON(http.StatusOK, base)
}

// computePreviousPeriod aggregates patient entries in the equal-length window
// immediately preceding [since, until): [since - span, since). Returns nil when
// no valid prior window is defined (e.g. span < 1s).
func (h *HealthHandler) computePreviousPeriod(subjectID string, since, until time.Time, packKeys map[string]struct{}) *PreviousPeriodStat {
	span := until.Sub(since)
	if span < time.Second {
		return nil
	}
	prevSince := since.Add(-span)

	var prevLogs []models.HealthLog
	if err := h.DB.Where("user_id = ? AND created_at >= ? AND created_at < ? AND is_observation = ?",
		subjectID, prevSince, since, false).
		Order("created_at asc").Find(&prevLogs).Error; err != nil {
		return nil
	}
	if packKeys != nil {
		filtered := prevLogs[:0]
		for _, l := range prevLogs {
			if packs.LogHasAnyTag(l.Tags, packKeys) {
				filtered = append(filtered, l)
			}
		}
		prevLogs = filtered
	}

	painSum, painCount, minP, maxP, severeCount := 0, 0, 0, 0, 0
	for _, l := range prevLogs {
		if l.PainLevel >= 1 && l.PainLevel <= 10 {
			painSum += l.PainLevel
			if painCount == 0 || l.PainLevel < minP {
				minP = l.PainLevel
			}
			if painCount == 0 || l.PainLevel > maxP {
				maxP = l.PainLevel
			}
			if l.PainLevel >= 7 {
				severeCount++
			}
			painCount++
		}
	}

	avgPain := 0.0
	if painCount > 0 {
		avgPain = float64(painSum) / float64(painCount)
	}
	spanDays := span.Hours() / 24
	if spanDays < 1 {
		spanDays = 1
	}
	perWeek := float64(len(prevLogs)) / spanDays * 7

	return &PreviousPeriodStat{
		Since:          prevSince,
		Until:          since,
		Count:          len(prevLogs),
		PainCount:      painCount,
		AvgPain:        avgPain,
		MinPain:        minP,
		MaxPain:        maxP,
		SevereCount:    severeCount,
		EntriesPerWeek: perWeek,
	}
}

// groupTagCountsByPack buckets frequency by enabled packs (including custom
// tags assigned via pack_key); leftovers → Other.
func groupTagCountsByPack(counts map[string]int, enabled []string, customByPack map[string][]string) []gin.H {
	if len(counts) == 0 {
		return []gin.H{}
	}
	enSet := map[string]struct{}{}
	for _, k := range enabled {
		enSet[k] = struct{}{}
	}
	used := map[string]struct{}{}
	var groups []gin.H

	for _, p := range packs.Catalog() {
		if !p.AlwaysOn {
			if _, on := enSet[p.Key]; !on {
				continue
			}
		}
		type pair struct {
			Key   string
			Count int
		}
		var pairs []pair
		addKey := func(tk string) {
			if _, dup := used[tk]; dup {
				return
			}
			if n, ok := counts[tk]; ok && n > 0 {
				pairs = append(pairs, pair{Key: tk, Count: n})
				used[tk] = struct{}{}
			}
		}
		for _, tk := range p.TagKeys {
			addKey(tk)
		}
		for _, tk := range customByPack[p.Key] {
			addKey(tk)
		}
		if len(pairs) == 0 {
			continue
		}
		sort.Slice(pairs, func(i, j int) bool {
			if pairs[i].Count != pairs[j].Count {
				return pairs[i].Count > pairs[j].Count
			}
			return pairs[i].Key < pairs[j].Key
		})
		tags := make([]gin.H, 0, len(pairs))
		for _, pr := range pairs {
			tags = append(tags, gin.H{"key": pr.Key, "count": pr.Count})
		}
		groups = append(groups, gin.H{"key": p.Key, "label": p.Label, "tags": tags})
	}

	// Other / disabled-pack history
	var other []struct {
		Key   string
		Count int
	}
	for k, n := range counts {
		if _, ok := used[k]; ok || n <= 0 {
			continue
		}
		other = append(other, struct {
			Key   string
			Count int
		}{k, n})
	}
	if len(other) > 0 {
		sort.Slice(other, func(i, j int) bool {
			if other[i].Count != other[j].Count {
				return other[i].Count > other[j].Count
			}
			return other[i].Key < other[j].Key
		})
		tags := make([]gin.H, 0, len(other))
		for _, pr := range other {
			tags = append(tags, gin.H{"key": pr.Key, "count": pr.Count})
		}
		groups = append(groups, gin.H{"key": "other", "label": "Other", "tags": tags})
	}
	return groups
}
