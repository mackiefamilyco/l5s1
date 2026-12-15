# L5S1 Architecture

## System intent

_l5s1 is part of SteadyHarden, a trade name of Mackie Family Co. LLC._

Progressive Web App for personal multi-condition symptom and measurement logging (optional condition packs: spine/stenosis, diabetes, UC/IBD, heart, sleep apnea). It is a logging tool, **not a medical device**. It provides:

- Ultra-low-friction mobile log entry
- Passwordless multi-device WebAuthn (device codes to enroll extra devices)
- Partner observation access
- Clinician “since last visit” summary
- Admin lifecycle controls for users, invites, passkeys and the tag catalog

## Stack

| Layer | Choice |
|-------|--------|
| API | Go 1.27.x + Gin |
| ORM / DB | GORM + SQLite (pure Go `glebarez/sqlite`, file under `DATA_DIR`). No other database driver is wired in. |
| Auth | `github.com/go-webauthn/webauthn` (no passwords) |
| Push | `webpush-go` (VAPID), optional |
| UI | Static vanilla SPA + PWA service worker (`frontend/`) |

## Domain model

```
User 1──* Credential          (multi-device passkeys)
User 1──* PartnerAccess       (as patient)
User 1──* PartnerAccess       (as partner, via PartnerID)
User 1──* HealthLog           (subject of log)
User 1──* HealthLog           (author via AuthorID)
User 1──* Notification        (in-app)
User 1──* PushSubscription    (Web Push endpoints)
InviteCode / DeviceLinkCode   (8-digit codes: new account / extra device)
Tag                           (catalog; HealthLog.Tags stores CSV keys)
AppConfig *                   (key/value runtime flags, VAPID keys)
```

App sessions are persisted in `app_sessions`; WebAuthn ceremonies, the code-attempt limiter and the session hot-cache are in-memory.

### Roles

| Role | Capabilities |
|------|----------------|
| `patient` | Own logs, grant partners, multi-device passkeys, export |
| `partner` | Same as patient for own data; also views/writes (if `CanWrite`) timelines of people who granted access |
| `admin` | `/api/admin/*`: config, users, invites, tags, revoke passkeys |

## API surface

All routes live under `/api`. Everything except `auth/register|login/*`, `auth/logout`, `push/vapid-public-key`, `healthz` and `version` requires a session; `/api/admin/*` also requires the admin role.

### Auth

- `POST /api/auth/register/begin`, `POST /api/auth/register/finish` — new account (invite), claim shell, or add device (device code)
- `POST /api/auth/login/begin`, `POST /api/auth/login/finish`
- `POST /api/auth/logout`
- `GET  /api/auth/me`, `PATCH /api/auth/profile`
- `GET  /api/auth/last-visits`, `GET|PUT|DELETE /api/auth/last-visits/:pack` — per-condition last-visit calendar dates (`YYYY-MM-DD`, stored in nullable `users.last_visit_by_pack` JSON map; falls back to `last_visit_at`)
- `PATCH|DELETE /api/auth/devices/:credId` — rename / revoke a passkey
- `GET|POST /api/auth/device-codes`, `DELETE /api/auth/device-codes/:id` — mint, list, revoke device-link codes

### Health logs

- `POST /api/logs`, `GET /api/logs` — `pain_level` 0–10 (`0` = non-pain check-in), optional `created_at` backdating (RFC3339, stored UTC, `>= 2000-01-01`, `<= now + 2m`), optional `client_key` (`[A-Za-z0-9_-]{1,64}`, partial unique index on `(user_id, client_key) WHERE client_key IS NOT NULL`, duplicate POST replays existing row with HTTP 200)
- `PATCH|DELETE /api/logs/:id` — edit (`pain_level` 0–10, notes, tags, optional `created_at`) / delete own check-ins
- `GET  /api/logs/export?format=json|csv`
- `GET  /api/logs/summary` — clinician aggregates (`since`, `since_last_visit=1`, `pack`, `patient_id`). Authorized partners (any `partner_accesses` row, read access sufficient) may pass `patient_id=<id>`. Excludes `pain_level = 0` from pain stats (`avg_pain`, `min_pain`, `max_pain`, `pain_histogram`, `daily`, `worst_day`) while keeping those entries in `count` and `trend`. Includes additive `pain_count`, `daily` (per-UTC-day aggregates), `worst_day`, `last_visit_by_pack`, `effective_last_visit_at`, and `last_visit_source`; `since_last_visit=1` prefers the focused pack's date before falling back to `last_visit_at`.

### Tags and condition packs

- `GET /api/tags` — active tags for the signed-in user
- `GET|PUT /api/packs` — available / enabled condition packs. `users.enabled_packs`: empty/NULL = never set (default pack, stenosis); `none` = the user explicitly turned every optional pack off (General only); otherwise a CSV. No schema change; startup backfill only touches empty/NULL.

### Notifications and Web Push

- `GET /api/notifications`, `GET /api/notifications/unread-count`, `POST /api/notifications/read-all`, `POST /api/notifications/:id/read`
- `GET /api/push/vapid-public-key` (public), `GET /api/push/status`, `POST|DELETE /api/push/subscribe`

### Partner

- `GET  /api/partner/patients` — patients this partner can see
- `POST /api/partner/grant` — any signed-in user shares their OWN logs with another account (grantor's role is never changed; two users can each grant the other)
- `GET  /api/partner/granted`, `DELETE /api/partner/grant/:partnerId` — list / revoke who I shared with
- `GET  /api/partner/patients/:id/logs`, `GET /api/partner/patients/:id/tags`
- `POST /api/partner/patients/:id/observations` — add observation (`pain_level` 0–10, optional `created_at` backdating and `client_key` idempotency)
- `PATCH|DELETE /api/partner/patients/:id/observations/:obsId` — edit or delete an observation (strictly author-only while write access to that patient remains)

### Admin

- `GET|PUT /api/admin/config` (secrets such as `VAPID_PRIVATE_KEY` are redacted in both responses; sending `[redacted]` back never overwrites a secret)
- `GET /api/admin/backup` — admin-only SQLite snapshot download (VACUUM INTO, throttled, same-origin only)
- `GET /api/admin/users`, `PATCH /api/admin/users/:id`, `DELETE /api/admin/users/:id/credentials/:credId`
- `GET|POST /api/admin/invites`, `PATCH /api/admin/invites/:id`
- `GET|POST /api/admin/tags`, `PATCH|DELETE /api/admin/tags/:id`, `POST /api/admin/tags/:id/move`, `POST /api/admin/tags/apply-recommended`

### Ops

- `GET /api/healthz`, `GET /api/version`

## Frontend modes

1. **Patient** — pain slider 1–10, short notes, tags from the enabled condition packs (`uc-flare`, `bp-high`, …). Non-General groups are collapsible. The tag selection, group open/closed state and counts persist across tab switches (chips are re-drawn only when the catalog changed); selection clears after a successful save or sign-out. Save buttons are disabled while a request is in flight. Recent entries show Edit / Delete buttons (delete always confirms; swipe is a shortcut).
2. **Partner** — timeline + “Observations for Doctor”. Opens directly to the timeline when one person is linked; reloads on every tab switch; the composer is hidden for `can_write=false` links; a "Share my log" disclosure lists `GET /api/partner/granted` with Revoke (`DELETE /api/partner/grant/:partnerId`).
3. **Clinician** — since last visit / date filter and per-condition focus; averages, histogram and trends. `last_visit_at` is a calendar date stored as `YYYY-MM-DDT00:00:00Z` and displayed with UTC fields, so it never shifts a day in US time zones.
4. **Admin** — users, invites, tags, and a "Download database backup" button (`GET /api/admin/backup`, blob download).

### Deep links

Push payload URLs carry `?mode=patient|partner|clinician`. On startup `app.js` reads and strips the query (`history.replaceState`); when the app is already open, `sw.js` `notificationclick` posts `{type:"l5s1-open", url}` to the page. Unknown values are ignored. Pure helpers live in `frontend/js/helpers.js` (unit-tested in `frontend/tests/`).

## Config cache

`services.ConfigCache` loads `AppConfig` rows into memory; admin PUT updates DB + cache atomically for hot flags such as `ALLOW_SIGNUPS`.
