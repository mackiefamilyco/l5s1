// Package version holds build-time identity for L5S1.
// Values are injected via -ldflags at release builds.
package version

import "strings"

// Version is the semver-ish product version (e.g. 0.0.1-beta.36).
var Version = "0.0.1-beta.39"

// Commit is the short git SHA when built from CI; empty for local.
var Commit = "dev"

// BuildTime is RFC3339 UTC when the binary was built.
var BuildTime = "unknown"

// String returns a human-readable version line.
// Examples: "v0.0.1-beta.36" (local) or "v0.0.1-beta.36+167ff35" (CI).
// Version must NOT already include the commit — that produced doubled
// strings like "v0.0.1-beta.36-g167ff35+167ff35".
func String() string {
	if Commit == "" || Commit == "dev" {
		return "v" + Version
	}
	return "v" + Version + "+" + Commit
}

// CacheKey returns a safe, build-derived identifier for the PWA service worker
// cache name (e.g. "0.0.1-beta.36-167ff35" or "0.0.1-beta.36-dev").
// Only ASCII letters, digits, dots, underscores, and hyphens are kept so the
// result is always safe to embed inside a JS string literal.
func CacheKey() string {
	v := sanitizeCachePart(Version)
	if v == "" {
		v = "0.0.0-dev"
	}
	c := sanitizeCachePart(Commit)
	if c == "" {
		c = "dev"
	}
	return v + "-" + c
}

func sanitizeCachePart(s string) string {
	var b strings.Builder
	for _, r := range strings.TrimSpace(s) {
		switch {
		case (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') ||
			(r >= '0' && r <= '9') || r == '.' || r == '_' || r == '-':
			b.WriteRune(r)
		default:
			b.WriteByte('-')
		}
	}
	return strings.Trim(b.String(), "-")
}
