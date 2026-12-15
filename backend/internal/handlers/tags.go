package handlers

import (
	"net/http"
	"sort"

	"github.com/gin-gonic/gin"
	"github.com/l5s1/health-registry/internal/middleware"
	"github.com/l5s1/health-registry/internal/models"
	"github.com/l5s1/health-registry/internal/packs"
	"gorm.io/gorm"
)

// TagsHandler serves active tags for patient UI.
type TagsHandler struct {
	DB *gorm.DB
}

type tagGroupOut struct {
	Key   string       `json:"key"`
	Label string       `json:"label"`
	Tags  []models.Tag `json:"tags"`
}

// ListActive GET /api/tags — authenticated users only.
// Returns active tags filtered by the caller's enabled tag packs, plus
// groups[] for the check-in UI (chips grouped by pack).
func (h *TagsHandler) ListActive(c *gin.Context) {
	userID := c.GetString(middleware.ContextUserID)
	var user models.User
	if err := h.DB.Select("id", "enabled_packs").First(&user, "id = ?", userID).Error; err != nil {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "user not found"})
		return
	}

	enabled := packs.ResolveEnabled(user.EnabledPacks)

	var tags []models.Tag
	if err := h.DB.Where("is_active = ?", true).Order("sort_order asc, label asc").Find(&tags).Error; err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "list tags failed"})
		return
	}

	out, byKey := filterActiveTagsForPacks(tags, enabled)
	groups := buildTagGroups(enabled, byKey)
	onlyGeneral := len(enabled) == 0
	// Count optional condition tags (non-general)
	conditionTags := 0
	for _, g := range groups {
		if g.Key != packs.PackGeneral && g.Key != "other" {
			conditionTags += len(g.Tags)
		}
	}

	c.JSON(http.StatusOK, gin.H{
		"tags":           out,
		"groups":         groups,
		"enabled_packs":  enabled,
		"only_general":   onlyGeneral && conditionTags == 0,
		"optional_packs": len(packs.OptionalKeys()),
	})
}

// filterActiveTagsForPacks selects active tags visible for the given enabled
// optional packs: always-on/enabled system tags, custom tags whose pack_key is
// always-on or enabled, and unassigned custom tags (pack_key NULL).
func filterActiveTagsForPacks(tags []models.Tag, enabled []string) ([]models.Tag, map[string]models.Tag) {
	effective := packs.EffectiveKeys(enabled)
	assigned := packs.AssignedSystemKeys()
	enSet := map[string]bool{}
	for _, k := range enabled {
		enSet[k] = true
	}

	out := make([]models.Tag, 0, len(tags))
	byKey := make(map[string]models.Tag, len(tags))
	for _, t := range tags {
		if !t.IsSystem {
			if t.PackKey != nil && *t.PackKey != "" {
				if p, ok := packs.ByKey(*t.PackKey); ok {
					if !p.AlwaysOn && !enSet[p.Key] {
						continue
					}
				}
			}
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
	return out, byKey
}

func sortTags(list []models.Tag) {
	sort.Slice(list, func(i, j int) bool {
		if list[i].SortOrder != list[j].SortOrder {
			return list[i].SortOrder < list[j].SortOrder
		}
		return list[i].Label < list[j].Label
	})
}

// buildTagGroups orders chips: always-on packs, then enabled optional packs
// (including custom tags assigned to each pack via pack_key), then More.
func buildTagGroups(enabled []string, byKey map[string]models.Tag) []tagGroupOut {
	used := map[string]struct{}{}
	enSet := map[string]struct{}{}
	for _, k := range enabled {
		enSet[k] = struct{}{}
	}

	var groups []tagGroupOut
	for _, p := range packs.Catalog() {
		if !p.AlwaysOn {
			if _, on := enSet[p.Key]; !on {
				continue
			}
		}
		var list []models.Tag
		for _, tk := range p.TagKeys {
			t, ok := byKey[tk]
			if !ok {
				continue
			}
			list = append(list, t)
			used[tk] = struct{}{}
		}
		var customInPack []models.Tag
		for k, t := range byKey {
			if _, ok := used[k]; ok {
				continue
			}
			if t.PackKey != nil && *t.PackKey == p.Key {
				customInPack = append(customInPack, t)
				used[k] = struct{}{}
			}
		}
		if len(customInPack) > 0 {
			sortTags(customInPack)
			list = append(list, customInPack...)
		}
		if len(list) == 0 {
			continue
		}
		groups = append(groups, tagGroupOut{Key: p.Key, Label: p.Label, Tags: list})
	}

	// Unassigned custom tags (pack_key NULL) + any leftover tags
	var other []models.Tag
	for k, t := range byKey {
		if _, ok := used[k]; ok {
			continue
		}
		other = append(other, t)
	}
	if len(other) > 0 {
		sortTags(other)
		groups = append(groups, tagGroupOut{Key: "other", Label: "More", Tags: other})
	}
	return groups
}

// ListPacks GET /api/packs — available packs + caller's enabled set.
func (h *TagsHandler) ListPacks(c *gin.Context) {
	userID := c.GetString(middleware.ContextUserID)
	var user models.User
	if err := h.DB.Select("id", "enabled_packs").First(&user, "id = ?", userID).Error; err != nil {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "user not found"})
		return
	}
	enabled := packs.ResolveEnabled(user.EnabledPacks)
	enSet := map[string]bool{}
	for _, k := range enabled {
		enSet[k] = true
	}

	// Include active custom tags assigned to a pack via pack_key.
	customByPack := map[string][]string{}
	var customTags []models.Tag
	if err := h.DB.Where("is_active = ? AND pack_key IS NOT NULL AND pack_key != ?", true, "").
		Order("sort_order asc, label asc").Find(&customTags).Error; err == nil {
		for _, t := range customTags {
			if t.PackKey != nil && *t.PackKey != "" {
				customByPack[*t.PackKey] = append(customByPack[*t.PackKey], t.Key)
			}
		}
	}

	type packOut struct {
		Key         string   `json:"key"`
		Label       string   `json:"label"`
		Description string   `json:"description"`
		AlwaysOn    bool     `json:"always_on"`
		Enabled     bool     `json:"enabled"`
		TagKeys     []string `json:"tag_keys"`
		TagCount    int      `json:"tag_count"`
	}
	out := make([]packOut, 0, len(packs.Catalog()))
	for _, p := range packs.Catalog() {
		on := p.AlwaysOn || enSet[p.Key]
		keys := append([]string{}, p.TagKeys...)
		if extras := customByPack[p.Key]; len(extras) > 0 {
			seen := make(map[string]struct{}, len(keys))
			for _, k := range keys {
				seen[k] = struct{}{}
			}
			for _, k := range extras {
				if _, dup := seen[k]; !dup {
					keys = append(keys, k)
					seen[k] = struct{}{}
				}
			}
		}
		out = append(out, packOut{
			Key:         p.Key,
			Label:       p.Label,
			Description: p.Description,
			AlwaysOn:    p.AlwaysOn,
			Enabled:     on,
			TagKeys:     keys,
			TagCount:    len(keys),
		})
	}
	c.JSON(http.StatusOK, gin.H{
		"packs":         out,
		"enabled_packs": enabled,
	})
}

// PutPacks PUT /api/packs — set optional packs for the signed-in user.
// Body: { "packs": ["stenosis","diabetes"] } — general is always on and ignored if sent.
func (h *TagsHandler) PutPacks(c *gin.Context) {
	userID := c.GetString(middleware.ContextUserID)
	var req struct {
		Packs []string `json:"packs"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "packs array required"})
		return
	}
	normalized := packs.NormalizeEnabled(req.Packs)
	csv := packs.StorageValue(normalized)
	if err := h.DB.Model(&models.User{}).Where("id = ?", userID).Update("enabled_packs", csv).Error; err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "save packs failed"})
		return
	}
	c.JSON(http.StatusOK, gin.H{
		"status":        "ok",
		"enabled_packs": normalized,
	})
}
