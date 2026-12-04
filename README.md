# nxrpc

A lightweight, local-first macOS menu bar companion that observes a Nintendo Switch or Nintendo Switch 2 profile's live gameplay presence via a free secondary **Watcher Account** and mirrors sanitized activity to **Discord Rich Presence**.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

---

## Features

- **Hardware-Aware Discord Rich Presence:** Supports separate optional Discord Application IDs for **Nintendo Switch** and **Nintendo Switch 2** so Discord's bold activity title automatically matches the console you're playing on (with cross-fallback if only one ID is set).
- **Single-Player & Online Titles:** Detects both local single-player games (`ONLINE` + active game) and online multiplayer sessions (`PLAYING`), displaying the game cover art, title, optional `sysDescription`, local elapsed timer, and an optional `"Get nxrpc"` GitHub button.
- **Play Session & Configurable Grace Period:** Tracks continuous elapsed play time locally and holds your `Play Session` across brief Wi-Fi drops or short console sleep breaks (default `180s`, configurable in Settings).
- **Privacy & Security First:**
  - Never signs in with your main Nintendo Account (observes a friend `Target Profile` via a free secondary `Watcher Account`).
  - Encrypts Nintendo `session_token` and Coral credentials exclusively with **macOS Keychain** (`Electron safeStorage` async API, zero plaintext fallback).
  - Immediately strips `totalPlayTime` and `firstPlayedAt` on ingestion — lifetime play history is never stored, logged, or sent to Discord.
  - Keeps `nxapi-auth` OAuth 2.0 Bearer/refresh tokens strictly in memory.
- **macOS Menu Bar Native:** Compact tray popover (`⌘O` to open Full Window, `Esc` to close), right-click tray menu (**Pause/Resume RPC**, **Poll Now**, **Quit**), optional **Show in Dock**, and **Launch at Login**.

---

## How Authentication Works

Nintendo's Coral v4 API requires client attestation (`f` token) and binary request/response encryption. Read [**docs/authentication.md**](./docs/authentication.md) for the full breakdown of:
- Why a secondary `Watcher Account` is required
- How Nintendo OAuth 2.0 PKCE, Coral v4, [`nxapi-znca-api`](https://github.com/samuelthomas2774/nxapi-znca-api), and [`nxapi-auth`](https://nxapi-auth.fancy.org.uk/) fit together
- Exact privacy boundaries and self-hosted `Attestation Provider` setup

---

## Quick Start

### 1. One-Time Switch / Switch 2 Prep
1. Create a free secondary Nintendo Account (**Watcher Account** — no NSO membership needed).
2. On your Switch or Switch 2, keep your main profile untouched and add a second local user (**System Settings → Users → Add User → Create New User**), then link it once to your **Watcher Account**.
3. Send a friend request between your **Watcher Account** and your main profile (**Target Profile**) and accept it.
4. On your main profile, set **User Settings → Friend Settings → Display Online Status to → All Friends** (or **Best Friends** if you star the Watcher Account).

### 2. Configure Free Public Client IDs (In-App Settings)
`nxrpc` contains no hardcoded personal Client IDs. Configure them once inside the app (saved locally in `settings.json`):
1. **`nxapi-auth` Public Client ID:** Register a free **Public** OAuth client (scopes `ca:gf ca:er ca:dr`) at [`https://nxapi-auth.fancy.org.uk/`](https://nxapi-auth.fancy.org.uk/) and paste its Client ID in Onboarding or Settings (or pass `NXAPI_AUTH_CLIENT_ID` in your environment).
2. **Discord Application ID(s):** Create one or two apps at [`https://discord.com/developers/applications`](https://discord.com/developers/applications) named **`Nintendo Switch`** and/or **`Nintendo Switch 2`** and paste their Application IDs into **Activity & System Settings**.

### 3. Run Locally or Package for macOS

Requires **Node.js 20+** and **macOS**.

```bash
npm install
npm start
```

Build a distributable macOS `.dmg` and `.zip` (output in `out/make/`):

```bash
npm run make
```

Run typechecking, automated tests, or prepare a local verified release (`.dmg`, `.zip`, `SHA256SUMS.txt`, and `RELEASE_NOTES.md` without auto-pushing):

```bash
npm run typecheck
npm test
npm run release
```

---

## Architecture & Domain Docs

- [docs/authentication.md](./docs/authentication.md) — Authentication, Coral v4 attestation, privacy boundaries, and self-hosting
- [GLOSSARY.md](./GLOSSARY.md) — Canonical domain terminology
- [docs/adr/0001-watcher-account-observation.md](./docs/adr/0001-watcher-account-observation.md) — Secondary `Watcher Account` observation & playtime stripping
- [docs/adr/0002-pluggable-f-token-provider.md](./docs/adr/0002-pluggable-f-token-provider.md) — Clean-room Coral v4 + `nxapi-znca-api` / `nxapi-auth` architecture

---

## License

MIT — see [LICENSE](./LICENSE).
