package config

import (
	"testing"

	"github.com/stretchr/testify/require"
)

func TestLoadDefaultsAreSafe(t *testing.T) {
	for _, k := range []string{"DATA_DIR", "DATABASE_DSN", "WEBAUTHN_ORIGINS", "WEBAUTHN_RP_ID", "PORT",
		"SEED_ADMIN_USERNAME", "SEED_ADMIN_EMAIL", "SEED_DEMO_ACCOUNTS", "ALLOW_SIGNUPS", "SESSION_COOKIE", "TRUSTED_PROXIES"} {
		t.Setenv(k, "")
	}
	c := Load()
	require.Equal(t, "8080", c.Port)
	require.Equal(t, "localhost", c.RPID)
	require.Equal(t, []string{"http://localhost:8080"}, c.RPOrigins)
	require.Equal(t, "file:data/l5s1.db?mode=rwc", c.DatabaseDSN)
	require.Equal(t, "l5s1_session", c.SessionCookie)
	require.Equal(t, "admin", c.SeedAdminEmail)
	require.False(t, c.SeedDemoAccounts, "demo seeding is off by default")
	require.False(t, c.AllowSignupsInitial, "signups are off by default")
	require.Empty(t, c.TrustedProxies, "empty = router built-in defaults")
}

func TestLoadOverrides(t *testing.T) {
	t.Setenv("WEBAUTHN_ORIGINS", " https://a.example , https://b.example ,")
	t.Setenv("SEED_ADMIN_EMAIL", "legacy")
	t.Setenv("SEED_ADMIN_USERNAME", "root")
	t.Setenv("ALLOW_SIGNUPS", "Yes")
	t.Setenv("SEED_DEMO_ACCOUNTS", "garbage")
	c := Load()
	require.Equal(t, []string{"https://a.example", "https://b.example"}, c.RPOrigins)
	require.Equal(t, "root", c.SeedAdminEmail, "SEED_ADMIN_USERNAME wins")
	require.True(t, c.AllowSignupsInitial)
	t.Setenv("TRUSTED_PROXIES", " 10.1.0.0/16 , 192.0.2.1 ,")
	require.Equal(t, []string{"10.1.0.0/16", "192.0.2.1"}, Load().TrustedProxies)
	require.False(t, c.SeedDemoAccounts, "unparseable bool falls back to default")
}

func TestSeedAdminLegacyEmailEnv(t *testing.T) {
	t.Setenv("SEED_ADMIN_USERNAME", "")
	t.Setenv("SEED_ADMIN_EMAIL", "legacy")
	require.Equal(t, "legacy", Load().SeedAdminEmail)
}
