package router

import (
	"log"
	"net/http"
	"os"
	"path/filepath"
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

		// Active tags + user tag packs (must be signed in)
		api.GET("/tags", mw.RequireAuth(), tagsH.ListActive)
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
				r.Static("/css", filepath.Join(abs, "css"))
				r.Static("/js", filepath.Join(abs, "js"))
				r.Static("/assets", filepath.Join(abs, "assets"))
				r.StaticFile("/manifest.webmanifest", filepath.Join(abs, "manifest.webmanifest"))
				r.StaticFile("/sw.js", filepath.Join(abs, "sw.js"))
				// Apple / common favicon paths
				r.StaticFile("/favicon.png", filepath.Join(abs, "assets/brand/app-icon-192.png"))
				r.StaticFile("/apple-touch-icon.png", filepath.Join(abs, "assets/brand/app-icon-192.png"))
				r.GET("/", func(c *gin.Context) {
					c.File(filepath.Join(abs, "index.html"))
				})
				// SPA fallback for non-API paths
				r.NoRoute(func(c *gin.Context) {
					if len(c.Request.URL.Path) >= 4 && c.Request.URL.Path[:4] == "/api" {
						c.JSON(http.StatusNotFound, gin.H{"error": "not found"})
						return
					}
					c.File(filepath.Join(abs, "index.html"))
				})
			}
		}
	}

	return r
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
