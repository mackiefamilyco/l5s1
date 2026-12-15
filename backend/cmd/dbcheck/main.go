// Command dbcheck is a read-only report of foreign-key violations (orphan
// rows) for a SQLite file. It never modifies the database and never prints
// row content. Exit status 1 means violations were found.
//
//	go run ./cmd/dbcheck -db ../data/l5s1.db
package main

import (
	"flag"
	"fmt"
	"os"

	"github.com/glebarez/sqlite"
	"github.com/l5s1/health-registry/internal/database"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

func main() {
	path := flag.String("db", "data/l5s1.db", "path to SQLite database (use a copy of live data)")
	flag.Parse()
	if _, err := os.Stat(*path); err != nil {
		fmt.Fprintln(os.Stderr, "dbcheck:", err)
		os.Exit(2)
	}
	db, err := gorm.Open(sqlite.Open("file:"+*path+"?mode=ro"), &gorm.Config{Logger: logger.Discard})
	if err != nil {
		fmt.Fprintln(os.Stderr, "dbcheck: open:", err)
		os.Exit(2)
	}
	viol, err := database.ForeignKeyViolations(db)
	if err != nil {
		fmt.Fprintln(os.Stderr, "dbcheck:", err)
		os.Exit(2)
	}
	if len(viol) == 0 {
		fmt.Println("foreign_key_check: OK (no orphan rows)")
		return
	}
	fmt.Println("foreign_key_check: VIOLATIONS (foreign_keys stays OFF at startup until repaired)")
	for _, v := range viol {
		fmt.Printf("  table=%s parent=%s orphan_rows=%d\n", v.Table, v.Parent, v.Count)
	}
	os.Exit(1)
}
