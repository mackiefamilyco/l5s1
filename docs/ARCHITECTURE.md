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

- `POST /api/auth/register/begin`, `POST /api/auth/register/finish` — new account (invite), claim shell, or add device (device code); new registrations request `residentKey: "preferred"` so modern passkeys are discoverable while keeping compatibility with non-resident keys
- `POST /api/auth/login/begin`, `POST /api/auth/login/finish` — username/email fallback sign-in (works with older non-discoverable passkeys)
- `POST /api/auth/login/discoverable/begin`, `POST /api/auth/login/discoverable/finish` — usernameless passkey sign-in (`BeginDiscoverableLogin` / `ValidatePasskeyLogin`, uniform non-enumerating errors, rate-limited)
- `POST /api/auth/logout`
- `GET  /api/auth/me`, `PATCH /api/auth/profile`
- `PATCH|DELETE /api/auth/devices/:credId` — rename / revoke a passkey
- `GET|POST /api/auth/device-codes`, `DELETE /api/auth/device-codes/:id` — mint, list, revoke device-link codes

### Health logs

- `POST /api/logs`, `GET /api/logs`
- `PATCH|DELETE /api/logs/:id`
- `GET  /api/logs/export?format=json|csv` — CSV keeps the original 7 columns (`id`, `created_at`, `pain_level`, `short_notes`, `tags`, `is_observation`, `author_id`), appends `author_name` and readable `tag_labels`, and neutralizes OWASP spreadsheet formula injection (`=`, `+`, `-`, `@`, tab, CR) in every text cell
- `GET  /api/logs/summary` — clinician aggregates (`since`, `since_last_visit=1`, `pack`); pack focus includes custom tags assigned via `tags.pack_key`

### Tags and condition packs

- `GET /api/tags` — active tags for the signed-in user; custom tags with a `pack_key` belong to that pack's group (hidden when an optional pack is disabled; `NULL` = unassigned / "More")
- `GET|PUT /api/packs` — available / enabled condition packs (includes active custom tags with matching `pack_key`). `users.enabled_packs`: empty/NULL = never set (default pack, stenosis); `none` = the user explicitly turned every optional pack off (General only); otherwise a CSV. No schema change; startup backfill only touches empty/NULL.

### Notifications and Web Push

- `GET /api/notifications`, `GET /api/notifications/unread-count`, `POST /api/notifications/read-all`, `POST /api/notifications/:id/read`
- `GET /api/push/vapid-public-key` (public), `GET /api/push/status` (account summary), `POST /api/push/status` (per-device exact endpoint check returning `{enabled, subscribed, total, subscription_count}`; endpoint is treated as a secret and never logged), `POST|DELETE /api/push/subscribe`

### Partner

- `GET  /api/partner/patients` — patients this partner can see
- `POST /api/partner/grant` — any signed-in user shares their OWN logs with another account (grantor's role is never changed; two users can each grant the other)
- `GET  /api/partner/granted`, `DELETE /api/partner/grant/:partnerId` — list / revoke who I shared with
- `GET  /api/partner/patients/:id/logs`, `GET /api/partner/patients/:id/tags`
- `POST /api/partner/patients/:id/observations`

### Admin

- `GET|PUT /api/admin/config` (secrets such as `VAPID_PRIVATE_KEY` are redacted in both responses; sending `[redacted]` back never overwrites a secret; `ALLOW_SIGNUPS` accepts JSON boolean or `"true"`/`"false"` and is returned both in `config` and as top-level `allow_signups`)
- `GET /api/admin/backup` — admin-only SQLite snapshot download (VACUUM INTO, throttled, same-origin only)
- `GET /api/admin/users`, `PATCH /api/admin/users/:id` (role selector `patient`/`partner`/`admin` with safety rails against self-lock, self-demotion, and demoting or deactivating the last active admin), `DELETE /api/admin/users/:id/credentials/:credId`
- `GET|POST /api/admin/invites`, `PATCH /api/admin/invites/:id`
- `GET|POST /api/admin/tags` (single-pass usage counts over `health_logs`; optional `pack_key` on custom tags), `PATCH|DELETE /api/admin/tags/:id`, `POST /api/admin/tags/:id/move`, `POST /api/admin/tags/apply-recommended`

### Ops

- `GET /api/healthz`, `GET /api/version`

## Frontend modes

1. **Auth** — leads with one-tap discoverable passkey sign-in (`POST /api/auth/login/discoverable/{begin,finish}`) with a **Use my username instead** fallback prefilled from the last signed-in username (`localStorage` `l5s1-last-username`, username only), plus Create account (invite) and Add device (device-link code).
2. **Patient** — pain slider 1–10, short notes, tags from the enabled condition packs (`uc-flare`, `bp-high`, …). Non-General groups are collapsible. The tag selection, group open/closed state and counts persist across tab switches (chips are re-drawn only when the catalog changed); selection clears after a successful save or sign-out. Save buttons are disabled while a request is in flight. Recent entries show Edit / Delete buttons (delete always confirms; swipe is a shortcut).
3. **Partner** — timeline + “Observations for Doctor”. Opens directly to the timeline when one person is linked; reloads on every tab switch; the composer is hidden for `can_write=false` links; a "Share my log" disclosure lists `GET /api/partner/granted` with Revoke (`DELETE /api/partner/grant/:partnerId`).
4. **Clinician** — since last visit / date filter and per-condition focus; averages, SVG pain histogram, tag frequency, and timeline. `last_visit_at` is a calendar date stored as `YYYY-MM-DDT00:00:00Z` and displayed with UTC fields, so it never shifts a day in US time zones. Print pagination keeps individual `.entry-card` items together while allowing long timelines to flow across pages; Share/Copy includes all period observations and falls back to an in-app read-only textarea dialog (`appShareText`).
5. **Profile** — display name/email, Appearance theme override (**Auto / Light / Dark**, persisted in `l5s1-theme` and applied pre-paint by `/js/theme-init.js`), condition tag packs, JSON/CSV export (`author_name` + `tag_labels`), per-device Web Push status (`POST /api/push/status`), passkeys, and device-link codes.
6. **Admin** — top **Instance** card (`ALLOW_SIGNUPS` switch wired to `GET/PUT /api/admin/config` + database backup download), WAI-ARIA keyboard-navigable tabs for Users (single confirmed role `<select>` with server safety rails), Invites, and Tags (custom tag `pack_key` selector; system tag pack shown read-only).

### Accessibility, theming, and deep links

- **Theme & contrast:** `frontend/css/polish.css` defines the dark palette via CSS custom properties, keeps muted text >= 4.5:1 in both themes, uses system font stacks (no external Google Fonts), enforces 44px minimum mobile touch targets, and honours `prefers-reduced-motion`.
- **Keyboard & ARIA:** `frontend/js/a11y.js` provides dialog focus traps (`#app-dialog`, `#entry-edit-sheet`), `Escape` dismiss, opener focus restoration, and roving-tabindex navigation (`ArrowLeft`/`ArrowRight`/`Home`/`End`) for tablists. Notification items are native `<button>` elements.
- **Deep links:** Push payload URLs carry `?mode=patient|partner|clinician`. On startup `app.js` reads and strips the query (`history.replaceState`); when the app is already open, `sw.js` `notificationclick` posts `{type:"l5s1-open", url}` to the page. Unknown values are ignored. Pure helpers live in `frontend/js/helpers.js`, `frontend/js/tag-groups.js`, `frontend/js/theme.js`, and `frontend/js/a11y.js` (unit-tested in `frontend/tests/`).

## Config cache

`services.ConfigCache` loads `AppConfig` rows into memory; admin PUT updates DB + cache atomically for hot flags such as `ALLOW_SIGNUPS`.
