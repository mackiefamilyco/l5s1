# L5S1 Health Registry

**Live:** [https://l5s1.com](https://l5s1.com)

*l5s1 is part of SteadyHarden, a trade name of Mackie Family Co. LLC.*

Passwordless multi-condition health tracking (PWA) — WebAuthn passkeys, partner observation, clinician summary, admin invites/tags.

Built for people managing overlapping conditions (e.g. stenosis, UC, blood pressure, glucose) who want a **low-friction private log** without passwords.

| | |
|--|--|
| **App** | [l5s1.com](https://l5s1.com) |
| **Code** | Active work on [`dev`](https://github.com/mackiefamilyco/l5s1/tree/dev) · this branch is the landing pointer |
| **Images** | [ghcr.io/mackiefamilyco/l5s1](https://github.com/mackiefamilyco/l5s1/pkgs/container/l5s1) |
| **Current beta** | [`v0.0.1-beta.33`](https://github.com/mackiefamilyco/l5s1/releases/tag/v0.0.1-beta.33) |

## What it does

- **Passwordless sign-in** with multi-device passkeys (add a phone/laptop via a one-time device code)
- **Daily check-in** — pain 1–10, notes, curated tags (swipe to edit or delete)
- **Partner mode** — care partners can observe and leave notes
- **Clinician summary** — averages, tag frequency, timeline for visits
- **Admin** — invites, users, passkeys, tag catalog

## Run with Docker

```bash
docker pull ghcr.io/mackiefamilyco/l5s1:v0.0.1-beta.33

docker run --rm -p 8080:8080 \
  -e WEBAUTHN_RP_ID=localhost \
  -e WEBAUTHN_ORIGINS=http://localhost:8080 \
  -v l5s1-data:/data \
  ghcr.io/mackiefamilyco/l5s1:v0.0.1-beta.33
```

Open **http://localhost:8080** (must be `localhost` for local passkeys).

The repo moved to the **mackiefamilyco** org, so images published from the next
beta tag onward live at `ghcr.io/mackiefamilyco/l5s1`. Until that tag is cut,
pull the current images from `ghcr.io/notfixingit3/l5s1`. The old
`ghcr.io/notfixingit3/l5s1` package stays as a rollback for now.

| Image tag | Notes |
|-----------|--------|
| `v0.0.1-beta.33` | This beta |
| `latest` | Newest beta tag |

## Develop

```bash
git clone -b dev git@github.com:mackiefamilyco/l5s1.git
cd l5s1
make up
```

Full docs: [`dev` branch README](https://github.com/mackiefamilyco/l5s1/blob/dev/README.md) · [AGENTS.md](https://github.com/mackiefamilyco/l5s1/blob/dev/AGENTS.md)

## Sponsor

[Sponsor @nottellingit3](https://github.com/sponsors/notfixingit3)

## Status

Pre-release / beta. APIs and schema may change until `v0.1.0`.

## License

l5s1 is proprietary software of Mackie Family Co. LLC (SteadyHarden is its trade name). All rights reserved. See [LICENSE](https://github.com/mackiefamilyco/l5s1/blob/dev/LICENSE).
