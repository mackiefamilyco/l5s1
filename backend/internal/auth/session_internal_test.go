package auth

import (
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestCeremonyIsSingleUse(t *testing.T) {
	s := NewStore()
	tok, err := s.PutCeremony(CeremonySession{UserID: "u1", InviteID: "inv"})
	require.NoError(t, err)
	got, ok := s.TakeCeremony(tok)
	require.True(t, ok)
	require.Equal(t, "u1", got.UserID)
	_, ok = s.TakeCeremony(tok)
	require.False(t, ok, "a ceremony token cannot be replayed")
}

func TestCeremonyExpires(t *testing.T) {
	s := NewStore()
	tok, err := s.PutCeremony(CeremonySession{UserID: "u1"})
	require.NoError(t, err)
	s.mu.Lock()
	cs := s.ceremony[tok]
	cs.ExpiresAt = time.Now().Add(-time.Second)
	s.ceremony[tok] = cs
	s.mu.Unlock()
	_, ok := s.TakeCeremony(tok)
	require.False(t, ok)
}

func TestUnknownCeremonyAndSessionRejected(t *testing.T) {
	s := NewStore()
	_, ok := s.TakeCeremony("nope")
	require.False(t, ok)
	_, ok = s.GetAppSession("nope")
	require.False(t, ok)
}

func TestDeleteUserSessionsRevokesAll(t *testing.T) {
	s := NewStore()
	a, err := s.CreateAppSession("u1", "u1", "patient", "")
	require.NoError(t, err)
	b, err := s.CreateAppSession("u1", "u1", "patient", "")
	require.NoError(t, err)
	other, err := s.CreateAppSession("u2", "u2", "patient", "")
	require.NoError(t, err)
	require.NotEqual(t, a, b)

	s.DeleteUserSessions("u1")
	_, ok := s.GetAppSession(a)
	require.False(t, ok)
	_, ok = s.GetAppSession(b)
	require.False(t, ok)
	_, ok = s.GetAppSession(other)
	require.True(t, ok, "other users keep their sessions")
}
