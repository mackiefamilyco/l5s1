package database

import (
	"errors"
	"fmt"
	"log"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/glebarez/sqlite"
	"github.com/l5s1/health-registry/internal/version"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

// isMemoryDSN reports in-memory databases (no file, no backup, no WAL).
func isMemoryDSN(dsn string) bool {
	return dsn == ":memory:" || strings.Contains(dsn, "mode=memory") || strings.HasPrefix(dsn, "file::memory:")
}

// dsnFilePath returns the database file path for file-backed DSNs ("" otherwise).
func dsnFilePath(dsn string) string {
	if isMemoryDSN(dsn) {
		return ""
	}
	path := strings.TrimPrefix(dsn, "file:")
	if i := strings.Index(path, "?"); i >= 0 {
		path = path[:i]
	}
	return path
}

// normalizeDSN drops cache=shared for file databases. Shared-cache mode uses
// table-level locks that surface as SQLITE_LOCKED (ignoring busy_timeout) and
// is unnecessary with WAL. Existing deployments still pass it in DATABASE_DSN.
func normalizeDSN(dsn string) string {
	if isMemoryDSN(dsn) || !strings.Contains(dsn, "cache=shared") {
		return dsn
	}
	dsn = strings.Replace(dsn, "?cache=shared&", "?", 1)
	dsn = strings.Replace(dsn, "&cache=shared", "", 1)
	dsn = strings.Replace(dsn, "?cache=shared", "", 1)
	return dsn
}

// withPragmas appends _pragma parameters so they run on every pooled connection.
func withPragmas(dsn string, foreignKeys bool) string {
	fk := "foreign_keys(0)"
	if foreignKeys {
		fk = "foreign_keys(1)"
	}
	pragmas := []string{"busy_timeout(5000)", "synchronous(NORMAL)", fk}
	if !isMemoryDSN(dsn) {
		pragmas = append([]string{"journal_mode(WAL)"}, pragmas...)
	}
	sep := "?"
	if strings.Contains(dsn, "?") {
		sep = "&"
	}
	var b strings.Builder
	b.WriteString(dsn)
	for _, p := range pragmas {
		b.WriteString(sep)
		b.WriteString("_pragma=")
		b.WriteString(url.QueryEscape(p))
		sep = "&"
	}
	return b.String()
}

func openWithPragmas(dsn string, foreignKeys bool) (*gorm.DB, error) {
	db, err := gorm.Open(sqlite.Open(withPragmas(dsn, foreignKeys)), &gorm.Config{
		Logger: logger.Default.LogMode(logger.Warn),
	})
	if err != nil {
		return nil, fmt.Errorf("open database: %w", err)
	}
	return db, nil
}

func closeDB(db *gorm.DB) {
	if sqlDB, err := db.DB(); err == nil {
		_ = sqlDB.Close()
	}
}

// FKViolation groups foreign-key orphans by child table and parent table.
// Row content is deliberately never exposed.
type FKViolation struct {
	Table  string
	Parent string
	Count  int
}

// ForeignKeyViolations runs PRAGMA foreign_key_check (works with enforcement
// on or off) and returns orphan counts per table/parent.
func ForeignKeyViolations(db *gorm.DB) ([]FKViolation, error) {
	rows, err := db.Raw("PRAGMA foreign_key_check").Rows()
	if err != nil {
		return nil, fmt.Errorf("foreign_key_check: %w", err)
	}
	defer rows.Close()
	counts := map[[2]string]int{}
	var order [][2]string
	for rows.Next() {
		var table, parent string
		var rowid, fkid any
		if err := rows.Scan(&table, &rowid, &parent, &fkid); err != nil {
			return nil, fmt.Errorf("foreign_key_check scan: %w", err)
		}
		k := [2]string{table, parent}
		if counts[k] == 0 {
			order = append(order, k)
		}
		counts[k]++
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	out := make([]FKViolation, 0, len(order))
	for _, k := range order {
		out = append(out, FKViolation{Table: k[0], Parent: k[1], Count: counts[k]})
	}
	return out, nil
}

// BackupInto writes a consistent, atomic snapshot of the database to dest using
// VACUUM INTO. dest must not exist; it is created exclusively with mode 0600.
func BackupInto(db *gorm.DB, dest string) error {
	f, err := os.OpenFile(dest, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600) // #nosec G304 -- caller-controlled backup path
	if err != nil {
		if errors.Is(err, os.ErrExist) {
			return fmt.Errorf("backup target already exists (refusing to overwrite): %s", dest)
		}
		return fmt.Errorf("create backup file: %w", err)
	}
	_ = f.Close()
	// SQLite accepts an empty pre-created file as the VACUUM INTO target.
	if err := db.Exec("VACUUM INTO ?", dest).Error; err != nil {
		_ = os.Remove(dest) // we created it just now; never touches pre-existing files
		return fmt.Errorf("vacuum into: %w", err)
	}
	return os.Chmod(dest, 0o600)
}

// SanitizeBackupVersion turns a running version string into a safe single
// filename segment for pre-migration backups (ASCII letters, digits, dots,
// underscores, and hyphens; no path separators or ".." sequences; never empty).
func SanitizeBackupVersion(raw string) string {
	var b strings.Builder
	prevDash := false
	for _, r := range strings.TrimSpace(raw) {
		switch {
		case (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') ||
			(r >= '0' && r <= '9') || r == '.' || r == '_':
			b.WriteRune(r)
			prevDash = false
		default:
			if !prevDash {
				b.WriteByte('-')
				prevDash = true
			}
		}
	}
	s := b.String()
	for strings.Contains(s, "..") {
		s = strings.ReplaceAll(s, "..", ".")
	}
	s = strings.Trim(s, ".-_")
	if len(s) > 64 {
		s = strings.TrimRight(s[:64], ".-_")
	}
	if s == "" {
		return "unknown"
	}
	return s
}

// backupBeforeMigrations snapshots an existing database next to the original
// (l5s1.db.pre-migrate-<version>-<timestamp>.bak) before the first run of this
// release's one-time migrations. Fresh databases and already-migrated ones are
// skipped. Old backups are never deleted.
func backupBeforeMigrations(db *gorm.DB, path string) error {
	pending, err := migrationsPending(db)
	if err != nil {
		return err
	}
	if !pending {
		return nil
	}
	if st, err := os.Stat(path); err != nil || st.Size() == 0 {
		return nil
	}
	now := time.Now().UTC()
	ver := SanitizeBackupVersion(version.Version)
	base := fmt.Sprintf("%s.pre-migrate-%s-%s", path, ver, now.Format("20060102T150405Z"))
	dest := base + ".bak"
	if _, err := os.Stat(dest); err == nil {
		dest = fmt.Sprintf("%s-%d.bak", base, now.Nanosecond())
	}
	if err := BackupInto(db, dest); err != nil {
		return fmt.Errorf("pre-migration backup: %w", err)
	}
	log.Printf("database: pre-migration backup written to %s", filepath.Base(dest))
	return nil
}
