import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  NXRPC_LATEST_RELEASE_API_URL,
  NXRPC_RELEASES_URL,
  NXRPC_USER_AGENT,
} from '../shared/constants';
import type { AppUpdateState, UpdateAssetKind } from '../shared/types';
import { writeFileAtomic } from './atomicFile';
import type { ElectronHost } from './electronHost';
import {
  buildMacSwapScript,
  buildWindowsInnoInstallScript,
  buildWindowsPortableSwapScript,
  detectWindowsInstallKind,
  isDirectoryWritable,
  isMacAppNonReplaceablePath,
  resolveMacAppBundlePath,
} from './updateInstaller';
import {
  computeFileSha256,
  isAllowedGitHubHttpsUrl,
  isNewerStableVersion,
  isSafeAssetFilename,
  parseLatestRelease,
  parseSha256Sums,
  selectReleaseAsset,
  type GitHubReleaseAsset,
} from './updateLogic';

export const INITIAL_UPDATE_CHECK_DELAY_MS = 15_000;
export const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
const MAX_REDIRECT_HOPS = 5;
const STAGED_METADATA_FILE = 'staged.json';

interface StagedUpdateRecord {
  version: string;
  assetName: string;
  assetKind: UpdateAssetKind;
  sha256: string;
  releaseUrl: string;
  filePath: string;
  manualActionOnly: boolean;
}

interface PendingReleaseInfo {
  version: string;
  releaseUrl: string;
  asset: GitHubReleaseAsset | null;
  assetKind: UpdateAssetKind | null;
  checksumsAsset: GitHubReleaseAsset | null;
  manualActionOnly: boolean;
}

export interface UpdateControllerOptions {
  host: ElectronHost;
  dataDir: string;
  fetchFn: typeof globalThis.fetch;
  getAutoUpdate: () => boolean;
  onStateChanged: () => void;
  onOpenFullWindow: () => void;
  onQuit: () => void;
  latestReleaseApiUrl?: string;
}

export interface UpdateController {
  init: () => Promise<void>;
  getState: () => AppUpdateState;
  checkForUpdates: (options?: { manual?: boolean }) => Promise<AppUpdateState>;
  downloadUpdate: (options?: { manual?: boolean }) => Promise<AppUpdateState>;
  installUpdate: () => Promise<AppUpdateState>;
  dismissUpdate: () => AppUpdateState;
  onAutoUpdateChanged: (enabled: boolean) => void;
  applyStagedOnQuitIfEligible: () => void;
  dispose: () => void;
}

async function fetchGitHubHttps(
  fetchFn: typeof globalThis.fetch,
  initialUrl: string,
  headers: Record<string, string>,
): Promise<Response> {
  let currentUrl = initialUrl;
  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop += 1) {
    if (!isAllowedGitHubHttpsUrl(currentUrl)) {
      throw new Error(`Refusing update request to disallowed URL: ${currentUrl}`);
    }
    const response = await fetchFn(currentUrl, {
      method: 'GET',
      headers,
      redirect: 'manual',
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) {
        throw new Error(`Update redirect (${response.status}) missing Location header.`);
      }
      currentUrl = new URL(location, currentUrl).toString();
      continue;
    }
    return response;
  }
  throw new Error('Too many redirects while contacting GitHub Releases.');
}

function formatUpdateErrorMessage(
  err: unknown,
  action: 'check' | 'download',
): string {
  const errorMessage = err instanceof Error ? err.message : '';
  const causeCode =
    err instanceof Error &&
    err.cause &&
    typeof err.cause === 'object' &&
    'code' in err.cause &&
    typeof err.cause.code === 'string'
      ? err.cause.code
      : null;

  const isTimeout =
    causeCode === 'ETIMEDOUT' ||
    causeCode === 'UND_ERR_CONNECT_TIMEOUT' ||
    (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError'));
  if (isTimeout) {
    const timeoutMessage =
      'The request timed out while contacting GitHub. Check your internet connection and try again.';
    return timeoutMessage;
  }

  const isNetworkFailure =
    errorMessage.toLowerCase() === 'fetch failed' ||
    causeCode === 'ENOTFOUND' ||
    causeCode === 'EAI_AGAIN' ||
    causeCode === 'ENETUNREACH' ||
    causeCode === 'EHOSTUNREACH' ||
    causeCode === 'ECONNRESET' ||
    causeCode === 'ECONNREFUSED';
  if (isNetworkFailure) {
    const offlineMessage =
      action === 'download'
        ? 'Unable to download the update. Check your internet connection and try again.'
        : 'Unable to reach GitHub. Check your internet connection and try again.';
    return offlineMessage;
  }

  const fallbackMessage =
    action === 'download' ? 'Update download failed.' : 'Unable to check for updates.';
  const resolvedMessage = errorMessage || fallbackMessage;
  return resolvedMessage;
}

export function createUpdateController(options: UpdateControllerOptions): UpdateController {
  const {
    host,
    dataDir,
    fetchFn,
    getAutoUpdate,
    onStateChanged,
    onOpenFullWindow,
    onQuit,
  } = options;
  const latestReleaseApiUrl = options.latestReleaseApiUrl ?? NXRPC_LATEST_RELEASE_API_URL;
  const updatesDir = path.join(dataDir, 'updates');
  const stagedMetaPath = path.join(updatesDir, STAGED_METADATA_FILE);
  const currentVersion = host.getAppVersion?.() ?? '0.0.0';
  const arch = host.getArch?.() ?? process.arch;
  const isEnabled = (host.isPackaged?.() ?? false) && !(host.isSmokeMode?.() ?? false);

  let state: AppUpdateState = {
    status: 'idle',
    currentVersion,
    latestVersion: null,
    releaseUrl: null,
    assetName: null,
    assetKind: null,
    downloadProgress: null,
    lastCheckedAtMs: null,
    errorMessage: null,
    dismissedVersion: null,
    manualActionOnly: false,
  };

  let cachedEtag: string | null = null;
  let pendingRelease: PendingReleaseInfo | null = null;
  let stagedRecord: StagedUpdateRecord | null = null;
  let notifiedVersion: string | null = null;
  let checkInFlight: Promise<AppUpdateState> | null = null;
  let downloadInFlight: Promise<AppUpdateState> | null = null;
  let initialTimer: ReturnType<typeof setTimeout> | null = null;
  let intervalTimer: ReturnType<typeof setInterval> | null = null;
  let helperLaunched = false;
  let disposed = false;

  const setState = (patch: Partial<AppUpdateState>): AppUpdateState => {
    state = { ...state, ...patch };
    onStateChanged();
    return { ...state };
  };

  const cleanupUpdatesDir = async (): Promise<void> => {
    await fsPromises.rm(updatesDir, { recursive: true, force: true }).catch(() => {});
  };

  const resolveInstallContext = async (): Promise<{
    macAppPath: string | null;
    windowsInstallKind: 'inno-setup' | 'portable';
    preferDmg: boolean;
    canSelfReplace: boolean;
  }> => {
    const execPath = host.getExecutablePath?.() ?? process.execPath;
    if (host.platform === 'darwin') {
      const macAppPath = resolveMacAppBundlePath(execPath);
      if (!macAppPath || isMacAppNonReplaceablePath(macAppPath)) {
        return {
          macAppPath,
          windowsInstallKind: 'portable',
          preferDmg: true,
          canSelfReplace: false,
        };
      }
      const writable = await isDirectoryWritable(path.dirname(macAppPath));
      return {
        macAppPath,
        windowsInstallKind: 'portable',
        preferDmg: !writable,
        canSelfReplace: writable,
      };
    }
    if (host.platform === 'win32') {
      const windowsInstallKind = detectWindowsInstallKind(execPath);
      if (windowsInstallKind === 'inno-setup') {
        return {
          macAppPath: null,
          windowsInstallKind,
          preferDmg: false,
          canSelfReplace: true,
        };
      }
      const appDir = path.win32.dirname(execPath);
      const nativeParentDir = path.dirname(path.dirname(execPath));
      const writable = await isDirectoryWritable(nativeParentDir);
      return {
        macAppPath: null,
        windowsInstallKind,
        preferDmg: false,
        canSelfReplace: writable && appDir.length > 0,
      };
    }
    return {
      macAppPath: null,
      windowsInstallKind: 'portable',
      preferDmg: false,
      canSelfReplace: false,
    };
  };

  const notifyReadyOnce = (version: string): void => {
    if (notifiedVersion === version || state.dismissedVersion === version) {
      return;
    }
    notifiedVersion = version;
    const isManual = state.manualActionOnly;
    host.showNotification?.({
      title: `nxrpc v${version} is ready`,
      body: isManual
        ? 'Open nxrpc to open the downloaded installer.'
        : 'Click to open nxrpc and Restart & Update.',
      onClick: () => {
        onOpenFullWindow();
      },
    });
  };

  const loadAndValidateStagedUpdate = async (): Promise<void> => {
    let raw: string;
    try {
      raw = await fsPromises.readFile(stagedMetaPath, 'utf8');
    } catch {
      return;
    }
    let parsed: Partial<StagedUpdateRecord>;
    try {
      parsed = JSON.parse(raw) as Partial<StagedUpdateRecord>;
    } catch {
      await cleanupUpdatesDir();
      return;
    }
    if (
      typeof parsed.version !== 'string' ||
      typeof parsed.assetName !== 'string' ||
      typeof parsed.assetKind !== 'string' ||
      typeof parsed.sha256 !== 'string' ||
      typeof parsed.releaseUrl !== 'string' ||
      typeof parsed.filePath !== 'string' ||
      !isSafeAssetFilename(parsed.assetName) ||
      !isNewerStableVersion(parsed.version, currentVersion) ||
      !fs.existsSync(parsed.filePath)
    ) {
      await cleanupUpdatesDir();
      return;
    }
    try {
      const actualHash = await computeFileSha256(parsed.filePath);
      if (actualHash !== parsed.sha256.toLowerCase()) {
        await cleanupUpdatesDir();
        return;
      }
    } catch {
      await cleanupUpdatesDir();
      return;
    }

    stagedRecord = {
      version: parsed.version,
      assetName: parsed.assetName,
      assetKind: parsed.assetKind as UpdateAssetKind,
      sha256: parsed.sha256.toLowerCase(),
      releaseUrl: parsed.releaseUrl,
      filePath: parsed.filePath,
      manualActionOnly: Boolean(parsed.manualActionOnly),
    };
    state = {
      ...state,
      status: 'ready',
      latestVersion: stagedRecord.version,
      releaseUrl: stagedRecord.releaseUrl,
      assetName: stagedRecord.assetName,
      assetKind: stagedRecord.assetKind,
      downloadProgress: 100,
      errorMessage: null,
      manualActionOnly: stagedRecord.manualActionOnly,
    };
  };

  const spawnHelperScriptSync = (relaunch: boolean): boolean => {
    if (helperLaunched || !stagedRecord || stagedRecord.manualActionOnly) {
      return false;
    }
    const spawnFn = host.spawnDetachedHelper;
    if (!spawnFn) {
      return false;
    }
    const execPath = host.getExecutablePath?.() ?? process.execPath;
    const pid = host.getPid?.() ?? process.pid;

    let command: string;
    let args: string[];
    let scriptPath: string;
    let scriptBody: string;

    if (host.platform === 'darwin' && stagedRecord.assetKind === 'zip') {
      const appPath = resolveMacAppBundlePath(execPath);
      if (!appPath || isMacAppNonReplaceablePath(appPath)) {
        return false;
      }
      scriptPath = path.join(os.tmpdir(), `nxrpc-update-${pid}.sh`);
      scriptBody = buildMacSwapScript({
        pid,
        appPath,
        archivePath: stagedRecord.filePath,
        stagedMetaPath,
        relaunch,
      });
      fs.writeFileSync(scriptPath, scriptBody, { encoding: 'utf8', mode: 0o700 });
      command = '/bin/sh';
      args = [scriptPath];
    } else if (host.platform === 'win32' && stagedRecord.assetKind === 'inno-setup') {
      scriptPath = path.join(os.tmpdir(), `nxrpc-update-${pid}.ps1`);
      scriptBody = buildWindowsInnoInstallScript({
        pid,
        installerPath: stagedRecord.filePath,
        exePath: execPath,
        stagedMetaPath,
        relaunch,
      });
      fs.writeFileSync(scriptPath, scriptBody, { encoding: 'utf8' });
      command = 'powershell.exe';
      args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', scriptPath];
    } else if (host.platform === 'win32' && stagedRecord.assetKind === 'zip') {
      scriptPath = path.join(os.tmpdir(), `nxrpc-update-${pid}.ps1`);
      scriptBody = buildWindowsPortableSwapScript({
        pid,
        appDir: path.win32.dirname(execPath),
        archivePath: stagedRecord.filePath,
        exePath: execPath,
        stagedMetaPath,
        relaunch,
      });
      fs.writeFileSync(scriptPath, scriptBody, { encoding: 'utf8' });
      command = 'powershell.exe';
      args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', scriptPath];
    } else {
      return false;
    }

    helperLaunched = true;
    try {
      spawnFn(command, args);
    } catch {
      helperLaunched = false;
      try {
        fs.rmSync(scriptPath, { force: true });
      } catch {
      }
      return false;
    }
    const helperScriptLaunched = true;
    return helperScriptLaunched;
  };

  const downloadUpdate = async (downloadOptions?: { manual?: boolean }): Promise<AppUpdateState> => {
    const manual = Boolean(downloadOptions?.manual);
    if (downloadInFlight) {
      return await downloadInFlight;
    }
    if (stagedRecord && state.status === 'ready') {
      return { ...state };
    }
    if (!pendingRelease || !pendingRelease.asset || !pendingRelease.checksumsAsset || !pendingRelease.assetKind) {
      if (manual) {
        return setState({
          status: 'error',
          errorMessage: 'No downloadable update package is available for this platform.',
          downloadProgress: null,
        });
      }
      return { ...state };
    }

    const release = pendingRelease;
    const asset = release.asset!;
    const assetKind = release.assetKind!;
    const checksumsAsset = release.checksumsAsset!;
    const priorStatus = state.status;
    const priorError = state.errorMessage;

    const run = (async (): Promise<AppUpdateState> => {
      await fsPromises.mkdir(updatesDir, { recursive: true });
      const partPath = path.join(updatesDir, `${asset.name}.part`);
      const finalPath = path.join(updatesDir, asset.name);

      setState({
        status: 'downloading',
        latestVersion: release.version,
        releaseUrl: release.releaseUrl,
        assetName: asset.name,
        assetKind,
        downloadProgress: 0,
        errorMessage: null,
        manualActionOnly: release.manualActionOnly,
      });

      try {
        const response = await fetchGitHubHttps(fetchFn, asset.browser_download_url, {
          'User-Agent': NXRPC_USER_AGENT,
        });
        if (!response.ok) {
          throw new Error(`Update download failed (HTTP ${response.status}).`);
        }

        const headerLength = Number(response.headers.get('content-length') ?? '0');
        const totalBytes =
          Number.isFinite(headerLength) && headerLength > 0
            ? headerLength
            : typeof asset.size === 'number' && asset.size > 0
              ? asset.size
              : 0;

        await fsPromises.rm(partPath, { force: true });
        let receivedBytes = 0;
        let lastReportedPct = 0;
        const fileHandle = await fsPromises.open(partPath, 'w');
        try {
          if (response.body) {
            const reader = response.body.getReader();
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              if (value && value.byteLength > 0) {
                await fileHandle.write(value);
                receivedBytes += value.byteLength;
                if (totalBytes > 0) {
                  const pct = Math.min(100, Math.round((receivedBytes / totalBytes) * 100));
                  if (pct >= lastReportedPct + 5 || pct === 100) {
                    lastReportedPct = pct;
                    setState({ downloadProgress: pct });
                  }
                }
              }
            }
          } else {
            const buf = Buffer.from(await response.arrayBuffer());
            await fileHandle.write(buf);
            receivedBytes = buf.byteLength;
          }
        } finally {
          await fileHandle.close();
        }

        setState({ status: 'verifying', downloadProgress: 100 });

        const sumsResponse = await fetchGitHubHttps(fetchFn, checksumsAsset.browser_download_url, {
          'User-Agent': NXRPC_USER_AGENT,
        });
        if (!sumsResponse.ok) {
          throw new Error(`Could not fetch SHA256SUMS.txt (HTTP ${sumsResponse.status}).`);
        }
        const sumsMap = parseSha256Sums(await sumsResponse.text());
        const expectedSha256 = sumsMap.get(asset.name);
        if (!expectedSha256) {
          throw new Error(`SHA256SUMS.txt does not contain a checksum for ${asset.name}.`);
        }

        const actualSha256 = await computeFileSha256(partPath);
        if (actualSha256 !== expectedSha256) {
          throw new Error(`SHA-256 checksum mismatch for ${asset.name}.`);
        }

        await fsPromises.rm(finalPath, { force: true });
        await fsPromises.rename(partPath, finalPath);

        const record: StagedUpdateRecord = {
          version: release.version,
          assetName: asset.name,
          assetKind,
          sha256: expectedSha256,
          releaseUrl: release.releaseUrl,
          filePath: finalPath,
          manualActionOnly: release.manualActionOnly,
        };
        await writeFileAtomic(stagedMetaPath, JSON.stringify(record, null, 2));
        stagedRecord = record;

        const next = setState({
          status: 'ready',
          latestVersion: record.version,
          releaseUrl: record.releaseUrl,
          assetName: record.assetName,
          assetKind: record.assetKind,
          downloadProgress: 100,
          errorMessage: null,
          manualActionOnly: record.manualActionOnly,
        });
        notifyReadyOnce(record.version);
        return next;
      } catch (err) {
        await fsPromises.rm(partPath, { force: true }).catch(() => {});
        const message = formatUpdateErrorMessage(err, 'download');
        if (manual) {
          return setState({
            status: 'error',
            downloadProgress: null,
            errorMessage: message,
          });
        }
        return setState({
          status: priorStatus === 'checking' || priorStatus === 'downloading' || priorStatus === 'verifying'
            ? 'available'
            : priorStatus,
          downloadProgress: null,
          errorMessage: priorError,
        });
      }
    })();

    downloadInFlight = run;
    try {
      return await run;
    } finally {
      downloadInFlight = null;
    }
  };

  const checkForUpdates = async (checkOptions?: { manual?: boolean }): Promise<AppUpdateState> => {
    const manual = Boolean(checkOptions?.manual);
    if (checkInFlight) {
      return await checkInFlight;
    }
    if (state.status === 'downloading' || state.status === 'verifying' || state.status === 'applying') {
      return { ...state };
    }

    const priorState = { ...state };

    const run = (async (): Promise<AppUpdateState> => {
      if (manual) {
        setState({ status: 'checking', errorMessage: null });
      }
      try {
        const headers: Record<string, string> = {
          Accept: 'application/vnd.github+json',
          'User-Agent': NXRPC_USER_AGENT,
        };
        if (cachedEtag) {
          headers['If-None-Match'] = cachedEtag;
        }
        const response = await fetchGitHubHttps(fetchFn, latestReleaseApiUrl, headers);
        const nowMs = host.now();

        if (response.status === 304) {
          const next = setState({
            status: stagedRecord ? 'ready' : pendingRelease ? 'available' : 'up_to_date',
            lastCheckedAtMs: nowMs,
            errorMessage: null,
          });
          if (
            !stagedRecord &&
            getAutoUpdate() &&
            pendingRelease?.asset &&
            pendingRelease.checksumsAsset &&
            !pendingRelease.manualActionOnly
          ) {
            return await downloadUpdate({ manual });
          }
          return next;
        }
        if (!response.ok) {
          throw new Error(`Update check failed (HTTP ${response.status}).`);
        }

        const nextEtag = response.headers.get('etag');
        if (nextEtag) {
          cachedEtag = nextEtag;
        }

        const release = parseLatestRelease(await response.json());
        if (!release) {
          return setState({
            status: stagedRecord ? 'ready' : 'up_to_date',
            lastCheckedAtMs: nowMs,
            errorMessage: null,
          });
        }

        if (!isNewerStableVersion(release.version, currentVersion)) {
          pendingRelease = null;
          if (stagedRecord) {
            stagedRecord = null;
            await cleanupUpdatesDir();
          }
          return setState({
            status: 'up_to_date',
            latestVersion: null,
            releaseUrl: NXRPC_RELEASES_URL,
            assetName: null,
            assetKind: null,
            downloadProgress: null,
            lastCheckedAtMs: nowMs,
            errorMessage: null,
            manualActionOnly: false,
          });
        }

        if (stagedRecord && stagedRecord.version === release.version) {
          return setState({
            status: 'ready',
            latestVersion: stagedRecord.version,
            releaseUrl: stagedRecord.releaseUrl,
            assetName: stagedRecord.assetName,
            assetKind: stagedRecord.assetKind,
            downloadProgress: 100,
            lastCheckedAtMs: nowMs,
            errorMessage: null,
            manualActionOnly: stagedRecord.manualActionOnly,
          });
        }

        if (stagedRecord && stagedRecord.version !== release.version) {
          stagedRecord = null;
          await cleanupUpdatesDir();
        }

        const context = await resolveInstallContext();
        const selected = selectReleaseAsset(release.assets, {
          platform: host.platform,
          arch,
          version: release.version,
          windowsInstallKind: context.windowsInstallKind,
          preferDmg: context.preferDmg,
        });

        const manualActionOnly =
          !selected ||
          !selected.checksumsAsset ||
          selected.kind === 'dmg' ||
          !context.canSelfReplace;

        pendingRelease = {
          version: release.version,
          releaseUrl: release.releaseUrl,
          asset: selected?.asset ?? null,
          assetKind: selected?.kind ?? null,
          checksumsAsset: selected?.checksumsAsset ?? null,
          manualActionOnly,
        };

        setState({
          status: 'available',
          latestVersion: release.version,
          releaseUrl: release.releaseUrl,
          assetName: selected?.asset.name ?? null,
          assetKind: selected?.kind ?? null,
          downloadProgress: null,
          lastCheckedAtMs: nowMs,
          errorMessage: null,
          manualActionOnly,
        });

        if (getAutoUpdate() && selected && selected.checksumsAsset) {
          return await downloadUpdate({ manual });
        }

        return { ...state };
      } catch (err) {
        if (manual) {
          const message = formatUpdateErrorMessage(err, 'check');
          return setState({
            status: 'error',
            errorMessage: message,
            downloadProgress: null,
          });
        }
        return setState({
          status: priorState.status,
          errorMessage: priorState.errorMessage,
        });
      }
    })();

    checkInFlight = run;
    try {
      return await run;
    } finally {
      checkInFlight = null;
    }
  };

  const installUpdate = async (): Promise<AppUpdateState> => {
    if (!stagedRecord || state.status !== 'ready') {
      if (state.releaseUrl) {
        await host.openExternal(state.releaseUrl);
      }
      return { ...state };
    }

    if (stagedRecord.manualActionOnly) {
      if (stagedRecord.assetKind === 'dmg' && host.openPath) {
        await host.openPath(stagedRecord.filePath);
      } else if (host.showItemInFolder && fs.existsSync(stagedRecord.filePath)) {
        host.showItemInFolder(stagedRecord.filePath);
      } else {
        await host.openExternal(stagedRecord.releaseUrl);
      }
      return { ...state };
    }

    setState({ status: 'applying', errorMessage: null });
    const launched = spawnHelperScriptSync(true);
    if (!launched) {
      if (host.showItemInFolder && fs.existsSync(stagedRecord.filePath)) {
        host.showItemInFolder(stagedRecord.filePath);
      } else {
        await host.openExternal(stagedRecord.releaseUrl);
      }
      return setState({
        status: 'ready',
        manualActionOnly: true,
        errorMessage: 'Automatic replacement is unavailable here. Open the downloaded file to update manually.',
      });
    }

    onQuit();
    return { ...state };
  };

  const dismissUpdate = (): AppUpdateState => {
    if (!state.latestVersion) {
      return { ...state };
    }
    return setState({ dismissedVersion: state.latestVersion });
  };

  const onAutoUpdateChanged = (enabled: boolean): void => {
    if (
      enabled &&
      isEnabled &&
      state.status === 'available' &&
      pendingRelease?.asset &&
      pendingRelease.checksumsAsset &&
      !downloadInFlight
    ) {
      void downloadUpdate({ manual: false });
    }
  };

  const applyStagedOnQuitIfEligible = (): void => {
    if (!getAutoUpdate() || helperLaunched || !stagedRecord || stagedRecord.manualActionOnly) {
      return;
    }
    spawnHelperScriptSync(false);
  };

  const init = async (): Promise<void> => {
    await loadAndValidateStagedUpdate();
    if (!isEnabled || disposed) {
      return;
    }
    initialTimer = setTimeout(() => {
      if (!disposed) {
        void checkForUpdates({ manual: false });
      }
    }, INITIAL_UPDATE_CHECK_DELAY_MS);
    initialTimer.unref?.();

    intervalTimer = setInterval(() => {
      if (!disposed) {
        void checkForUpdates({ manual: false });
      }
    }, UPDATE_CHECK_INTERVAL_MS);
    intervalTimer.unref?.();
  };

  const dispose = (): void => {
    disposed = true;
    if (initialTimer) {
      clearTimeout(initialTimer);
      initialTimer = null;
    }
    if (intervalTimer) {
      clearInterval(intervalTimer);
      intervalTimer = null;
    }
  };

  return {
    init,
    getState: () => ({ ...state }),
    checkForUpdates,
    downloadUpdate,
    installUpdate,
    dismissUpdate,
    onAutoUpdateChanged,
    applyStagedOnQuitIfEligible,
    dispose,
  };
}
