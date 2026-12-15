package handlers

import (
	"strings"

	"github.com/l5s1/health-registry/internal/models"
	"gorm.io/gorm"
)

// neutralizeCSVCell mitigates spreadsheet formula injection (OWASP CSV
// Injection) by prefixing cells that begin with =, +, -, @, tab (0x09), or
// carriage return (0x0D) with a single apostrophe. Plain numbers, ISO dates,
// and normal text are left untouched.
func neutralizeCSVCell(s string) string {
	if s == "" {
		return s
	}
	switch s[0] {
	case '=', '+', '-', '@', '\t', '\r':
		return "'" + s
	}
	return s
}

// loadTagLabelMap loads key -> human label for all tags in the catalog.
func loadTagLabelMap(db *gorm.DB) map[string]string {
	labels := map[string]string{
		"observation": "Observation",
	}
	if db == nil {
		return labels
	}
	var tags []models.Tag
	if err := db.Select("key", "label").Find(&tags).Error; err == nil {
		for _, t := range tags {
			if t.Key != "" && t.Label != "" {
				labels[t.Key] = t.Label
			}
		}
	}
	return labels
}

// formatTagLabels turns a CSV of tag keys into readable comma-space-separated labels,
// falling back to the raw key when a tag is not in the catalog.
func formatTagLabels(tagsCSV string, labelMap map[string]string) string {
	if strings.TrimSpace(tagsCSV) == "" {
		return ""
	}
	parts := strings.Split(tagsCSV, ",")
	out := make([]string, 0, len(parts))
	for _, raw := range parts {
		k := strings.TrimSpace(raw)
		if k == "" {
			continue
		}
		if lbl, ok := labelMap[k]; ok && lbl != "" {
			out = append(out, lbl)
		} else {
			out = append(out, k)
		}
	}
	return strings.Join(out, ", ")
}

// loadAuthorNames resolves user display names for the distinct AuthorIDs on logs.
func loadAuthorNames(db *gorm.DB, logs []models.HealthLog) map[string]string {
	out := map[string]string{}
	if db == nil || len(logs) == 0 {
		return out
	}
	seen := map[string]struct{}{}
	ids := make([]string, 0, 4)
	for _, l := range logs {
		if l.AuthorID == "" {
			continue
		}
		if _, dup := seen[l.AuthorID]; dup {
			continue
		}
		seen[l.AuthorID] = struct{}{}
		ids = append(ids, l.AuthorID)
	}
	if len(ids) == 0 {
		return out
	}
	var users []models.User
	if err := db.Select("id", "username", "display_name", "email").Where("id IN ?", ids).Find(&users).Error; err == nil {
		for _, u := range users {
			out[u.ID] = u.Display()
		}
	}
	return out
}
