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
| **Auth** | WebAuthn passkeys only — no passwords stored on the server |
| **Stack** | Go (Gin) + SQLite · vanilla SPA/PWA · multi-arch images on GHCR |
| **Multi-device** | User-minted 8-digit device codes (`xxxx-xxxx`) to enroll another phone/laptop |

### Product surface

- **Patient** — pain 1–10, notes, curated tags (filtered by the condition packs you enable; groups other than General are collapsible and show a selected count); swipe recent entries to edit or delete; export your logs as CSV or JSON  
- **Partner** — observation access granted by the patient; partners with write access can add observations  
- **Clinician summary** — averages, pain histogram, tag frequency, timeline; optional "since last visit" and per-condition focus  
- **Notifications** — in-app notifications between patient and partner, plus optional Web Push (VAPID)  
- **Admin** — invite codes, user lock/roles/email, passkey revoke, tag catalog (default vs custom)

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
| `DATABASE_DSN` | `file:<DATA_DIR>/l5s1.db?cache=shared&mode=rwc` | SQLite DSN |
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
| `GIN_MODE` | `release` in the image | Gin mode |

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
