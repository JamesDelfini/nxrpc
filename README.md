# nxrpc

A lightweight, local-first **macOS** and **Windows 11** desktop companion that displays your **Nintendo Switch** or **Nintendo Switch 2** live gameplay on **Discord Rich Presence** — using a free secondary **Watcher Account** so your main Nintendo Account credentials never touch the app.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Latest Release](https://img.shields.io/github/v/release/JamesDelfini/nxrpc?label=Download&color=3b6df6)](https://github.com/JamesDelfini/nxrpc/releases/latest)

<p align="center">
  <img src="./docs/images/live-dashboard.png" alt="nxrpc Live Discord Preview, Target Profile, and Settings" width="500" />
</p>

---

## Easy Setup Guide

Getting started takes **about 3 minutes** — no terminal commands, no config files, and no Discord bot tokens. `nxrpc` walks you through everything with an interactive **Guided Setup** right inside the app.

### 1. Download & Open `nxrpc`

Grab the latest prebuilt release from [**GitHub Releases**](https://github.com/JamesDelfini/nxrpc/releases/latest) (each release includes a unified `SHA256SUMS.txt`).

#### macOS (`Apple Silicon - arm64` & `Intel - x64`)
1. Download **`nxrpc-<version>-macos-arm64.dmg`** (Apple Silicon - arm64) or **`nxrpc-<version>-macos-x64.dmg`** (Intel - x64) — matching `.zip` archives are also attached.
2. Open the `.dmg` and drag **`nxrpc.app`** into your **Applications** folder.
3. Launch **`nxrpc`** from Applications.

> **First-launch macOS Gatekeeper note ("Open Anyway"):**
> Because `nxrpc` community builds are not Apple-notarized, macOS will show a security prompt (*"nxrpc cannot be opened"* / *"Apple could not verify"* ) the **first time** you open it. To allow it once:
> 1. Click **Done** (or **Cancel**) on the prompt.
> 2. Open **System Settings → Privacy & Security**, scroll down to the **Security** section, and click **Open Anyway** next to `nxrpc`.
> 3. Confirm with **Open Anyway** (or right-click `nxrpc.app` → **Open**). You only need to do this once.

#### Windows 11 (`x64` & `arm64`)
- **Recommended — Inno Setup Installer (`nxrpc-<version>-windows-<arch>-setup.exe`):** Double-click to install per-user under `%LocalAppData%\Programs\nxrpc` with **no Administrator UAC prompt**, optional **Start Menu** and **Desktop** shortcuts, automatic `npf71b963c1b7b6d119://` sign-in callback registration, and clean uninstall.
- **Portable Archive (`nxrpc-<version>-windows-<arch>-portable.zip`):** Zero-install option — extract anywhere and run `nxrpc.exe`.

> **First-launch Windows SmartScreen note ("Run anyway"):**
> Unsigned Windows builds may trigger Windows Defender SmartScreen (*"Windows protected your PC"*). Click **More info → Run anyway** to continue. You only need to do this once.

---

### 2. Follow the In-App Guided Setup

On first launch, `nxrpc` opens a built-in **3-step Guided Setup** with clickable links and inline instructions at every step:

<p align="center">
  <img src="./docs/images/guided-setup.png" alt="nxrpc Guided Setup Wizard" width="640" />
</p>

1. **Step 1 — `nxapi-auth` API Access (Required, ~1 min):**
   - Review and accept the [`nxapi-znca-api`](https://github.com/samuelthomas2774/nxapi-znca-api) disclosure (or toggle the self-hosted `Attestation Provider` option if you run your own).
   - Click **Open nxapi-auth.fancy.org.uk/oauth/clients** inside the app (or visit [`nxapi-auth.fancy.org.uk/oauth/clients`](https://nxapi-auth.fancy.org.uk/oauth/clients) directly — **Settings → API Access** stays hidden on the main page until you create your first client), choose **Sign in or register with Discord** and **Authorize** if prompted, then create a new OAuth client.
   - Create a free **`Public`** OAuth client (no client secret needed), check **`f-generation`** (`ca:gf`), **`Request encryption`** (`ca:er`), and **`Response decryption`** (`ca:dr`) under **Scope → `nxapi-znca-api`**, and click **Save**.
   - Paste the generated **Client ID** into Step 1 and click **Save & Continue**.

2. **Step 2 — Secondary `Watcher Account` Sign-In (Required, ~1 min):**
   - **One-time Nintendo Switch / Switch 2 prep** *(no NSO subscription needed)*:
     1. Create a free secondary Nintendo Account (**Watcher Account** — never sign in with your main Nintendo Account).
     2. On your Switch or Switch 2, keep your main profile untouched, add a second local user (**System Settings → Users → Add User → Create New User**), and link it once to your **Watcher Account**.
     3. Send a friend request between your **Watcher Account** and your main profile (**Target Profile**) and accept it.
     4. On your main profile, set **User Settings → Friend Settings → Display Online Status to → All Friends** (or **Best Friends** if you star the Watcher Account).
   - Click **Sign In via Browser**, sign in as your **Watcher Account**, and click **Select this account**. Your browser redirects straight back into `nxrpc` (a manual Redirect URL fallback is also built right below the button if needed).

3. **Step 3 — Custom Discord Display Name (Optional — Skip in 1 Click):**
   - `nxrpc` works **out of the box** using the built-in public **`nxrpc`** **Discord Application** — click **Skip — Use Default (`nxrpc`)** to finish right away.
   - Want Discord to display a custom title like **`Nintendo Switch`** or **`Nintendo Switch 2`** instead? Create a **Discord Application** at [`discord.com/developers/applications`](https://discord.com/developers/applications) (**New Application** — *no Bot user or bot token needed*), copy its **Application ID** from **General Information**, and paste it into Step 3 (or anytime later under **Activity & System Settings**).

---

### 3. Pick Your `Target Profile` & Play

1. In the **Target Profile** card, click your main Nintendo Switch / Switch 2 profile from your Watcher Account's friend list.
2. Make sure the **Discord Desktop** app is running.
3. Launch any game on your Switch or Switch 2 — your game cover art, title, and live elapsed play timer will appear on Discord automatically!

> **Tip:** Both setup guides remain available anytime inside **Activity & System Settings** if you ever want to switch to a custom Discord Application name or update your `nxapi-auth` Client ID.

---

## Features

- **Out-of-the-Box Discord Rich Presence (with Optional Custom App Name):** Connects immediately using the built-in public **`nxrpc`** Discord Application ID, with an optional **Custom Discord Client ID** field if you want Discord to show **`Nintendo Switch`** or **`Nintendo Switch 2`**.
- **Single-Player & Online Titles:** Detects both local single-player games (`ONLINE` + active game) and online multiplayer sessions (`PLAYING`), displaying the game cover art, title, optional `sysDescription`, local elapsed timer, and an optional `"Get nxrpc"` GitHub button.
- **Play Session & Configurable Grace Period:** Tracks continuous elapsed play time locally and holds your `Play Session` across brief Wi-Fi drops or short console sleep breaks (default `180s`, configurable in Settings).
- **Automatic Updates (Default ON):** Checks GitHub Releases on launch and every 6 hours, verifies downloads against `SHA256SUMS.txt`, prompts to **Restart & Update** (or applies on next quit), and can be toggled off anytime in **Activity & System Settings** (still notifies without auto-downloading). On macOS, updating an unsigned/ad-hoc build may trigger a one-time Keychain re-prompt after replacement.
- **Privacy & Security First:**
  - Never signs in with your main Nintendo Account (observes a friend `Target Profile` via a free secondary `Watcher Account`).
  - Encrypts Nintendo `session_token` and Coral credentials exclusively with OS-backed credential encryption (**macOS Keychain** on macOS, **Windows DPAPI** on Windows via Electron's async `safeStorage` API — zero plaintext fallback).
  - Immediately strips `totalPlayTime` and `firstPlayedAt` on ingestion — lifetime play history is never stored, logged, or sent to Discord.
  - Keeps `nxapi-auth` OAuth 2.0 Bearer/refresh tokens strictly in memory.
- **Native macOS Menu Bar & Windows 11 System Tray:**
  - **macOS:** Compact menu bar popover (`⌘O` to open Full Window, `Esc` to close), monochrome template icon, right-click tray menu (**Pause/Resume RPC**, **Poll Now**, **Quit**), optional **Show in Dock**, and **Launch at Login**.
  - **Windows 11 (`x64` & `arm64`):** Dark integrated title bar with native window controls, theme-aware Switch silhouette tray icon with live hover status tooltip, taskbar-aware floating popover (`Ctrl+O` to open Full Window, double-click tray to open Full Window), close-to-tray background persistence until **Quit**, and silent `--hidden` **Launch at Login**.

---

## How Authentication Works

Nintendo's Coral v4 API requires client attestation (`f` token) and binary request/response encryption. Read [**docs/authentication.md**](./docs/authentication.md) for the full breakdown of:
- Why a secondary `Watcher Account` is required
- How Nintendo OAuth 2.0 PKCE, Coral v4, [`nxapi-znca-api`](https://github.com/samuelthomas2774/nxapi-znca-api), and [`nxapi-auth`](https://nxapi-auth.fancy.org.uk/) fit together
- Exact privacy boundaries and self-hosted `Attestation Provider` setup

---

## Building from Source (Developers)

Want to run `nxrpc` in development mode, run the test/smoke suites, or package macOS and Windows 11 installers yourself?

```bash
npm install
npm start
```

See [**docs/development.md**](./docs/development.md) for the full developer guide, including prerequisites (**Node.js 22+** and **Inno Setup 6** on Windows), `typecheck`, `test`, `package`, `smoke`, `make`, `release`, and Windows 11 VM verification steps.

---

## Architecture & Domain Docs

- [docs/development.md](./docs/development.md) — Local development, testing, packaging, and release workflow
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
