# L5S1 hosted stack (Traefik + GHCR)

Serves the published image at **https://l5s1.com** (and `www`).

| Item | Value |
|------|--------|
| Image | `ghcr.io/mackiefamilyco/l5s1:latest` or pin `v0.0.1-beta.N` |
| Data | Host bind `./data` → `/data` (SQLite) |
| Network | external `lazyapp_me` (Traefik edge) |
| TLS | Let's Encrypt via Traefik `certResolver=lets-encrypt` |

## Setup

```bash
mkdir -p data
cp .env.example .env
# set CROWDSEC_BOUNCER_KEY; confirm APP_HOST / WebAuthn values

docker compose pull
docker compose up -d
curl -fsS https://l5s1.com/api/healthz
```

The image is `ghcr.io/mackiefamilyco/l5s1` (`v0.0.1-beta.36` and later). For the one-time rollback note about the previous image path, see the root [README](../../README.md#container-images-ghcr).

Refresh after a new beta tag:

```bash
docker compose pull && docker compose up -d
```

## DNS

Point both names at the Traefik host:

| Name | Type | Value |
|------|------|--------|
| `l5s1.com` | A | edge server public IP |
| `www.l5s1.com` | A or CNAME | same IP / `l5s1.com` |

Until DNS resolves, Traefik cannot issue certificates.

## WebAuthn

- `WEBAUTHN_RP_ID=l5s1.com` (domain only)
- `WEBAUTHN_ORIGINS` must include every origin users use (`https://l5s1.com` and `https://www.l5s1.com` if both are served)
- Passkeys registered under an old host (e.g. a lab subdomain) **will not work** after the RP ID change — users re-register on the new domain

## Web Push

- Optional env: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`
- If unset, the app generates VAPID keys on first start and stores them in SQLite (`app_configs`); `GET /api/admin/config` redacts the private key
- Users: **Profile → Push notifications → Enable on this device** (HTTPS; iOS needs Home Screen PWA)

## First admin passkey (bootstrap)

`ALLOW_SIGNUPS` defaults to `false`: new accounts always need an invite, and zero-credential shells (like the seeded `admin`) cannot be claimed. To bind the first admin passkey:

1. Start once with `ALLOW_SIGNUPS=true` (env in `.env`)
2. Open the app → **Create account** → username `admin` (no invite needed for the existing shell) → register the passkey
3. Set `ALLOW_SIGNUPS=false` again (Admin → config or remove the env) and restart if you removed the env

The server logs a warning on every start while an admin account has no passkey.

## Data directory, WAL files and backups

- SQLite runs in WAL mode: `./data` holds `l5s1.db`, `l5s1.db-wal` and `l5s1.db-shm`. **Bind-mount the whole directory** (`./data:/data`), never only `l5s1.db`.
- Do not `cp l5s1.db` while the container runs (it misses WAL contents). Use an atomic snapshot instead:
  - signed in as admin, download `https://<host>/api/admin/backup` (`l5s1-backup-<UTC date>.db`), or
  - or stop the stack (`docker compose down`) and copy the **entire** `./data` directory (db + `-wal` + `-shm`).
- `make db-check DB=/path/to/copy.db` (read-only) reports orphan rows; run it against a **copy** of the live DB.
- Before pending one-time migrations run on an existing database, the server writes an automatic snapshot next to it named `l5s1.db.pre-migrate-<version>-<timestamp>.bak` (mode `0600`; existing backups are never deleted).

## Trusted proxies

`TRUSTED_PROXIES` (comma-separated IPs/CIDRs, default empty) lists the reverse proxies whose `X-Forwarded-For` the app believes. Empty uses the built-in default: loopback plus `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `::1` — covers Traefik on a Docker network. Requests from other peers can no longer spoof their IP to dodge the rate limiter. If Traefik reaches the app from a public/non-RFC1918 address, set this explicitly.

## Upgrade notes for beta.36 deploy

1. **Back up first.** Stop traffic or accept a brief window, then copy the whole `./data` directory (or download `/api/admin/backup` from the running beta.35). The new image also writes `data/l5s1.db.pre-beta36-<timestamp>.bak` automatically on first start of an existing database; keep it.
2. `docker compose pull && docker compose up -d`. First start: journal mode switches to WAL (`l5s1.db-wal`/`-shm` appear), `cache=shared` is stripped from an existing `DATABASE_DSN` automatically, and a one-time migration restores `patient` role for users that the old "grant partner" flow had flipped to `partner` (only users with their own logs or who granted access; admins and unclear cases are left alone).
3. Check `docker compose logs app` for `database: foreign_keys=ON` or, if orphan rows exist, `WARNING foreign key violation ...` and `foreign_keys=OFF` (nothing is deleted; run `make db-check` on a copy).
4. Optionally add `TRUSTED_PROXIES=` to `.env` (compose passes it through; empty keeps the default).
5. Passkeys are no longer purged at startup. Sessions end for a device whose passkey is revoked. Admin config responses redact secrets, including after `PUT`.
6. Rollback: stop, restore the `.pre-beta36-*.bak` (or your copy) as `l5s1.db`, remove stale `l5s1.db-wal`/`-shm`, and run `v0.0.1-beta.35`.

## Secrets

Never commit real `.env` (CrowdSec keys, etc.). Keep this template generic.
