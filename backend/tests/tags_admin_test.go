package tests

import (
	"testing"

	"github.com/l5s1/health-registry/internal/database"
	"github.com/l5s1/health-registry/internal/models"
	"github.com/stretchr/testify/require"
)

func TestSystemTagsSeededAndProtected(t *testing.T) {
	db := openTestDB(t)
	var left models.Tag
	require.NoError(t, db.Where("key = ?", "left").First(&left).Error)
	require.True(t, left.IsSystem)
	require.True(t, left.IsActive)

	// Custom tag is not system
	custom := models.Tag{Key: "my-flare", Label: "My flare", SortOrder: 900, IsActive: true, IsSystem: false}
	require.NoError(t, db.Create(&custom).Error)
	require.False(t, custom.IsSystem)

	_, ok := database.DefaultTagKeys()["uc-flare"]
	require.True(t, ok)
	_, ok = database.DefaultTagKeys()["my-flare"]
	require.False(t, ok)
}
