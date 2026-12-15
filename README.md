# L5S1 Health Registry

**Live:** [https://l5s1.com](https://l5s1.com)

*l5s1 is part of SteadyHarden, a trade name of Mackie Family Co. LLC.*

Passwordless multi-condition symptom and measurement log (PWA): WebAuthn passkeys, partner observation, clinician summary, admin invites and tags.

> **Not a medical device.** L5S1 is a personal logging tool. It does not diagnose, treat, monitor or give medical advice, and it is not a substitute for professional care.

| | |
|--|--|
| **App** | [l5s1.com](https://l5s1.com) |
| **Code** | Active work on [`dev`](https://github.com/mackiefamilyco/l5s1/tree/dev) · this branch is the landing pointer |
| **Images** | [ghcr.io/mackiefamilyco/l5s1](https://github.com/mackiefamilyco/l5s1/pkgs/container/l5s1) |
| **Current beta** | [`v0.0.1-beta.36`](https://github.com/mackiefamilyco/l5s1/releases/tag/v0.0.1-beta.36) |

## What it does

- **Passwordless sign-in** with passkeys; add another phone or laptop with a one-time device code
- **Daily check-in** — pain 1–10, notes and curated tags (swipe to edit or delete); optional condition packs (spine/stenosis, diabetes, UC/IBD, heart, sleep apnea) choose which tags appear
- **Partner mode** — a care partner you grant access to can view your log and, if allowed, add observations
- **Clinician summary** — averages, pain histogram, tag frequency and timeline, with "since last visit" and per-condition focus
- **Export** — download your logs as CSV or JSON
- **Notifications** — in-app, plus optional Web Push
- **Admin** — invites, users, passkeys, tag catalog

## Run with Docker

```bash
docker pull ghcr.io/mackiefamilyco/l5s1:v0.0.1-beta.36

docker run --rm -p 8080:8080 \
  -e WEBAUTHN_RP_ID=localhost \
  -e WEBAUTHN_ORIGINS=http://localhost:8080 \
  -v l5s1-data:/data \
  ghcr.io/mackiefamilyco/l5s1:v0.0.1-beta.36
```

Open **http://localhost:8080** (must be `localhost` for local passkeys).

| Image tag | Notes |
|-----------|--------|
| `v0.0.1-beta.36` | This beta |
| `latest` | Newest beta tag |

## Develop

```bash
git clone -b dev git@github.com:mackiefamilyco/l5s1.git
cd l5s1
make up
```

Full docs: [`dev` branch README](https://github.com/mackiefamilyco/l5s1/blob/dev/README.md) · [AGENTS.md](https://github.com/mackiefamilyco/l5s1/blob/dev/AGENTS.md)

## Sponsor

[Support development on GitHub Sponsors](https://github.com/sponsors/notfixingit3)

## Status

Pre-release / beta. APIs and schema may change until `v0.1.0`.

## License

l5s1 is proprietary software of Mackie Family Co. LLC (SteadyHarden is its trade name). All rights reserved. See [LICENSE](https://github.com/mackiefamilyco/l5s1/blob/dev/LICENSE).
