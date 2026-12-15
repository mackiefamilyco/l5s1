package packs

import (
	"testing"

	"github.com/stretchr/testify/require"
)

func TestResolveEnabledStoredValues(t *testing.T) {
	require.Equal(t, []string{"stenosis"}, ResolveEnabled(""), "never set -> default")
	require.Equal(t, []string{"stenosis"}, ResolveEnabled("  "), "blank -> default")
	require.Equal(t, []string{"stenosis"}, ResolveEnabled("stenosis"), "existing value unchanged")
	require.Equal(t, []string{"diabetes", "stenosis"}, ResolveEnabled("diabetes,stenosis"), "existing CSV unchanged")
	require.Empty(t, ResolveEnabled(NoneSentinel), "explicit none -> general only")
}

func TestStorageValueEmptyIsNotUnset(t *testing.T) {
	require.Equal(t, NoneSentinel, StorageValue(nil))
	require.Equal(t, NoneSentinel, StorageValue([]string{"general", "bogus"}))
	require.Equal(t, "diabetes,stenosis", StorageValue([]string{"stenosis", "diabetes"}))
	require.Empty(t, ResolveEnabled(StorageValue(nil)), "round trip stays empty")
}
