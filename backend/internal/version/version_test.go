package version

import (
	"testing"

	"github.com/stretchr/testify/require"
)

func TestStringDoesNotDoubleCommit(t *testing.T) {
	oldV, oldC := Version, Commit
	t.Cleanup(func() { Version, Commit = oldV, oldC })

	Version = "0.0.1-beta.1"
	for _, c := range []string{"", "dev"} {
		Commit = c
		require.Equal(t, "v0.0.1-beta.1", String())
	}
	Commit = "abc1234"
	require.Equal(t, "v0.0.1-beta.1+abc1234", String())
}

func TestCacheKeySanitizesAndIncludesCommit(t *testing.T) {
	oldV, oldC := Version, Commit
	t.Cleanup(func() { Version, Commit = oldV, oldC })

	Version = "0.0.1-beta.37"
	Commit = "abc1234"
	require.Equal(t, "0.0.1-beta.37-abc1234", CacheKey())

	Commit = ""
	require.Equal(t, "0.0.1-beta.37-dev", CacheKey())

	Version = "0.0.1 beta/37"
	Commit = `bad"quote`
	require.Equal(t, "0.0.1-beta-37-bad-quote", CacheKey())
}
