# AGENTS.md — L5S1 working notes

Guidance for humans and coding agents. Prefer this file for **process and constraints**; deep design lives under `docs/`.

## What this is

Passwordless multi-condition health PWA: WebAuthn passkeys, patient logs, partner observation, clinician summary, admin invites/tags.

| Layer | Stack |
|-------|--------|
| API | Go 1.27.x, Gin, GORM |
| DB | SQLite (pure Go `glebarez/sqlite`) only; no other driver is wired in |
| Auth | `go-webauthn/webauthn` only — **no passwords** |
| Frontend | Vanilla SPA under `frontend/` (no heavy framework); Node 24 for lint + `npm test` (`node --test`, pure helpers in `frontend/js/helpers.js` / `tag-groups.js`) |
| Images | Multi-arch Docker → GHCR `ghcr.io/mackiefamilyco/l5s1`; runtime `debian:trixie-slim`, non-root `l5s1` user |

Repo: **https://github.com/mackiefamilyco/l5s1**  
Live: **https://l5s1.com**  
Branches: **`dev`** = app; **`main`** = thin landing README only.

## Local first — GitHub only on beta tags

**Do not rely on Actions for day-to-day iteration.** Test locally, then cut a beta.

```bash
make up        # Docker, passkeys in ./data
make test      # Go tests
make security  # vet + gosec + govulncheck + eslint
(cd frontend && npm test)  # frontend unit tests
make run       # host process, same ./data
```

| Event | CI | Container (GHCR multi-arch) |
|-------|----|------------------------------|
| Push to `dev` | Yes (test, vet, gosec, govulncheck, eslint) | No |
| PR | Yes (same) | No |
| Tag `v*-beta.*` | Yes | Yes (parallel native amd64 + arm64) |
| `workflow_dispatch` | Yes | Yes |

Dependabot (`.github/dependabot.yml`) opens weekly grouped minor/patch PRs against `dev` for Go modules, npm, GitHub Actions and Docker; Node stays on 24 LTS (ignore `>=25`).

Container builds: **no QEMU** — matrix on `ubuntu-latest` + `ubuntu-24.04-arm`, then merge digests.  
Dockerfile skips `go test` (CI / `make test` cover that). Expect ~3–6 min vs ~15–18 min QEMU multi-arch.

When ready to release:

1. Bump `VERSION` (e.g. `0.0.1-beta.36`)
2. Update `CHANGELOG.md`, defaults in `Dockerfile` / `version.go` / docs as needed
3. Commit on `dev`
4. `git tag -a v0.0.1-beta.N -m "…" && git push origin dev && git push origin v0.0.1-beta.N`
5. Optionally refresh `main` landing from `README.main.md`

Image tags published on beta cut: `v0.0.1-beta.N`, `latest`, `dev` (alias of newest beta), `sha-<short>`.

## Frontend notes

- Any new file under `frontend/js/` or `frontend/css/` must be added to the `PRECACHE` list in `frontend/sw.js` (verified by `frontend/tests/version-guard.test.js`). The `CACHE` name (`l5s1-__L5S1_BUILD__`) is stamped automatically server-side from `internal/version` (`VERSION` + `COMMIT`, with a content-derived `ETag`), precaching uses `new Request(url, { cache: "reload" })`, and navigations plus same-origin JS/CSS/manifest use network-first with offline cache fallback (while Go sends `Cache-Control: no-cache` on HTML, `/sw.js`, `/manifest.webmanifest`, JS, and CSS, and `public, max-age=86400` on icons/images). `sw.js` waits for `SKIP_WAITING` from `register-sw.js` (registered with `{ updateViaCache: "none" }`) so users see an **Update available — Reload** toast, and `version-guard.js` self-heals once per session (via `sessionStorage` `l5s1.swSelfHeal.v1`) on startup version/commit mismatch without touching `localStorage`, IndexedDB, or session/passkey state.
- `/` serves `frontend/landing.html` to signed-out visitors with no query string, else the SPA; `/app` always serves the SPA. Landing copy must avoid medical/security claims (no "clinician", "secure", "private", "encrypted", HIPAA/FDA) and use fake sample data only. Landing JS/CSS belong in `PRECACHE_OPTIONAL` in `sw.js` (tolerant); the SW precaches `/app` strictly and must never cache navigations to `/`. `/privacy` and `/terms` are public static pages (`frontend/privacy.html`, `frontend/terms.html`; explicit routes in `router.go`, tolerant precache, no offline app-shell fallback, links in landing and app footers); edit legal copy only with owner approval. Standalone launches always go to `/app`; `landing.js` must not forward `#` fragments (in-page anchors).
- Keep DOM-free logic in `helpers.js` / `tag-groups.js` / `theme.js` / `a11y.js` / `offline-queue.js` / `summary-chart.js` / `summary-graphs.js` / `doctor-sheet.js` / `ios-install.js` / `version-guard.js` so it can be tested with `node --test`.
- Keep all HTML/JS CSP-safe: no inline `<script>`, no inline `style="..."` attributes or `<style>` blocks (use CSS classes and SVG presentation attributes). Theme (`l5s1-theme`: `auto` | `light` | `dark`) and text-size (`l5s1-text-size`: `normal` | `large`) preferences are applied pre-paint by external `/js/theme-init.js`; dark/a11y overrides live in `frontend/css/polish.css`.
- iOS/iPadOS Safari install help card (`frontend/js/ios-install.js`) shows only in non-installed iOS/iPadOS Safari and remembers dismissal in `localStorage` (`l5s1-ios-a2hs-dismissed`).
- Per-user favourite tags live in nullable `users.favorite_tags` (JSON array, `/api/tags/favorites`, migration `quick-wins-user-favorite-tags`), and Doctor sheet questions live in nullable `users.doctor_questions` (JSON array, `/api/auth/doctor-questions`, migration `quick-wins-user-doctor-questions`).
- Sign-in defaults to discoverable passkey auth (`/api/auth/login/discoverable/{begin,finish}`) with username fallback prefilled from `localStorage` (`l5s1-last-username`, username only, never tokens).
- `users.enabled_packs`: empty = never set (default stenosis), `none` = explicitly no optional packs. Use `packs.ResolveEnabled` / `packs.StorageValue`, never compare to `""` in handlers.
- `tags.pack_key`: nullable optional pack key for custom tags (`NULL` = unassigned / "More"); migrated via `beta36-tags-pack-key` in `migration_state`.
- `last_visit_at` is a calendar date (UTC midnight): format with UTC fields (`calendarDateInput`). Per-condition dates live in nullable `users.last_visit_by_pack` (JSON map `pack -> YYYY-MM-DD`, managed via `/api/auth/last-visits/:pack`, migrated via `beta37-user-last-visit-by-pack`).
- `pain_level` accepts `0..10` (`0` = non-pain check-in, displayed as **Check-in** in UI and excluded from pain statistics/histograms/daily averages/worst day while kept in entry counts and timeline).
- Offline-queue idempotency uses nullable `health_logs.client_key` (`[A-Za-z0-9_-]{1,64}`) with partial unique index `idx_health_logs_user_client_key` on `(user_id, client_key) WHERE client_key IS NOT NULL` (migrated via `beta37-health-log-client-key`); repeat POSTs return HTTP `200` with the existing row. Client queue state lives under `l5s1.offlineQueue.v1` in `localStorage`, scoped per `user_id`.

## Version display

- Product version = clean string from `VERSION` / tag (e.g. `0.0.1-beta.36`)
- Commit stamped **separately** via ldflags / `version.js`
- Display: `v0.0.1-beta.36` or `v0.0.1-beta.36+abc1234`
- **Never** bake `-g{sha}` into the version string *and* append `+{sha}` (doubled hash)

## WebAuthn / passkeys (critical)

| Rule | Detail |
|------|--------|
| Local open URL | **http://localhost:8080** only — not `127.0.0.1` |
| `WEBAUTHN_RP_ID` | Stable per environment (`localhost` local; public hostname in hosted) |
| Origins | Exact match to browser origin |
| Storage | Credential public keys + users in SQLite under **`./data`** (bind mount) |
| Sessions | In-memory — re-login after restart; passkeys remain |
| Multi-device | One user → many credentials; discoverable sign-in via `/api/auth/login/discoverable/{begin,finish}` (`residentKey: "preferred"` on new registrations) with username `/login/{begin,finish}` fallback |

### Second device bootstrap

Users **cannot** log in on a new device until it has a passkey.

1. Device A (signed in): **Profile → Generate device code** (`xxxx-xxxx`, 20 min, single use)
2. Device B: Auth → **Add device** → username + code → register passkey

Admin **invite** codes (`xxxx-xxxx`) are for **new accounts**, not extra devices.  
See `docs/06-multi-device-codes.md`.

## Codes (invites + device links)

- Stored as **8 digits**; UI shows **`xxxx-xxxx`**
- Normalize: strip non-digits before validate
- Rate-limit failed attempts (in-memory limiter)
- Device codes: max 3 active / user, user-bound, redeem only after successful WebAuthn finish

## Hosted deploy

Template: `deploy/lazyapp/` (Traefik labels, host bind `./data`, GHCR image).

```bash
# on the host (paths stay local — do not commit them)
cp .env.example .env   # set PREVIEW_HOST, WebAuthn, CrowdSec key
mkdir -p data
docker compose pull && docker compose up -d
```

- Prefer **host bind** `./data` — not named Docker volumes for SQLite
- `SECURE_COOKIE=true` + HTTPS + matching RP ID/origin
- Default image pin: `IMAGE_TAG=latest` or a specific `v0.0.1-beta.N`

## Do **not** put in git

| Keep out of the repo | OK in repo |
|----------------------|------------|
| SSH users / private hostnames | Public GitHub org / image names |
| `/opt/stacks/...` and sibling stack paths | Generic compose under `deploy/` |
| Real `.env`, CrowdSec keys, tokens | `.env.example` with placeholders |
| Lab-only inventory | Public product docs |

## Data / safety

- Never commit `./data` or `*.db`
- `make data-backup` (atomic `VACUUM INTO` via `cmd/dbbackup`, WAL-safe) / `make data-reset` (reset requires typing `YES`) / `make db-check DB=<copy>` (read-only foreign_key_check)
- SQLite is WAL: `l5s1.db-wal` / `-shm` sit beside the DB — bind-mount all of `./data`, never copy `l5s1.db` alone while running
- Any data migration: backup first (`backupBeforeMigrations`), idempotent, recorded in `migration_state`, tested against a legacy fixture twice (see `internal/database/sqlite_test.go`)
- Passkeys are never deleted at startup. `TRUSTED_PROXIES` controls which peers may set `X-Forwarded-For`
- Seeded shells (admin, demo users) may exist without passkeys. `ALLOW_SIGNUPS` (default **off**) gates claiming them via Create account; demo seeding needs `SEED_DEMO_ACCOUNTS=true` (dev only). Hosted bootstrap: enable `ALLOW_SIGNUPS` briefly to bind the admin passkey, then disable — see `deploy/lazyapp/README.md`

## Layout (short)

```
backend/          Go module (cmd/server, internal/*)
frontend/         SPA + PWA assets
branding/         Source logos; app copies under frontend/assets/brand
deploy/lazyapp/   Hosted compose template
docs/             Design + ops notes (01…06, ARCHITECTURE)
VERSION           Product version string
CHANGELOG.md      Release notes
```

## Commands cheatsheet

| Goal | Command |
|------|---------|
| Local stack | `make up` |
| Tests | `make test` |
| Security suite | `make security` |
| GHCR locally | `make pull-ghcr` (`IMAGE_TAG=…`) |
| Logs | `make logs` |
| Stop (keep data) | `make down` |

## Docs index

| Topic | Path |
|-------|------|
| Architecture | `docs/ARCHITECTURE.md` |
| WebAuthn brainstorm | `docs/01-brainstorm-webauthn.md` |
| Docker + passkeys | `docs/04-docker-passkeys.md` |
| Security scans | `docs/05-security-scan.md` |
| Multi-device codes | `docs/06-multi-device-codes.md` |
| Changelog | `CHANGELOG.md` |

When unsure: **local test → small commits on `dev` → beta tag for CI/images**. Keep secrets and private lab topology out of the tree.
