package handlers

import (
	"fmt"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/l5s1/health-registry/internal/database"
)

// backupMinInterval throttles snapshots so the endpoint cannot be spammed.
const backupMinInterval = 5 * time.Second

var (
	backupMu   sync.Mutex // serializes snapshots
	backupLast time.Time
)

// DownloadBackup streams a consistent SQLite snapshot (VACUUM INTO).
// GET /api/admin/backup  (admin only)
//
// The snapshot contains every user's health data and passkey public keys:
// treat the download like production data. The temp copy (0600, private temp
// dir) is removed as soon as the response is written.
func (h *AdminHandler) DownloadBackup(c *gin.Context) {
	// Same-origin only: a cross-site page must not be able to trigger a
	// credentialed download (SameSite=Lax cookies ride along on navigations).
	if site := c.GetHeader("Sec-Fetch-Site"); site != "" && site != "same-origin" && site != "none" {
		c.JSON(http.StatusForbidden, gin.H{"error": "cross-site request refused"})
		return
	}
	if !backupMu.TryLock() {
		c.JSON(http.StatusTooManyRequests, gin.H{"error": "a backup is already running"})
		return
	}
	defer backupMu.Unlock()
	if wait := backupMinInterval - time.Since(backupLast); wait > 0 && !backupLast.IsZero() {
		c.Header("Retry-After", strconv.Itoa(int(wait/time.Second)+1))
		c.JSON(http.StatusTooManyRequests, gin.H{"error": "backup requested too quickly; retry shortly"})
		return
	}

	dir, err := os.MkdirTemp("", "l5s1-backup-")
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "backup failed"})
		return
	}
	defer func() {
		if err := os.RemoveAll(dir); err != nil {
			log.Printf("backup: cleanup temp dir: %v", err)
		}
	}()
	snap := filepath.Join(dir, "snapshot.db")
	if err := database.BackupInto(h.DB, snap); err != nil {
		log.Printf("backup: %v", err)
		c.JSON(http.StatusInternalServerError, gin.H{"error": "backup failed"})
		return
	}
	backupLast = time.Now()

	f, err := os.Open(snap) // #nosec G304 -- path we just created in a private temp dir
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "backup failed"})
		return
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "backup failed"})
		return
	}
	name := "l5s1-backup-" + time.Now().UTC().Format("2006-01-02") + ".db"
	c.DataFromReader(http.StatusOK, st.Size(), "application/octet-stream", f, map[string]string{
		"Content-Disposition": fmt.Sprintf(`attachment; filename="%s"`, name),
		"Cache-Control":       "no-store",
	})
	log.Printf("backup: admin snapshot downloaded (%d bytes)", st.Size())
}
