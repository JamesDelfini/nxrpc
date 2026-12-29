# Development & Building from Source

This guide covers running `nxrpc` locally, running the test and smoke suites, packaging macOS and Windows 11 distributables, and preparing releases.

> Looking to install and use `nxrpc` without building from source? See the [**Easy Setup Guide**](../README.md#easy-setup-guide) in `README.md`.

---

## Prerequisites

- **Node.js 22+** (or 20+) on **macOS** or **Windows 11 (`x64` / `arm64`)**
- On **Windows 11**, install **Inno Setup 6** before building `-setup.exe` installers:

```powershell
winget install JRSoftware.InnoSetup
```

---

## Run Locally in Development Mode

```bash
npm install
npm start
```

> **Optional developer convenience:** You can supply `NXAPI_AUTH_CLIENT_ID` in your environment during local development; `nxrpc` will use it as a silent fallback without writing it to `settings.json`.

---

## Typechecking, Tests, and Packaged Smoke Verification

```bash
npm run typecheck
npm test
npm run package
npm run smoke
```

- `npm run typecheck` runs `tsc --noEmit`.
- `npm test` runs the Vitest unit and renderer test suites.
- `npm run package` builds the unpacked Electron app bundle under `out/`.
- `npm run smoke` launches the packaged bundle against a temporary `userData` directory and verifies sandbox isolation, tray icon format, platform-specific settings, and single-instance lock behavior.

---

## Building Distributables

Output artifacts are written to `out/make/` (`nxrpc-<version>-macos-<arch>.dmg` + `nxrpc-<version>-macos-<arch>.zip` on macOS; `nxrpc-<version>-windows-<arch>-setup.exe` + `nxrpc-<version>-windows-<arch>-portable.zip` on Windows):

```bash
npm run make
```

---

## Preparing a Local Verified Release

Runs git hygiene checks, version alignment, typecheck, tests, platform packaging, bundle verification, unified `SHA256SUMS.txt`, and cross-platform `RELEASE_NOTES.md` (never auto-pushes):

```bash
npm run release

# On Windows, optionally build both x64 and arm64 locally:
node scripts/release.mjs --arch=x64,arm64
```

See [`scripts/release.mjs`](../scripts/release.mjs) and [`.github/workflows/release.yml`](../.github/workflows/release.yml) for full CLI flags and automated CI release matrix details.

---

## Local Windows 11 VM Verification (e.g. VMware Fusion ARM64)

1. Install **Node.js 22+** and **Inno Setup 6** (`winget install JRSoftware.InnoSetup`) inside the Windows 11 VM.
2. Run `npm install`, `npm run typecheck`, `npm test`, and `npm start` to verify dev startup, dark integrated title bar, theme-aware tray icon, taskbar-aware popover, system-browser `npf71b963c1b7b6d119://` OAuth redirect, and Discord Desktop IPC.
3. Run `npm run package && npm run smoke` to verify the packaged `.exe` sandbox, non-template tray icon, hidden **Show in Dock** setting, and single-instance lock.
4. Run `npm run make` (or `npm run release`) and test the generated `-setup.exe` wizard (Start Menu & Desktop shortcut toggles, Finish-page launch, **Launch at Login** `--hidden` startup, uninstall cleanup) alongside the portable `.zip`.

---

## Architecture & Domain Docs

- [`docs/authentication.md`](./authentication.md) — Authentication, Coral v4 attestation, privacy boundaries, and self-hosting
- [`GLOSSARY.md`](../GLOSSARY.md) — Canonical domain terminology
- [`docs/adr/0001-watcher-account-observation.md`](./adr/0001-watcher-account-observation.md) — Secondary `Watcher Account` observation & playtime stripping
- [`docs/adr/0002-pluggable-f-token-provider.md`](./adr/0002-pluggable-f-token-provider.md) — Clean-room Coral v4 + `nxapi-znca-api` / `nxapi-auth` architecture
- [`docs/adr/0003-windows-packaging-and-shell-lifecycle.md`](./adr/0003-windows-packaging-and-shell-lifecycle.md) — Custom Inno Setup Forge Maker & macOS/Windows startup lifecycle
