---
status: accepted
---

# Package Windows with a Custom Inno Setup Forge Maker and Diverge Startup Lifecycle from macOS

To support Windows 11 (`x64` and `arm64`) alongside macOS without compromising native OS conventions or complicating installation, `nxrpc` ships a custom Inno Setup Electron Forge Maker (`MakerInnoSetup`) plus portable `.zip` archives on Windows rather than Squirrel.Windows (`@electron-forge/maker-squirrel`), and adapts window startup behavior per platform while keeping `Watcher Account` observation, `Presence Snapshot` sanitization, `Play Session` tracking, and Discord IPC identical.

- **Packaging (`MakerInnoSetup` + portable `.zip` over Squirrel.Windows):** Squirrel.Windows installs silently behind a splash screen with no interactive choice of shortcuts, requires bundling Squirrel startup hook handling and update-feed conventions, and makes per-user custom protocol and startup cleanup opaque. Generating and compiling an Inno Setup `.iss` script via `ISCC.exe` inside a custom Forge Maker gives users a modern Windows 11 per-user wizard (`PrivilegesRequired=lowest`, `{localappdata}\Programs\nxrpc`, no UAC prompt) with interactive **Start Menu shortcut** and **Desktop shortcut** checkboxes, an optional finish-page **Launch nxrpc** checkbox, native `x64` and `arm64` architecture guards, declarative `HKCU\Software\Classes\npf71b963c1b7b6d119` OAuth protocol registration (`uninsdeletekey`), and deterministic uninstall cleanup of shortcuts and Windows **Launch at Login** entries alongside a zero-install portable `.zip`.
- **Shell Lifecycle (Windows Full Window on normal launch vs macOS hidden menu-bar launch):** On macOS, `nxrpc` runs as an `LSUIElement` menu-bar companion whose monochrome icon is always visible in the top menu bar, so launching hidden with the Dock icon off (`showInDock: false`) is immediately discoverable. On Windows 11, newly installed tray icons default into the hidden tray overflow chevron, causing a silent launch to look unresponsive. Therefore, normal Windows launches open and focus the Full Window (with a dark integrated `titleBarOverlay` and default menu bar disabled), closing the Full Window hides it to the system tray so `Watcher Account` polling and Discord Rich Presence continue uninterrupted until explicit **Quit**, and enabling **Launch at Login** on Windows registers startup with `--hidden` so sign-in launches stay minimized in the tray.

## Consequences

- Building Windows installers requires Inno Setup (`ISCC.exe`) on Windows development machines and CI runners, and `nxrpc` does not ship an automatic in-app update feed out of the box.
- All OS-specific branching stays isolated at the Main-process `ElectronHost` / runtime boundary and sanitized `AppShellState.platform` snapshot, keeping `Target Profile` polling, `Auth Session` refresh, `Grace Period` handling, and `Attestation Provider` logic platform-neutral.
- `package.json` and `GLOSSARY.md` remain free of platform-specific domain forks while both macOS and Windows share one Electron Forge build pipeline and unified release verification.
