# L5S1 Health Registry — development branch

> **Live app:** [https://l5s1.com](https://l5s1.com)  
> Active development lives on **`dev`**. **`main`** is a short landing README.

**Current version:** see [`VERSION`](./VERSION) → **v0.0.1-beta.36**

<p align="center">
  <img src="branding/logo-lockup-readme.png" alt="L5S1" width="220" />
</p>

[![CI](https://github.com/mackiefamilyco/l5s1/actions/workflows/ci.yml/badge.svg)](https://github.com/mackiefamilyco/l5s1/actions/workflows/ci.yml)
[![Container](https://github.com/mackiefamilyco/l5s1/actions/workflows/container.yml/badge.svg)](https://github.com/mackiefamilyco/l5s1/actions/workflows/container.yml)
[![Website](https://img.shields.io/badge/web-l5s1.com-0d9488)](https://l5s1.com)

## About

**l5s1 is part of SteadyHarden, a trade name of Mackie Family Co. LLC.**

L5S1 is a **passwordless progressive web app** for personal multi-condition symptom and measurement logging. It gives people with several overlapping issues a **private, low-friction daily log** that they can share selectively with a care partner or a clinician. Optional condition packs (spine/stenosis, diabetes, UC/IBD, heart, sleep apnea) choose which tags appear in the check-in.

> **Not a medical device.** L5S1 is a personal logging tool. It does not diagnose, treat, monitor or give medical advice, and it is not a substitute for professional care.

| | |
|--|--|
| **Production** | [https://l5s1.com](https://l5s1.com) |
| **Auth** | WebAuthn passkeys only (discoverable usernameless sign-in + username fallback) — no passwords stored on the server |
| **Stack** | Go (Gin) + SQLite · vanilla SPA/PWA · multi-arch images on GHCR |
| **Multi-device** | User-minted 8-digit device codes (`xxxx-xxxx`) to enroll another phone/laptop |

### Product surface

- **Patient** — 1–10 colour-coded pain tap grid with plain-language word labels (so meaning is never conveyed by colour alone) plus **"No pain / not about pain"** (`0` = non-pain check-in such as BP, glucose or sleep, shown as **Check-in** and excluded from pain averages/histograms/daily trends while kept in counts and timeline), one-tap **Repeat last** button (pre-fills pain, tags, and notes from your latest check-in or offline queue without saving or overwriting backdating), collapsible **When: Now** backdating (`created_at`), offline check-in queue (`l5s1.offlineQueue.v1` with `client_key` idempotent FIFO sync, waiting bar, and **Could not sync** discard list), notes, curated tags (filtered by the condition packs you enable; groups other than General and Favourites are collapsible and show a selected count; pin **Favourite tags** from the check-in picker or Profile so they stay at the top across your devices); the selection survives tab switches and is cleared only after a save; Recent entries have visible Edit / Delete buttons (delete always asks to confirm; swipe is an optional shortcut); **Auto / Light / Dark** theme and **Large text** toggle in Profile (applied pre-paint); iPhone/iPad Safari **Add to Home Screen** help card (dismissible); export your logs as CSV (with `author_name`, readable `tag_labels`, and spreadsheet formula neutralization) or JSON  
- **Partner** — observation access granted by the patient (roles never change); partners can edit (text/pain/time) or delete only their own observations while they still have write access, and authorized partners (including read-only links) have a read-only **Visit summary** tab per linked patient (`GET /api/logs/summary?patient_id=<id>`); the tab opens straight to the timeline when one person is linked and refreshes on every visit or push tap; read-only links hide the observation form; "Share my log" lists who can see your log with a Revoke button  
- **Visit summary & Doctor sheet** — overview stats (using `pain_count`, showing **No pain readings** when none), inline SVG pain-over-time trend chart (daily avg + min/max whiskers + toggleable data table, dark-mode and print-friendly), pain histogram, tag frequency, full expandable timeline (**Showing 40 of N — Show all**), collapsible **Dates** disclosure with global and per-condition last-visit dates (`/api/auth/last-visits/:pack`, showing effective date and fallback source) and per-condition focus; printable **Doctor sheet** one-page view with average pain, range, worst days, top tags, partner notes, and an editable server-saved **Questions to ask** list (`/api/auth/doctor-questions`); exam-room print layout, in-app share/copy dialog including all period observations, and PWA cache guard (network-first app shell with build-stamped service worker cache, `Cache-Control: no-cache` revalidation, startup version-mismatch self-heal, and an **Update available — Reload** toast for waiting service workers)  
- **Notifications** — in-app notifications between patient and partner, plus optional Web Push (VAPID) with per-device subscription status (`This device: on/off, N devices total`)  
- **Admin** — Instance card (`ALLOW_SIGNUPS` switch with safety warning + "Download database backup", containing all data — store securely), invite codes, user lock/role selector/email (with last-active-admin safety rails), passkey revoke, tag catalog (default vs custom, optional pack assignment via `pack_key`)

## Container images (GHCR)

Images build on **`v*-beta.*` tags only** (not every `dev` push).

The repo lives in the **mackiefamilyco** org and images publish to
`ghcr.io/mackiefamilyco/l5s1` from `v0.0.1-beta.36` onward. Earlier betas
(up to `v0.0.1-beta.35`) were published under the previous owner path
`ghcr.io/notfixingit3/l5s1`, which is kept **only as a rollback target for
beta.35**; do not use it for new deployments.

| Tag | Meaning |
|-----|---------|
| `ghcr.io/mackiefamilyco/l5s1:v0.0.1-beta.36` | Immutable beta tag |
| `ghcr.io/mackiefamilyco/l5s1:latest` | Newest beta tag |
| `ghcr.io/mackiefamilyco/l5s1:dev` | Alias of newest beta |
| `ghcr.io/mackiefamilyco/l5s1:sha-<short>` | Exact commit from that tag build |

### Run a tagged beta locally

```bash
docker pull ghcr.io/mackiefamilyco/l5s1:v0.0.1-beta.36

docker run --rm -p 8080:8080 \
  -e WEBAUTHN_RP_ID=localhost \
  -e WEBAUTHN_ORIGINS=http://localhost:8080 \
  -e SEED_ADMIN_USERNAME=admin \
  -e ALLOW_SIGNUPS=true \
  -e SEED_DEMO_ACCOUNTS=true \
  -v l5s1-data:/data \
  ghcr.io/mackiefamilyco/l5s1:v0.0.1-beta.36
```

Open **http://localhost:8080** only (not `127.0.0.1`) so WebAuthn works.

> `ALLOW_SIGNUPS=true` lets you bind the seeded admin's **first** passkey via
> Create account; brand-new accounts always need an invite. Both
> `ALLOW_SIGNUPS` and `SEED_DEMO_ACCOUNTS` default to **off** — leave them off
> on any shared/hosted instance. The container runs as a non-root `l5s1`
> user; with a host bind mount, match ownership with
> `--user $(id -u):$(id -g)` or `chown` the data dir to the container uid.

Private packages may require:

```bash
echo $GITHUB_TOKEN | docker login ghcr.io -u USERNAME --password-stdin
```

### Hosted (production domain)

Template under [`deploy/lazyapp/`](./deploy/lazyapp/) — Traefik, Let's Encrypt, WebAuthn for **`l5s1.com`** / `www.l5s1.com`, SQLite on a host bind `./data`.

## Configuration

Environment variables (see [`.env.example`](./.env.example) and [`deploy/lazyapp/`](./deploy/lazyapp/)):

| Variable | Default | Purpose |
|----------|---------|---------|
| `PORT` | `8080` | HTTP listen port |
| `DATA_DIR` | `./data` (`/data` in the image) | SQLite + passkey storage — bind-mount it |
| `DATABASE_DSN` | `file:<DATA_DIR>/l5s1.db?mode=rwc` | SQLite DSN |
| `FRONTEND_DIR` | `../frontend` (`/app/frontend` in the image) | Static SPA directory |
| `WEBAUTHN_RP_ID` | `localhost` | Relying-party id; keep stable per environment |
| `WEBAUTHN_ORIGINS` | `http://localhost:8080` | Comma-separated exact browser origins (also the CORS allowlist) |
| `WEBAUTHN_RP_DISPLAY_NAME` | `L5S1 Health Registry` | Name shown in the passkey prompt |
| `SESSION_COOKIE` | `l5s1_session` | Session cookie name |
| `SECURE_COOKIE` | `false` | Set `true` behind HTTPS |
| `SEED_ADMIN_USERNAME` | `admin` | Username of the seeded admin shell (`SEED_ADMIN_EMAIL` is a legacy alias) |
| `ALLOW_SIGNUPS` | `false` | Allow claiming passkey-less seeded shells; new accounts always need an invite |
| `SEED_DEMO_ACCOUNTS` | `false` | Seed demo accounts (local dev only) |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` | generated on first start, stored in SQLite | Web Push keys |
| `VAPID_SUBJECT` | `https://l5s1.com` | Web Push contact (`https://` URL or `mailto:`) |
| `TRUSTED_PROXIES` | empty = loopback + `10/8`, `172.16/12`, `192.168/16`, `::1` | Comma-separated IPs/CIDRs of reverse proxies whose `X-Forwarded-For` is trusted (rate limits use the real client IP). Set to your proxy's network if it is not in a private range |
| `GIN_MODE` | `release` in the image | Gin mode |

## Data, backups and SQLite files

SQLite runs in **WAL** mode (`busy_timeout=5000`, `synchronous=NORMAL`), so next to `l5s1.db` you will see `l5s1.db-wal` and `l5s1.db-shm`. They are part of the live database: always bind-mount the **whole** `./data` directory (never just `l5s1.db`), and do not copy `l5s1.db` alone while the app runs. Use the backup tooling instead:

```bash
make data-backup            # atomic VACUUM INTO snapshot -> data/backups/ (0600, no sqlite3 needed)
make db-check DB=path.db    # read-only foreign_key_check report (use a COPY of live data)
```

Admins can also download a snapshot from a signed-in browser session: `GET /api/admin/backup` (`l5s1-backup-<UTC date>.db`, throttled, `no-store`). Before the first start of a release that carries one-time data migrations, the server writes `l5s1.db.pre-beta36-<timestamp>.bak` next to the database (never deleted automatically). Foreign keys are enforced only when `PRAGMA foreign_key_check` finds no orphan rows; otherwise startup logs a WARNING (table/parent/count, no content), deletes nothing and keeps enforcement off. See [`docs/04-docker-passkeys.md`](./docs/04-docker-passkeys.md).

## Landing page

Signed-out visitors to `/` see a static landing page (`frontend/landing.html`); signed-in users, `/?...` deep links, `/app` and the installed PWA (any standalone launch) go to the app. See `docs/ARCHITECTURE.md` (Landing page and entry routing). Signups stay invite-only.

## Local development

CI runs on every `dev` push and PR (tests, vet, gosec, govulncheck, eslint); container images still build on `v*-beta.*` tags only. Dependabot (weekly, grouped minor/patch, targeting `dev`) watches Go modules, npm, GitHub Actions and Docker. Test locally before cutting a beta:

```bash
make up       # Docker (local image, non-root l5s1 user; APP_UID matches your uid)
make test     # Go tests
make security # vet + gosec + govulncheck + eslint
make run      # host Go process, shared ./data
```

```bash
curl -s http://localhost:8080/api/version
```

When ready: bump `VERSION` / `CHANGELOG.md`, commit,  
`git tag -a v0.0.1-beta.N -m "…" && git push origin v0.0.1-beta.N` → CI + multi-arch GHCR.

## Docs

| Doc | Path |
|-----|------|
| **Agent / process notes** | [AGENTS.md](./AGENTS.md) |
| Changelog | [CHANGELOG.md](./CHANGELOG.md) |
| Architecture | [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) |
| Docker + passkeys | [docs/04-docker-passkeys.md](./docs/04-docker-passkeys.md) |
| Multi-device codes | [docs/06-multi-device-codes.md](./docs/06-multi-device-codes.md) |
| Security scans | [docs/05-security-scan.md](./docs/05-security-scan.md) |
| Hosted deploy | [deploy/lazyapp/README.md](./deploy/lazyapp/README.md) |
| Design history (early plans) | [docs/01-brainstorm-webauthn.md](./docs/01-brainstorm-webauthn.md), [02](./docs/02-file-tree-plan.md), [03](./docs/03-execution-walkthrough.md) |

## Sponsors

Support development via [GitHub Sponsors](https://github.com/sponsors/notfixingit3).

## License

Copyright (c) 2026 Mackie Family Co. LLC

l5s1 is part of SteadyHarden, a trade name of Mackie Family Co. LLC.

l5s1 is proprietary software. All rights reserved. See [LICENSE](LICENSE).
