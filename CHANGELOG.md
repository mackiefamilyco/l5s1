# Changelog

All notable changes to L5S1 are documented here.

Format inspired by [Keep a Changelog](https://keepachangelog.com/). Versions follow pre-release semver: `v0.0.1-beta.N`.

> Image pull commands in entries up to `v0.0.1-beta.35` used the pre-move owner path, shown here as `<previous-owner>`.

## [Unreleased]

### Added
- **`Security` GitHub Actions workflow (`.github/workflows/security.yml`):** low-noise CVE scanning on PRs and pushes to `dev`, weekly (Mondays 08:00 UTC) and on manual dispatch. Jobs: `govulncheck` (pinned `v1.11.0`), `trivy-fs` (repo filesystem) and `trivy-image` (local `docker build` of the image). Trivy fails only on fixable `CRITICAL`/`HIGH` findings (`ignore-unfixed`); `aquasecurity/trivy-action` is pinned to a commit SHA with Trivy `v0.77.0`. Table output in logs, no SARIF upload, `contents: read` only. Docs: `docs/05-security-scan.md`, `README.md`.
- No application code, schema, or version changes.

## [0.0.1-beta.41] — 2026-12-20

### Added
- **Six CSP-safe inline SVG graphs for Visit summary and Doctor sheet (`frontend/js/summary-graphs.js`, `frontend/js/summary-chart.js`, `frontend/js/doctor-sheet.js`, `frontend/js/clinician.js`, `frontend/css/app.css`, `frontend/css/polish.css`):**
  1. **Doctor sheet compact pain sparkline & severity-mix strip:** two print-first SVGs between `.ds-metrics` and `.ds-two-col` (on both patient and partner read-only Doctor sheets; hidden when `pain_count == 0`): daily avg sparkline (`viewBox="0 0 540 74"`) with 1–3 / 4–6 / 7–10 bands, dashed 4/7 threshold lines, min–max whiskers, highlighted worst-day peak label, and care partner note diamond markers, plus a 100% stacked severity-mix strip (`viewBox="0 0 540 22"`) using color and SVG `<pattern>` hatching (solid / diagonal / crosshatch) with explicit counts and percentages, capped under `~85pt` in `@media print` to preserve the one-page print budget.
  2. **Pain by tag lollipop chart:** horizontal diverging dumbbell SVG under Visit summary → **Tags in period** comparing average pain on entries with vs. without each qualifying tag (`pain_count >= 3` and `without_pain_count >= 3`, top 10, dashed overall average reference line, association-only caption, and toggleable table showing all tags including low-sample entries).
  3. **Time-of-day & day-of-week timing patterns:** new **Timing patterns** section after Pain distribution (hidden when `pain_count < 5`), computed client-side in browser-local time across 4 time-of-day blocks (Morning/Afternoon/Evening/Night) and Mon–Sun bars with min–max whiskers, `n=` labels, dimmed `n < 3` buckets, weekday vs. weekend comparison (when both have `n >= 3`), and 4-row / 7-row toggleable tables.
  4. **Daily severity calendar grid & flare-streak summary:** WAI-ARIA **Trend line | Calendar** switcher in Pain over time (and standalone Daily activity calendar for pain-0 check-in users) showing full-period Good / Moderate / Flare / Longest flare streak / Check-in counts and a 7-row (Mon–Sun) × up to 16-week peak-pain calendar grid with distinct non-color encodings (diagonal hatch + thick border on flares, hollow ring on check-ins, dotted outline labeled "Not logged" on empty days).
  5. **This period vs. prior period comparison:** compact horizontal 1–10 range/bullet strip directly below Overview stats (hidden when prior period `pain_count < 3`) with three arrow-and-text delta chips (avg pain, severe 7–10 share, pain reading counts), toggleable table, and an optional compact one-line delta annotation on the Doctor sheet Average pain metric.
  6. **Weekly (or daily for 7d) symptom / tag frequency mini-bars:** small-multiple SVG grid for top 6 tags across all check-ins (including pain 0), collapsible under **Tags in period** and expanded prominently when `pain_count == 0` (hidden when fewer than 2 active periods or fewer than 3 tagged entries).
- **Additive `GET /api/logs/summary` fields (`backend/internal/handlers/health.go`):**
  - `tag_pain_stats`: per-tag with-vs-without pain aggregates (`key`, `count`, `pain_count`, `avg_pain`, `without_pain_count`, `avg_pain_without`, `delta`), deduplicating repeated tags within one entry, respecting the pack filter, and excluding `pain_level = 0` from pain averages (computed in-memory with zero extra queries).
  - `previous_period`: equal-length immediately preceding window `[since - span, since)` aggregates (`since`, `until`, `count`, `pain_count`, `avg_pain`, `min_pain`, `max_pain`, `severe_count`, `entries_per_week`) under the same pack filter (`is_observation = false`); omitted/`null` when no prior window is defined.
- **PWA cache hygiene (`frontend/sw.js`):** added `/js/summary-graphs.js` to `PRECACHE`.
- **Tests:** added Go tests in `backend/tests/visit_summary_test.go` (`TestSummaryTagPainStatsDedupPainZeroAndPackFilter`, `TestSummaryPreviousPeriodRangesPackAndBoundaries`), new JS unit test suite `frontend/tests/summary-graphs.test.js` covering all six renderers/helpers and CSP/a11y checks, and expanded `frontend/tests/doctor-sheet.test.js`.
- No database schema changes, migrations, or version bump.

## [0.0.1-beta.40] — 2026-12-20

### Added
- **Public privacy policy and terms of use pages:** `GET|HEAD /privacy` and `/terms` serve static `frontend/privacy.html` and `frontend/terms.html` to everyone (signed in or not, no auth), with `Cache-Control: no-cache` and the unchanged security headers/CSP. `/privacy/` and `/terms/` redirect to the canonical paths. Styles are appended to `frontend/css/landing.css` (`.lp-legal`).
- Landing footer "coming soon" placeholders replaced with real links; the app footer gets small **Privacy** and **Terms** links.
- Service worker: `/privacy` and `/terms` are precached tolerantly (`PRECACHE_OPTIONAL`), and offline navigations to them never fall back to the `/app` shell.
- **Tests:** `backend/tests/legal_routes_test.go`, `frontend/tests/legal-pages.test.js`.
- No schema, data or version changes.

## [0.0.1-beta.39] — 2026-12-16

### Docs
- README refresh (`README.md`, `README.dev.md`): plain-language intro (what l5s1 is and who it is for), a phone-width screenshot gallery in `docs/screenshots/` made only from fake demo data (landing page, check-in in light and dark mode, tags and favourites, timeline, summary charts, doctor sheet and questions to ask), a short plain feature overview, a short Quick start with self-host pointer, and the "Not medical advice" note kept near the top. Existing setup, configuration and backup sections are unchanged apart from updating the example image tag to `v0.0.1-beta.38`.
- `VERSION` updated from `0.0.1-beta.36` to `0.0.1-beta.38` to match the latest release tag.

### Added
- **"Repeat last" check-in button (`frontend/js/patient.js`, `frontend/js/helpers.js`):** adds a one-tap **Repeat last** button on the check-in form that pre-fills pain level, tags, and notes from the signed-in user's most recent non-observation entry (combining server history and pending offline-queue entries) without saving automatically or touching the **When** backdating field. Automatically hidden/disabled when the user has no earlier entries and fails gracefully if the last entry cannot be fetched.
- **Favourite tags (backend + frontend):**
  - Added nullable `users.favorite_tags` JSON column via idempotent one-time migration `quick-wins-user-favorite-tags` (with pre-migration `.bak` on existing DBs).
  - Added authenticated, caller-scoped endpoints `GET|PUT /api/tags/favorites` and `POST|DELETE /api/tags/favorites/:key`; `GET /api/tags` returns visible `favorite_tags` alongside the existing pack-grouped `groups`.
  - Users can pin/unpin favourite tags either directly on the check-in picker (**★ Favourites** mode) or in **Profile → Favourite tags**. Favourites appear pinned at the top of the tag picker in an always-open **Favourites** group while keeping all pack-grouped collapsible groups intact; tapping a favourited tag in either group keeps selection state and pack header counts in sync.
- **One-page Doctor sheet (backend + frontend):**
  - Added nullable `users.doctor_questions` JSON column via idempotent one-time migration `quick-wins-user-doctor-questions` (with pre-migration `.bak` on existing DBs) and authenticated, caller-scoped `GET|PUT /api/auth/doctor-questions` so questions follow the user across devices.
  - Added a **Visit summary / Doctor sheet** switcher in Summary (`frontend/js/clinician.js`, `frontend/js/doctor-sheet.js`) while keeping the existing Visit summary, Print, and Share intact. The compact one-page **Doctor sheet** shows display name, date range, average pain, pain range, worst days, top tags, partner notes when present, and an editable **Questions to ask** list (add/edit/remove). Print output includes saved questions (or blank writing lines when empty) and hides edit controls, buttons, and navigation.
- **iPhone "Add to Home Screen" help card (`frontend/js/ios-install.js`, `frontend/index.html`):** shows a compact, non-blocking, dismissible card in iOS/iPadOS Safari when the app is not installed (checking `navigator.standalone` and `display-mode: standalone`, excluding desktop, Android, installed PWAs, and non-Safari iOS browsers). Explains tapping Share → **Add to Home Screen** and that notifications on iPhone require the installed app; remembers dismissal in `localStorage` (`l5s1-ios-a2hs-dismissed`).
- **Accessibility improvements (`frontend/js/helpers.js`, `frontend/js/theme-init.js`, `frontend/js/theme.js`, `frontend/js/profile.js`, `frontend/css/polish.css`):**
  - Plain-language word labels on the 0–10 pain scale shown alongside the chosen number and exposed to screen readers via `aria-describedby` and descriptive radio `aria-label`s, aligned with Mild (1–3), Moderate (4–6), Severe (7–10), and No pain (0).
  - **Large text** toggle in **Profile → Appearance**, persisted per device in `localStorage` (`l5s1-text-size`) and applied pre-paint in `/js/theme-init.js` with responsive wrapping for 200% zoom.
  - Accessibility pass: added missing `<label>` on the Partner observation textarea, consistent high-contrast `:focus-visible` outlines in light and dark mode, 44px minimum tap targets on interactive controls, and raised UI copy below `0.85rem` to at least `0.85rem` (keeping only tiny spatial badge/chart-axis exceptions).
- **Tests:** added Go migration and API tests (`backend/internal/database/quick_wins_migration_test.go`, `backend/tests/quick_wins_test.go`, updated `combined_migrations_test.go`) and frontend unit tests (`frontend/tests/doctor-sheet.test.js`, `frontend/tests/ios-install.test.js`, plus additions in `helpers.test.js`, `tag-groups.test.js`, and `theme.test.js`).
- **Public landing page for signed-out visitors:** `GET /` now serves `frontend/landing.html` (hero "Log in seconds on a bad day", feature list, fake-data SVG/CSS sample views, invite-only access note, footer disclaimer, "A SteadyHarden product", placeholder privacy/terms text) to visitors without a valid session cookie and without a query string. Signed-in users, any `/?query` deep link (`?invite=`, `?mode=`), `/app` and every other SPA path still get the app. `/app` is a new explicit app-shell route; "Sign in" buttons link there. `/` responses send `Cache-Control: no-cache` and `Vary: Cookie`.
- `frontend/js/landing.js` + DOM-free `frontend/js/landing-route.js`: sends every installed PWA (standalone) launch to `/app`, regardless of session or remembered username. Fragments are not forwarded (the app has no hash routes), so in-page anchors like the skip link keep working. New `frontend/css/landing.css` reuses the app theme tokens (light/dark).
- "See a demo" section: in-memory sample entries on hard-coded fake data, labelled "Demo — sample data" (`frontend/js/landing-demo.js`); no API calls and no storage reads/writes.
- "What is L5S1?" link on the app sign-in screen back to `/` (hidden in the installed PWA).
- Go tests `backend/tests/landing_routes_test.go` and frontend `tests/landing-route.test.js`.

### Changed
- `frontend/sw.js`: precaches the app shell as `/app` instead of `/`, never caches navigations to `/` (landing vs app depends on the session), and falls back offline to the `/app` shell. Landing JS/CSS go in a separate `PRECACHE_OPTIONAL` list cached with `Promise.allSettled`, so a landing asset failure cannot block a service worker update; `/app` and the app assets stay in the strict `cache.addAll` list.

### Fixed
- **Doctor sheet ("Questions to ask") save failure draft preservation (`frontend/js/doctor-sheet.js`, `frontend/js/clinician.js`):** failing to save a new or edited doctor question no longer clears the text the user typed; the draft stays in the input alongside the error message so the user can retry cleanly, clearing only on a successful save.
- **Partner read-only Doctor sheet questions (`backend/internal/handlers/health.go`, `frontend/js/clinician.js`, `frontend/js/doctor-sheet.js`):** `GET /api/logs/summary` now returns the subject's `doctor_questions` under the same authorization rules as the rest of the summary (own user, linked partner with read or write access, or admin; 403 for unlinked/revoked users), and the Partner Doctor sheet displays them read-only without edit controls while keeping `PUT /api/auth/doctor-questions` strictly caller-scoped.
- **Version-derived pre-migration SQLite backup names (`backend/internal/database/sqlite.go`):** automatic pre-migration backups are now named `l5s1.db.pre-migrate-<version>-<timestamp>.bak` using a filename-sanitised running app version instead of the hard-coded `pre-beta36` label, without changing backup timing or touching existing backup files.
- **Tests (beta.39 fixes):** added Go tests in `backend/tests/quick_wins_test.go` and `backend/internal/database/sqlite_test.go` (plus updated migration backup globs across `backend/internal/database/*_test.go`) and JS unit tests in `frontend/tests/doctor-sheet.test.js`.
- **PWA cache consistency (prevent mixed stale/new frontend assets across deploys):**
  - **Go static & version cache headers (`backend/internal/router/router.go`):** send `Cache-Control: no-cache` for HTML (`/` and SPA fallback), `/sw.js`, `/manifest.webmanifest`, `/js/*`, and `/css/*`, and `Cache-Control: no-store` for `GET /api/version`, so Safari/WebKit never serves heuristically cached stale app files; icons and images (`/assets/*`, `/favicon.ico`, `/favicon.png`, `/apple-touch-icon.png`) keep `Cache-Control: public, max-age=86400` on 2xx/304 responses. Existing CSP and security headers remain intact.
  - **Build-derived service worker cache & network-first shell (`frontend/sw.js`, `frontend/js/register-sw.js`, `backend/internal/version/version.go`):** `/sw.js` now stamps its cache name automatically from the build version/commit (`l5s1-<version>-<commit>` with content-derived `ETag`) instead of a hand-bumped string, precaches every asset with `new Request(url, { cache: "reload" })` to bypass the browser HTTP cache, uses **network-first with offline cache fallback** for navigations and same-origin JS/CSS/manifest (cache-first for icons/images), and registers with `{ updateViaCache: "none" }`. Offline app shell, offline queue, `SKIP_WAITING` + **Update available — Reload** toast, and Web Push (`push` / `notificationclick`) behavior remain intact.
  - **Startup version-mismatch self-heal (`frontend/js/version-guard.js`, `frontend/js/app.js`):** on app start while online, compares `APP_VERSION`/`APP_COMMIT` against `GET /api/version` (`cache: "no-store"`). On mismatch, clears only `l5s1-*` CacheStorage buckets, runs `registration.update()` + `SKIP_WAITING`, and reloads once per session via a `sessionStorage` loop guard (`l5s1.swSelfHeal.v1`); handles offline mode, `/api/version` errors, and empty/`dev`/`local` commits safely, and never touches `localStorage` (offline queue, theme, remembered username), IndexedDB, or session/passkey state.
  - **Tests:** added Go tests in `backend/tests/cache_headers_test.go` and `backend/internal/version/version_test.go`, plus frontend unit tests in `frontend/tests/version-guard.test.js` covering version-mismatch logic, loop guard, SW refresh, and `PRECACHE` completeness.

## [0.0.1-beta.36] — 2026-12-15

### Changed
- Repo moved from `notfixingit3/l5s1` to the **mackiefamilyco** org (`github.com/mackiefamilyco/l5s1`; GitHub redirects the old URL). Repo and image references in `AGENTS.md`, the READMEs, `deploy/lazyapp/`, the `Dockerfile` `image.source` label and both compose files now use `mackiefamilyco/l5s1`.
- **New image path:** beta tags from `v0.0.1-beta.36` onward publish to `ghcr.io/mackiefamilyco/l5s1` (`container.yml` uses `IMAGE_NAME=${{ github.repository }}`). Rollback note: the previous package `ghcr.io/notfixingit3/l5s1` stays available only so a deployment can roll back to `v0.0.1-beta.35`; image commands in older entries below use `<previous-owner>` for that path.
- `VAPID_SUBJECT` now defaults to `https://l5s1.com` instead of a `mailto:` address (compose template and code). Existing deployments that set `VAPID_SUBJECT` are unaffected; push subscriptions keep working.
- Service worker cache bumped to `l5s1-v28-beta36-cleanup` (served JS changed, version stamp updated), then `l5s1-v29-beta36-tag-groups`, `l5s1-v30-beta36`, `l5s1-v31-beta36-features`, and `l5s1-v32-beta36-polish` (precache now includes `/css/polish.css`, `/js/theme-init.js`, `/js/theme.js`, `/js/a11y.js`, `/js/tag-groups.js`, `/js/helpers.js`, `/js/offline-queue.js`, and `/js/summary-chart.js`). Service worker no longer calls `skipWaiting()` automatically on install; `register-sw.js` shows an unobtrusive **Update available — Reload** toast that posts `SKIP_WAITING` and reloads once on `controllerchange`.
- Entry form (and edit sheet) tags: every group except **General** is now a collapsible header (`aria-expanded`/`aria-controls`, chevron, 44px touch target) that starts collapsed and shows a live selected count (e.g. `Heart · 2`). Groups with prefilled tags start expanded when editing. Tag values, payload and API are unchanged. Frontend unit tests: `cd frontend && npm test` (`node --test`, no new dependencies).

- **Home tab keeps your picks:** switching tabs no longer clears selected tags; the selection, group open/closed state and counts persist, chips are re-drawn only if the tag catalog changed, and Recent entries refresh when you return. The selection clears only after a successful save or sign-out.
- **No double-submit:** Save entry (and the edit sheet's save, and the partner observation save) is disabled while the request is in flight and shows "Saving…"; re-entrant taps are ignored.
- **Last visit no longer a day early** in US time zones: the stored calendar date (`YYYY-MM-DD` at 00:00:00Z) is displayed and round-tripped with UTC fields; stored data is unchanged and a typed date is stored as that same day (`parseLastVisit`, tested).
- **Empty optional packs stay empty:** saving no optional packs stores `none` instead of an empty string, so Stenosis is not silently re-enabled. Unset (`""`/NULL) still defaults to stenosis; existing values such as `stenosis` / `diabetes,stenosis` are untouched. No schema change; backfill and startup are idempotent and tested.
- **Push taps open the right tab:** `?mode=partner|patient|clinician` is honored on startup and via the service worker `notificationclick` (postMessage to an open app); unknown values ignored and the query is stripped with `history.replaceState`.
- **Partner tab:** opens straight to the timeline when exactly one person is linked and refreshes on every visit (including after a push tap); the observation form is hidden with a short note for read-only links; "Share my log" is a compact disclosure listing who can see your log (`GET /api/partner/granted`) with a confirmed Revoke (`DELETE /api/partner/grant/:partnerId`).
- **Recent entries:** visible Edit / Delete buttons (44px touch targets, `aria-label` with the entry time, keyboard operable); delete always asks for confirmation via the app dialog, including when triggered by swipe. Swipe stays as an optional shortcut.
- **Admin:** "Download database backup" button (`GET /api/admin/backup`, blob download, error text on failure, warning that the file holds all data).
- Frontend tests: new `frontend/tests/helpers.test.js` (mode parsing, calendar dates under `America/Phoenix`/`America/Los_Angeles`/`Pacific/Auckland`, catalog signature, re-entrancy guard, partner helpers); Go tests for pack sentinel handling, `PUT/GET /api/packs`, and pack backfill on a legacy DB run twice.

### Security
- **Go 1.27.5** (go.mod, Dockerfile builder, CI) and refreshed Go modules: x/net 0.65.0 (fixes GO-2026-7038/7049/7051/7052 that failed CI's govulncheck), x/crypto 0.61.0, modernc.org/sqlite 1.64.0, quic-go 0.66.0, sonic 1.16.0, jwt v5 5.4.0, mongo-driver 2.11.0, and others (`go get -u ./... && go mod tidy`).
- Frontend lint tooling: eslint 10.17.0; transitive `cross-spawn` patched, `npm audit` reports 0 vulnerabilities.
- CI govulncheck pin raised to v1.11.0; gosec stays at v2.30.0.

### Added
- **Pain 0–10 (backend):** `POST /api/logs`, `PATCH /api/logs/:id`, and partner observations now accept `pain_level` `0..10` (`0` = non-pain check-in, e.g. BP, glucose, sleep) and reject values outside `0..10`. `GET /api/logs/summary` excludes `pain_level = 0` from `avg_pain`, `min_pain`, `max_pain`, `pain_histogram`, per-day pain stats, and `worst_day`, while keeping those entries in `count`, `trend`, tags, and JSON/CSV exports; adds additive `pain_count`.
- **Log backdating & partner observation edit/delete (backend):** `POST /api/logs`, `PATCH /api/logs/:id`, and partner observations accept optional RFC3339 `created_at` (stored UTC; rejects before `2000-01-01` or more than 2 minutes in the future; defaults to now on create and stays unchanged when omitted on edit). Added `PATCH` and `DELETE /api/partner/patients/:id/observations/:obsId`, strictly limited to the observation's author while they still have write access to that patient.
- **Offline-queue idempotency (backend):** added nullable `health_logs.client_key` and partial unique index `idx_health_logs_user_client_key` on `(user_id, client_key) WHERE client_key IS NOT NULL` via one-time migration `beta37-health-log-client-key` (pre-migration `.bak` on existing DBs). `POST /api/logs` and `POST /api/partner/patients/:id/observations` accept optional `client_key` (`[A-Za-z0-9_-]{1,64}`) and return HTTP `200` with the existing entry on sequential or concurrent duplicate posts without duplicating rows or notifications.
- **Visit summary & per-condition last-visit dates (backend):** authorized partners (read access sufficient) can now call `GET /api/logs/summary?patient_id=<id>`. Summary adds backward-compatible `patient_id`, `daily` (per-UTC-day `date`, `count`, `pain_count`, `avg_pain`, `min_pain`, `max_pain` excluding 0), `worst_day`, `last_visit_by_pack`, `effective_last_visit_at`, and `last_visit_source`. Added nullable `users.last_visit_by_pack` JSON map via migration `beta37-user-last-visit-by-pack` (pre-migration `.bak` on existing DBs, no backfill needed) plus `GET /api/auth/last-visits` and `GET|PUT|DELETE /api/auth/last-visits/:pack`; `since_last_visit=1` uses the focused pack's date when set and falls back to `last_visit_at`.
- **Pain tap grid & pain-0 display (frontend):** replaced the pain slider on the check-in form and edit sheet with a 1–10 two-row colour-coded radiogroup tap grid (44px+ targets, keyboard arrow support) plus a **"No pain / not about pain"** (`0`) choice. Entries with `pain_level = 0` display as **Check-in** (never "Pain 0") on cards, Partner, Summary, and Notifications; Summary checks `pain_count` and shows **No pain readings** when `pain_count == 0`.
- **Backdating & partner observation edit/delete (frontend):** added a collapsible **When: Now** disclosure (`datetime-local`, `max = now`, rounded to minute, local time → RFC3339 UTC; omitted when untouched) on the entry form and edit sheet, showing server validation errors. In the Partner tab, a partner's own observations (with `can_write=true`) show visible **Edit** (text, pain tap grid, optional time via `PATCH`) and **Delete** (`appConfirm` + `DELETE`) controls; other entries show none.
- **Offline check-in queue & SW update prompt (frontend):** every check-in create sends a unique `client_key`. Network/offline/timeout failures queue the entry locally (`l5s1.offlineQueue.v1`, user-scoped, with `created_at` fixed to the Save tap), clear the form, and show an **N entries waiting to sync** bar with **Sync now**. Flushing runs strictly in FIFO order on `online`, `visibilitychange` (visible), and app start/sign-in, treating `200`/`201` as success, moving non-401 `4xx` responses to a **Could not sync** list with Discard, keeping `401` queued with a sign-in prompt, and skipping other users' entries. Added unit tests in `frontend/tests/offline-queue.test.js`.
- **Visit summary & Partner visit summary (frontend):** added a responsive, print-friendly, CSP-safe inline SVG **Pain over time** trend chart (`frontend/js/summary-chart.js`, daily avg line + min/max whiskers, `role="img"` summary + toggleable daily data table, hidden when `pain_count == 0`), tucked last-visit and custom range inputs behind a collapsible **Dates** disclosure, replaced the silent 40-entry timeline cutoff with **Showing 40 of N — Show all** toggle, wired per-condition last-visit editing (`GET|PUT|DELETE /api/auth/last-visits/:pack` with effective date + source indicator and Clear), and added a read-only **Visit summary** tab per linked patient in the Partner view (`GET /api/logs/summary?patient_id=<id>`, works for read-only links, displays server errors such as 403). Added unit tests in `frontend/tests/summary-chart.test.js`.
- `.github/dependabot.yml`: weekly grouped minor/patch updates for Go modules (`/backend`), npm (`/frontend`), GitHub Actions and Docker, all targeting `dev`; Docker `node >=25` and `@types/node` majors above 24 are ignored so Node stays on 24 LTS.
- Unit tests for `codes` (normalize/generate/rate limiter), `config` defaults, `version.String`, the ceremony/session store, and admin helpers (tag CSV rewrite, key pattern, config redaction, email check). The tag rewrite tests now exercise the real handler code instead of local copies.
- **Discoverable (usernameless) passkey sign-in:** new `POST /api/auth/login/discoverable/begin` and `POST /api/auth/login/discoverable/finish` endpoints (`BeginDiscoverableLogin` / `ValidatePasskeyLogin`) reusing the ceremony store, rate limiter, cookie/session issuance, and inactive/force-re-register checks with uniform non-enumerating 401 errors on unknown credentials or bad signatures. New passkey registrations now send `residentKey: "preferred"` (fixed option ordering in `BeginRegistration`) while keeping the username sign-in flow as fallback for existing non-discoverable credentials.
- **Per-device Web Push status:** new authenticated `POST /api/push/status` (`{endpoint}`) returning `{enabled, subscribed, total, subscription_count}` using an exact user-scoped lookup with DB logging silenced so push endpoints are never logged; existing `GET /api/push/status` is unchanged.
- **Custom tags in condition packs (`tags.pack_key`):** new nullable `pack_key` column on `tags` (migration `beta36-tags-pack-key` in `migration_state`, pre-migration backup when pending, existing rows left `NULL`). Admin tag create/update validates `pack_key` against `packs.go` keys (null/`""` clears it; system tag packs stay immutable). `GET /api/tags`, `GET /api/partner/patients/:id/tags`, `GET /api/packs`, and `GET /api/logs/summary?pack=…` treat pack-assigned custom tags as members of that pack's group instead of "More".
- **Admin polish:** `GET /api/admin/tags` computes tag usage counts in a single pass over `health_logs.tags` (eliminating the N+1 `LIKE` scan); `PATCH /api/admin/users/:id` enforces last-active-admin safety rails (cannot demote or deactivate the last active admin, returning 409, in addition to blocking self-demotion/self-lock); `GET/PUT /api/admin/config` accepts JSON boolean or `"true"`/`"false"` for `ALLOW_SIGNUPS` with strict validation, returns top-level `allow_signups`, and preserves secret redaction.
- **CSV export (`GET /api/logs/export?format=csv`):** appends `author_name` and readable `tag_labels` after the existing 7 columns (preserving order/compatibility) and neutralizes OWASP spreadsheet formula injection (`=`, `+`, `-`, `@`, tab, CR) with a leading apostrophe in every text cell without altering plain numbers or dates; Profile export help text now mentions the new columns.
- **Dark mode & accessibility (`frontend/css/polish.css`, `frontend/js/theme-init.js`, `frontend/js/theme.js`, `frontend/js/a11y.js`):**
  - Automatic dark theme following `prefers-color-scheme` with Profile **Auto / Light / Dark** override persisted in `localStorage` (`l5s1-theme`), applied pre-paint via external `/js/theme-init.js` (no inline script) with synchronized `<meta name="theme-color">` and `color-scheme`.
  - Muted text contrast raised above WCAG AA 4.5:1 in both themes: Light `--muted` `#4c616c` (6.49:1 on `#ffffff`, 6.20:1 on `#f8fafb`, 6.04:1 on `#f4f7f9`, 5.98:1 on `#f0f7f6`, up from `#6b7f8a` at 3.85–4.18:1); Dark `--muted` `#9db3c1` (8.54:1 on `#0c1419`, 7.70:1 on `#131f27`, 6.85:1 on `#1a2933`, 6.89:1 on `#142a2e`).
  - 44px minimum touch targets on mobile for `.notif-btn`, tag chips, `.clin-presets button`, `.clin-pack-btn`, header/action buttons, and admin controls; `aria-pressed` kept in sync on all tag chips (Home, Edit sheet, Partner) and Summary preset/pack filter buttons.
  - Modal focus trap (`Tab`/`Shift+Tab`), `Escape` dismiss, and focus restoration to opener on `#app-dialog`, `#entry-edit-sheet`, and `#obs-edit-sheet`; notification items rendered as real `<button>` elements with `aria-expanded`/`aria-controls` on `#btn-notifications` and `Escape` dismiss; Admin, Auth, and Partner subtabs upgraded to full WAI-ARIA `tablist`/`tab`/`tabpanel` with roving `tabindex` (`ArrowLeft`/`ArrowRight`/`Home`/`End`) and `role="status" aria-live="polite"` status regions; `prefers-reduced-motion` honoured for both CSS animations/transitions and JS swipe transitions.
- **Frontend cleanup & sharing:** removed CSP-blocked Google Fonts `@import` in favor of system font stacks; moved `@media print` `break-inside: avoid` from `.entry-list` to `.entry-card` (with light-theme print reset and preserved chart/badge colors); replaced `window.prompt` share fallback with an in-app read-only selectable textarea + **Copy** dialog (`appShareText`) including **all** period observations (no 8-item cap); replaced remaining inline `style=` attributes (including SVG `<rect>` histogram bars) to stay strictly CSP-clean.
- **Easier sign-in & per-device push UI:** Sign-in screen now leads with **Sign in with a passkey** (`POST /api/auth/login/discoverable/{begin,finish}`, omitting `allowCredentials`), handles `NotAllowedError`/cancel calmly, and offers **Use my username instead** for the existing username flow; remembers only the last signed-in username (`l5s1-last-username`, never tokens) to prefill the username field. Profile push status queries `POST /api/push/status` with this browser's active `pushManager` subscription endpoint to show `This device: on/off, N devices total` and sync Enable/Disable buttons.
- **Admin UI polish:** added an **Instance** card at the top of Admin with the `ALLOW_SIGNUPS` switch (`role="switch"`, `aria-checked`, wired to `GET/PUT /api/admin/config`, warning text, never displaying secrets) alongside the database backup download; replaced the three per-user role buttons with a single confirmed role `<select>` (`patient`/`partner`/`admin`) surfacing server last-admin/self-demote errors; added optional condition pack selectors (`pack_key`) to the create-tag form and custom tag rows (`PATCH /api/admin/tags/:id`) while displaying system tag packs read-only.
- **Frontend unit tests:** added `frontend/tests/theme.test.js`, `frontend/tests/a11y.test.js`, `frontend/tests/offline-queue.test.js`, and `frontend/tests/summary-chart.test.js`, and expanded `frontend/tests/helpers.test.js` (44 tests total covering theme resolution, focus trap/tablist navigation, full-observation share formatting, username sanitization, passkey error classification, per-device push status formatting, admin pack/role helpers, pain-0/backdating helpers, offline queue FIFO/idempotency, and SVG trend chart/timeline pagination).

### Docs / cleanup
- `README.md`/`README.dev.md`: full env-var table, current feature summary, "not a medical device" statement, rollback note for the old image path.
- `docs/ARCHITECTURE.md`: complete API list, domain model, SQLite-only stack; early design docs (02, 03) marked historical and corrected (no `DATABASE_URL`, seed admin username, partner grant body).
- `AGENTS.md`: SQLite-only, Dependabot note. `docs/05-security-scan.md`: refreshed versions, staticcheck row.
- Landing README (`README.main.md`, mirrored on `main`) now shows `v0.0.1-beta.36` and the `mackiefamilyco` image path.
- Removed unused `appAlert` dialog helper and the unreferenced `pair` test type; `.env.example` uses `SEED_ADMIN_USERNAME`.

### Fixed (data safety, backend)
- **Passkeys are no longer deleted at startup.** The old boot sweep removed credentials with `sign_count=0` and `backup_eligible` false/NULL, which also matches legitimate device-bound passkeys and hardware keys. The sweep is removed outright (it was a one-time cleanup of a long-gone bug); nothing deletes credentials at boot. Tests prove such credentials survive repeated `Connect()`.
- **Partner sharing keeps roles.** `POST /api/partner/grant` no longer flips the grantee to `partner`, and any signed-in user may grant access to their own logs, so two users can each be patient and observer of the other. Self-grants are refused. New `GET /api/partner/granted` and `DELETE /api/partner/grant/:partnerId` list/revoke grants. One-time migration `beta36-restore-patient-roles` (recorded in the new `migration_state` table) restores `patient` for `partner`-role users who own self-authored logs or who are the patient side of a grant; admins and users without such evidence are untouched, and all access checks are role-agnostic anyway.

### Security (backend)
- `PUT /api/admin/config` now redacts secrets like `GET` does, and echoing `[redacted]` back never overwrites the stored secret.
- Revoking a passkey (own device or admin) ends the user's sessions created with that credential (plus sessions with no recorded credential); the caller's own session survives unless it used the revoked passkey.
- New `TRUSTED_PROXIES` (default loopback + private ranges) sets Gin's trusted proxies, so spoofed `X-Forwarded-For` from the internet can't dodge rate limits.
- Web Push is sent asynchronously (bounded, panic-safe) with a 10 s HTTP timeout; saving a log/observation never waits on push. Notification/push previews are truncated by runes, never splitting UTF-8.
- New admin-only `GET /api/admin/backup` streams a `VACUUM INTO` snapshot (`l5s1-backup-<UTC date>.db`, `no-store`, same-origin only, throttled, temp copy 0600 and removed).

### SQLite
- Pragmas on every pooled connection: `journal_mode=WAL`, `busy_timeout=5000`, `synchronous=NORMAL`. `cache=shared` is stripped from file DSNs (the default DSN no longer includes it). Docs describe the `-wal`/`-shm` sidecars.
- `foreign_keys=ON` only when `PRAGMA foreign_key_check` is clean after migrating with enforcement off; orphan rows log a WARNING (table/parent/count) and keep it off, deleting nothing. New read-only `make db-check DB=<path>` (`cmd/dbcheck`).
- `make data-backup` now uses `VACUUM INTO` (`cmd/dbbackup`, no sqlite3 required). Existing databases get `l5s1.db.pre-beta36-<timestamp>.bak` before the first run of this release's one-time migration.

### Upgrade notes for beta.36 deploy
See `deploy/lazyapp/README.md` ("Upgrade notes for beta.36 deploy"): back up `./data` (whole directory), pull and start, check the foreign-key log line, optionally set `TRUSTED_PROXIES`; rollback = restore the `.pre-beta36-*.bak` and run beta.35.

### Images
```bash
docker pull ghcr.io/mackiefamilyco/l5s1:v0.0.1-beta.36
docker pull ghcr.io/mackiefamilyco/l5s1:latest
```

## [0.0.1-beta.35] — 2026-11-20

### Docs
- Presented l5s1 as part of SteadyHarden, a trade name of Mackie Family Co. LLC.: ownership line added to `README.md`, `README.dev.md`, `README.main.md`, and `docs/ARCHITECTURE.md`. The app footer now reads "l5s1 is part of SteadyHarden, a trade name of Mackie Family Co. LLC." (replacing "A SteadyHarden product") followed by "Copyright © 2026 Mackie Family Co. LLC"; service worker cache bumped to `l5s1-v27-steadyharden-branding` so clients pick up the new HTML.
- Copyright holder set to Mackie Family Co. LLC (2026) in the README License section and the app footer.
- Added a proprietary, all-rights-reserved `LICENSE` at the repo root: l5s1 is proprietary software of Mackie Family Co. LLC, SteadyHarden is its trade name, and third-party components keep their own licenses. The README License sections (`README.md`, `README.dev.md`) now say proprietary/all rights reserved and point to `LICENSE` instead of "TBD"; `README.main.md` gets a matching License section; `frontend/package.json` gains `"license": "UNLICENSED"`.
- No functional, image/repo path, or deploy file changes.

## [0.0.1-beta.34] — 2026-11-20

### Security
- **CORS allowlist** — cross-origin responses only carry CORS headers for configured `WEBAUTHN_ORIGINS`; the old middleware reflected any `Origin` with credentials
- **Hardening headers** — CSP (`script-src 'self'`), `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy` on every response; the service-worker registration moved to `/js/register-sw.js` to satisfy the CSP
- **Rate limiting actually limits** — the register/login checks never recorded failures (and a check-then-record off-by-one allowed one failure too many); failed assertions, no-passkey attempts, deactivated/force-re-reg responses, and register rejections now all count, and limiter keys expire
- **Sessions die with the account** — force re-registration and account lock now invalidate the user's sessions immediately (memory + SQLite)
- **First-boot hardening** — `ALLOW_SIGNUPS` and `SEED_DEMO_ACCOUNTS` default to **off**; demo tom/jess seeding is dev-only; zero-credential shells (seeded admin) can't be claimed while signups are disabled; startup warns when an admin has no passkey; invites work regardless of the signup flag
- **Admin config redaction** — `GET /api/admin/config` no longer returns `VAPID_PRIVATE_KEY` (or any `*PRIVATE*/*SECRET*/*TOKEN*/*PASSWORD*` value)
- **Server hardening** — explicit `http.Server` timeouts (slowloris) + graceful SIGINT/SIGTERM shutdown; container runs as non-root `l5s1` user (uid `APP_UID`, Makefile passes `$(id -u)`); runtime base moves to `debian:trixie-slim`
- **Transactions** — register/finish (credential + invite/device-link redeem), tag rename/delete (log rewrite), tag move, and admin user updates are atomic

### Changed
- **Go 1.27.4** (1.25 is end-of-life) and refreshed dependencies: gin 1.12.0, gorm 1.31.2, go-webauthn 0.18.2, x/net 0.63.0, x/crypto 0.59.0, modernc.org/sqlite 1.62.0, jwt v5 5.3.1
- **CI runs on `dev` pushes and PRs** (was tag-only), adds gosec, pins gosec v2.30.0 / govulncheck v1.10.0
- Frontend lint tooling pinned (eslint 10.15.0, eslint-plugin-security 4.2.1) with a committed `package-lock.json`; CI frontend job on Node 24
- New accounts: valid invite is the mandatory gate (checked first); `ALLOW_SIGNUPS` now only gates claiming pre-created shells

### Images
```bash
docker pull ghcr.io/<previous-owner>/l5s1:v0.0.1-beta.34
docker pull ghcr.io/<previous-owner>/l5s1:latest
```

## [0.0.1-beta.33] — 2026-07-18

### Fixed
- **Mobile notifications panel** stays inside the viewport by aligning to the full header action group instead of the bell button
- Refreshed the PWA asset cache so existing mobile installs receive the corrected layout

### Images
```bash
docker pull ghcr.io/<previous-owner>/l5s1:v0.0.1-beta.33
docker pull ghcr.io/<previous-owner>/l5s1:latest
```

## [0.0.1-beta.32] — 2026-07-18

### Fixed
- **Summary focus chips** list every condition pack (Stenosis, Heart, UC, …), not only packs enabled for check-in — so you can filter the visit timeline/tags/stats to that pack anytime

### Images
```bash
docker pull ghcr.io/<previous-owner>/l5s1:v0.0.1-beta.32
docker pull ghcr.io/<previous-owner>/l5s1:latest
```

## [0.0.1-beta.31] — 2026-07-18

### Added
- **Web Push notifications** (VAPID)
  - Patient check-in → care partners’ devices
  - Partner observation → patient
  - Partner access grant → partner
  - Profile → **Enable on this device** / Disable
  - Service worker shows system notification; tap opens the app
  - Privacy-light push body (“open L5S1…”) — details stay in-app
- Subscriptions stored in SQLite; VAPID keys from env or auto-generated into `app_configs`

### Images
```bash
docker pull ghcr.io/<previous-owner>/l5s1:v0.0.1-beta.31
docker pull ghcr.io/<previous-owner>/l5s1:latest
```

## [0.0.1-beta.30] — 2026-07-18

### Added
- **Partner observation tags** from the patient’s enabled packs (Summary focus can include partner notes)
- **Export** Profile → Download JSON / CSV of your logs
- **Summary empty coaching** when a pack filter finds no matching entries/notes
- **Login/register rate limits** (IP + username) alongside invite/device-code limits

### Changed
- **Sessions last 30 days** (cookie + SQLite session TTL); less daily re-login after deploys

### Images
```bash
docker pull ghcr.io/<previous-owner>/l5s1:v0.0.1-beta.30
docker pull ghcr.io/<previous-owner>/l5s1:latest
```

## [0.0.1-beta.29] — 2026-07-18

### Added
- **Summary pack filter** (“Focus for this visit”): All conditions, or one enabled pack (Heart, Stenosis, UC, …)
  - Recalculates overview, pain histogram, tag counts, timeline, and partner notes to entries tagged with that pack
  - Untagged entries only appear under All
  - Print/share include the focus label
- `GET /api/logs/summary?pack=heart` (+ `pack_filters` list for the UI)

### Images
```bash
docker pull ghcr.io/<previous-owner>/l5s1:v0.0.1-beta.29
docker pull ghcr.io/<previous-owner>/l5s1:latest
```

## [0.0.1-beta.28] — 2026-07-18

### Added
- **Visit summary (all four)**
  1. **Print / Share** — print-friendly layout + Share (or copy text)
  2. **Care partner notes** in the selected period (author name + notes)
  3. **Last visit date** — save on Summary; **Last visit** range preset
  4. **Tags grouped by pack** in frequency (Other for history outside enabled packs)
- `User.last_visit_at`; `PATCH /api/auth/profile` accepts `last_visit_at`
- `GET /api/logs/summary` returns `observations`, `tag_groups`, `last_visit_at`, `since_last_visit=1`

### Images
```bash
docker pull ghcr.io/<previous-owner>/l5s1:v0.0.1-beta.28
docker pull ghcr.io/<previous-owner>/l5s1:latest
```

## [0.0.1-beta.27] — 2026-07-18

### Changed
- **Cleanup / security hygiene**
  - Removed unused `POST /api/admin/tags/reorder` (UI uses move up/down)
  - Dropped dead helpers: `DecodeJSON`, `RequireRoles`, rate-limiter `Remaining`, `TagKeyPacks`
  - Renamed session context key so gosec no longer false-positives “hardcoded credentials”
- `make security` clean: vet + gosec (0 issues) + govulncheck + eslint

### Images
```bash
docker pull ghcr.io/<previous-owner>/l5s1:v0.0.1-beta.27
docker pull ghcr.io/<previous-owner>/l5s1:latest
```

## [0.0.1-beta.26] — 2026-07-18

### Added
- **Tag chips grouped by pack** on check-in and edit sheet (General / Stenosis / UC / …)
- Empty-state hint when only General is enabled, with link to Profile → Tag packs
- Edit sheet keeps tags already on an entry even if that pack is now off (**On this entry**)

### Fixed
- **Sessions survive restarts/deploys** — app sessions stored in SQLite (`app_sessions`); no more mass logout when the container recreates

### Images
```bash
docker pull ghcr.io/<previous-owner>/l5s1:v0.0.1-beta.26
docker pull ghcr.io/<previous-owner>/l5s1:latest
```

## [0.0.1-beta.25] — 2026-07-17

### Added
- **Tag packs:** UC / IBD, Heart, Sleep apnea (opt-in alongside Stenosis and Diabetes)
  - UC: flare, urgency, diarrhea, blood in stool, bloating, nausea, mucus, night stools, bathroom trips
  - Heart: BP high/ok, chest pain/tightness, palpitations, heart racing, SOB, dizziness, ankle swelling
  - Sleep apnea: morning headache, headache, daytime tired, unrefreshing sleep, snoring, gasping, dry mouth, brain fog, restless sleep, naps, insomnia
- New system catalog tags seeded automatically; `TAG_ORDER_VERSION` → 3

### Images
```bash
docker pull ghcr.io/<previous-owner>/l5s1:v0.0.1-beta.25
docker pull ghcr.io/<previous-owner>/l5s1:latest
```

## [0.0.1-beta.24] — 2026-07-17

### Added
- **Tag packs** (per-user) for the check-in picker
  - **General** — always on (left / right / both sides)
  - **Stenosis / spine** — regions, sensations, walking, stenosis (default on)
  - **Diabetes** — glucose high/low (opt-in)
- Profile → **Tag packs** toggles; `GET/PUT /api/packs`; `GET /api/tags` filters by enabled packs
- Custom admin tags and unassigned system tags (e.g. UC / BP) stay visible when active
- Historical log CSV keys unchanged when packs change

### Images
```bash
docker pull ghcr.io/nottellingit3/l5s1:v0.0.1-beta.24
docker pull ghcr.io/nottellingit3/l5s1:latest
```

## [0.0.1-beta.23] — 2026-07-17

### Fixed
- **Passkey use counter** — track our own `use_count` + `last_used_at` on login (synced passkeys like Bitwarden always report authenticator `sign_count` 0)
- **This session badge** on the Profile device list for the passkey that signed you in

### Images
```bash
docker pull ghcr.io/<previous-owner>/l5s1:v0.0.1-beta.23
docker pull ghcr.io/<previous-owner>/l5s1:latest
```

## [0.0.1-beta.22] — 2026-07-17

### Fixed
- **Tab bar docks to viewport bottom** while content scrolls (flex shell instead of fragile `position:fixed`)
- **Admin tab** reliably shown for `role=admin` (harder visibility toggle; works with 4 equal tabs)

### Images
```bash
docker pull ghcr.io/<previous-owner>/l5s1:v0.0.1-beta.22
docker pull ghcr.io/<previous-owner>/l5s1:latest
```

## [0.0.1-beta.21] — 2026-07-17

### Added
- **In-app notifications** (bell in top bar)
  - Patient check-in → all linked care partners
  - Partner observation → the patient
  - New partner access grant → the partner
- APIs: `GET /api/notifications`, `GET /api/notifications/unread-count`, `POST /api/notifications/:id/read`, `POST /api/notifications/read-all`
- Unread badge + panel; poll while the tab is visible

### Images
```bash
docker pull ghcr.io/<previous-owner>/l5s1:v0.0.1-beta.21
docker pull ghcr.io/<previous-owner>/l5s1:latest
```

## [0.0.1-beta.20] — 2026-07-18

### Changed
- Footer simplified to **l5s1.com · version** (dropped “Passkeys only” fluff); still shown when signed in above the tab bar

### Images
```bash
docker pull ghcr.io/<previous-owner>/l5s1:v0.0.1-beta.20
docker pull ghcr.io/<previous-owner>/l5s1:latest
```

## [0.0.1-beta.19] — 2026-07-18

### Fixed
- **Mobile tab bar** pinned to the viewport (no longer scrolls away); Admin tab tappable with equal flex hit targets
- Version pill removed from top bar (footer only)

### Images
```bash
docker pull ghcr.io/<previous-owner>/l5s1:v0.0.1-beta.19
docker pull ghcr.io/<previous-owner>/l5s1:latest
```

## [0.0.1-beta.18] — 2026-07-18

### Added
- **Swipe recent entries** — swipe right to edit (pain/notes/tags sheet), swipe left to delete (with confirm)
- `PATCH` / `DELETE` `/api/logs/:id` for the patient’s own check-ins
- Production domain **[l5s1.com](https://l5s1.com)** in deploy template, READMEs, and GitHub About/homepage
- Partner access verification tests (view patient logs only after grant)

### Changed
- README hero uses large app-icon mark (Imagine-refined); no lockup wordmark text
- Hosted stack WebAuthn / Traefik hosts: `l5s1.com` + `www.l5s1.com`

### Fixed
- Header version pill short form so “Daily check-in” stays one line (from beta.17 follow-ups)

### Security
- `go test ./...`, `go vet`, **govulncheck** (0 reachable), **gosec** (0 issues)

### Images
```bash
docker pull ghcr.io/<previous-owner>/l5s1:v0.0.1-beta.18
docker pull ghcr.io/<previous-owner>/l5s1:latest
```

## [0.0.1-beta.17] — 2026-07-18

### Fixed
- Header version pill shows product version only; full `+commit` on tooltip

### Images
```bash
docker pull ghcr.io/<previous-owner>/l5s1:v0.0.1-beta.17
```

## [0.0.1-beta.16] — 2026-07-17

### Added
- Admin email edit; view/revoke passkeys
- System vs custom tags; custom delete with replacement
- AGENTS.md; tag-only CI multi-arch builds

### Images
```bash
docker pull ghcr.io/<previous-owner>/l5s1:v0.0.1-beta.16
```

## [0.0.1-beta.15] — 2026-07-17

### Added
- Device link codes for multi-device passkeys
- Lab/hosted compose template

### Images
```bash
docker pull ghcr.io/<previous-owner>/l5s1:v0.0.1-beta.15
```

## [0.0.1-beta.14] — 2026-07-17

### Added
- Initial beta: WebAuthn PWA, patient/partner/clinician/admin, GHCR images

## Unreleased

- (next beta)
