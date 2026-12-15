package tests

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/go-webauthn/webauthn/protocol"
	"github.com/go-webauthn/webauthn/protocol/webauthncbor"
	"github.com/go-webauthn/webauthn/protocol/webauthncose"
	"github.com/l5s1/health-registry/internal/auth"
	"github.com/l5s1/health-registry/internal/codes"
	"github.com/l5s1/health-registry/internal/handlers"
	"github.com/l5s1/health-registry/internal/middleware"
	"github.com/l5s1/health-registry/internal/models"
	"github.com/stretchr/testify/require"
)

type testPasskey struct {
	credID []byte
	priv   *ecdsa.PrivateKey
	row    models.Credential
}

func makeTestPasskey(t *testing.T, userID string, device string) testPasskey {
	t.Helper()
	priv, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	require.NoError(t, err)

	pubBytes, err := priv.PublicKey.Bytes()
	require.NoError(t, err)
	require.Len(t, pubBytes, 65) // uncompressed SEC1: 0x04 || X(32) || Y(32)
	xBytes := pubBytes[1:33]
	yBytes := pubBytes[33:65]

	coseKey := webauthncose.EC2PublicKeyData{
		PublicKeyData: webauthncose.PublicKeyData{
			KeyType:   int64(webauthncose.EllipticKey),
			Algorithm: int64(webauthncose.AlgES256),
		},
		Curve:  int64(webauthncose.P256),
		XCoord: xBytes,
		YCoord: yBytes,
	}
	pubCBOR, err := webauthncbor.Marshal(coseKey)
	require.NoError(t, err)

	credID := make([]byte, 16)
	_, err = rand.Read(credID)
	require.NoError(t, err)

	row := models.Credential{
		ID:             credID,
		UserID:         userID,
		PublicKey:      pubCBOR,
		Attestation:    "none",
		SignCount:      0,
		DeviceType:     device,
		AAGUID:         make([]byte, 16),
		UserPresent:    true,
		UserVerified:   true,
		BackupEligible: false,
		BackupState:    false,
	}
	return testPasskey{credID: credID, priv: priv, row: row}
}

func buildAssertionJSON(t *testing.T, rpID, origin, challenge string, credID, userHandle []byte, signKey *ecdsa.PrivateKey, signCount uint32) []byte {
	t.Helper()
	clientData, err := json.Marshal(map[string]any{
		"type":      "webauthn.get",
		"challenge": challenge,
		"origin":    origin,
	})
	require.NoError(t, err)

	rpHash := sha256.Sum256([]byte(rpID))
	authData := make([]byte, 37)
	copy(authData[0:32], rpHash[:])
	authData[32] = 0x05 // UP (0x01) | UV (0x04), BE=0, BS=0
	binary.BigEndian.PutUint32(authData[33:37], signCount)

	cdHash := sha256.Sum256(clientData)
	signed := append(append([]byte{}, authData...), cdHash[:]...)
	digest := sha256.Sum256(signed)
	sig, err := ecdsa.SignASN1(rand.Reader, signKey, digest[:])
	require.NoError(t, err)

	enc := base64.RawURLEncoding.EncodeToString
	payload := map[string]any{
		"id":    enc(credID),
		"rawId": enc(credID),
		"type":  "public-key",
		"response": map[string]any{
			"authenticatorData": enc(authData),
			"clientDataJSON":    enc(clientData),
			"signature":         enc(sig),
			"userHandle":        enc(userHandle),
		},
	}
	b, err := json.Marshal(payload)
	require.NoError(t, err)
	return b
}

func setupDiscoverableAuth(t *testing.T, maxAttempts int) (*gin.Engine, *handlers.AuthHandler, *auth.Store) {
	t.Helper()
	gin.SetMode(gin.TestMode)
	db := openTestDB(t)
	wa, err := auth.NewWebAuthn("L5S1", "localhost", []string{"http://localhost:8080"})
	require.NoError(t, err)
	store := auth.NewStore()
	lim := codes.NewAttemptLimiter(maxAttempts, 15*time.Minute)
	h := &handlers.AuthHandler{
		DB:           db,
		WA:           wa,
		Store:        store,
		ConfigCache:  mustCache(t, db),
		CookieName:   "l5s1_session",
		SecureCookie: false,
		CodeLimiter:  lim,
	}
	mw := &middleware.AuthDeps{Store: store, CookieName: "l5s1_session", DB: db}
	r := gin.New()
	r.POST("/api/auth/login/begin", h.LoginBegin)
	r.POST("/api/auth/login/finish", h.LoginFinish)
	r.POST("/api/auth/login/discoverable/begin", h.DiscoverableLoginBegin)
	r.POST("/api/auth/login/discoverable/finish", h.DiscoverableLoginFinish)
	r.GET("/api/auth/me", mw.RequireAuth(), h.Me)
	return r, h, store
}

func beginDiscoverable(t *testing.T, r *gin.Engine) (challenge string, cerCookie *http.Cookie) {
	t.Helper()
	req := httptest.NewRequest(http.MethodPost, "/api/auth/login/discoverable/begin", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())

	var out struct {
		PublicKey struct {
			Challenge        string `json:"challenge"`
			RPID             string `json:"rpId"`
			AllowCredentials []any  `json:"allowCredentials"`
		} `json:"publicKey"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &out))
	require.NotEmpty(t, out.PublicKey.Challenge)
	require.Equal(t, "localhost", out.PublicKey.RPID)
	require.Empty(t, out.PublicKey.AllowCredentials)

	for _, ck := range w.Result().Cookies() {
		if ck.Name == "l5s1_ceremony" {
			cerCookie = ck
			break
		}
	}
	require.NotNil(t, cerCookie)
	return out.PublicKey.Challenge, cerCookie
}

func TestBeginRegistrationSetsResidentKeyPreferred(t *testing.T) {
	wa, err := auth.NewWebAuthn("L5S1", "localhost", []string{"http://localhost:8080"})
	require.NoError(t, err)
	u := models.User{ID: "u-rk", Username: "rkuser", DisplayName: "RK User", Role: models.RolePatient, IsActive: true}
	opts, _, err := wa.BeginRegistration(auth.NewWAUser(u, nil))
	require.NoError(t, err)
	require.Equal(t, protocol.ResidentKeyRequirementPreferred, opts.Response.AuthenticatorSelection.ResidentKey)
	require.Equal(t, protocol.VerificationPreferred, opts.Response.AuthenticatorSelection.UserVerification)
}

func TestDiscoverableLoginSuccessAndReplayBlocked(t *testing.T) {
	r, h, _ := setupDiscoverableAuth(t, 12)
	user := models.User{
		Username: "tom", Email: "tom@example.test", DisplayName: "Tom",
		Role: models.RolePatient, IsActive: true,
	}
	require.NoError(t, h.DB.Create(&user).Error)
	pk := makeTestPasskey(t, user.ID, "iPhone")
	require.NoError(t, h.DB.Create(&pk.row).Error)

	challenge, cerCookie := beginDiscoverable(t, r)
	assertion := buildAssertionJSON(t, "localhost", "http://localhost:8080", challenge, pk.credID, []byte(user.ID), pk.priv, 5)

	req := httptest.NewRequest(http.MethodPost, "/api/auth/login/discoverable/finish", bytes.NewReader(assertion))
	req.Header.Set("Content-Type", "application/json")
	req.AddCookie(cerCookie)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())

	var resp map[string]any
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &resp))
	require.Equal(t, "authenticated", resp["status"])
	require.Equal(t, user.ID, resp["user_id"])
	require.Equal(t, "tom", resp["username"])
	require.Equal(t, auth.EncodeCredentialIDHex(pk.credID), resp["credential"])

	// Session cookie is issued and authenticates /api/auth/me.
	var sessCookie *http.Cookie
	for _, ck := range w.Result().Cookies() {
		if ck.Name == "l5s1_session" {
			sessCookie = ck
		}
	}
	require.NotNil(t, sessCookie)
	meReq := httptest.NewRequest(http.MethodGet, "/api/auth/me", nil)
	meReq.AddCookie(sessCookie)
	meW := httptest.NewRecorder()
	r.ServeHTTP(meW, meReq)
	require.Equal(t, http.StatusOK, meW.Code)

	// Credential usage updated.
	var updated models.Credential
	require.NoError(t, h.DB.Where("id = ?", pk.credID).First(&updated).Error)
	require.Equal(t, uint32(1), updated.UseCount)
	require.Equal(t, uint32(5), updated.SignCount)
	require.NotNil(t, updated.LastUsedAt)

	// Replay with the same ceremony cookie must fail (ceremony is one-time use).
	replayReq := httptest.NewRequest(http.MethodPost, "/api/auth/login/discoverable/finish", bytes.NewReader(assertion))
	replayReq.Header.Set("Content-Type", "application/json")
	replayReq.AddCookie(cerCookie)
	replayW := httptest.NewRecorder()
	r.ServeHTTP(replayW, replayReq)
	require.Equal(t, http.StatusBadRequest, replayW.Code)
	require.Contains(t, replayW.Body.String(), "ceremony expired or invalid")
}

func TestDiscoverableLoginUnknownCredentialAndNonEnumeration(t *testing.T) {
	r, h, _ := setupDiscoverableAuth(t, 12)
	realUser := models.User{
		Username: "jess", Email: "jess@example.test", DisplayName: "Jessica",
		Role: models.RolePatient, IsActive: true,
	}
	require.NoError(t, h.DB.Create(&realUser).Error)
	realPK := makeTestPasskey(t, realUser.ID, "iPad")
	require.NoError(t, h.DB.Create(&realPK.row).Error)

	// Case 1: completely unknown credential & userHandle
	unknownPK := makeTestPasskey(t, "nonexistent-user-id", "Ghost")
	ch1, ck1 := beginDiscoverable(t, r)
	a1 := buildAssertionJSON(t, "localhost", "http://localhost:8080", ch1, unknownPK.credID, []byte("nonexistent-user-id"), unknownPK.priv, 1)
	req1 := httptest.NewRequest(http.MethodPost, "/api/auth/login/discoverable/finish", bytes.NewReader(a1))
	req1.Header.Set("Content-Type", "application/json")
	req1.AddCookie(ck1)
	w1 := httptest.NewRecorder()
	r.ServeHTTP(w1, req1)
	require.Equal(t, http.StatusUnauthorized, w1.Code)

	// Case 2: real credential + real userHandle, but wrong signing key (bad signature)
	ch2, ck2 := beginDiscoverable(t, r)
	a2 := buildAssertionJSON(t, "localhost", "http://localhost:8080", ch2, realPK.credID, []byte(realUser.ID), unknownPK.priv, 1)
	req2 := httptest.NewRequest(http.MethodPost, "/api/auth/login/discoverable/finish", bytes.NewReader(a2))
	req2.Header.Set("Content-Type", "application/json")
	req2.AddCookie(ck2)
	w2 := httptest.NewRecorder()
	r.ServeHTTP(w2, req2)
	require.Equal(t, http.StatusUnauthorized, w2.Code)

	// Non-enumeration: both responses have identical status and body.
	require.Equal(t, w1.Body.String(), w2.Body.String())
	require.NotContains(t, w1.Body.String(), "detail")
}

func TestDiscoverableLoginInactiveUser(t *testing.T) {
	r, h, _ := setupDiscoverableAuth(t, 12)
	user := models.User{
		Username: "locked", Email: "locked@example.test", DisplayName: "Locked",
		Role: models.RolePatient, IsActive: true,
	}
	require.NoError(t, h.DB.Create(&user).Error)
	require.NoError(t, h.DB.Model(&user).Update("is_active", false).Error)
	pk := makeTestPasskey(t, user.ID, "Phone")
	require.NoError(t, h.DB.Create(&pk.row).Error)

	// Unauthenticated attacker with bad signature cannot tell account is deactivated (401 generic).
	wrongPK := makeTestPasskey(t, user.ID, "Fake")
	ch0, ck0 := beginDiscoverable(t, r)
	a0 := buildAssertionJSON(t, "localhost", "http://localhost:8080", ch0, pk.credID, []byte(user.ID), wrongPK.priv, 1)
	req0 := httptest.NewRequest(http.MethodPost, "/api/auth/login/discoverable/finish", bytes.NewReader(a0))
	req0.Header.Set("Content-Type", "application/json")
	req0.AddCookie(ck0)
	w0 := httptest.NewRecorder()
	r.ServeHTTP(w0, req0)
	require.Equal(t, http.StatusUnauthorized, w0.Code)
	require.NotContains(t, w0.Body.String(), "deactivated")

	// Valid assertion from the deactivated account's own key is refused (403) and issues no session.
	ch, ck := beginDiscoverable(t, r)
	a := buildAssertionJSON(t, "localhost", "http://localhost:8080", ch, pk.credID, []byte(user.ID), pk.priv, 1)
	req := httptest.NewRequest(http.MethodPost, "/api/auth/login/discoverable/finish", bytes.NewReader(a))
	req.Header.Set("Content-Type", "application/json")
	req.AddCookie(ck)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	require.Equal(t, http.StatusForbidden, w.Code)
	require.Contains(t, w.Body.String(), "account deactivated")
	for _, c := range w.Result().Cookies() {
		require.NotEqual(t, "l5s1_session", c.Name)
	}
	// Usage count must not advance for blocked sign-in.
	var cred models.Credential
	require.NoError(t, h.DB.Where("id = ?", pk.credID).First(&cred).Error)
	require.Equal(t, uint32(0), cred.UseCount)
}

func TestDiscoverableLoginRateLimited(t *testing.T) {
	r, _, _ := setupDiscoverableAuth(t, 3)
	ghostPK := makeTestPasskey(t, "ghost", "Ghost")

	for i := 0; i < 3; i++ {
		ch, ck := beginDiscoverable(t, r)
		a := buildAssertionJSON(t, "localhost", "http://localhost:8080", ch, ghostPK.credID, []byte("ghost"), ghostPK.priv, 1)
		req := httptest.NewRequest(http.MethodPost, "/api/auth/login/discoverable/finish", bytes.NewReader(a))
		req.Header.Set("Content-Type", "application/json")
		req.AddCookie(ck)
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		require.Equal(t, http.StatusUnauthorized, w.Code)
	}

	// Next begin from the same IP must be rate limited (429).
	req := httptest.NewRequest(http.MethodPost, "/api/auth/login/discoverable/begin", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	require.Equal(t, http.StatusTooManyRequests, w.Code)
}

func TestDiscoverableLoginRejectsUsernameCeremony(t *testing.T) {
	r, h, _ := setupDiscoverableAuth(t, 12)
	user := models.User{Username: "cross", Email: "cross@example.test", DisplayName: "Cross", Role: models.RolePatient, IsActive: true}
	require.NoError(t, h.DB.Create(&user).Error)
	pk := makeTestPasskey(t, user.ID, "Laptop")
	require.NoError(t, h.DB.Create(&pk.row).Error)

	// Begin username-based login ceremony
	bReq := httptest.NewRequest(http.MethodPost, "/api/auth/login/begin", bytes.NewBufferString(`{"username":"cross"}`))
	bReq.Header.Set("Content-Type", "application/json")
	bW := httptest.NewRecorder()
	r.ServeHTTP(bW, bReq)
	require.Equal(t, http.StatusOK, bW.Code)
	var cerCookie *http.Cookie
	for _, ck := range bW.Result().Cookies() {
		if ck.Name == "l5s1_ceremony" {
			cerCookie = ck
		}
	}
	require.NotNil(t, cerCookie)

	// Submit that ceremony cookie to discoverable/finish -> rejected
	fReq := httptest.NewRequest(http.MethodPost, "/api/auth/login/discoverable/finish", bytes.NewBufferString(`{}`))
	fReq.Header.Set("Content-Type", "application/json")
	fReq.AddCookie(cerCookie)
	fW := httptest.NewRecorder()
	r.ServeHTTP(fW, fReq)
	require.Equal(t, http.StatusBadRequest, fW.Code)
	require.Contains(t, fW.Body.String(), "ceremony expired or invalid")
}
