package tests

import (
	"net/http"
	"regexp"
	"testing"

	"github.com/stretchr/testify/require"
)

var placeholderRE = regexp.MustCompile(`\[[^\]]*\]`)

func TestLegalPagesServed(t *testing.T) {
	r, store := newLandingEnv(t)
	tok, err := store.CreateAppSession("u1", "tom", "patient", "")
	require.NoError(t, err)

	const crowdsec = "Our security software, CrowdSec, may share IP addresses flagged for abusive behavior with CrowdSec's community blocklist."
	pages := map[string][]string{
		"/privacy": {"privacy@steadyharden.com", "December 20, 2026", "30 days"},
		"/terms":   {"privacy@steadyharden.com", "December 20, 2026", "30 days", "$100"},
	}
	for path, wants := range pages {
		for _, cookie := range []string{"", tok} {
			w := get(r, http.MethodGet, path, cookie)
			require.Equal(t, http.StatusOK, w.Code, path)
			require.Contains(t, w.Header().Get("Content-Type"), "text/html", path)
			require.Equal(t, "no-cache", w.Header().Get("Cache-Control"), path)
			assertSecurityHeaders(t, w.Header())
			body := w.Body.String()
			for _, s := range wants {
				require.Contains(t, body, s, path)
			}
			require.NotContains(t, body, "DRAFT", path)
			require.NotContains(t, body, "<style", path)
			require.False(t, placeholderRE.MatchString(body), path)
			require.NotContains(t, body, appMarker, path)
			require.NotContains(t, body, landingMarker, path)
		}
		h := get(r, http.MethodHead, path, "")
		require.Equal(t, http.StatusOK, h.Code, path)
		require.Contains(t, h.Header().Get("Content-Type"), "text/html", path)
		assertSecurityHeaders(t, h.Header())
	}
	body := get(r, http.MethodGet, "/privacy", "").Body.String()
	require.Contains(t, body, crowdsec)
}

func TestLegalTrailingSlashRedirects(t *testing.T) {
	r, _ := newLandingEnv(t)
	for _, p := range []string{"/privacy", "/terms"} {
		w := get(r, http.MethodGet, p+"/", "")
		require.Contains(t, []int{http.StatusMovedPermanently, http.StatusPermanentRedirect}, w.Code)
		require.Equal(t, p, w.Header().Get("Location"))
	}
}
