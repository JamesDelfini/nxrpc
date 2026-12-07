# nxrpc

A lightweight, local-first macOS and Windows 11 desktop companion that observes a Nintendo Switch or Nintendo Switch 2 profile's live gameplay presence via a free secondary **Watcher Account** and mirrors sanitized activity to **Discord Rich Presence**.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

---

## Features

- **Out-of-the-Box Discord Rich Presence (with Optional Custom App Name):** Connects immediately using the built-in public **`nxrpc`** Discord Application ID so live gameplay shows up right away, with a single optional **Custom Discord Client ID** field if you want Discord to display a custom name like **`Nintendo Switch`** or **`Nintendo Switch 2`** instead of `nxrpc`.
- **Single-Player & Online Titles:** Detects both local single-player games (`ONLINE` + active game) and online multiplayer sessions (`PLAYING`), displaying the game cover art, title, optional `sysDescription`, local elapsed timer, and an optional `"Get nxrpc"` GitHub button.
- **Play Session & Configurable Grace Period:** Tracks continuous elapsed play time locally and holds your `Play Session` across brief Wi-Fi drops or short console sleep breaks (default `180s`, configurable in Settings).
- **Privacy & Security First:**
  - Never signs in with your main Nintendo Account (observes a friend `Target Profile` via a free secondary `Watcher Account`).
  - Encrypts Nintendo `session_token` and Coral credentials exclusively with OS-backed credential encryption (**macOS Keychain** on macOS, **Windows DPAPI** on Windows via Electron's async `safeStorage` API — zero plaintext fallback).
  - Immediately strips `totalPlayTime` and `firstPlayedAt` on ingestion — lifetime play history is never stored, logged, or sent to Discord.
  - Keeps `nxapi-auth` OAuth 2.0 Bearer/refresh tokens strictly in memory.
- **Native macOS Menu Bar & Windows 11 System Tray:**
  - **macOS:** Compact menu bar popover (`⌘O` to open Full Window, `Esc` to close), monochrome template icon, right-click tray menu (**Pause/Resume RPC**, **Poll Now**, **Quit**), optional **Show in Dock**, and **Launch at Login**.
  - **Windows 11 (`x64` & `arm64`):** Dark integrated title bar with native window controls, theme-aware Switch silhouette tray icon with live hover status tooltip, taskbar-aware floating popover (`Ctrl+O` to open Full Window, double-click tray to open Full Window), close-to-tray background persistence until **Quit**, and silent `--hidden` **Launch at Login**.

---

## Installing Prebuilt Releases

Download the latest release from GitHub Releases (each release ships with a unified `SHA256SUMS.txt`):

### macOS
- **`.dmg` installer** or **`.zip` archive** (`arm64`)
- **macOS Gatekeeper note:** Unsigned or ad-hoc builds may require right-click → **Open** (or **System Settings → Privacy & Security → Open Anyway**) on first launch.

### Windows 11 (`x64` & `arm64`)
- **Inno Setup Wizard (`nxrpc-<version>-<arch>-setup.exe`):** Recommended. Installs per-user under `%LocalAppData%\Programs\nxrpc` without Administrator UAC elevation, lets you toggle **Start Menu** and **Desktop** shortcuts (both checked by default) plus an optional **Launch nxrpc** finish checkbox, registers the `npf71b963c1b7b6d119://` OAuth callback scheme, and cleanly removes shortcuts, protocol keys, and startup entries on uninstall.
- **Portable Archive (`nxrpc-win32-<arch>-<version>.zip`):** Zero-install portable distribution — extract anywhere and run `nxrpc.exe`.
- **Windows SmartScreen note:** Unsigned Windows installers and portable builds may trigger Windows Defender SmartScreen (*"Windows protected your PC"*). Click **More info → Run anyway** to continue.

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

### 2. Configure Public Client IDs (In-App Settings)
Follow the in-app **Guided Setup** wizard on first launch (or update anytime in **Activity & System Settings**; non-secret IDs are saved locally in `settings.json`):
1. **`nxapi-auth` Public Client ID:** Open [`https://nxapi-auth.fancy.org.uk/`](https://nxapi-auth.fancy.org.uk/), choose **Sign in or register with Discord**, click **Authorize**, go to **Settings → API Access → Manage**, create a **`Public`** OAuth client (no client secret needed), check **`f-generation`** (`ca:gf`), **`Request encryption`** (`ca:er`), and **`Response decryption`** (`ca:dr`) under **Scope → `nxapi-znca-api`**, click **Save**, and paste the generated **Client ID** into **Guided Setup Step 1** or **Activity & System Settings → nxapi-auth Public Client ID** (or configure a self-hosted `Attestation Provider` URL).
2. **Custom Discord Client ID (optional):** `nxrpc` works out of the box using the built-in public **`nxrpc`** **Discord Application**. If you want Discord to show a custom name like **`Nintendo Switch`** or **`Nintendo Switch 2`** instead of `nxrpc`, create a **Discord Application** at [`https://discord.com/developers/applications`](https://discord.com/developers/applications) (**New Application** — *no Bot user or bot token is needed*, Rich Presence only uses the Application Name and Application ID), copy its **Application ID** from **General Information**, and paste it into **Guided Setup Step 3** or **Activity & System Settings → Custom Discord Client ID (optional)**.

### 3. Run Locally or Package (macOS & Windows 11)

Requires **Node.js 22+** (or 20+) on **macOS** or **Windows 11 (`x64` / `arm64`)**.

On Windows, install **Inno Setup 6** before building `-setup.exe` installers:

```powershell
winget install JRSoftware.InnoSetup
```

Install dependencies and launch in development mode:

```bash
npm install
npm start
```

Run typechecking, automated tests, or packaged smoke verification:

```bash
npm run typecheck
npm test
npm run package
npm run smoke
```

Build distributables (output in `out/make/` — `.dmg` + `.zip` on macOS, Inno Setup `-setup.exe` + portable `.zip` on Windows):

```bash
npm run make
```

Prepare a local verified release (`SHA256SUMS.txt` and cross-platform `RELEASE_NOTES.md`, never auto-pushes):

```bash
npm run release
# On Windows, optionally build both x64 and arm64 locally:
node scripts/release.mjs --arch=x64,arm64
```

### Local Windows 11 VM Verification (e.g. VMware Fusion ARM64)
1. Install Node.js 22+ and Inno Setup (`winget install JRSoftware.InnoSetup`) inside the Windows 11 VM.
2. Run `npm install`, `npm run typecheck`, `npm test`, and `npm start` to verify dev startup, dark integrated title bar, theme-aware tray icon, taskbar-aware popover, system-browser `npf71b963c1b7b6d119://` OAuth redirect, and Discord Desktop IPC.
3. Run `npm run package && npm run smoke` to verify the packaged `.exe` sandbox, non-template tray icon, hidden **Show in Dock** setting, and single-instance lock.
4. Run `npm run make` (or `npm run release`) and test the generated `-setup.exe` wizard (Start Menu & Desktop shortcut toggles, Finish-page launch, **Launch at Login** `--hidden` startup, uninstall cleanup) alongside the portable `.zip`.

---

## Architecture & Domain Docs

- [docs/authentication.md](./docs/authentication.md) — Authentication, Coral v4 attestation, privacy boundaries, and self-hosting
- [GLOSSARY.md](./GLOSSARY.md) — Canonical domain terminology
- [docs/adr/0001-watcher-account-observation.md](./docs/adr/0001-watcher-account-observation.md) — Secondary `Watcher Account` observation & playtime stripping
- [docs/adr/0002-pluggable-f-token-provider.md](./docs/adr/0002-pluggable-f-token-provider.md) — Clean-room Coral v4 + `nxapi-znca-api` / `nxapi-auth` architecture
- [docs/adr/0003-windows-packaging-and-shell-lifecycle.md](./docs/adr/0003-windows-packaging-and-shell-lifecycle.md) — Custom Inno Setup Forge Maker & macOS/Windows startup lifecycle

---

## Credits & Open Source

### APIs & Services
- **[`nxapi-znca-api`](https://github.com/samuelthomas2774/nxapi-znca-api) & [`nxapi-auth`](https://nxapi-auth.fancy.org.uk/)** (by Samuel Thomas / [`nxapi`](https://github.com/samuelthomas2774/nxapi)) — Default hosted Coral v4 `Attestation Provider` (`f`-token signing and binary request/response encryption) and free OAuth 2.0 `client_credentials` authorization. `nxrpc` implements the documented HTTP and OAuth 2.0 protocol cleanly from scratch under MIT without bundling or linking AGPL-licensed code.
- **Nintendo Account OAuth 2.0 & Switch Online (Coral v4)** — Official Nintendo Account authorization and Switch Online friend-presence endpoints.
- **Discord Rich Presence** — Local Discord Desktop IPC protocol for displaying live gameplay activity.

### Open-Source Libraries & Tooling
- **Desktop & UI:** [Electron](https://www.electronjs.org/), [React](https://react.dev/)
- **Discord RPC:** [`@xhayper/discord-rpc`](https://github.com/xhayper/discord-rpc), [`discord-api-types`](https://github.com/discordjs/discord-api-types)
- **Build & Packaging:** [TypeScript](https://www.typescriptlang.org/), [Vite](https://vite.dev/), [Electron Forge](https://www.electronforge.io/) (`@electron-forge/plugin-vite`, `@electron-forge/maker-dmg`, `@electron-forge/maker-zip`, `@electron/osx-sign`, `@electron/notarize`), [Inno Setup](https://jrsoftware.org/isinfo.php)
- **Testing:** [Vitest](https://vitest.dev/), [Testing Library](https://testing-library.com/) (`@testing-library/react`, `@testing-library/user-event`, `@testing-library/jest-dom`), [jsdom](https://github.com/jsdom/jsdom)

> *Disclaimer: `nxrpc` is an independent, unofficial open-source project and is not affiliated with, endorsed by, or sponsored by Nintendo Co., Ltd. or Discord Inc. All trademarks belong to their respective owners.*

---

## License

MIT — see [LICENSE](./LICENSE).
