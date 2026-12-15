package codes

import (
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestNormalizeValidFormat(t *testing.T) {
	require.Equal(t, "12345678", Normalize("1234-5678"))
	require.Equal(t, "12345678", Normalize(" 12 34 - 56 78 "))
	require.Equal(t, "", Normalize("abcd-efgh"))
	require.True(t, Valid("1234-5678"))
	require.False(t, Valid("1234-567"))
	require.False(t, Valid("1234-56789"))
	require.False(t, Valid(""))
	require.Equal(t, "0012-3456", FormatDisplay("00123456"))
	require.Equal(t, "short", FormatDisplay(" short "))
}

func TestGenerateIsEightDigits(t *testing.T) {
	seen := map[string]struct{}{}
	for i := 0; i < 50; i++ {
		c, err := Generate()
		require.NoError(t, err)
		require.Len(t, c, DigitLen)
		require.Equal(t, c, Normalize(c))
		seen[c] = struct{}{}
	}
	require.Greater(t, len(seen), 40, "codes should not repeat")
}

func TestLimiterBlocksAfterMaxFailures(t *testing.T) {
	l := NewAttemptLimiter(3, time.Minute)
	for i := 0; i < 3; i++ {
		require.True(t, l.Allow("ip", true), "failure %d allowed", i)
	}
	require.False(t, l.Allow("ip", false), "blocked once max failures recorded")
	require.False(t, l.Allow("ip", true))
	require.True(t, l.Allow("other", true), "keys are independent")
}

func TestLimiterSuccessfulChecksDoNotCount(t *testing.T) {
	l := NewAttemptLimiter(2, time.Minute)
	for i := 0; i < 10; i++ {
		require.True(t, l.Allow("k", false))
	}
}

func TestLimiterWindowExpiresAndSweeps(t *testing.T) {
	l := NewAttemptLimiter(1, 20*time.Millisecond)
	require.True(t, l.Allow("k", true))
	require.False(t, l.Allow("k", false))
	time.Sleep(40 * time.Millisecond)
	require.True(t, l.Allow("k", false), "failure aged out")
	l.Allow("a", true)
	time.Sleep(40 * time.Millisecond)
	l.Allow("b", false) // triggers sweep
	l.mu.Lock()
	_, ok := l.attempts["a"]
	l.mu.Unlock()
	require.False(t, ok, "stale key swept")
}

func TestLimiterDefaults(t *testing.T) {
	l := NewAttemptLimiter(0, 0)
	require.Equal(t, 10, l.max)
	require.Equal(t, 15*time.Minute, l.window)
}
