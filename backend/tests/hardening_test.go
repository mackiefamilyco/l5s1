package tests

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/glebarez/sqlite"
	"github.com/l5s1/health-registry/internal/auth"
	"github.com/l5s1/health-registry/internal/models"
	"github.com/l5s1/health-registry/internal/router"
	"github.com/l5s1/health-registry/internal/services"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

type env struct {
	db    *gorm.DB
	store *auth.Store
	cache *services.ConfigCache
	push  *services.Push
	r     *gin.Engine
}

func newEnv(t *testing.T, proxies []string) *env {
	t.Helper()
	gin.SetMode(gin.TestMode)
	db := openTestDB(t)
	store := auth.NewStore()
	store.AttachDB(db)
	push := services.NewPush(db) // generates + stores VAPID keys first
	cache, err := services.NewConfigCache(db)
	require.NoError(t, err)
	wa, err := auth.NewWebAuthn("L5S1", "localhost", []string{"http://localhost:8080"})
	require.NoError(t, err)
	r := router.New(router.Deps{DB: db, WA: wa, Store: store, ConfigCache: cache, Push: push,
		CookieName: "l5s1_session", TrustedProxies: proxies})
	return &env{db, store, cache, push, r}
}

func (e *env) user(t *testing.T, name, role string) models.User {
	u := models.User{Username: name, Email: name + "@t.test", DisplayName: name, Role: role, IsActive: true}
	require.NoError(t, e.db.Create(&u).Error)
	return u
}

func (e *env) login(t *testing.T, u models.User, credHex string) string {
	tok, err := e.store.CreateAppSession(u.ID, u.Username, u.Role, credHex)
	require.NoError(t, err)
	return tok
}

func (e *env) do(method, path, token, body string, hdr map[string]string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		req.AddCookie(&http.Cookie{Name: "l5s1_session", Value: token})
	}
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	w := httptest.NewRecorder()
	e.r.ServeHTTP(w, req)
	return w
}

func TestAdminConfigRedactsSecretsOnGetAndPut(t *testing.T) {
	e := newEnv(t, nil)
	admin := e.user(t, "adm", models.RoleAdmin)
	tok := e.login(t, admin, "")
	var real string
	require.NoError(t, e.db.Raw("SELECT value FROM app_configs WHERE key = ?", models.ConfigVAPIDPrivate).Row().Scan(&real))
	require.NotEmpty(t, real)

	check := func(w *httptest.ResponseRecorder) map[string]string {
		require.Equal(t, 200, w.Code, w.Body.String())
		require.NotContains(t, w.Body.String(), real)
		var resp struct{ Config map[string]string }
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &resp))
		require.Equal(t, "[redacted]", resp.Config[models.ConfigVAPIDPrivate])
		return resp.Config
	}
	check(e.do("GET", "/api/admin/config", tok, "", nil))

	// Echoing the placeholder back (plus a real change) keeps the secret intact.
	cfg := check(e.do("PUT", "/api/admin/config", tok, `{"VAPID_PRIVATE_KEY":"[redacted]","ALLOW_SIGNUPS":"true"}`, nil))
	require.Equal(t, "true", cfg["ALLOW_SIGNUPS"])
	var after string
	require.NoError(t, e.db.Raw("SELECT value FROM app_configs WHERE key = ?", models.ConfigVAPIDPrivate).Row().Scan(&after))
	require.Equal(t, real, after)

	// A genuinely new secret value is stored but still never echoed.
	w := e.do("PUT", "/api/admin/config", tok, `{"VAPID_PRIVATE_KEY":"brand-new-secret"}`, nil)
	require.Equal(t, 200, w.Code)
	require.NotContains(t, w.Body.String(), "brand-new-secret")
	v, _ := e.cache.Get(models.ConfigVAPIDPrivate)
	require.Equal(t, "brand-new-secret", v)
}

func TestRevokeDeviceEndsThatPasskeysSessions(t *testing.T) {
	e := newEnv(t, nil)
	u := e.user(t, "multi", models.RolePatient)
	a := auth.FakeCredentialForTests(u.ID, "Phone", 0x41, 0)
	b := auth.FakeCredentialForTests(u.ID, "Laptop", 0x42, 0)
	require.NoError(t, e.db.Create(&a).Error)
	require.NoError(t, e.db.Create(&b).Error)
	aHex, bHex := auth.EncodeCredentialIDHex(a.ID), auth.EncodeCredentialIDHex(b.ID)

	tokA := e.login(t, u, aHex)
	tokB := e.login(t, u, bHex) // the caller (laptop)
	other := e.user(t, "other", models.RolePatient)
	tokOther := e.login(t, other, aHex)

	w := e.do("DELETE", "/api/auth/devices/"+aHex, tokB, "", nil)
	require.Equal(t, 200, w.Code, w.Body.String())

	_, ok := e.store.GetAppSession(tokA)
	require.False(t, ok, "session made with revoked passkey must end")
	_, ok = e.store.GetAppSession(tokB)
	require.True(t, ok, "caller's own session survives")
	_, ok = e.store.GetAppSession(tokOther)
	require.True(t, ok, "other users untouched")
	require.Equal(t, 401, e.do("GET", "/api/auth/me", tokA, "", nil).Code)
}

func TestAdminRevokeCredentialEndsSessions(t *testing.T) {
	e := newEnv(t, nil)
	admin := e.user(t, "adm2", models.RoleAdmin)
	adminTok := e.login(t, admin, "")
	u := e.user(t, "victim", models.RolePatient)
	a := auth.FakeCredentialForTests(u.ID, "Phone", 0x51, 0)
	b := auth.FakeCredentialForTests(u.ID, "Tablet", 0x52, 0)
	require.NoError(t, e.db.Create(&a).Error)
	require.NoError(t, e.db.Create(&b).Error)
	aHex, bHex := auth.EncodeCredentialIDHex(a.ID), auth.EncodeCredentialIDHex(b.ID)
	tokA, tokB, tokLegacy := e.login(t, u, aHex), e.login(t, u, bHex), e.login(t, u, "")

	w := e.do("DELETE", "/api/admin/users/"+u.ID+"/credentials/"+aHex, adminTok, "", nil)
	require.Equal(t, 200, w.Code, w.Body.String())
	_, ok := e.store.GetAppSession(tokA)
	require.False(t, ok)
	_, ok = e.store.GetAppSession(tokLegacy)
	require.False(t, ok, "sessions without a recorded credential can't be attributed and end too")
	_, ok = e.store.GetAppSession(tokB)
	require.True(t, ok, "session from a different passkey survives")
}

func TestTrustedProxiesClientIP(t *testing.T) {
	gin.SetMode(gin.TestMode)
	build := func(proxies []string) *gin.Engine {
		e := newEnv(t, proxies)
		e.r.GET("/_ip", func(c *gin.Context) { c.String(200, c.ClientIP()) })
		return e.r
	}
	get := func(r *gin.Engine, remote, xff string) string {
		req := httptest.NewRequest("GET", "/_ip", nil)
		req.RemoteAddr = remote
		req.Header.Set("X-Forwarded-For", xff)
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		return w.Body.String()
	}
	r := build(nil) // built-in defaults
	require.Equal(t, "203.0.113.9", get(r, "203.0.113.9:4000", "1.2.3.4"), "untrusted peer: spoofed XFF ignored")
	require.Equal(t, "1.2.3.4", get(r, "172.18.0.5:4000", "1.2.3.4"), "docker-network proxy: XFF honoured")
	require.Equal(t, "1.2.3.4", get(r, "127.0.0.1:4000", "1.2.3.4"))

	custom := build([]string{"198.51.100.0/24"})
	require.Equal(t, "172.18.0.5", get(custom, "172.18.0.5:4000", "1.2.3.4"), "custom list replaces defaults")
	require.Equal(t, "1.2.3.4", get(custom, "198.51.100.7:4000", "1.2.3.4"))
}

func TestAdminBackupDownload(t *testing.T) {
	e := newEnv(t, nil)
	admin := e.user(t, "bkadm", models.RoleAdmin)
	plain := e.user(t, "bkuser", models.RolePatient)
	require.NoError(t, e.db.Create(&models.HealthLog{UserID: plain.ID, AuthorID: plain.ID, PainLevel: 4, ShortNotes: "backup me"}).Error)

	require.Equal(t, 401, e.do("GET", "/api/admin/backup", "", "", nil).Code)
	require.Equal(t, 403, e.do("GET", "/api/admin/backup", e.login(t, plain, ""), "", nil).Code)
	adminTok := e.login(t, admin, "")
	require.Equal(t, 403, e.do("GET", "/api/admin/backup", adminTok, "", map[string]string{"Sec-Fetch-Site": "cross-site"}).Code)

	w := e.do("GET", "/api/admin/backup", adminTok, "", nil)
	require.Equal(t, 200, w.Code, w.Body.String())
	require.Equal(t, "application/octet-stream", w.Header().Get("Content-Type"))
	require.Equal(t, "no-store", w.Header().Get("Cache-Control"))
	require.Regexp(t, `^attachment; filename="l5s1-backup-\d{4}-\d{2}-\d{2}\.db"$`, w.Header().Get("Content-Disposition"))
	require.True(t, bytes.HasPrefix(w.Body.Bytes(), []byte("SQLite format 3\x00")))

	p := filepath.Join(t.TempDir(), "dl.db")
	require.NoError(t, os.WriteFile(p, w.Body.Bytes(), 0o600))
	snap, err := gorm.Open(sqlite.Open("file:"+p+"?mode=ro"), &gorm.Config{})
	require.NoError(t, err)
	var notes string
	require.NoError(t, snap.Raw("SELECT short_notes FROM health_logs LIMIT 1").Row().Scan(&notes))
	require.Equal(t, "backup me", notes)

	// Spam is throttled; temp copies are cleaned up.
	require.Equal(t, 429, e.do("GET", "/api/admin/backup", adminTok, "", nil).Code)
	left, _ := filepath.Glob(filepath.Join(os.TempDir(), "l5s1-backup-*"))
	require.Empty(t, left)
}

func TestPartnerBothWaysKeepsRoles(t *testing.T) {
	e := newEnv(t, nil)
	tom := e.user(t, "tom", models.RolePatient)
	jess := e.user(t, "jess", models.RolePatient)
	tt, jt := e.login(t, tom, ""), e.login(t, jess, "")
	require.NoError(t, e.db.Create(&models.HealthLog{UserID: tom.ID, AuthorID: tom.ID, PainLevel: 5, ShortNotes: "tom log"}).Error)
	require.NoError(t, e.db.Create(&models.HealthLog{UserID: jess.ID, AuthorID: jess.ID, PainLevel: 2, ShortNotes: "jess log"}).Error)

	require.Equal(t, 201, e.do("POST", "/api/partner/grant", tt, `{"partner_username":"jess","can_write":true}`, nil).Code)
	require.Equal(t, 201, e.do("POST", "/api/partner/grant", jt, `{"partner_username":"tom","can_write":false}`, nil).Code)

	var tomR, jessR models.User
	require.NoError(t, e.db.First(&tomR, "id = ?", tom.ID).Error)
	require.NoError(t, e.db.First(&jessR, "id = ?", jess.ID).Error)
	require.Equal(t, models.RolePatient, tomR.Role)
	require.Equal(t, models.RolePatient, jessR.Role)

	// Each reads the other's timeline; write only where can_write.
	require.Equal(t, 200, e.do("GET", "/api/partner/patients/"+tom.ID+"/logs", jt, "", nil).Code)
	require.Equal(t, 200, e.do("GET", "/api/partner/patients/"+jess.ID+"/logs", tt, "", nil).Code)
	require.Equal(t, 201, e.do("POST", "/api/partner/patients/"+tom.ID+"/observations", jt, `{"short_notes":"hm"}`, nil).Code, "Tom granted Jess write")
	require.Equal(t, 403, e.do("POST", "/api/partner/patients/"+jess.ID+"/observations", tt, `{"short_notes":"hm"}`, nil).Code, "Jess granted Tom read-only")

	// Self-grant refused; grants always concern the caller's own logs.
	require.Equal(t, 400, e.do("POST", "/api/partner/grant", tt, `{"partner_username":"tom"}`, nil).Code)

	// List + revoke what I granted.
	w := e.do("GET", "/api/partner/granted", tt, "", nil)
	require.Equal(t, 200, w.Code)
	require.Contains(t, w.Body.String(), `"username":"jess"`)
	require.Equal(t, 200, e.do("DELETE", "/api/partner/grant/"+jess.ID, tt, "", nil).Code)
	require.Equal(t, 403, e.do("GET", "/api/partner/patients/"+tom.ID+"/logs", jt, "", nil).Code)
	require.Equal(t, 404, e.do("DELETE", "/api/partner/grant/"+jess.ID, tt, "", nil).Code)
	// Jess's grant to Tom is untouched by Tom's revoke.
	require.Equal(t, 200, e.do("GET", "/api/partner/patients/"+jess.ID+"/logs", tt, "", nil).Code)
}

func TestLegacyPartnerRoleUserCanStillGrantAndView(t *testing.T) {
	e := newEnv(t, nil)
	flipped := e.user(t, "flipped", models.RolePartner) // left alone by the migration
	other := e.user(t, "other2", models.RolePatient)
	ft := e.login(t, flipped, "")
	require.Equal(t, 201, e.do("POST", "/api/partner/grant", ft, `{"partner_username":"other2","can_write":true}`, nil).Code)
	require.NoError(t, e.db.Create(&models.PartnerAccess{PatientID: other.ID, PartnerID: flipped.ID, CanWrite: true}).Error)
	require.Equal(t, 200, e.do("GET", "/api/partner/patients/"+other.ID+"/logs", ft, "", nil).Code)
}

func TestPushDispatchIsAsyncAndSurvivesPanic(t *testing.T) {
	db := openTestDB(t)
	p := services.NewPush(db)
	u := models.User{Username: "pu", Email: "pu@t.test", DisplayName: "PU", Role: models.RolePatient, IsActive: true}
	require.NoError(t, db.Create(&u).Error)
	require.NoError(t, p.UpsertSubscription(u.ID, "https://push.example/x", "k", "a", "ua"))

	release := make(chan struct{})
	var sent atomic.Int32
	p.SetSender(func(sub models.PushSubscription, body []byte) {
		<-release // blocks until the test lets it finish
		sent.Add(1)
	})
	start := time.Now()
	p.SendToUserAsync(u.ID, services.PushPayload{Title: "t"})
	require.Less(t, time.Since(start), time.Second, "caller must not wait for the sender")
	require.Equal(t, int32(0), sent.Load())
	close(release)
	p.Wait()
	require.Equal(t, int32(1), sent.Load())

	p.SetSender(func(models.PushSubscription, []byte) { panic("boom") })
	p.SendToUserAsync(u.ID, services.PushPayload{Title: "t"})
	p.Wait() // returns: panic recovered, process alive
}

func TestSavingLogDoesNotWaitOnPush(t *testing.T) {
	e := newEnv(t, nil)
	pat := e.user(t, "ppat", models.RolePatient)
	par := e.user(t, "ppar", models.RolePatient)
	require.NoError(t, e.db.Create(&models.PartnerAccess{PatientID: pat.ID, PartnerID: par.ID}).Error)
	require.NoError(t, e.push.UpsertSubscription(par.ID, "https://push.example/par", "k", "a", "ua"))
	block := make(chan struct{})
	e.push.SetSender(func(models.PushSubscription, []byte) { <-block })
	defer func() { close(block); e.push.Wait() }()

	done := make(chan int, 1)
	go func() {
		w := e.do("POST", "/api/logs", e.login(t, pat, ""), `{"pain_level":4,"short_notes":"x","tags":"left"}`, nil)
		done <- w.Code
	}()
	select {
	case code := <-done:
		require.Less(t, code, 300)
	case <-time.After(3 * time.Second):
		t.Fatal("log save blocked on push delivery")
	}
}

func TestPushPreviewTruncationIsRuneSafe(t *testing.T) {
	emoji := strings.Repeat("🙂", 200)
	got := services.Ellipsize(emoji, 80)
	require.True(t, utf8Valid(got))
	require.Equal(t, 80, len([]rune(got)))
	require.True(t, strings.HasSuffix(got, "…"))
	require.Equal(t, "short", services.Ellipsize("short", 80))
	jp := strings.Repeat("痛", 130)
	require.True(t, utf8Valid(services.Ellipsize(jp, 120)))
	require.Equal(t, 120, len([]rune(services.Ellipsize(jp, 120))))
	require.Equal(t, strings.Repeat("é", 5), services.TruncateRunes(strings.Repeat("é", 9), 5))

	// End to end through Notify: multibyte note never produces invalid UTF-8.
	db := openTestDB(t)
	pat := models.User{Username: "np", Email: "np@t.test", DisplayName: "NP", Role: models.RolePatient, IsActive: true}
	par := models.User{Username: "nq", Email: "nq@t.test", DisplayName: "NQ", Role: models.RolePatient, IsActive: true}
	require.NoError(t, db.Create(&pat).Error)
	require.NoError(t, db.Create(&par).Error)
	require.NoError(t, db.Create(&models.PartnerAccess{PatientID: pat.ID, PartnerID: par.ID}).Error)
	n := &services.Notify{DB: db}
	n.PatientLoggedIn(pat.ID, models.HealthLog{UserID: pat.ID, PainLevel: 3, ShortNotes: emoji})
	n.ObservationAdded(pat.ID, par.ID, models.HealthLog{ShortNotes: emoji})
	var rows []models.Notification
	require.NoError(t, db.Find(&rows).Error)
	require.Len(t, rows, 2)
	for _, r := range rows {
		require.True(t, utf8Valid(r.Body), r.Kind)
	}
}

func utf8Valid(s string) bool { return strings.ToValidUTF8(s, "") == s }
