package tests

import (
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/l5s1/health-registry/internal/auth"
	"github.com/l5s1/health-registry/internal/router"
	"github.com/l5s1/health-registry/internal/services"
	"github.com/stretchr/testify/require"
)

const (
	landingMarker = "Log in seconds on a bad day"
	appMarker     = `id="btn-login-discoverable"`
)

func newLandingEnv(t *testing.T) (*gin.Engine, *auth.Store) {
	t.Helper()
	gin.SetMode(gin.TestMode)
	db := openTestDB(t)
	store := auth.NewStore()
	store.AttachDB(db)
	cache, err := services.NewConfigCache(db)
	require.NoError(t, err)
	wa, err := auth.NewWebAuthn("L5S1", "localhost", []string{"http://localhost:8080"})
	require.NoError(t, err)
	r := router.New(router.Deps{
		DB: db, WA: wa, Store: store, ConfigCache: cache,
		Push:        services.NewPush(db),
		CookieName:  "l5s1_session",
		FrontendDir: filepath.Join("..", "..", "frontend"),
	})
	return r, store
}

func get(r *gin.Engine, method, path, cookie string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, nil)
	if cookie != "" {
		req.AddCookie(&http.Cookie{Name: "l5s1_session", Value: cookie})
	}
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	return w
}

func TestRootServesLandingWhenSignedOut(t *testing.T) {
	r, _ := newLandingEnv(t)
	for _, cookie := range []string{"", "not-a-real-session"} {
		w := get(r, http.MethodGet, "/", cookie)
		require.Equal(t, http.StatusOK, w.Code)
		require.Contains(t, w.Body.String(), landingMarker)
		require.NotContains(t, w.Body.String(), appMarker)
		require.Equal(t, "no-cache", w.Header().Get("Cache-Control"))
		require.Contains(t, w.Header().Get("Vary"), "Cookie")
		assertSecurityHeaders(t, w.Header())
	}
	w := get(r, http.MethodHead, "/", "")
	require.Equal(t, http.StatusOK, w.Code)
	require.Equal(t, "no-cache", w.Header().Get("Cache-Control"))
}

func TestRootServesAppWhenSignedIn(t *testing.T) {
	r, store := newLandingEnv(t)
	tok, err := store.CreateAppSession("u1", "tom", "patient", "")
	require.NoError(t, err)
	w := get(r, http.MethodGet, "/", tok)
	require.Equal(t, http.StatusOK, w.Code)
	require.Contains(t, w.Body.String(), appMarker)
	require.NotContains(t, w.Body.String(), landingMarker)
	require.Equal(t, "no-cache", w.Header().Get("Cache-Control"))
	require.Contains(t, w.Header().Get("Vary"), "Cookie")

	// After logout the same cookie falls back to the landing page.
	store.DeleteAppSession(tok)
	w = get(r, http.MethodGet, "/", tok)
	require.Contains(t, w.Body.String(), landingMarker)
}

func TestDeepLinksReachApp(t *testing.T) {
	r, _ := newLandingEnv(t)
	for _, p := range []string{
		"/?invite=1234-5678",
		"/?mode=partner",
		"/?signin=1",
		"/app",
		"/app?invite=12345678",
		"/app/anything",
		"/some-spa-route",
	} {
		w := get(r, http.MethodGet, p, "")
		require.Equal(t, http.StatusOK, w.Code, p)
		require.Contains(t, w.Body.String(), appMarker, p)
		require.NotContains(t, w.Body.String(), landingMarker, p)
		require.Equal(t, "no-cache", w.Header().Get("Cache-Control"), p)
	}
	w := get(r, http.MethodHead, "/app", "")
	require.Equal(t, http.StatusOK, w.Code)
	require.Equal(t, "no-cache", w.Header().Get("Cache-Control"))
}

func TestLandingAssetsAndAPI404(t *testing.T) {
	r, _ := newLandingEnv(t)
	for _, p := range []string{"/css/landing.css", "/js/landing.js", "/js/landing-route.js", "/js/landing-demo.js"} {
		w := get(r, http.MethodGet, p, "")
		require.Equal(t, http.StatusOK, w.Code, p)
		require.Equal(t, "no-cache", w.Header().Get("Cache-Control"), p)
	}
	w := get(r, http.MethodGet, "/api/nope", "")
	require.Equal(t, http.StatusNotFound, w.Code)
	require.Contains(t, w.Header().Get("Content-Type"), "application/json")
	w = get(r, http.MethodGet, "/api/nope", "whatever")
	require.Equal(t, http.StatusNotFound, w.Code)
}

func TestAppShellHasSignInAndWayBack(t *testing.T) {
	r, _ := newLandingEnv(t)
	w := get(r, http.MethodGet, "/app", "")
	body := w.Body.String()
	require.Contains(t, body, `id="btn-login-discoverable"`)
	require.Contains(t, body, `href="/">What is L5S1?`)
}
