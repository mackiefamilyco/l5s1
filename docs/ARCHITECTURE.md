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
- `GET  /api/auth/last-visits`, `GET|PUT|DELETE /api/auth/last-visits/:pack` — per-condition last-visit calendar dates (`YYYY-MM-DD`, stored in nullable `users.last_visit_by_pack` JSON map; falls back to `last_visit_at`)
- `GET|PUT /api/auth/doctor-questions` — signed-in user's editable "questions to ask" list for the one-page Doctor sheet (stored in nullable `users.doctor_questions` JSON array, max 20 items, 300 chars each)
- `PATCH|DELETE /api/auth/devices/:credId` — rename / revoke a passkey
- `GET|POST /api/auth/device-codes`, `DELETE /api/auth/device-codes/:id` — mint, list, revoke device-link codes

### Health logs

- `POST /api/logs`, `GET /api/logs` — `pain_level` 0–10 (`0` = non-pain check-in), optional `created_at` backdating (RFC3339, stored UTC, `>= 2000-01-01`, `<= now + 2m`), optional `client_key` (`[A-Za-z0-9_-]{1,64}`, partial unique index on `(user_id, client_key) WHERE client_key IS NOT NULL`, duplicate POST replays existing row with HTTP 200)
- `PATCH|DELETE /api/logs/:id` — edit (`pain_level` 0–10, notes, tags, optional `created_at`) / delete own check-ins
- `GET  /api/logs/export?format=json|csv` — CSV keeps the original 7 columns (`id`, `created_at`, `pain_level`, `short_notes`, `tags`, `is_observation`, `author_id`), appends `author_name` and readable `tag_labels`, and neutralizes OWASP spreadsheet formula injection (`=`, `+`, `-`, `@`, tab, CR) in every text cell (plain numbers such as `pain_level = 0` are exported cleanly)
- `GET  /api/logs/summary` — clinician aggregates (`since`, `since_last_visit=1`, `pack`, `patient_id`). Authorized partners (any `partner_accesses` row, read access sufficient) may pass `patient_id=<id>`. Pack focus includes custom tags assigned via `tags.pack_key`. Excludes `pain_level = 0` from pain stats (`avg_pain`, `min_pain`, `max_pain`, `pain_histogram`, `daily`, `worst_day`, `tag_pain_stats` pain averages, and `previous_period` pain averages) while keeping those entries in `count` and `trend`. Includes additive `pain_count`, `daily` (per-UTC-day aggregates), `worst_day`, `tag_pain_stats` (per-tag with-vs-without pain aggregates with per-entry deduplication), `previous_period` (equal-length preceding window `[since - span, since)` aggregates under the same pack filter, `null` when undefined), `last_visit_by_pack`, `effective_last_visit_at`, `last_visit_source`, and `doctor_questions` (subject's saved Doctor sheet questions, read-only for authorized partners); `since_last_visit=1` prefers the focused pack's date before falling back to `last_visit_at`.

### Tags and condition packs

- `GET /api/tags` — active tags for the signed-in user (plus visible `favorite_tags`); custom tags with a `pack_key` belong to that pack's group (hidden when an optional pack is disabled; `NULL` = unassigned / "More")
- `GET|PUT /api/tags/favorites`, `POST|DELETE /api/tags/favorites/:key` — signed-in user's pinned/favourite tag keys (stored in nullable `users.favorite_tags` JSON array, max 50 keys, active tags only)
- `GET|PUT /api/packs` — available / enabled condition packs (includes active custom tags with matching `pack_key`). `users.enabled_packs`: empty/NULL = never set (default pack, stenosis); `none` = the user explicitly turned every optional pack off (General only); otherwise a CSV. No schema change; startup backfill only touches empty/NULL.

### Notifications and Web Push

- `GET /api/notifications`, `GET /api/notifications/unread-count`, `POST /api/notifications/read-all`, `POST /api/notifications/:id/read`
- `GET /api/push/vapid-public-key` (public), `GET /api/push/status` (account summary), `POST /api/push/status` (per-device exact endpoint check returning `{enabled, subscribed, total, subscription_count}`; endpoint is treated as a secret and never logged), `POST|DELETE /api/push/subscribe`

### Partner

- `GET  /api/partner/patients` — patients this partner can see
- `POST /api/partner/grant` — any signed-in user shares their OWN logs with another account (grantor's role is never changed; two users can each grant the other)
- `GET  /api/partner/granted`, `DELETE /api/partner/grant/:partnerId` — list / revoke who I shared with
- `GET  /api/partner/patients/:id/logs`, `GET /api/partner/patients/:id/tags`
- `POST /api/partner/patients/:id/observations` — add observation (`pain_level` 0–10, optional `created_at` backdating and `client_key` idempotency)
- `PATCH|DELETE /api/partner/patients/:id/observations/:obsId` — edit or delete an observation (strictly author-only while write access to that patient remains)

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
2. **Patient** — 1–10 colour-coded pain radiogroup tap grid with plain-language word labels (`painWordLabel` / `aria-describedby` / radio `aria-label`) plus **"No pain / not about pain"** (`0`, displayed as **Check-in** across cards, partner, summary, and notifications), one-tap **Repeat last** button (`pickMostRecentEntry` combining server logs and offline queue, never auto-saving and preserving **When** backdating), short notes, collapsible **When: Now** backdating (`datetime-local`, local → RFC3339 UTC rounded to minute, omitted when untouched), and tags from enabled condition packs (`uc-flare`, `bp-high`, …). Pinned **Favourites** and **General** stay open while optional pack groups stay collapsible; tapping a favourited tag in either group keeps selection and counts in sync, and **★ Favourites** toggles quick pinning directly on the form. Tag selection, group open/closed state and counts persist across tab switches (chips are re-drawn only when the catalog or favourites changed); selection clears after a save or sign-out. Check-in creates include a unique `client_key` and queue locally in `l5s1.offlineQueue.v1` (`frontend/js/offline-queue.js`, user-scoped) on network/offline/timeout failures, flushing strictly in FIFO order on `online`, `visibilitychange`, sign-in, or manual **Sync now**. Save buttons are disabled while a request is in flight. Recent entries show Edit / Delete buttons (delete always confirms; swipe is a shortcut).
3. **Partner** — **Timeline** + **Visit summary** views per linked patient (WAI-ARIA keyboard-navigable subtabs). Opens directly to the patient view when one person is linked; reloads on every tab switch; the observation composer is hidden for `can_write=false` links; partners see Edit (text/pain/time via `#obs-edit-sheet`) and Delete (`appConfirm`) buttons only on their own observations while `can_write=true`; the read-only **Visit summary** sub-tab reuses `createSummaryView` (`GET /api/logs/summary?patient_id=<id>`, works for read-only links, surfaces 403 errors); a "Share my log" disclosure lists `GET /api/partner/granted` with Revoke (`DELETE /api/partner/grant/:partnerId`).
4. **Visit summary & Doctor sheet** — shared `createSummaryView` renderer (`clinician.js`, `summary-chart.js`, `summary-graphs.js`, `doctor-sheet.js`): WAI-ARIA tabs switch between the full **Visit summary** (overview stats respecting `pain_count`, period-over-period comparison strip + delta chips, **Trend line | Calendar** inline SVG daily pain trend chart and 16-week peak-pain calendar grid with flare-streak counts, pain histogram, local-time **Timing patterns** by time-of-day and day-of-week, grouped tags with **Pain by tag** with-vs-without lollipop chart and weekly/daily tag frequency mini-bars, partner notes, expandable timeline; every chart has `role="img"`, `<title>` tooltips, non-color encodings, and a `.no-print` toggleable data table) and the compact one-page **Doctor sheet** (display name, date range, average/range with optional prior-period delta, compact print-first pain sparkline with partner-note diamonds and hatched severity-mix strip capped under `~85pt` in print, worst days, top tags, partner notes if present, and a server-persisted **Questions to ask** list — editable by the account owner via `/api/auth/doctor-questions`, keeping typed add/edit drafts intact on save failure so the user can retry, and shown read-only to authorized care partners via `/api/logs/summary`'s `doctor_questions`, with clean print output hiding edit controls/buttons/navigation). Last-visit and custom-from controls sit behind a collapsible **Dates** disclosure; when a condition focus is selected, the last-visit editor uses `GET|PUT|DELETE /api/auth/last-visits/:pack` and indicates pack vs default fallback. Calendar dates use UTC-field helpers (`helpers.js`), never shifting by timezone. Share/Copy includes all period observations and falls back to an in-app read-only textarea dialog (`appShareText`).
5. **Profile** — display name/email, Appearance theme override (**Auto / Light / Dark**, `l5s1-theme`) and **Large text** switch (`l5s1-text-size`), both applied pre-paint by `/js/theme-init.js`, condition tag packs, **Favourite tags** manager, JSON/CSV export (`author_name` + `tag_labels`), per-device Web Push status (`POST /api/push/status`), passkeys, and device-link codes.
6. **Admin** — top **Instance** card (`ALLOW_SIGNUPS` switch wired to `GET/PUT /api/admin/config` + database backup download), WAI-ARIA keyboard-navigable tabs for Users (single confirmed role `<select>` with server safety rails), Invites, and Tags (custom tag `pack_key` selector; system tag pack shown read-only).

### Landing page and entry routing

`GET /` is the public entry point. The router (`wantsLanding` in `backend/internal/router/router.go`) serves `frontend/landing.html` when the request has **no query string** and **no valid session cookie** (checked with `auth.Store.GetAppSession`); otherwise it serves the SPA `index.html`. `/app` and all other non-API paths always serve the SPA (its sign-in screen when signed out). `/` sends `Cache-Control: no-cache` and `Vary: Cookie`. URL fragments never reach the server, so `frontend/js/landing.js` (logic in DOM-free `landing-route.js`) sends every installed PWA launch (`display-mode: standalone` or `navigator.standalone`) to `/app` (query/hash preserved), regardless of session or remembered username, since sessions are lost on restart. Fragments are not forwarded: the app has no hash routes, so `#main`/`#demo` stay on the landing page. The sign-in screen has a "What is L5S1?" link back to `/` (hidden when standalone); logout keeps the user on the sign-in screen. The service worker precaches `/app` (not `/`), never caches navigations to `/`, and falls back offline to the `/app` shell. Landing assets are precached tolerantly (`PRECACHE_OPTIONAL`, `Promise.allSettled`); `/app` and the app assets use the strict atomic `cache.addAll`. `/privacy` and `/terms` (GET/HEAD, public, `no-cache`) serve `frontend/privacy.html` and `frontend/terms.html` via explicit routes in the `revalidate` group (otherwise the SPA fallback would return the app shell); `/privacy/` and `/terms/` redirect to the canonical paths. They are precached tolerantly, and the service worker never falls back to the `/app` shell for them offline. The landing page makes no API calls, shows fake sample data only (including the in-memory "See a demo" in `landing-demo.js`, which touches no storage), and registers no service worker.

### Accessibility, theming, service worker & deep links

- **Theme & contrast:** `frontend/css/polish.css` defines the dark palette via CSS custom properties (including high-contrast dark-mode styling for the pain tap grid, offline banners, SW update toast, and SVG trend chart), keeps muted text >= 4.5:1 in both themes, uses system font stacks (no external Google Fonts), enforces 44px minimum mobile touch targets, resets dark colors cleanly for `@media print`, and honours `prefers-reduced-motion`.
- **Keyboard & ARIA:** `frontend/js/a11y.js` provides dialog focus traps (`#app-dialog`, `#entry-edit-sheet`, `#obs-edit-sheet`), `Escape` dismiss, opener focus restoration, and roving-tabindex navigation (`ArrowLeft`/`ArrowRight`/`Home`/`End`) for tablists (Auth, Admin, Partner subtabs). Notification items are native `<button>` elements, and filter/tag toggles keep `aria-pressed` synced.
- **Service worker, cache headers & deep links:** The Go router sends `Cache-Control: no-cache` for HTML (`/` and SPA fallback), `/sw.js`, `/manifest.webmanifest`, `/js/*`, and `/css/*` (`Cache-Control: no-store` on `/api/version`), while icons/images (`/assets/*`, `/favicon.ico`, `/favicon.png`, `/apple-touch-icon.png`) keep `public, max-age=86400` on 2xx/304 responses. `frontend/sw.js` derives its cache name automatically from the build version/commit (`l5s1-__L5S1_BUILD__` stamped server-side from `internal/version` with a content `ETag`), precaches the static shell with `new Request(url, { cache: "reload" })` so it never pulls from the HTTP cache, never caches `/api/`, `/sw.js`, or non-GET requests, uses **network-first with offline cache fallback** for navigations and same-origin JS/CSS/manifest (cache-first for icons/images), and waits for `{type:"SKIP_WAITING"}` instead of calling `skipWaiting()` during install. `frontend/js/register-sw.js` registers `/sw.js` with `{ updateViaCache: "none" }`, detects waiting workers, and presents an **Update available — Reload** toast that activates the waiting worker and reloads once on `controllerchange`. On startup while online, `frontend/js/version-guard.js` compares `APP_VERSION`/`APP_COMMIT` against `GET /api/version` (`cache: "no-store"`) and self-heals at most once per session (`sessionStorage` `l5s1.swSelfHeal.v1`) by deleting `l5s1-*` CacheStorage buckets, calling `registration.update()` + `SKIP_WAITING`, and reloading without touching `localStorage`, IndexedDB, or auth state. Push payload URLs carry `?mode=patient|partner|clinician`. On startup `app.js` reads and strips the query (`history.replaceState`); when the app is already open, `sw.js` `notificationclick` posts `{type:"l5s1-open", url}` to the page. Unknown values are ignored. Pure helpers live in `frontend/js/helpers.js`, `frontend/js/tag-groups.js`, `frontend/js/theme.js`, `frontend/js/a11y.js`, `frontend/js/offline-queue.js`, `frontend/js/summary-chart.js`, `frontend/js/summary-graphs.js`, `frontend/js/doctor-sheet.js`, `frontend/js/ios-install.js`, and `frontend/js/version-guard.js` (unit-tested in `frontend/tests/`). An iPhone/iPad Safari **Add to Home Screen** help card (`frontend/js/ios-install.js`) appears only when running in non-installed iOS/iPadOS Safari and persists dismissal in `localStorage` (`l5s1-ios-a2hs-dismissed`).

## Config cache

`services.ConfigCache` loads `AppConfig` rows into memory; admin PUT updates DB + cache atomically for hot flags such as `ALLOW_SIGNUPS`.
