package handlers

import (
	"io"
	"log"
	"net/http"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
	"github.com/go-webauthn/webauthn/protocol"
	"github.com/go-webauthn/webauthn/webauthn"
	"github.com/l5s1/health-registry/internal/auth"
	"github.com/l5s1/health-registry/internal/codes"
	"github.com/l5s1/health-registry/internal/middleware"
	"github.com/l5s1/health-registry/internal/models"
	"github.com/l5s1/health-registry/internal/packs"
	"github.com/l5s1/health-registry/internal/services"
	"gorm.io/gorm"
)

// AuthHandler serves passwordless WebAuthn ceremonies.
type AuthHandler struct {
	DB           *gorm.DB
	WA           *auth.WebAuthnService
	Store        *auth.Store
	ConfigCache  *services.ConfigCache
	CookieName   string
	SecureCookie bool
	// CodeLimiter protects invite / device-link guessing (shared).
	CodeLimiter *codes.AttemptLimiter
}

// recordFailures marks failed attempts for the given limiter keys.
func (h *AuthHandler) recordFailures(keys ...string) {
	if h.CodeLimiter == nil {
		return
	}
	for _, k := range keys {
		h.CodeLimiter.Allow(k, true)
	}
}

type registerBeginRequest struct {
	Username       string `json:"username"`
	Email          string `json:"email"`
	DisplayName    string `json:"display_name"`
	InviteCode     string `json:"invite_code"`      // new accounts
	DeviceLinkCode string `json:"device_link_code"` // extra device on existing account
	Role           string `json:"role"`             // optional: patient (default) | partner
	DeviceType     string `json:"device_type"`
}

type loginBeginRequest struct {
	// Login accepts username or email in either field for convenience.
	Username string `json:"username"`
	Email    string `json:"email"`
}

const ceremonyCookie = "l5s1_ceremony"

var (
	usernameRe = regexp.MustCompile(`^[a-z0-9]([a-z0-9._-]{1,30}[a-z0-9])?$`)
	emailRe    = regexp.MustCompile(`^[^\s@]+@[^\s@]+\.[^\s@]+$`)
)

func normalizeUsername(s string) string {
	return strings.ToLower(strings.TrimSpace(s))
}

func normalizeEmail(s string) string {
	return strings.ToLower(strings.TrimSpace(s))
}

func validUsername(s string) bool {
	if len(s) < 3 || len(s) > 32 {
		return false
	}
	return usernameRe.MatchString(s)
}

func validEmail(s string) bool {
	if s == "" || len(s) > 254 {
		return false
	}
	return emailRe.MatchString(s)
}

func validDisplayName(s string) bool {
	s = strings.TrimSpace(s)
	if s == "" || len(s) > 80 {
		return false
	}
	for _, r := range s {
		if unicode.IsControl(r) {
			return false
		}
	}
	return true
}

func findUserByLogin(db *gorm.DB, login string) (models.User, error) {
	login = strings.ToLower(strings.TrimSpace(login))
	var user models.User
	err := db.Where("username = ? OR email = ?", login, login).First(&user).Error
	return user, err
}

// RegisterBegin starts passkey registration (new user or additional device).
// POST /api/auth/register/begin
func (h *AuthHandler) RegisterBegin(c *gin.Context) {
	if h.CodeLimiter != nil {
		if !h.CodeLimiter.Allow("register:ip:"+c.ClientIP(), false) {
			c.JSON(http.StatusTooManyRequests, gin.H{"error": "too many registration attempts — try again in a few minutes"})
			return
		}
	}
	var req registerBeginRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		h.recordFailures("register:ip:" + c.ClientIP())
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid request body"})
		return
	}

	username := normalizeUsername(req.Username)
	email := normalizeEmail(req.Email)
	displayName := strings.TrimSpace(req.DisplayName)
	inviteCode := codes.Normalize(req.InviteCode)
	deviceLinkRaw := strings.TrimSpace(req.DeviceLinkCode)
	deviceType := strings.TrimSpace(req.DeviceType)
	if deviceType == "" {
		deviceType = "unknown"
	}

	// Adding a device while logged in: username optional (session defines user).
	token, _ := c.Cookie(h.CookieName)
	sess, sessOK := h.Store.GetAppSession(token)

	var user models.User
	var isNew bool
	var inviteID string
	var deviceLinkID string

	// Path A: device-link code on a new browser (not logged in) — multi-device bootstrap
	if deviceLinkRaw != "" && (!sessOK || username != "") {
		if !validUsername(username) {
			h.recordFailures("register:ip:" + c.ClientIP())
			c.JSON(http.StatusBadRequest, gin.H{"error": "username required with device code"})
			return
		}
		link, u, err := h.peekDeviceLink(c, username, deviceLinkRaw)
		if err != nil {
			status := http.StatusForbidden
			if strings.Contains(err.Error(), "too many") {
				status = http.StatusTooManyRequests
			}
			c.JSON(status, gin.H{"error": err.Error()})
			return
		}
		user = *u
		deviceLinkID = link.ID
	} else if sessOK && username == "" {
		// Path B: logged-in passkey add on this device
		if err := h.DB.First(&user, "id = ?", sess.UserID).Error; err != nil {
			c.JSON(http.StatusUnauthorized, gin.H{"error": "session user not found"})
			return
		}
	} else {
		if !validUsername(username) {
			h.recordFailures("register:ip:" + c.ClientIP())
			c.JSON(http.StatusBadRequest, gin.H{"error": "username must be 3–32 chars: letters, numbers, . _ -"})
			return
		}

		err := h.DB.Where("username = ?", username).First(&user).Error
		isNew = err == gorm.ErrRecordNotFound
		if err != nil && !isNew {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "database error"})
			return
		}

		if isNew {
			// Invite required for brand-new accounts (prevents mass signups)
			inv, invErr := consumeInvitePreview(h.DB, h.CodeLimiter, c.ClientIP(), inviteCode)
			if invErr != nil {
				status := http.StatusForbidden
				if strings.Contains(invErr.Error(), "too many") {
					status = http.StatusTooManyRequests
				}
				c.JSON(status, gin.H{"error": invErr.Error()})
				return
			}
			inviteID = inv.ID

			if !validEmail(email) {
				h.recordFailures("register:ip:" + c.ClientIP())
				c.JSON(http.StatusBadRequest, gin.H{"error": "valid email address required"})
				return
			}
			if !validDisplayName(displayName) {
				h.recordFailures("register:ip:" + c.ClientIP())
				c.JSON(http.StatusBadRequest, gin.H{"error": "display name required (max 80 characters)"})
				return
			}

			// Unique email
			var n int64
			if err := h.DB.Model(&models.User{}).Where("email = ? AND email != ''", email).Count(&n).Error; err != nil {
				c.JSON(http.StatusInternalServerError, gin.H{"error": "database error"})
				return
			}
			if n > 0 {
				h.recordFailures("register:ip:" + c.ClientIP())
				c.JSON(http.StatusConflict, gin.H{"error": "email already registered"})
				return
			}

			role := models.RolePatient
			if req.Role == models.RolePartner {
				role = models.RolePartner
			}
			user = models.User{
				Username:    username,
				Email:       email,
				DisplayName: displayName,
				Role:        role,
				IsActive:    true,
			}
			if err := h.DB.Create(&user).Error; err != nil {
				c.JSON(http.StatusConflict, gin.H{"error": "could not create user (username or email taken)"})
				return
			}
		} else {
			if !user.IsActive {
				h.recordFailures("register:ip:" + c.ClientIP())
				c.JSON(http.StatusForbidden, gin.H{"error": "account deactivated"})
				return
			}
			// Optional profile fill for seeded admin (empty email/display)
			updates := map[string]interface{}{}
			if user.Email == "" && validEmail(email) {
				var n int64
				_ = h.DB.Model(&models.User{}).Where("email = ? AND id != ?", email, user.ID).Count(&n)
				if n == 0 {
					updates["email"] = email
					user.Email = email
				}
			}
			if user.DisplayName == "" && validDisplayName(displayName) {
				updates["display_name"] = displayName
				user.DisplayName = displayName
			}
			if len(updates) > 0 {
				_ = h.DB.Model(&user).Updates(updates).Error
			}

			var credCount int64
			if err := h.DB.Model(&models.Credential{}).Where("user_id = ?", user.ID).Count(&credCount).Error; err != nil {
				c.JSON(http.StatusInternalServerError, gin.H{"error": "load credentials"})
				return
			}
			if credCount > 0 && !user.ForceReReg {
				if !sessOK || sess.UserID != user.ID {
					h.recordFailures("register:ip:" + c.ClientIP())
					c.JSON(http.StatusUnauthorized, gin.H{
						"error": "login required to add another passkey — use a device code from Profile on your other device",
					})
					return
				}
			} else if !sessOK && !h.ConfigCache.AllowSignups() {
				// Zero-credential shells (seeded admin, pre-created accounts) must
				// not be claimable by strangers when signups are off. Hosted boots
				// with ALLOW_SIGNUPS=false; flip it on briefly to bind the admin
				// passkey, then leave invites as the only new-account path.
				h.recordFailures("register:ip:" + c.ClientIP())
				c.JSON(http.StatusForbidden, gin.H{"error": "signups are disabled — an admin must enable them or bind this account's first passkey"})
				return
			}
		}
	}

	var creds []models.Credential
	if err := h.DB.Where("user_id = ?", user.ID).Find(&creds).Error; err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "load credentials"})
		return
	}

	waUser := auth.NewWAUser(user, creds)
	options, sessionData, err := h.WA.BeginRegistration(waUser)
	if err != nil {
		h.recordFailures("register:ip:" + c.ClientIP())
		c.JSON(http.StatusInternalServerError, gin.H{"error": "begin registration failed", "detail": err.Error()})
		return
	}

	tok, err := h.Store.PutCeremony(auth.CeremonySession{
		Data:             *sessionData,
		Email:            user.Username,
		UserID:           user.ID,
		DeviceType:       deviceType,
		InviteID:         inviteID,
		DeviceLinkCodeID: deviceLinkID,
	})
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "session store"})
		return
	}
	h.setCeremonyCookie(c, tok)
	c.JSON(http.StatusOK, options)
}

// RegisterFinish completes passkey creation.
// POST /api/auth/register/finish
func (h *AuthHandler) RegisterFinish(c *gin.Context) {
	cerTok, err := c.Cookie(ceremonyCookie)
	if err != nil || cerTok == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "missing ceremony session"})
		return
	}
	cs, ok := h.Store.TakeCeremony(cerTok)
	if !ok {
		c.JSON(http.StatusBadRequest, gin.H{"error": "ceremony expired or invalid"})
		return
	}
	h.clearCeremonyCookie(c)

	var user models.User
	if err := h.DB.First(&user, "id = ?", cs.UserID).Error; err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "user not found"})
		return
	}

	var creds []models.Credential
	_ = h.DB.Where("user_id = ?", user.ID).Find(&creds)

	body, err := io.ReadAll(c.Request.Body)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "read body"})
		return
	}
	parsed, err := protocol.ParseCredentialCreationResponseBytes(body)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid credential payload", "detail": err.Error()})
		return
	}

	waUser := auth.NewWAUser(user, creds)
	credential, err := h.WA.FinishRegistration(waUser, cs.Data, parsed)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "registration verification failed", "detail": err.Error()})
		return
	}

	row := auth.ToModelCredential(user.ID, credential, cs.DeviceType)
	now := time.Now().UTC()
	row.CreatedAt = now
	// First use is this registration (session starts immediately).
	row.UseCount = 1
	row.LastUsedAt = &now
	// Persist the passkey and redeem the invite / device-link atomically —
	// a crash mid-sequence must not leave a redeemed code without a passkey.
	err = h.DB.Transaction(func(tx *gorm.DB) error {
		if err := tx.Create(&row).Error; err != nil {
			return err
		}
		if cs.InviteID != "" {
			if err := redeemInvite(tx, cs.InviteID); err != nil {
				// Credential is saved; surface soft warning but still log the user in
				log.Printf("auth: invite redeem failed: %v", err)
			}
		}
		if cs.DeviceLinkCodeID != "" {
			if err := redeemDeviceLink(tx, cs.DeviceLinkCodeID); err != nil {
				log.Printf("auth: device-link redeem failed: %v", err)
			}
		}
		if user.ForceReReg {
			if err := tx.Model(&user).Update("force_re_reg", false).Error; err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "persist credential"})
		return
	}

	credHex := auth.EncodeCredentialIDHex(row.ID)
	sessTok, err := h.Store.CreateAppSession(user.ID, user.Username, user.Role, credHex)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "session create"})
		return
	}
	h.setSessionCookie(c, sessTok)
	c.JSON(http.StatusOK, gin.H{
		"status":       "registered",
		"user_id":      user.ID,
		"username":     user.Username,
		"email":        user.Email,
		"display_name": user.DisplayName,
		"role":         user.Role,
		"device_type":  cs.DeviceType,
		"credential":   credHex,
	})
}

// LoginBegin starts assertion for an existing user.
// POST /api/auth/login/begin
func (h *AuthHandler) LoginBegin(c *gin.Context) {
	// Brute-force / enumeration budget (shared limiter with invites)
	if h.CodeLimiter != nil {
		ipKey := "login:ip:" + c.ClientIP()
		if !h.CodeLimiter.Allow(ipKey, false) {
			c.JSON(http.StatusTooManyRequests, gin.H{"error": "too many sign-in attempts — try again in a few minutes"})
			return
		}
	}

	var req loginBeginRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "username or email required"})
		return
	}
	login := strings.TrimSpace(req.Username)
	if login == "" {
		login = strings.TrimSpace(req.Email)
	}
	if login == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "username or email required"})
		return
	}

	user, err := findUserByLogin(h.DB, login)
	if err != nil {
		if h.CodeLimiter != nil {
			h.CodeLimiter.Allow("login:ip:"+c.ClientIP(), true)
			h.CodeLimiter.Allow("login:user:"+strings.ToLower(login), true)
		}
		c.JSON(http.StatusNotFound, gin.H{"error": "user not found"})
		return
	}
	ipKey := "login:ip:" + c.ClientIP()
	userKey := "login:user:" + strings.ToLower(user.Username)
	if h.CodeLimiter != nil {
		if !h.CodeLimiter.Allow(ipKey, false) || !h.CodeLimiter.Allow(userKey, false) {
			c.JSON(http.StatusTooManyRequests, gin.H{"error": "too many sign-in attempts — try again in a few minutes"})
			return
		}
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

	var creds []models.Credential
	if err := h.DB.Where("user_id = ?", user.ID).Find(&creds).Error; err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "load credentials"})
		return
	}
	if len(creds) == 0 {
		h.recordFailures(ipKey, userKey)
		c.JSON(http.StatusBadRequest, gin.H{"error": "no passkeys registered; use Create account first"})
		return
	}

	waUser := auth.NewWAUser(user, creds)
	assertion, sessionData, err := h.WA.BeginLogin(waUser)
	if err != nil {
		h.recordFailures(ipKey, userKey)
		c.JSON(http.StatusInternalServerError, gin.H{"error": "begin login failed", "detail": err.Error()})
		return
	}

	tok, err := h.Store.PutCeremony(auth.CeremonySession{
		Data:   *sessionData,
		Email:  user.Username,
		UserID: user.ID,
	})
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "session store"})
		return
	}
	h.setCeremonyCookie(c, tok)
	c.JSON(http.StatusOK, assertion)
}

// LoginFinish validates assertion and issues app session.
// POST /api/auth/login/finish
func (h *AuthHandler) LoginFinish(c *gin.Context) {
	cerTok, err := c.Cookie(ceremonyCookie)
	if err != nil || cerTok == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "missing ceremony session"})
		return
	}
	cs, ok := h.Store.TakeCeremony(cerTok)
	if !ok {
		c.JSON(http.StatusBadRequest, gin.H{"error": "ceremony expired or invalid"})
		return
	}
	h.clearCeremonyCookie(c)

	var user models.User
	if err := h.DB.First(&user, "id = ?", cs.UserID).Error; err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "user not found"})
		return
	}
	if !user.IsActive {
		h.recordFailures("login:ip:"+c.ClientIP(), "login:user:"+strings.ToLower(user.Username))
		c.JSON(http.StatusForbidden, gin.H{"error": "account deactivated"})
		return
	}

	var creds []models.Credential
	_ = h.DB.Where("user_id = ?", user.ID).Find(&creds)

	body, err := io.ReadAll(c.Request.Body)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "read body"})
		return
	}
	parsed, err := protocol.ParseCredentialRequestResponseBytes(body)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid assertion payload", "detail": err.Error()})
		return
	}

	waUser := auth.NewWAUser(user, creds)
	credential, err := h.WA.FinishLogin(waUser, cs.Data, parsed)
	if err != nil {
		// A failed assertion is a brute-force signal — count it.
		h.recordFailures("login:ip:"+c.ClientIP(), "login:user:"+strings.ToLower(user.Username))
		detail := err.Error()
		if pe, ok := err.(*protocol.Error); ok && pe.Details != "" {
			detail = pe.Details
			if pe.DevInfo != "" {
				detail = pe.Details + " (" + pe.DevInfo + ")"
			}
		}
		c.JSON(http.StatusUnauthorized, gin.H{"error": "login verification failed", "detail": detail})
		return
	}

	// Track usage ourselves — many passkey providers (Bitwarden, iCloud, etc.)
	// always report authenticator sign_count=0, so that field never advances.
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

// recordCredentialUse bumps our use_count / last_used_at and only advances
// authenticator sign_count when the authenticator reported a higher value.
func (h *AuthHandler) recordCredentialUse(userID string, credential *webauthn.Credential) error {
	if credential == nil {
		return nil
	}
	var existing models.Credential
	if err := h.DB.Where("id = ? AND user_id = ?", credential.ID, userID).First(&existing).Error; err != nil {
		return err
	}
	now := time.Now().UTC()
	updates := map[string]interface{}{
		"use_count":     existing.UseCount + 1,
		"last_used_at":  now,
		"user_present":  credential.Flags.UserPresent,
		"user_verified": credential.Flags.UserVerified,
		"backup_state":  credential.Flags.BackupState,
	}
	// Never clobber a stored counter with a lower/zero authenticator value
	if credential.Authenticator.SignCount > existing.SignCount {
		updates["sign_count"] = credential.Authenticator.SignCount
	}
	return h.DB.Model(&models.Credential{}).
		Where("id = ? AND user_id = ?", credential.ID, userID).
		Updates(updates).Error
}

// Logout clears the app session.
// POST /api/auth/logout
func (h *AuthHandler) Logout(c *gin.Context) {
	if tok, err := c.Cookie(h.CookieName); err == nil && tok != "" {
		h.Store.DeleteAppSession(tok)
	}
	c.SetCookie(h.CookieName, "", -1, "/", "", h.SecureCookie, true)
	c.JSON(http.StatusOK, gin.H{"status": "logged_out"})
}

// Me returns the current user profile + device list.
// GET /api/auth/me
func (h *AuthHandler) Me(c *gin.Context) {
	userID := c.GetString(middleware.ContextUserID)
	currentCred := c.GetString(middleware.ContextPasskeyID)
	var user models.User
	if err := h.DB.Preload("Credentials").First(&user, "id = ?", userID).Error; err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "user not found"})
		return
	}
	enabledPacks := packs.ResolveEnabled(user.EnabledPacks)
	c.JSON(http.StatusOK, gin.H{
		"id":                    user.ID,
		"username":              user.Username,
		"email":                 user.Email,
		"display_name":          user.DisplayName,
		"role":                  user.Role,
		"is_active":             user.IsActive,
		"force_re_register":     user.ForceReReg,
		"current_credential_id": currentCred,
		"enabled_packs":         enabledPacks,
		"last_visit_at":         user.LastVisitAt,
		"last_visit_by_pack":    models.ParseLastVisitByPack(user.LastVisitByPack),
		"devices":               devicesJSON(user.Credentials, currentCred),
	})
}

// PatchProfile updates display name, email, and/or last visit date.
// PATCH /api/auth/profile
func (h *AuthHandler) PatchProfile(c *gin.Context) {
	userID := c.GetString(middleware.ContextUserID)
	var user models.User
	if err := h.DB.First(&user, "id = ?", userID).Error; err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "user not found"})
		return
	}
	var req struct {
		DisplayName *string `json:"display_name"`
		Email       *string `json:"email"`
		// LastVisitAt ISO8601 date/time; empty string clears
		LastVisitAt *string `json:"last_visit_at"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid body"})
		return
	}
	updates := map[string]interface{}{}
	if req.DisplayName != nil {
		dn := strings.TrimSpace(*req.DisplayName)
		if !validDisplayName(dn) {
			c.JSON(http.StatusBadRequest, gin.H{"error": "invalid display name"})
			return
		}
		updates["display_name"] = dn
	}
	if req.Email != nil {
		em := normalizeEmail(*req.Email)
		if em != "" && !validEmail(em) {
			c.JSON(http.StatusBadRequest, gin.H{"error": "invalid email"})
			return
		}
		if em != "" {
			var n int64
			_ = h.DB.Model(&models.User{}).Where("email = ? AND id != ?", em, user.ID).Count(&n)
			if n > 0 {
				c.JSON(http.StatusConflict, gin.H{"error": "email already in use"})
				return
			}
		}
		updates["email"] = em
	}
	clearLastVisit := false
	if req.LastVisitAt != nil {
		raw := strings.TrimSpace(*req.LastVisitAt)
		if raw == "" {
			clearLastVisit = true
		} else {
			utc, err := parseLastVisit(raw)
			if err != nil {
				c.JSON(http.StatusBadRequest, gin.H{"error": "invalid last_visit_at (use ISO date)"})
				return
			}
			if utc.After(time.Now().UTC().Add(24 * time.Hour)) {
				c.JSON(http.StatusBadRequest, gin.H{"error": "last visit cannot be in the far future"})
				return
			}
			updates["last_visit_at"] = utc
		}
	}
	if len(updates) == 0 && !clearLastVisit {
		c.JSON(http.StatusBadRequest, gin.H{"error": "no updates"})
		return
	}
	if len(updates) > 0 {
		if err := h.DB.Model(&user).Updates(updates).Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "update failed"})
			return
		}
	}
	if clearLastVisit {
		if err := h.DB.Model(&user).Update("last_visit_at", nil).Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "update failed"})
			return
		}
	}
	h.DB.First(&user, "id = ?", userID)
	c.JSON(http.StatusOK, gin.H{
		"id":                 user.ID,
		"username":           user.Username,
		"email":              user.Email,
		"display_name":       user.DisplayName,
		"role":               user.Role,
		"last_visit_at":      user.LastVisitAt,
		"last_visit_by_pack": models.ParseLastVisitByPack(user.LastVisitByPack),
	})
}

func validConditionPackKey(raw string) (string, bool) {
	key := strings.ToLower(strings.TrimSpace(raw))
	p, ok := packs.ByKey(key)
	if !ok || p.AlwaysOn {
		return "", false
	}
	return key, true
}

// GetLastVisits returns the caller's global and per-condition last-visit dates.
// GET /api/auth/last-visits
func (h *AuthHandler) GetLastVisits(c *gin.Context) {
	userID := c.GetString(middleware.ContextUserID)
	var user models.User
	if err := h.DB.Select("id", "last_visit_at", "last_visit_by_pack").First(&user, "id = ?", userID).Error; err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "user not found"})
		return
	}
	c.JSON(http.StatusOK, gin.H{
		"last_visit_at":      user.LastVisitAt,
		"last_visit_by_pack": models.ParseLastVisitByPack(user.LastVisitByPack),
	})
}

// GetPackLastVisit returns the caller's last-visit date for one condition pack
// (along with the effective fallback date from last_visit_at).
// GET /api/auth/last-visits/:pack
func (h *AuthHandler) GetPackLastVisit(c *gin.Context) {
	userID := c.GetString(middleware.ContextUserID)
	packKey, ok := validConditionPackKey(c.Param("pack"))
	if !ok {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid pack"})
		return
	}
	var user models.User
	if err := h.DB.Select("id", "last_visit_at", "last_visit_by_pack").First(&user, "id = ?", userID).Error; err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "user not found"})
		return
	}
	byPack := models.ParseLastVisitByPack(user.LastVisitByPack)
	var packDate *string
	var effective *string
	source := "none"
	if d, exists := byPack[packKey]; exists && d != "" {
		dc := d
		packDate = &dc
		effective = &dc
		source = "pack"
	} else if user.LastVisitAt != nil {
		d := user.LastVisitAt.UTC().Format("2006-01-02")
		effective = &d
		source = "default"
	}
	c.JSON(http.StatusOK, gin.H{
		"pack":           packKey,
		"date":           packDate,
		"effective_date": effective,
		"source":         source,
	})
}

// PutPackLastVisit sets or clears (when date is "") a condition pack's
// last-visit calendar date (YYYY-MM-DD, stored without timezone shift).
// PUT /api/auth/last-visits/:pack
func (h *AuthHandler) PutPackLastVisit(c *gin.Context) {
	userID := c.GetString(middleware.ContextUserID)
	packKey, ok := validConditionPackKey(c.Param("pack"))
	if !ok {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid pack"})
		return
	}
	var req struct {
		Date *string `json:"date"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid body"})
		return
	}
	if req.Date == nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "date required (YYYY-MM-DD, or empty string to clear)"})
		return
	}
	raw := strings.TrimSpace(*req.Date)
	var savedDate *string
	if raw != "" {
		utc, err := parseLastVisit(raw)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "invalid date (use YYYY-MM-DD)"})
			return
		}
		if utc.Before(time.Date(1900, 1, 1, 0, 0, 0, 0, time.UTC)) {
			c.JSON(http.StatusBadRequest, gin.H{"error": "date must be on or after 1900-01-01"})
			return
		}
		if utc.After(time.Now().UTC().Add(24 * time.Hour)) {
			c.JSON(http.StatusBadRequest, gin.H{"error": "last visit cannot be in the far future"})
			return
		}
		cal := utc.UTC().Format("2006-01-02")
		savedDate = &cal
	}

	var user models.User
	if err := h.DB.Select("id", "last_visit_at", "last_visit_by_pack").First(&user, "id = ?", userID).Error; err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "user not found"})
		return
	}
	byPack := models.ParseLastVisitByPack(user.LastVisitByPack)
	if savedDate == nil {
		delete(byPack, packKey)
	} else {
		byPack[packKey] = *savedDate
	}
	encoded, err := models.EncodeLastVisitByPack(byPack)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "encode failed"})
		return
	}
	if err := h.DB.Model(&models.User{}).Where("id = ?", userID).Update("last_visit_by_pack", encoded).Error; err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "update failed"})
		return
	}
	c.JSON(http.StatusOK, gin.H{
		"pack":               packKey,
		"date":               savedDate,
		"last_visit_at":      user.LastVisitAt,
		"last_visit_by_pack": byPack,
	})
}

// DeletePackLastVisit clears a condition pack's last-visit date.
// DELETE /api/auth/last-visits/:pack
func (h *AuthHandler) DeletePackLastVisit(c *gin.Context) {
	userID := c.GetString(middleware.ContextUserID)
	packKey, ok := validConditionPackKey(c.Param("pack"))
	if !ok {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid pack"})
		return
	}
	var user models.User
	if err := h.DB.Select("id", "last_visit_at", "last_visit_by_pack").First(&user, "id = ?", userID).Error; err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "user not found"})
		return
	}
	byPack := models.ParseLastVisitByPack(user.LastVisitByPack)
	delete(byPack, packKey)
	encoded, err := models.EncodeLastVisitByPack(byPack)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "encode failed"})
		return
	}
	if err := h.DB.Model(&models.User{}).Where("id = ?", userID).Update("last_visit_by_pack", encoded).Error; err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "update failed"})
		return
	}
	c.JSON(http.StatusOK, gin.H{
		"pack":               packKey,
		"date":               nil,
		"last_visit_at":      user.LastVisitAt,
		"last_visit_by_pack": byPack,
	})
}

const (
	maxDoctorQuestions     = 20
	maxDoctorQuestionChars = 300
)

// sanitizeDoctorQuestion collapses control characters and newlines into single
// spaces and trims surrounding whitespace.
func sanitizeDoctorQuestion(raw string) string {
	var b strings.Builder
	b.Grow(len(raw))
	lastSpace := false
	for _, r := range raw {
		if r == '\n' || r == '\r' || r == '\t' || unicode.IsControl(r) {
			if !lastSpace {
				b.WriteByte(' ')
				lastSpace = true
			}
			continue
		}
		if unicode.IsSpace(r) {
			if !lastSpace {
				b.WriteByte(' ')
				lastSpace = true
			}
			continue
		}
		b.WriteRune(r)
		lastSpace = false
	}
	return strings.TrimSpace(b.String())
}

// GetDoctorQuestions returns the signed-in user's saved "questions to ask" list
// for the one-page doctor sheet.
// GET /api/auth/doctor-questions
func (h *AuthHandler) GetDoctorQuestions(c *gin.Context) {
	userID := c.GetString(middleware.ContextUserID)
	var user models.User
	if err := h.DB.Select("id", "doctor_questions").First(&user, "id = ?", userID).Error; err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "user not found"})
		return
	}
	c.JSON(http.StatusOK, gin.H{
		"questions": models.ParseDoctorQuestions(user.DoctorQuestions),
	})
}

// PutDoctorQuestions replaces the signed-in user's "questions to ask" list.
// Body: { "questions": ["Ask about physical therapy", "..."] }
// PUT /api/auth/doctor-questions
func (h *AuthHandler) PutDoctorQuestions(c *gin.Context) {
	userID := c.GetString(middleware.ContextUserID)
	var req struct {
		Questions []string `json:"questions"`
	}
	if err := c.ShouldBindJSON(&req); err != nil || req.Questions == nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "questions array required"})
		return
	}
	cleaned := make([]string, 0, len(req.Questions))
	for _, raw := range req.Questions {
		q := sanitizeDoctorQuestion(raw)
		if q == "" {
			continue
		}
		if utf8.RuneCountInString(q) > maxDoctorQuestionChars {
			c.JSON(http.StatusBadRequest, gin.H{"error": "each question must be 300 characters or fewer"})
			return
		}
		cleaned = append(cleaned, q)
	}
	if len(cleaned) > maxDoctorQuestions {
		c.JSON(http.StatusBadRequest, gin.H{"error": "too many questions (max 20)"})
		return
	}
	encoded, err := models.EncodeDoctorQuestions(cleaned)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "encode questions failed"})
		return
	}
	if err := h.DB.Model(&models.User{}).Where("id = ?", userID).Update("doctor_questions", encoded).Error; err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "save questions failed"})
		return
	}
	c.JSON(http.StatusOK, gin.H{
		"status":    "ok",
		"questions": cleaned,
	})
}

// parseLastVisit accepts RFC3339 or a calendar date (YYYY-MM-DD). A date-only
// value is stored as that same calendar day at 00:00:00Z (never shifted by a
// server or client timezone); the UI reads it back with UTC fields.
func parseLastVisit(raw string) (time.Time, error) {
	if t, err := time.Parse(time.RFC3339, raw); err == nil {
		return t.UTC(), nil
	}
	t, err := time.Parse("2006-01-02", raw)
	if err != nil {
		return time.Time{}, err
	}
	return t.UTC(), nil
}

func devicesJSON(creds []models.Credential, currentCredHex string) []gin.H {
	devices := make([]gin.H, 0, len(creds))
	for _, cr := range creds {
		label := cr.DeviceType
		if label == "" {
			label = "Device"
		}
		idHex := auth.EncodeCredentialIDHex(cr.ID)
		devices = append(devices, gin.H{
			"id":          idHex,
			"device_type": label,
			// use_count is the reliable "times signed in" counter for the UI
			"use_count":    cr.UseCount,
			"sign_count":   cr.SignCount, // authenticator counter (often 0 for synced passkeys)
			"last_used_at": cr.LastUsedAt,
			"created_at":   cr.CreatedAt,
			"is_current":   currentCredHex != "" && idHex == currentCredHex,
		})
	}
	return devices
}

// RenameDevice updates the friendly label for one of the caller's passkeys.
// PATCH /api/auth/devices/:credId
func (h *AuthHandler) RenameDevice(c *gin.Context) {
	userID := c.GetString(middleware.ContextUserID)
	credHex := c.Param("credId")
	credID, err := auth.DecodeCredentialIDHex(credHex)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid device id"})
		return
	}
	var req struct {
		DeviceType string `json:"device_type" binding:"required"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "device_type required"})
		return
	}
	name := strings.TrimSpace(req.DeviceType)
	if name == "" || len(name) > 64 {
		c.JSON(http.StatusBadRequest, gin.H{"error": "device name must be 1–64 characters"})
		return
	}

	res := h.DB.Model(&models.Credential{}).
		Where("user_id = ? AND id = ?", userID, credID).
		Update("device_type", name)
	if res.Error != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "rename failed"})
		return
	}
	if res.RowsAffected == 0 {
		c.JSON(http.StatusNotFound, gin.H{"error": "device not found"})
		return
	}
	c.JSON(http.StatusOK, gin.H{"id": credHex, "device_type": name})
}

// RevokeDevice removes one of the caller's passkeys (cannot remove the last one while logged in).
// DELETE /api/auth/devices/:credId
func (h *AuthHandler) RevokeDevice(c *gin.Context) {
	userID := c.GetString(middleware.ContextUserID)
	credHex := c.Param("credId")
	credID, err := auth.DecodeCredentialIDHex(credHex)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid device id"})
		return
	}

	var count int64
	if err := h.DB.Model(&models.Credential{}).Where("user_id = ?", userID).Count(&count).Error; err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "count devices"})
		return
	}
	if count <= 1 {
		c.JSON(http.StatusBadRequest, gin.H{"error": "cannot remove your only passkey; add another device first"})
		return
	}

	res := h.DB.Where("user_id = ? AND id = ?", userID, credID).Delete(&models.Credential{})
	if res.Error != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "revoke failed"})
		return
	}
	if res.RowsAffected == 0 {
		c.JSON(http.StatusNotFound, gin.H{"error": "device not found"})
		return
	}
	// End sessions created with this passkey (keep the caller's own session
	// unless it was signed in with the revoked device).
	if h.Store != nil {
		current, _ := c.Cookie(h.CookieName)
		h.Store.DeleteSessionsForCredential(userID, auth.EncodeCredentialIDHex(credID), current)
	}
	c.JSON(http.StatusOK, gin.H{"status": "revoked", "id": credHex})
}

func (h *AuthHandler) setCeremonyCookie(c *gin.Context, token string) {
	c.SetSameSite(http.SameSiteLaxMode)
	c.SetCookie(ceremonyCookie, token, 300, "/", "", h.SecureCookie, true)
}

func (h *AuthHandler) clearCeremonyCookie(c *gin.Context) {
	c.SetCookie(ceremonyCookie, "", -1, "/", "", h.SecureCookie, true)
}

const sessionCookieMaxAge = 30 * 24 * 60 * 60 // match Store sessionTTL (30 days)

func (h *AuthHandler) setSessionCookie(c *gin.Context, token string) {
	c.SetSameSite(http.SameSiteLaxMode)
	c.SetCookie(h.CookieName, token, sessionCookieMaxAge, "/", "", h.SecureCookie, true)
}

// consumeInvitePreview validates an invite without incrementing use count.
func consumeInvitePreview(db *gorm.DB, lim *codes.AttemptLimiter, clientIP, raw string) (*models.InviteCode, error) {
	key := "inv:ip:" + clientIP
	if lim != nil && !lim.Allow(key, false) {
		return nil, errInvite("too many attempts — try again in a few minutes")
	}
	code := codes.Normalize(raw)
	if !codes.Valid(code) {
		if lim != nil {
			lim.Allow(key, true)
		}
		return nil, errInvite("invite code required (8 digits, e.g. 1234-5678)")
	}
	var inv models.InviteCode
	if err := db.Where("code = ?", code).First(&inv).Error; err != nil {
		if lim != nil {
			lim.Allow(key, true)
		}
		return nil, errInvite("invalid invite code")
	}
	if !inv.IsActive {
		if lim != nil {
			lim.Allow(key, true)
		}
		return nil, errInvite("invite code is disabled")
	}
	if inv.ExpiresAt != nil && inv.ExpiresAt.Before(time.Now().UTC()) {
		if lim != nil {
			lim.Allow(key, true)
		}
		return nil, errInvite("invite code has expired")
	}
	if inv.Remaining() <= 0 {
		if lim != nil {
			lim.Allow(key, true)
		}
		return nil, errInvite("invite code has no remaining uses")
	}
	return &inv, nil
}

func redeemInvite(db *gorm.DB, inviteID string) error {
	res := db.Model(&models.InviteCode{}).
		Where("id = ? AND is_active = ? AND used_count < max_uses", inviteID, true).
		UpdateColumn("used_count", gorm.Expr("used_count + 1"))
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected == 0 {
		return errInvite("invite could not be redeemed")
	}
	return nil
}

type inviteError string

func (e inviteError) Error() string { return string(e) }

func errInvite(msg string) error { return inviteError(msg) }
