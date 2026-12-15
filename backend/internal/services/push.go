package services

import (
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"

	webpush "github.com/SherClockHolmes/webpush-go"
	"github.com/l5s1/health-registry/internal/models"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
	"gorm.io/gorm/logger"
)

// Push delivers Web Push notifications to subscribed browsers.
type Push struct {
	DB           *gorm.DB
	VAPIDPublic  string
	VAPIDPrivate string
	VAPIDSubject string // mailto: or https:// contact (default: the public site URL)
	Enabled      bool

	// sendFn delivers one payload to one subscription (replaced in tests).
	sendFn func(sub models.PushSubscription, body []byte)
	// sem bounds concurrent background sends; wg lets tests/shutdown wait.
	sem chan struct{}
	wg  sync.WaitGroup
}

const (
	pushHTTPTimeout   = 10 * time.Second
	pushMaxConcurrent = 8
)

func (p *Push) init() {
	p.sendFn = p.sendOne
	p.sem = make(chan struct{}, pushMaxConcurrent)
}

// NewPush loads VAPID from env or AppConfig; generates and persists keys if missing.
func NewPush(db *gorm.DB) *Push {
	p := &Push{
		DB:           db,
		VAPIDSubject: envOr("VAPID_SUBJECT", "https://l5s1.com"),
	}
	p.init()
	pub := strings.TrimSpace(os.Getenv("VAPID_PUBLIC_KEY"))
	priv := strings.TrimSpace(os.Getenv("VAPID_PRIVATE_KEY"))
	if pub == "" || priv == "" {
		// Try DB-stored keys (survive restarts without env)
		pub = getConfig(db, models.ConfigVAPIDPublic)
		priv = getConfig(db, models.ConfigVAPIDPrivate)
	}
	if pub == "" || priv == "" {
		newPriv, newPub, err := webpush.GenerateVAPIDKeys()
		if err != nil {
			log.Printf("push: VAPID generate failed: %v — web push disabled", err)
			return p
		}
		pub, priv = newPub, newPriv
		_ = setConfig(db, models.ConfigVAPIDPublic, pub)
		_ = setConfig(db, models.ConfigVAPIDPrivate, priv)
		log.Printf("push: generated and stored VAPID key pair in app_configs")
	}
	p.VAPIDPublic = pub
	p.VAPIDPrivate = priv
	p.Enabled = pub != "" && priv != ""
	if p.Enabled {
		log.Printf("push: web push enabled (public key loaded)")
	}
	return p
}

func envOr(k, def string) string {
	if v := strings.TrimSpace(os.Getenv(k)); v != "" {
		return v
	}
	return def
}

func getConfig(db *gorm.DB, key string) string {
	if db == nil {
		return ""
	}
	var row models.AppConfig
	if err := db.First(&row, "key = ?", key).Error; err != nil {
		return ""
	}
	return row.Value
}

func setConfig(db *gorm.DB, key, value string) error {
	row := models.AppConfig{Key: key, Value: value, UpdatedAt: time.Now().UTC()}
	return db.Clauses(clause.OnConflict{
		Columns:   []clause.Column{{Name: "key"}},
		DoUpdates: clause.AssignmentColumns([]string{"value", "updated_at"}),
	}).Create(&row).Error
}

// PushPayload is the JSON body for the service worker.
type PushPayload struct {
	Title string `json:"title"`
	Body  string `json:"body"`
	URL   string `json:"url,omitempty"`
	Kind  string `json:"kind,omitempty"`
	Tag   string `json:"tag,omitempty"` // notification tag for collapsing
}

// SendToUser pushes to all of a user's subscriptions (best-effort).
func (p *Push) SendToUser(userID string, payload PushPayload) {
	if p == nil || !p.Enabled || p.DB == nil || userID == "" {
		return
	}
	var subs []models.PushSubscription
	if err := p.DB.Where("user_id = ?", userID).Find(&subs).Error; err != nil || len(subs) == 0 {
		return
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return
	}
	send := p.sendFn
	if send == nil {
		send = p.sendOne
	}
	for _, sub := range subs {
		send(sub, body)
	}
}

// SendToUserAsync dispatches SendToUser on a background goroutine (bounded
// concurrency, panic-safe) so request handlers never wait on push services.
func (p *Push) SendToUserAsync(userID string, payload PushPayload) {
	if p == nil || !p.Enabled || p.DB == nil || userID == "" {
		return
	}
	p.wg.Add(1)
	go func() {
		defer p.wg.Done()
		defer func() {
			if r := recover(); r != nil {
				log.Printf("push: recovered panic in background send: %v", r)
			}
		}()
		if p.sem != nil {
			p.sem <- struct{}{}
			defer func() { <-p.sem }()
		}
		p.SendToUser(userID, payload)
	}()
}

// SetSender replaces the per-subscription delivery function (tests).
func (p *Push) SetSender(fn func(sub models.PushSubscription, body []byte)) { p.sendFn = fn }

// Wait blocks until in-flight background sends finish (tests, shutdown).
func (p *Push) Wait() { p.wg.Wait() }

func (p *Push) sendOne(sub models.PushSubscription, body []byte) {
	s := &webpush.Subscription{
		Endpoint: sub.Endpoint,
		Keys: webpush.Keys{
			P256dh: sub.P256dh,
			Auth:   sub.Auth,
		},
	}
	resp, err := webpush.SendNotification(body, s, &webpush.Options{
		Subscriber:      p.VAPIDSubject,
		VAPIDPublicKey:  p.VAPIDPublic,
		VAPIDPrivateKey: p.VAPIDPrivate,
		TTL:             60 * 60 * 24, // 24h
		Urgency:         webpush.UrgencyNormal,
		HTTPClient:      &http.Client{Timeout: pushHTTPTimeout},
	})
	if err != nil {
		log.Printf("push: send error user=%s: %v", sub.UserID, err)
		return
	}
	defer resp.Body.Close()
	// Gone / Not Found → drop subscription
	if resp.StatusCode == 404 || resp.StatusCode == 410 {
		_ = p.DB.Where("id = ?", sub.ID).Delete(&models.PushSubscription{}).Error
		log.Printf("push: removed stale subscription %s", sub.ID)
		return
	}
	if resp.StatusCode >= 400 {
		log.Printf("push: unexpected status %d for user=%s", resp.StatusCode, sub.UserID)
	}
}

// UpsertSubscription stores or updates a browser push subscription for a user.
// An endpoint already owned by a different user is rejected — endpoints are
// secrets, and silently reassigning them would hijack another user's push.
func (p *Push) UpsertSubscription(userID, endpoint, p256dh, auth, ua string) error {
	if p == nil || p.DB == nil {
		return gorm.ErrInvalidDB
	}
	row := models.PushSubscription{
		UserID:    userID,
		Endpoint:  endpoint,
		P256dh:    p256dh,
		Auth:      auth,
		UserAgent: ua,
		UpdatedAt: time.Now().UTC(),
	}
	var existing models.PushSubscription
	err := p.DB.Where("endpoint = ?", endpoint).First(&existing).Error
	if err == nil {
		if existing.UserID != userID {
			return fmt.Errorf("endpoint is already subscribed by another user")
		}
		return p.DB.Model(&existing).Updates(map[string]interface{}{
			"p256dh":     p256dh,
			"auth":       auth,
			"user_agent": ua,
			"updated_at": time.Now().UTC(),
		}).Error
	}
	if !errors.Is(err, gorm.ErrRecordNotFound) {
		return err
	}
	row.CreatedAt = time.Now().UTC()
	return p.DB.Create(&row).Error
}

// DeleteSubscription removes by endpoint (must belong to user).
func (p *Push) DeleteSubscription(userID, endpoint string) error {
	if p == nil || p.DB == nil {
		return nil
	}
	return p.DB.Where("user_id = ? AND endpoint = ?", userID, endpoint).
		Delete(&models.PushSubscription{}).Error
}

// CountForUser returns how many push endpoints the user has.
func (p *Push) CountForUser(userID string) int64 {
	if p == nil || p.DB == nil {
		return 0
	}
	var n int64
	_ = p.DB.Model(&models.PushSubscription{}).Where("user_id = ?", userID).Count(&n)
	return n
}

// HasSubscription reports whether userID owns an exact match for endpoint.
// Uses a silent DB session so the secret endpoint URL is never written to logs.
func (p *Push) HasSubscription(userID, endpoint string) bool {
	if p == nil || p.DB == nil || userID == "" || endpoint == "" {
		return false
	}
	var n int64
	silent := p.DB.Session(&gorm.Session{Logger: logger.Discard})
	if err := silent.Model(&models.PushSubscription{}).
		Where("user_id = ? AND endpoint = ?", userID, endpoint).
		Count(&n).Error; err != nil {
		return false
	}
	return n > 0
}
