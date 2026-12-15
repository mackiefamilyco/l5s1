package database_test

import (
	"path/filepath"
	"testing"

	"github.com/l5s1/health-registry/internal/auth"
	"github.com/l5s1/health-registry/internal/database"
	"github.com/l5s1/health-registry/internal/models"
	"github.com/stretchr/testify/require"
)

func fileDSN(t *testing.T) (string, string) {
	t.Helper()
	p := filepath.Join(t.TempDir(), "l5s1.db")
	return "file:" + p + "?mode=rwc", p
}

// Device-bound passkeys and hardware keys legitimately keep sign_count=0 and
// backup_eligible=false; boot must never delete them.
func TestConnectKeepsZeroCounterCredentials(t *testing.T) {
	dsn, _ := fileDSN(t)
	db, err := database.Connect(dsn)
	require.NoError(t, err)

	u := models.User{Username: "hw", Email: "hw@t.test", DisplayName: "HW", Role: models.RolePatient, IsActive: true}
	require.NoError(t, db.Create(&u).Error)
	a := auth.FakeCredentialForTests(u.ID, "YubiKey", 0x31, 0)
	b := auth.FakeCredentialForTests(u.ID, "Device-bound", 0x32, 0)
	require.NoError(t, db.Create(&a).Error)
	require.NoError(t, db.Create(&b).Error)
	// NULL backup_eligible (legacy rows)
	require.NoError(t, db.Exec("UPDATE credentials SET backup_eligible = NULL WHERE id = ?", b.ID).Error)

	sqlDB, _ := db.DB()
	require.NoError(t, sqlDB.Close())

	for i := 0; i < 2; i++ {
		db, err = database.Connect(dsn)
		require.NoError(t, err)
		var n int64
		require.NoError(t, db.Model(&models.Credential{}).Where("user_id = ?", u.ID).Count(&n).Error)
		require.Equal(t, int64(2), n, "boot #%d must keep passkeys", i+1)
		sqlDB, _ = db.DB()
		require.NoError(t, sqlDB.Close())
	}
}
