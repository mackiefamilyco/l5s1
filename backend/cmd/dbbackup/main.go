// Command dbbackup writes an atomic, consistent SQLite snapshot with VACUUM
// INTO (safe while the app is running, includes WAL contents). The output file
// is created with mode 0600 and an existing file is never overwritten.
//
//	go run ./cmd/dbbackup -db ../data/l5s1.db -out ../data/backups/l5s1-<ts>.db
package main

import (
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"time"

	"github.com/glebarez/sqlite"
	"github.com/l5s1/health-registry/internal/database"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

func main() {
	path := flag.String("db", "data/l5s1.db", "path to SQLite database")
	out := flag.String("out", "", "backup file (default: <db dir>/backups/l5s1-<UTC timestamp>.db)")
	flag.Parse()
	if _, err := os.Stat(*path); err != nil {
		fmt.Fprintln(os.Stderr, "dbbackup: no database to back up:", err)
		os.Exit(2)
	}
	dest := *out
	if dest == "" {
		dest = filepath.Join(filepath.Dir(*path), "backups", "l5s1-"+time.Now().UTC().Format("20060102-150405")+".db")
	}
	if err := os.MkdirAll(filepath.Dir(dest), 0o750); err != nil {
		fmt.Fprintln(os.Stderr, "dbbackup:", err)
		os.Exit(1)
	}
	db, err := gorm.Open(sqlite.Open("file:"+*path+"?mode=ro&_pragma=busy_timeout(5000)"), &gorm.Config{Logger: logger.Discard})
	if err != nil {
		fmt.Fprintln(os.Stderr, "dbbackup: open:", err)
		os.Exit(1)
	}
	if err := database.BackupInto(db, dest); err != nil {
		fmt.Fprintln(os.Stderr, "dbbackup:", err)
		os.Exit(1)
	}
	fmt.Println("Backup:", dest)
}
