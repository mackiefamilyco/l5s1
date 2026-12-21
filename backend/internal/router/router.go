package router

import (
	"crypto/sha256"
	"encoding/hex"
	"io/fs"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/l5s1/health-registry/internal/auth"
	"github.com/l5s1/health-registry/internal/codes"
	"github.com/l5s1/health-registry/internal/handlers"
	"github.com/l5s1/health-registry/internal/middleware"
	"github.com/l5s1/health-registry/internal/services"
	"github.com/l5s1/health-registry/internal/version"
	"gorm.io/gorm"
)

// Deps aggregates handler dependencies.
type Deps struct {
	DB           *gorm.DB
	WA           *auth.WebAuthnService
	Store        *auth.Store
	ConfigCache  *services.ConfigCache
	Push         *services.Push
	CookieName   string
	SecureCookie bool
	FrontendDir  string
	// AllowedOrigins is the CORS allowlist — normally the WebAuthn RP origins.
	AllowedOrigins []string
	// TrustedProxies lists CIDRs/IPs allowed to set X-Forwarded-For
	// (empty = DefaultTrustedProxies).
	TrustedProxies []string
}

// DefaultTrustedProxies covers loopback and the private ranges Docker networks
// use behind Traefik, so spoofed X-Forwarded-For from the internet is ignored.
var DefaultTrustedProxies = []string{
	"127.0.0.1", "::1", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16",
}

// New builds the Gin engine with all L5S1 routes.
func New(d Deps) *gin.Engine {
	r := gin.New()
	proxies := d.TrustedProxies
	if len(proxies) == 0 {
		proxies = DefaultTrustedProxies
	}
	if err := r.SetTrustedProxies(proxies); err != nil {
		log.Printf("router: invalid TRUSTED_PROXIES (%v) - falling back to defaults", err)
		_ = r.SetTrustedProxies(DefaultTrustedProxies)
	}
	r.Use(gin.Logger(), gin.Recovery())
	r.Use(securityHeaders())
	r.Use(corsMiddleware(d.AllowedOrigins))

	// 12 failed code guesses / 15 min per key — enough for typos, hard for brute force
	codeLimiter := codes.NewAttemptLimiter(12, 15*time.Minute)

	authH := &handlers.AuthHandler{
		DB:           d.DB,
		WA:           d.WA,
		Store:        d.Store,
		ConfigCache:  d.ConfigCache,
		CookieName:   d.CookieName,
		SecureCookie: d.SecureCookie,
		CodeLimiter:  codeLimiter,
	}
	notifier := &services.Notify{DB: d.DB, Push: d.Push}
	healthH := &handlers.HealthHandler{DB: d.DB, Notify: notifier}
	partnerH := &handlers.PartnerHandler{DB: d.DB, Notify: notifier}
	adminH := &handlers.AdminHandler{DB: d.DB, ConfigCache: d.ConfigCache, Store: d.Store}
	tagsH := &handlers.TagsHandler{DB: d.DB}
	notifH := &handlers.NotificationHandler{DB: d.DB}
	pushH := &handlers.PushHandler{Push: d.Push}

	mw := &middleware.AuthDeps{
		Store:      d.Store,
		CookieName: d.CookieName,
		DB:         d.DB,
	}

	api := r.Group("/api")
	{
		// Auth — passwordless WebAuthn
		a := api.Group("/auth")
		{
			a.POST("/register/begin", authH.RegisterBegin)
			a.POST("/register/finish", authH.RegisterFinish)
			a.POST("/login/begin", authH.LoginBegin)
			a.POST("/login/finish", authH.LoginFinish)
			a.POST("/login/discoverable/begin", authH.DiscoverableLoginBegin)
			a.POST("/login/discoverable/finish", authH.DiscoverableLoginFinish)
			a.POST("/logout", authH.Logout)
			a.GET("/me", mw.RequireAuth(), authH.Me)
			a.PATCH("/profile", mw.RequireAuth(), authH.PatchProfile)
			a.GET("/last-visits", mw.RequireAuth(), authH.GetLastVisits)
			a.GET("/last-visits/:pack", mw.RequireAuth(), authH.GetPackLastVisit)
			a.PUT("/last-visits/:pack", mw.RequireAuth(), authH.PutPackLastVisit)
			a.DELETE("/last-visits/:pack", mw.RequireAuth(), authH.DeletePackLastVisit)
			a.GET("/doctor-questions", mw.RequireAuth(), authH.GetDoctorQuestions)
			a.PUT("/doctor-questions", mw.RequireAuth(), authH.PutDoctorQuestions)
			a.PATCH("/devices/:credId", mw.RequireAuth(), authH.RenameDevice)
			a.DELETE("/devices/:credId", mw.RequireAuth(), authH.RevokeDevice)
			// Multi-device bootstrap: mint short-lived codes on a trusted device
			a.GET("/device-codes", mw.RequireAuth(), authH.ListDeviceLinkCodes)
			a.POST("/device-codes", mw.RequireAuth(), authH.CreateDeviceLinkCode)
			a.DELETE("/device-codes/:id", mw.RequireAuth(), authH.RevokeDeviceLinkCode)
		}

		// Patient health logs
		logs := api.Group("/logs", mw.RequireAuth())
		{
			logs.POST("", healthH.CreateLog)
			logs.GET("", healthH.ListLogs)
			logs.GET("/export", healthH.ExportLogs)
			logs.GET("/summary", healthH.Summary)
			logs.PATCH("/:id", healthH.UpdateLog)
			logs.DELETE("/:id", healthH.DeleteLog)
		}

		// Active tags + user favourites + user tag packs (must be signed in)
		api.GET("/tags", mw.RequireAuth(), tagsH.ListActive)
		api.GET("/tags/favorites", mw.RequireAuth(), tagsH.GetFavorites)
		api.PUT("/tags/favorites", mw.RequireAuth(), tagsH.PutFavorites)
		api.POST("/tags/favorites/:key", mw.RequireAuth(), tagsH.AddFavorite)
		api.DELETE("/tags/favorites/:key", mw.RequireAuth(), tagsH.RemoveFavorite)
		api.GET("/packs", mw.RequireAuth(), tagsH.ListPacks)
		api.PUT("/packs", mw.RequireAuth(), tagsH.PutPacks)

		// In-app notifications (patient ↔ partner)
		notes := api.Group("/notifications", mw.RequireAuth())
		{
			notes.GET("", notifH.List)
			notes.GET("/unread-count", notifH.UnreadCount)
			notes.POST("/read-all", notifH.MarkAllRead)
			notes.POST("/:id/read", notifH.MarkRead)
		}

		// Web Push (VAPID)
		api.GET("/push/vapid-public-key", pushH.PublicKey) // public; needed before subscribe
		push := api.Group("/push", mw.RequireAuth())
		{
			push.GET("/status", pushH.Status)
			push.POST("/status", pushH.DeviceStatus)
			push.POST("/subscribe", pushH.Subscribe)
			push.DELETE("/subscribe", pushH.Unsubscribe)
		}

		// Partner mode
		partner := api.Group("/partner", mw.RequireAuth())
		{
			partner.GET("/patients", partnerH.ListPatients)
			partner.POST("/grant", partnerH.GrantAccess)
			partner.GET("/granted", partnerH.ListGranted)
			partner.DELETE("/grant/:partnerId", partnerH.RevokeGrant)
			partner.GET("/patients/:id/logs", partnerH.PatientLogs)
			partner.GET("/patients/:id/tags", partnerH.PatientTags)
			partner.POST("/patients/:id/observations", partnerH.CreateObservation)
			partner.PATCH("/patients/:id/observations/:obsId", partnerH.UpdateObservation)
			partner.DELETE("/patients/:id/observations/:obsId", partnerH.DeleteObservation)
		}

		// Admin workspace
		admin := api.Group("/admin", mw.RequireAuth(), mw.RequireAdmin())
		{
			admin.GET("/backup", adminH.DownloadBackup)
			admin.GET("/config", adminH.GetConfig)
			admin.PUT("/config", adminH.PutConfig)
			admin.GET("/users", adminH.ListUsers)
			admin.PATCH("/users/:id", adminH.PatchUser)
			admin.DELETE("/users/:id/credentials/:credId", adminH.RevokeCredential)
			admin.GET("/invites", adminH.ListInvites)
			admin.POST("/invites", adminH.CreateInvite)
			admin.PATCH("/invites/:id", adminH.PatchInvite)
			admin.GET("/tags", adminH.ListTagsAdmin)
			admin.POST("/tags", adminH.CreateTag)
			admin.POST("/tags/apply-recommended", adminH.ApplyRecommendedTagOrder)
			admin.POST("/tags/:id/move", adminH.MoveTag)
			admin.PATCH("/tags/:id", adminH.PatchTag)
			admin.DELETE("/tags/:id", adminH.DeleteTag)
			// Note: GET/PUT /config kept for ops/tests (ALLOW_SIGNUPS); no SPA surface yet
		}

		api.GET("/healthz", func(c *gin.Context) {
			c.JSON(http.StatusOK, gin.H{
				"status":     "ok",
				"service":    "l5s1",
				"version":    version.Version,
				"commit":     version.Commit,
				"build_time": version.BuildTime,
			})
		})
		api.GET("/version", func(c *gin.Context) {
			c.Header("Cache-Control", "no-store")
			c.JSON(http.StatusOK, gin.H{
				"version":    version.Version,
				"commit":     version.Commit,
				"build_time": version.BuildTime,
				"display":    version.String(),
			})
		})
	}

	// Static SPA / PWA
	if d.FrontendDir != "" {
		abs, err := filepath.Abs(d.FrontendDir)
		if err == nil {
			if st, err := os.Stat(abs); err == nil && st.IsDir() {
				frontendFS := os.DirFS(abs)

				// HTML, service worker, manifest, JS, and CSS must always revalidate
				// so Safari/WebKit never mixes stale and new app files across deploys.
				revalidate := r.Group("", cacheControl("no-cache"))
				revalidate.Static("/css", filepath.Join(abs, "css"))
				revalidate.Static("/js", filepath.Join(abs, "js"))
				revalidate.StaticFile("/manifest.webmanifest", filepath.Join(abs, "manifest.webmanifest"))
				swHandler := serveServiceWorker(frontendFS)
				revalidate.GET("/sw.js", swHandler)
				revalidate.HEAD("/sw.js", swHandler)
				indexHandler := func(c *gin.Context) {
					c.File(filepath.Join(abs, "index.html"))
				}
				// "/" is the public entry point: signed-out visitors without a
				// deep link get the landing page; everyone else gets the app.
				rootHandler := func(c *gin.Context) {
					// Same URL, two documents: caches must key on the cookie.
					c.Header("Vary", "Cookie")
					if wantsLanding(c, d.Store, d.CookieName) {
						c.File(filepath.Join(abs, "landing.html"))
						return
					}
					indexHandler(c)
				}
				revalidate.GET("/", rootHandler)
				revalidate.HEAD("/", rootHandler)
				// /app always serves the SPA shell (sign-in screen when signed out).
				revalidate.GET("/app", indexHandler)
				revalidate.HEAD("/app", indexHandler)
				// Public legal pages: static, no auth, same document for everyone.
				// (gin redirects /privacy/ and /terms/ to the canonical paths.)
				for route, file := range map[string]string{
					"/privacy": "privacy.html",
					"/terms":   "terms.html",
				} {
					page := filepath.Join(abs, file)
					legalHandler := func(c *gin.Context) { c.File(page) }
					revalidate.GET(route, legalHandler)
					revalidate.HEAD(route, legalHandler)
				}

				// Icons and images may keep longer caching (only on 2xx/304 responses).
				longCache := r.Group("", successCacheControl("public, max-age=86400"))
				longCache.Static("/assets", filepath.Join(abs, "assets"))
				longCache.StaticFile("/favicon.ico", filepath.Join(abs, "favicon.ico"))
				longCache.StaticFile("/favicon.png", filepath.Join(abs, "assets/brand/app-icon-192.png"))
				longCache.StaticFile("/apple-touch-icon.png", filepath.Join(abs, "assets/brand/app-icon-192.png"))

				// SPA fallback for non-API paths
				r.NoRoute(func(c *gin.Context) {
					if len(c.Request.URL.Path) >= 4 && c.Request.URL.Path[:4] == "/api" {
						c.JSON(http.StatusNotFound, gin.H{"error": "not found"})
						return
					}
					c.Header("Cache-Control", "no-cache")
					c.File(filepath.Join(abs, "index.html"))
				})
			}
		}
	}

	return r
}

// wantsLanding reports whether GET / should show the landing page: no query
// string (invite links, ?mode= push taps and similar deep links carry one) and
// no valid session cookie. URL fragments never reach the server; landing.js
// forwards those to /app in the browser.
func wantsLanding(c *gin.Context, store *auth.Store, cookieName string) bool {
	if c.Request.URL.RawQuery != "" {
		return false
	}
	if store == nil {
		return true
	}
	token, err := c.Cookie(cookieName)
	if err != nil || token == "" {
		return true
	}
	_, ok := store.GetAppSession(token)
	return !ok
}

const swBuildPlaceholder = "__L5S1_BUILD__"

// serveServiceWorker serves frontend/sw.js with the build-derived cache key
// stamped into the script so every release/commit produces a distinct cache
// name and byte-different SW file automatically.
func serveServiceWorker(frontendFS fs.FS) gin.HandlerFunc {
	return func(c *gin.Context) {
		raw, err := fs.ReadFile(frontendFS, "sw.js")
		if err != nil {
			c.Status(http.StatusNotFound)
			return
		}
		rendered := strings.ReplaceAll(string(raw), swBuildPlaceholder, version.CacheKey())
		body := []byte(rendered)
		sum := sha256.Sum256(body)
		etag := `"` + hex.EncodeToString(sum[:8]) + `"`

		c.Header("Content-Type", "application/javascript; charset=utf-8")
		c.Header("Cache-Control", "no-cache")
		c.Header("ETag", etag)

		if etagMatches(c.GetHeader("If-None-Match"), etag) {
			c.Status(http.StatusNotModified)
			return
		}
		if c.Request.Method == http.MethodHead {
			c.Header("Content-Length", strconv.Itoa(len(body)))
			c.Status(http.StatusOK)
			return
		}
		c.Data(http.StatusOK, "application/javascript; charset=utf-8", body)
	}
}

func etagMatches(header, etag string) bool {
	header = strings.TrimSpace(header)
	if header == "" {
		return false
	}
	if header == "*" {
		return true
	}
	for _, part := range strings.Split(header, ",") {
		tag := strings.TrimSpace(part)
		tag = strings.TrimPrefix(tag, "W/")
		if tag == etag {
			return true
		}
	}
	return false
}

func cacheControl(value string) gin.HandlerFunc {
	return func(c *gin.Context) {
		c.Header("Cache-Control", value)
		c.Next()
	}
}

type statusCacheWriter struct {
	gin.ResponseWriter
	cacheControl string
}

func (w *statusCacheWriter) applyIfSuccess() {
	if w.Written() {
		return
	}
	if w.Status() < 400 && w.Header().Get("Cache-Control") == "" {
		w.Header().Set("Cache-Control", w.cacheControl)
	}
}

func (w *statusCacheWriter) WriteHeaderNow() {
	w.applyIfSuccess()
	w.ResponseWriter.WriteHeaderNow()
}

func (w *statusCacheWriter) Write(b []byte) (int, error) {
	w.applyIfSuccess()
	return w.ResponseWriter.Write(b)
}

func (w *statusCacheWriter) WriteString(s string) (int, error) {
	w.applyIfSuccess()
	return w.ResponseWriter.WriteString(s)
}

func successCacheControl(value string) gin.HandlerFunc {
	return func(c *gin.Context) {
		w := &statusCacheWriter{
			ResponseWriter: c.Writer,
			cacheControl:   value,
		}
		c.Writer = w
		c.Next()
		w.applyIfSuccess()
	}
}

// corsMiddleware allows cross-origin requests only from configured origins
// (the WebAuthn RP origins). Unknown origins get no CORS headers, so the
// browser blocks the response; same-origin requests (no Origin header)
// pass through untouched.
func corsMiddleware(allowed []string) gin.HandlerFunc {
	set := make(map[string]struct{}, len(allowed))
	for _, o := range allowed {
		o = strings.TrimSpace(o)
		if o != "" {
			set[o] = struct{}{}
		}
	}
	return func(c *gin.Context) {
		origin := c.GetHeader("Origin")
		if origin != "" {
			if _, ok := set[origin]; ok {
				c.Header("Access-Control-Allow-Origin", origin)
				c.Header("Vary", "Origin")
				c.Header("Access-Control-Allow-Credentials", "true")
				c.Header("Access-Control-Allow-Headers", "Content-Type, Authorization")
				c.Header("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
			}
			if c.Request.Method == http.MethodOptions {
				c.AbortWithStatus(http.StatusNoContent)
				return
			}
		}
		c.Next()
	}
}

// securityHeaders sets baseline hardening headers on every response.
func securityHeaders() gin.HandlerFunc {
	return func(c *gin.Context) {
		c.Header("X-Content-Type-Options", "nosniff")
		c.Header("X-Frame-Options", "DENY")
		c.Header("Referrer-Policy", "strict-origin-when-cross-origin")
		// script-src 'self' requires no inline JS — the service worker
		// registration lives in /js/register-sw.js.
		c.Header("Content-Security-Policy",
			"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "+
				"img-src 'self' data:; connect-src 'self'; manifest-src 'self'; worker-src 'self'")
		c.Next()
	}
}
