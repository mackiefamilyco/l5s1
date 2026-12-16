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

// MigrationTagsPackKey adds the nullable pack_key column on tags so custom
// admin tags can belong to a condition pack (existing rows remain NULL).
const MigrationTagsPackKey = "beta36-tags-pack-key"

// MigrationHealthLogClientKey adds the nullable health_logs.client_key column
// (if not already added by AutoMigrate) and its partial unique index on
// (user_id, client_key) ignoring NULLs for idempotent offline-queue retries.
const MigrationHealthLogClientKey = "beta37-health-log-client-key"

// MigrationUserLastVisitByPack adds the nullable users.last_visit_by_pack JSON
// text column for per-condition last-visit calendar dates (no backfill needed;
// summary falls back to users.last_visit_at).
const MigrationUserLastVisitByPack = "beta37-user-last-visit-by-pack"

// MigrationUserFavoriteTags adds the nullable users.favorite_tags JSON text
// column for per-user pinned/favourite tag keys.
const MigrationUserFavoriteTags = "quick-wins-user-favorite-tags"

// MigrationUserDoctorQuestions adds the nullable users.doctor_questions JSON
// text column for the user's editable one-page doctor sheet questions list.
const MigrationUserDoctorQuestions = "quick-wins-user-doctor-questions"

type oneTimeMigration struct {
	name string
	fn   func(tx *gorm.DB) (int64, error)
}

var oneTimeMigrations = []oneTimeMigration{
	{name: MigrationPartnerRoles, fn: restorePartnerRoles},
	{name: MigrationTagsPackKey, fn: ensureTagsPackKeyColumn},
	{name: MigrationHealthLogClientKey, fn: migrateHealthLogClientKey},
	{name: MigrationUserLastVisitByPack, fn: migrateUserLastVisitByPack},
	{name: MigrationUserFavoriteTags, fn: migrateUserFavoriteTags},
	{name: MigrationUserDoctorQuestions, fn: migrateUserDoctorQuestions},
}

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
	names := make([]string, len(oneTimeMigrations))
	for i, mig := range oneTimeMigrations {
		names[i] = mig.name
	}
	var n int64
	if err := db.Model(&MigrationState{}).Where("name IN ?", names).Count(&n).Error; err != nil {
		return false, err
	}
	return int(n) < len(oneTimeMigrations), nil
}

// runOneTimeMigrations executes each pending migration once and records it.
func runOneTimeMigrations(db *gorm.DB) error {
	for _, mig := range oneTimeMigrations {
		if err := runOnce(db, mig.name, mig.fn); err != nil {
			return err
		}
	}
	return nil
}

// migrateUserLastVisitByPack ensures the nullable users.last_visit_by_pack
// column exists without recreating the table or modifying existing rows.
func migrateUserLastVisitByPack(tx *gorm.DB) (int64, error) {
	if !tx.Migrator().HasColumn(&models.User{}, "last_visit_by_pack") {
		if err := tx.Exec(`ALTER TABLE users ADD COLUMN last_visit_by_pack text`).Error; err != nil {
			return 0, err
		}
	}
	return 0, nil
}

// migrateUserFavoriteTags ensures the nullable users.favorite_tags column
// exists without recreating the table or modifying existing rows.
func migrateUserFavoriteTags(tx *gorm.DB) (int64, error) {
	if !tx.Migrator().HasColumn(&models.User{}, "favorite_tags") {
		if err := tx.Exec(`ALTER TABLE users ADD COLUMN favorite_tags text`).Error; err != nil {
			return 0, err
		}
	}
	return 0, nil
}

// migrateUserDoctorQuestions ensures the nullable users.doctor_questions column
// exists without recreating the table or modifying existing rows.
func migrateUserDoctorQuestions(tx *gorm.DB) (int64, error) {
	if !tx.Migrator().HasColumn(&models.User{}, "doctor_questions") {
		if err := tx.Exec(`ALTER TABLE users ADD COLUMN doctor_questions text`).Error; err != nil {
			return 0, err
		}
	}
	return 0, nil
}

// migrateHealthLogClientKey ensures health_logs.client_key and its partial
// unique index exist without recreating the table or touching existing rows.
func migrateHealthLogClientKey(tx *gorm.DB) (int64, error) {
	if !tx.Migrator().HasColumn(&models.HealthLog{}, "client_key") {
		if err := tx.Exec(`ALTER TABLE health_logs ADD COLUMN client_key text`).Error; err != nil {
			return 0, err
		}
	}
	if err := tx.Exec(`
CREATE UNIQUE INDEX IF NOT EXISTS idx_health_logs_user_client_key
ON health_logs (user_id, client_key)
WHERE client_key IS NOT NULL`).Error; err != nil {
		return 0, err
	}
	return 0, nil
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

// ensureTagsPackKeyColumn guarantees the nullable pack_key column exists on
// tags and normalizes any empty string to NULL, leaving existing rows untouched.
func ensureTagsPackKeyColumn(tx *gorm.DB) (int64, error) {
	if !tx.Migrator().HasTable("tags") {
		return 0, nil
	}
	if !tx.Migrator().HasColumn(&models.Tag{}, "pack_key") {
		if err := tx.Exec(`ALTER TABLE tags ADD COLUMN pack_key text`).Error; err != nil {
			return 0, err
		}
	}
	res := tx.Exec(`UPDATE tags SET pack_key = NULL WHERE pack_key = ''`)
	return res.RowsAffected, res.Error
}
