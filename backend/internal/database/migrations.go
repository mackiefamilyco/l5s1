package database

import (
	"fmt"
	"log"
	"time"

	"github.com/l5s1/health-registry/internal/models"
	"gorm.io/gorm"
)

// MigrationState records one-time data migrations that already ran.
type MigrationState struct {
	Name      string    `gorm:"primaryKey;size:120"`
	AppliedAt time.Time `gorm:"not null"`
}

func (MigrationState) TableName() string { return "migration_state" }

// MigrationPartnerRoles restores role 'patient' for users that the old
// GrantAccess flipped to 'partner' (see restorePartnerRoles).
const MigrationPartnerRoles = "beta36-restore-patient-roles"

// migrationsPending reports whether any one-time migration of this release
// has not been recorded yet, for a database that already has user data.
func migrationsPending(db *gorm.DB) (bool, error) {
	m := db.Migrator()
	if !m.HasTable("users") {
		return false, nil // brand-new database: nothing to protect
	}
	if !m.HasTable(&MigrationState{}) {
		return true, nil
	}
	var n int64
	if err := db.Model(&MigrationState{}).Where("name = ?", MigrationPartnerRoles).Count(&n).Error; err != nil {
		return false, err
	}
	return n == 0, nil
}

// runOneTimeMigrations executes each pending migration once and records it.
func runOneTimeMigrations(db *gorm.DB) error {
	return runOnce(db, MigrationPartnerRoles, restorePartnerRoles)
}

func runOnce(db *gorm.DB, name string, fn func(tx *gorm.DB) (int64, error)) error {
	var n int64
	if err := db.Model(&MigrationState{}).Where("name = ?", name).Count(&n).Error; err != nil {
		return err
	}
	if n > 0 {
		return nil
	}
	return db.Transaction(func(tx *gorm.DB) error {
		changed, err := fn(tx)
		if err != nil {
			return fmt.Errorf("migration %s: %w", name, err)
		}
		if err := tx.Create(&MigrationState{Name: name, AppliedAt: time.Now().UTC()}).Error; err != nil {
			return err
		}
		log.Printf("database: one-time migration %s applied (%d row(s) changed)", name, changed)
		return nil
	})
}

// restorePartnerRoles undoes the old GrantAccess side effect that flipped a
// grantee's role from 'patient' to 'partner'. That broke people who are both
// patient and observer (they could no longer grant access themselves).
//
// A user is restored only when ALL hold:
//   - current role is exactly 'partner' (admins and patients are never touched)
//   - they are linked in partner_accesses (either side)
//   - there is positive evidence they were a patient: they own self-authored,
//     non-observation health logs, OR they are the patient side of an access
//     row (the old code only let role patient/admin grant, so they were a
//     patient when they granted).
//
// Genuine partner-only accounts (invited as partner, no logs, nobody observing
// them) have no such evidence and are left alone. Access checks are
// role-agnostic anyway, so a left-alone partner still works.
func restorePartnerRoles(tx *gorm.DB) (int64, error) {
	res := tx.Exec(`
UPDATE users SET role = ?
WHERE role = ?
  AND (
    id IN (SELECT user_id FROM health_logs WHERE author_id = user_id AND (is_observation = 0 OR is_observation IS NULL))
    OR id IN (SELECT patient_id FROM partner_accesses)
  )
  AND (id IN (SELECT partner_id FROM partner_accesses) OR id IN (SELECT patient_id FROM partner_accesses))`,
		models.RolePatient, models.RolePartner)
	return res.RowsAffected, res.Error
}
