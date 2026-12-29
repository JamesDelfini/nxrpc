---
status: accepted
---

# Ship a GitHub Releases Auto-Updater with SHA-256 Verification and Explicit OS Asset Names

Building on [ADR-0003](./0003-windows-packaging-and-shell-lifecycle.md) (which keeps `MakerInnoSetup`, portable `.zip` archives, and unsigned community builds rather than migrating to Squirrel/NSIS), `nxrpc` implements a lightweight Main-process updater backed directly by GitHub Releases and `SHA256SUMS.txt`:

- **Release asset naming:** All published artifacts carry explicit lowercase platform identifiers (`nxrpc-<version>-macos-<arch>.dmg`, `nxrpc-<version>-macos-<arch>.zip`, `nxrpc-<version>-windows-<arch>-setup.exe`, and `nxrpc-<version>-windows-<arch>-portable.zip`) so end users and the updater can unambiguously pick the right download. The updater also falls back to legacy `darwin`/`win32` filenames for backward compatibility.
- **Default-on auto-update (`autoUpdate: true`):** Packaged builds check `releases/latest` (stable semver only, ignoring drafts and prereleases) ~15 seconds after launch and every 6 hours using `ETag` (`If-None-Match`) caching. When `autoUpdate` is enabled, matching assets are downloaded over HTTPS from GitHub hosts, verified against `SHA256SUMS.txt`, staged under `userData/updates/`, and applied via a detached helper script on explicit **Restart & Update** or on next quit (without relaunching on quit). When disabled, background checks still notify without auto-downloading or applying on quit.
- **Platform install strategies:** macOS extracts `.zip` via `ditto` and swaps `nxrpc.app` with backup/rollback (falling back to opening the downloaded `.dmg` when translocated or non-writable). Windows detects Inno Setup installs (`unins000.exe`) to run `-setup.exe /VERYSILENT /SUPPRESSMSGBOXES /CLOSEAPPLICATIONS /NORESTART`, and swaps portable `.zip` directories in place with backup/rollback.

## Consequences

- No new runtime dependencies, signing keys, or CI secrets are required; HTTPS + `SHA256SUMS.txt` protects against corrupt/truncated downloads while preserving ADR-0003's installer UX.
- Replacing an unsigned/ad-hoc-signed macOS `nxrpc.app` changes its code signature, which may cause macOS Keychain to re-prompt for `safeStorage` access after updating.
- Unpackaged development runs and `NXRPC_SMOKE=1` smoke verification skip automatic update checks so local runs never mutate app bundles.
