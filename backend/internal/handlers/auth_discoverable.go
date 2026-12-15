package handlers

import (
	"errors"
	"io"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/go-webauthn/webauthn/protocol"
	"github.com/go-webauthn/webauthn/webauthn"
	"github.com/l5s1/health-registry/internal/auth"
	"github.com/l5s1/health-registry/internal/models"
)

const maxAssertionBodyBytes = 1 << 20 // 1 MiB

// DiscoverableLoginBegin starts a usernameless passkey assertion ceremony.
// POST /api/auth/login/discoverable/begin
func (h *AuthHandler) DiscoverableLoginBegin(c *gin.Context) {
	ipKey := "login:ip:" + c.ClientIP()
	if h.CodeLimiter != nil && !h.CodeLimiter.Allow(ipKey, false) {
		c.JSON(http.StatusTooManyRequests, gin.H{"error": "too many sign-in attempts — try again in a few minutes"})
		return
	}

	assertion, sessionData, err := h.WA.BeginDiscoverableLogin()
	if err != nil {
		h.recordFailures(ipKey)
		c.JSON(http.StatusInternalServerError, gin.H{"error": "begin login failed"})
		return
	}

	tok, err := h.Store.PutCeremony(auth.CeremonySession{
		Data: *sessionData,
	})
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "session store"})
		return
	}
	h.setCeremonyCookie(c, tok)
	c.JSON(http.StatusOK, assertion)
}

// DiscoverableLoginFinish validates a usernameless passkey assertion and issues an app session.
// POST /api/auth/login/discoverable/finish
func (h *AuthHandler) DiscoverableLoginFinish(c *gin.Context) {
	ipKey := "login:ip:" + c.ClientIP()
	if h.CodeLimiter != nil && !h.CodeLimiter.Allow(ipKey, false) {
		c.JSON(http.StatusTooManyRequests, gin.H{"error": "too many sign-in attempts — try again in a few minutes"})
		return
	}

	cerTok, err := c.Cookie(ceremonyCookie)
	if err != nil || cerTok == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "missing ceremony session"})
		return
	}
	cs, ok := h.Store.TakeCeremony(cerTok)
	h.clearCeremonyCookie(c)
	if !ok || cs.UserID != "" || len(cs.Data.UserID) != 0 {
		h.recordFailures(ipKey)
		c.JSON(http.StatusBadRequest, gin.H{"error": "ceremony expired or invalid"})
		return
	}

	body, err := io.ReadAll(io.LimitReader(c.Request.Body, maxAssertionBodyBytes))
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "read body"})
		return
	}
	parsed, err := protocol.ParseCredentialRequestResponseBytes(body)
	if err != nil {
		h.recordFailures(ipKey)
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid assertion payload"})
		return
	}

	var matchedUsername string
	userHandler := func(rawID, userHandle []byte) (webauthn.User, error) {
		if len(rawID) == 0 || len(userHandle) == 0 {
			return nil, errors.New("unknown credential")
		}
		userID := string(userHandle)
		var cred models.Credential
		if err := h.DB.Where("id = ? AND user_id = ?", rawID, userID).First(&cred).Error; err != nil {
			return nil, errors.New("unknown credential")
		}
		var user models.User
		if err := h.DB.First(&user, "id = ?", userID).Error; err != nil {
			return nil, errors.New("unknown credential")
		}
		matchedUsername = strings.ToLower(user.Username)
		return auth.NewWAUser(user, []models.Credential{cred}), nil
	}

	waUser, credential, err := h.WA.FinishDiscoverableLogin(userHandler, cs.Data, parsed)
	if err != nil {
		// Record failure and return a uniform non-enumerating error so callers
		// cannot distinguish unknown credentials, unknown user handles, or bad signatures.
		if matchedUsername != "" {
			h.recordFailures(ipKey, "login:user:"+matchedUsername)
		} else {
			h.recordFailures(ipKey)
		}
		c.JSON(http.StatusUnauthorized, gin.H{"error": "login verification failed"})
		return
	}

	user := waUser.Model()
	userKey := "login:user:" + strings.ToLower(user.Username)
	if h.CodeLimiter != nil && !h.CodeLimiter.Allow(userKey, false) {
		c.JSON(http.StatusTooManyRequests, gin.H{"error": "too many sign-in attempts — try again in a few minutes"})
		return
	}
	if !user.IsActive {
		h.recordFailures(ipKey, userKey)
		c.JSON(http.StatusForbidden, gin.H{"error": "account deactivated"})
		return
	}
	if user.ForceReReg {
		h.recordFailures(ipKey, userKey)
		c.JSON(http.StatusForbidden, gin.H{"error": "passkey re-registration required", "force_re_register": true})
		return
	}

	if err := h.recordCredentialUse(user.ID, credential); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "update credential usage"})
		return
	}

	credHex := auth.EncodeCredentialIDHex(credential.ID)
	sessTok, err := h.Store.CreateAppSession(user.ID, user.Username, user.Role, credHex)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "session create"})
		return
	}
	h.setSessionCookie(c, sessTok)
	c.JSON(http.StatusOK, gin.H{
		"status":       "authenticated",
		"user_id":      user.ID,
		"username":     user.Username,
		"email":        user.Email,
		"display_name": user.DisplayName,
		"role":         user.Role,
		"credential":   credHex,
	})
}
