package tests

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/l5s1/health-registry/internal/auth"
	"github.com/l5s1/health-registry/internal/router"
	"github.com/l5s1/health-registry/internal/services"
	"github.com/l5s1/health-registry/internal/version"
	"github.com/stretchr/testify/require"
)

func newStaticEnv(t *testing.T) *gin.Engine {
	t.Helper()
	gin.SetMode(gin.TestMode)
	db := openTestDB(t)
	store := auth.NewStore()
	store.AttachDB(db)
	push := services.NewPush(db)
	cache, err := services.NewConfigCache(db)
	require.NoError(t, err)
	wa, err := auth.NewWebAuthn("L5S1", "localhost", []string{"http://localhost:8080"})
	require.NoError(t, err)
	return router.New(router.Deps{
		DB:          db,
		WA:          wa,
		Store:       store,
		ConfigCache: cache,
		Push:        push,
		CookieName:  "l5s1_session",
		FrontendDir: filepath.Join("..", "..", "frontend"),
	})
}

func assertSecurityHeaders(t *testing.T, h http.Header) {
	t.Helper()
	require.Equal(t, "nosniff", h.Get("X-Content-Type-Options"))
	require.Equal(t, "DENY", h.Get("X-Frame-Options"))
	require.Equal(t, "strict-origin-when-cross-origin", h.Get("Referrer-Policy"))
	csp := h.Get("Content-Security-Policy")
	require.Contains(t, csp, "default-src 'self'")
	require.Contains(t, csp, "script-src 'self'")
	require.Contains(t, csp, "worker-src 'self'")
}

func TestStaticCacheControlAndSecurityHeaders(t *testing.T) {
	r := newStaticEnv(t)

	noCachePaths := []string{
		"/",
		"/some-spa-route",
		"/sw.js",
		"/manifest.webmanifest",
		"/js/app.js",
		"/js/patient.js",
		"/js/version-guard.js",
		"/css/app.css",
		"/css/polish.css",
	}
	for _, p := range noCachePaths {
		t.Run("no-cache "+p, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, p, nil)
			w := httptest.NewRecorder()
			r.ServeHTTP(w, req)
			require.Equal(t, http.StatusOK, w.Code, "path %s", p)
			require.Equal(t, "no-cache", w.Header().Get("Cache-Control"), "path %s", p)
			assertSecurityHeaders(t, w.Header())
		})
	}

	// HEAD on / and /sw.js also returns no-cache.
	for _, p := range []string{"/", "/sw.js"} {
		req := httptest.NewRequest(http.MethodHead, p, nil)
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		require.Equal(t, http.StatusOK, w.Code, "HEAD %s", p)
		require.Equal(t, "no-cache", w.Header().Get("Cache-Control"), "HEAD %s", p)
		assertSecurityHeaders(t, w.Header())
	}

	// Icons and images keep longer caching.
	longCachePaths := []string{
		"/assets/brand/app-icon-192.png",
		"/assets/brand/favicon.svg",
		"/favicon.png",
		"/favicon.ico",
		"/apple-touch-icon.png",
	}
	for _, p := range longCachePaths {
		t.Run("long-cache "+p, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, p, nil)
			w := httptest.NewRecorder()
			r.ServeHTTP(w, req)
			require.Equal(t, http.StatusOK, w.Code, "path %s", p)
			cc := w.Header().Get("Cache-Control")
			require.Contains(t, cc, "max-age=", "path %s", p)
			require.NotContains(t, cc, "no-cache", "path %s", p)
			assertSecurityHeaders(t, w.Header())
		})
	}

	// Missing asset under /assets falls through to SPA NoRoute (no-cache, never long max-age).
	reqMissing := httptest.NewRequest(http.MethodGet, "/assets/does-not-exist.png", nil)
	wMissing := httptest.NewRecorder()
	r.ServeHTTP(wMissing, reqMissing)
	require.Equal(t, "no-cache", wMissing.Header().Get("Cache-Control"))
	require.NotContains(t, wMissing.Header().Get("Cache-Control"), "max-age=")

	// Conditional 304 on an icon preserves the long Cache-Control header.
	wIcon := httptest.NewRecorder()
	r.ServeHTTP(wIcon, httptest.NewRequest(http.MethodGet, "/assets/brand/app-icon-192.png", nil))
	lastMod := wIcon.Header().Get("Last-Modified")
	require.NotEmpty(t, lastMod)
	req304 := httptest.NewRequest(http.MethodGet, "/assets/brand/app-icon-192.png", nil)
	req304.Header.Set("If-Modified-Since", lastMod)
	wIcon304 := httptest.NewRecorder()
	r.ServeHTTP(wIcon304, req304)
	require.Equal(t, http.StatusNotModified, wIcon304.Code)
	require.Contains(t, wIcon304.Header().Get("Cache-Control"), "max-age=")

	// /api/version must not be cached and still returns expected JSON.
	reqVer := httptest.NewRequest(http.MethodGet, "/api/version", nil)
	wVer := httptest.NewRecorder()
	r.ServeHTTP(wVer, reqVer)
	require.Equal(t, http.StatusOK, wVer.Code)
	require.Equal(t, "no-store", wVer.Header().Get("Cache-Control"))
	var payload map[string]string
	require.NoError(t, json.Unmarshal(wVer.Body.Bytes(), &payload))
	require.Equal(t, version.Version, payload["version"])
	require.Equal(t, version.Commit, payload["commit"])

	// Unknown /api/* routes still return JSON 404 (not index.html).
	reqAPI404 := httptest.NewRequest(http.MethodGet, "/api/nope", nil)
	wAPI404 := httptest.NewRecorder()
	r.ServeHTTP(wAPI404, reqAPI404)
	require.Equal(t, http.StatusNotFound, wAPI404.Code)
	require.Contains(t, wAPI404.Header().Get("Content-Type"), "application/json")
}

func TestServiceWorkerBuildStampingAndETag(t *testing.T) {
	oldV, oldC := version.Version, version.Commit
	t.Cleanup(func() { version.Version, version.Commit = oldV, oldC })

	r := newStaticEnv(t)

	version.Version = "0.0.1-beta.37"
	version.Commit = "aaa1111"

	w1 := httptest.NewRecorder()
	r.ServeHTTP(w1, httptest.NewRequest(http.MethodGet, "/sw.js", nil))
	require.Equal(t, http.StatusOK, w1.Code)
	require.Equal(t, "no-cache", w1.Header().Get("Cache-Control"))
	require.Contains(t, w1.Header().Get("Content-Type"), "application/javascript")
	require.NotContains(t, w1.Body.String(), "__L5S1_BUILD__")
	require.Contains(t, w1.Body.String(), "0.0.1-beta.37-aaa1111")
	etag1 := w1.Header().Get("ETag")
	require.NotEmpty(t, etag1)

	// Conditional request with matching ETag returns 304 Not Modified with no-cache.
	req304 := httptest.NewRequest(http.MethodGet, "/sw.js", nil)
	req304.Header.Set("If-None-Match", etag1)
	w304 := httptest.NewRecorder()
	r.ServeHTTP(w304, req304)
	require.Equal(t, http.StatusNotModified, w304.Code)
	require.Equal(t, "no-cache", w304.Header().Get("Cache-Control"))
	require.Equal(t, etag1, w304.Header().Get("ETag"))

	// New commit produces a distinct cache key and distinct ETag (200 OK).
	version.Commit = "bbb2222"
	reqNew := httptest.NewRequest(http.MethodGet, "/sw.js", nil)
	reqNew.Header.Set("If-None-Match", etag1)
	w2 := httptest.NewRecorder()
	r.ServeHTTP(w2, reqNew)
	require.Equal(t, http.StatusOK, w2.Code)
	require.Contains(t, w2.Body.String(), "0.0.1-beta.37-bbb2222")
	etag2 := w2.Header().Get("ETag")
	require.NotEmpty(t, etag2)
	require.NotEqual(t, etag1, etag2)
}
