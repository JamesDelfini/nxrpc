import type { AuthSessionState } from '../shared/types';
import type { DiscordTransport } from './discordTransport';
import type { ElectronHost, HostOAuthWindow } from './electronHost';
import {
  authenticateCoralSession,
  createPkceFlow,
  exchangeSessionToken,
  isOAuthRedirectUrl,
  NintendoAuthError,
  normalizeCustomFProviderUrl,
  OAUTH_PARTITION,
  parseOAuthRedirectUrl,
  type PendingPkceFlow,
} from './nintendoAuth';
import type { SettingsStore } from './settingsStore';
import type { PersistedAuthSession, TokenVault } from './tokenVault';

export interface AuthControllerDeps {
  host: ElectronHost;
  vault: TokenVault;
  settingsStore: SettingsStore;
  discordTransport: DiscordTransport;
  fetchFn: typeof globalThis.fetch;
  onStateChanged: () => void;
  onAuthenticated?: () => Promise<void> | void;
  onSignedOut: () => void;
}

export interface AuthSnapshot {
  auth: AuthSessionState;
  fProviderCustomUrl: string | null;
}

export interface CoralCredential {
  coralAccessToken: string;
  coralTokenExpiresAtMs: number | null;
  nsoVersion: string | null;
}

export interface AuthController {
  init: () => Promise<void>;
  getSnapshot: () => AuthSnapshot;
  getCoralCredential: () => CoralCredential | null;
  refreshCoralSession: () => Promise<boolean>;
  startOAuthWindow: () => Promise<void>;
  openOAuthSystemBrowser: () => Promise<void>;
  submitOAuthRedirectUrl: (redirectUrl: string) => Promise<void>;
  retryAuthSession: () => Promise<void>;
  setFProviderUrl: (rawUrl: string | null) => Promise<void>;
  signOut: () => Promise<void>;
  dispose: () => void;
}

/** Coordinates Watcher Account OAuth PKCE, Coral Auth Session, f-provider config, and encrypted vault state. */
export function createAuthController(deps: AuthControllerDeps): AuthController {
  let pendingPkce: PendingPkceFlow | null = null;
  let activeOAuthWindow: HostOAuthWindow | null = null;
  let markWindowSuperseded: (() => void) | null = null;
  let fProviderCustomUrl: string | null = null;
  let authSecrets: PersistedAuthSession | null = null;
  let authState: AuthSessionState = {
    status: 'unauthenticated',
    hasSessionToken: false,
    pendingSystemBrowserUrl: false,
    activeFProvider: null,
    watcherAccount: null,
    errorMessage: null,
    reauthPrompt: null,
  };

  const getSnapshot = (): AuthSnapshot => ({
    auth: { ...authState },
    fProviderCustomUrl,
  });

  const clearDiscordIfConnected = async (): Promise<void> => {
    if (deps.discordTransport.isConnected()) {
      await deps.discordTransport.clearActivity().catch(() => {});
    }
  };

  const closeActiveOAuthWindow = (): void => {
    markWindowSuperseded?.();
    markWindowSuperseded = null;
    if (activeOAuthWindow && !activeOAuthWindow.isDestroyed()) {
      activeOAuthWindow.close();
    }
    activeOAuthWindow = null;
  };

  const ensureEncryptionAvailable = async (): Promise<boolean> => {
    if (await deps.vault.isEncryptionAvailable()) {
      return true;
    }
    authState = {
      ...authState,
      status: 'vault_unavailable',
      pendingSystemBrowserUrl: false,
      errorMessage: 'macOS Keychain encryption is unavailable. Refusing plaintext credential storage.',
    };
    deps.onStateChanged();
    return false;
  };

  const applyCoralAuthentication = async (
    sessionToken: string,
    notifyAuthenticated = true,
  ): Promise<void> => {
    try {
      const nextSecrets = await authenticateCoralSession(
        deps.fetchFn,
        sessionToken,
        fProviderCustomUrl,
        deps.host.now(),
      );
      await deps.vault.save(nextSecrets);
      authSecrets = nextSecrets;
      authState = {
        status: 'authenticated',
        hasSessionToken: true,
        pendingSystemBrowserUrl: false,
        activeFProvider: nextSecrets.activeFProvider,
        watcherAccount: nextSecrets.watcherAccount,
        errorMessage: null,
        reauthPrompt: null,
      };
      if (notifyAuthenticated) {
        await deps.onAuthenticated?.();
      }
      deps.onStateChanged();
    } catch (error) {
      if (error instanceof NintendoAuthError && error.kind === 'invalid_grant') {
        authSecrets = null;
        await deps.vault.clear();
        await clearDiscordIfConnected();
        deps.onSignedOut();
        authState = {
          status: 'reauth_required',
          hasSessionToken: false,
          pendingSystemBrowserUrl: false,
          activeFProvider: null,
          watcherAccount: null,
          errorMessage: error.message,
          reauthPrompt: 'Re-authenticate Watcher Account',
        };
        deps.onStateChanged();
        return;
      }

      authState = {
        ...authState,
        status: 'transient_error',
        hasSessionToken: true,
        pendingSystemBrowserUrl: false,
        errorMessage: error instanceof Error ? error.message : 'Authentication failed temporarily.',
        reauthPrompt: null,
      };
      deps.onStateChanged();
    }
  };

  const submitOAuthRedirectUrl = async (redirectUrl: string): Promise<void> => {
    if (!(await ensureEncryptionAvailable())) {
      return;
    }

    if (!pendingPkce) {
      authState = {
        ...authState,
        status: authSecrets ? authState.status : 'unauthenticated',
        errorMessage: 'No active Watcher Account sign-in flow. Start sign-in again.',
      };
      deps.onStateChanged();
      return;
    }

    let code: string;
    try {
      code = parseOAuthRedirectUrl(redirectUrl, pendingPkce.state);
    } catch (error) {
      authState = {
        ...authState,
        status: authSecrets ? authState.status : 'unauthenticated',
        errorMessage: error instanceof Error ? error.message : 'Invalid OAuth redirect URL.',
      };
      deps.onStateChanged();
      return;
    }

    const verifier = pendingPkce.codeVerifier;
    pendingPkce = null;
    authState = {
      ...authState,
      status: 'signing_in',
      pendingSystemBrowserUrl: false,
      errorMessage: null,
      reauthPrompt: null,
    };
    deps.onStateChanged();

    try {
      const sessionToken = await exchangeSessionToken(deps.fetchFn, code, verifier);
      const partialSecrets: PersistedAuthSession = {
        sessionToken,
        coralAccessToken: null,
        coralTokenExpiresAtMs: null,
        activeFProvider: null,
        watcherAccount: null,
      };
      await deps.vault.save(partialSecrets);
      authSecrets = partialSecrets;
      await applyCoralAuthentication(sessionToken);
    } catch (error) {
      authState = {
        ...authState,
        status: authSecrets ? 'transient_error' : 'unauthenticated',
        hasSessionToken: Boolean(authSecrets),
        pendingSystemBrowserUrl: false,
        errorMessage: error instanceof Error ? error.message : 'Watcher Account sign-in failed.',
      };
      deps.onStateChanged();
    }
  };

  const init = async (): Promise<void> => {
    const loadedConfig = await deps.settingsStore.load();
    fProviderCustomUrl = loadedConfig.fProviderCustomUrl;

    const vaultLoad = await deps.vault.load();
    if (vaultLoad.status === 'encryption_unavailable') {
      authState = {
        ...authState,
        status: 'vault_unavailable',
        errorMessage: 'macOS Keychain encryption is unavailable. Refusing plaintext credential storage.',
      };
    } else if (vaultLoad.status === 'decryption_failed') {
      authState = {
        ...authState,
        status: 'reauth_required',
        reauthPrompt: 'Re-authenticate Watcher Account',
        errorMessage: 'Keychain decryption failed for the stored Auth Session.',
      };
    } else if (vaultLoad.status === 'loaded') {
      authSecrets = vaultLoad.secrets;
      const hasCoral = Boolean(vaultLoad.secrets.coralAccessToken);
      authState = {
        ...authState,
        status: hasCoral ? 'authenticated' : 'transient_error',
        hasSessionToken: true,
        activeFProvider: vaultLoad.secrets.activeFProvider,
        watcherAccount: vaultLoad.secrets.watcherAccount,
        errorMessage: hasCoral
          ? null
          : 'Saved session_token restored, but Coral sign-in is incomplete. Retry Sign-In to connect.',
      };
    }
  };

  const startOAuthWindow = async (): Promise<void> => {
    if (!(await ensureEncryptionAvailable())) {
      return;
    }
    if (activeOAuthWindow && !activeOAuthWindow.isDestroyed()) {
      activeOAuthWindow.focus();
      return;
    }

    const flow = createPkceFlow();
    pendingPkce = flow;
    authState = {
      ...authState,
      status: 'signing_in',
      pendingSystemBrowserUrl: false,
      errorMessage: null,
      reauthPrompt: null,
    };

    const oauthWin = deps.host.createOAuthWindow({
      width: 520,
      height: 680,
      title: 'Sign in with Watcher Account',
      webPreferences: {
        partition: OAUTH_PARTITION,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    activeOAuthWindow = oauthWin;

    let intercepted = false;
    let superseded = false;
    markWindowSuperseded = () => {
      superseded = true;
    };

    const handleNavigation = (event: { url: string; preventDefault: () => void }) => {
      if (!isOAuthRedirectUrl(event.url)) {
        return;
      }
      event.preventDefault();
      if (intercepted) return;
      intercepted = true;
      if (!oauthWin.isDestroyed()) {
        oauthWin.close();
      }
      void submitOAuthRedirectUrl(event.url);
    };

    oauthWin.onWillRedirect(handleNavigation);
    oauthWin.onWillNavigate(handleNavigation);
    oauthWin.onClosed(() => {
      if (activeOAuthWindow === oauthWin) {
        activeOAuthWindow = null;
        markWindowSuperseded = null;
      }
      if (!intercepted && !superseded && authState.status === 'signing_in') {
        pendingPkce = null;
        authState = {
          ...authState,
          status: authSecrets ? 'authenticated' : 'unauthenticated',
        };
        deps.onStateChanged();
      }
    });

    await oauthWin.loadURL(flow.authorizeUrl);
    deps.onStateChanged();
  };

  const openOAuthSystemBrowser = async (): Promise<void> => {
    if (!(await ensureEncryptionAvailable())) {
      return;
    }
    closeActiveOAuthWindow();

    const flow = createPkceFlow();
    pendingPkce = flow;
    authState = {
      ...authState,
      status: authSecrets ? authState.status : 'unauthenticated',
      pendingSystemBrowserUrl: true,
      errorMessage: null,
      reauthPrompt: null,
    };

    try {
      await deps.host.openExternal(flow.authorizeUrl);
    } catch (error) {
      pendingPkce = null;
      authState = {
        ...authState,
        pendingSystemBrowserUrl: false,
        errorMessage: error instanceof Error ? error.message : 'Failed to open system browser.',
      };
    }
    deps.onStateChanged();
  };

  const retryAuthSession = async (): Promise<void> => {
    if (!(await ensureEncryptionAvailable())) {
      return;
    }
    if (!authSecrets?.sessionToken) {
      authState = {
        ...authState,
        status: 'reauth_required',
        hasSessionToken: false,
        reauthPrompt: 'Re-authenticate Watcher Account',
        errorMessage: 'No saved Watcher Account session_token is available.',
      };
      deps.onStateChanged();
      return;
    }
    authState = {
      ...authState,
      status: 'signing_in',
      errorMessage: null,
    };
    deps.onStateChanged();
    await applyCoralAuthentication(authSecrets.sessionToken);
  };

  const setFProviderUrl = async (rawUrl: string | null): Promise<void> => {
    try {
      const normalized = normalizeCustomFProviderUrl(rawUrl);
      fProviderCustomUrl = normalized;
      await deps.settingsStore.update({ fProviderCustomUrl: normalized });
      authState = {
        ...authState,
        errorMessage: null,
      };
    } catch (error) {
      authState = {
        ...authState,
        errorMessage: error instanceof Error ? error.message : 'Invalid custom f-provider URL.',
      };
    }
    deps.onStateChanged();
  };

  const signOut = async (): Promise<void> => {
    pendingPkce = null;
    closeActiveOAuthWindow();
    await clearDiscordIfConnected();
    deps.onSignedOut();
    authSecrets = null;
    await deps.vault.clear();
    await deps.settingsStore.update({ targetNsaId: null });
    await deps.host.clearPartitionStorage(OAUTH_PARTITION).catch(() => {});
    authState = {
      status: (await deps.vault.isEncryptionAvailable()) ? 'unauthenticated' : 'vault_unavailable',
      hasSessionToken: false,
      pendingSystemBrowserUrl: false,
      activeFProvider: null,
      watcherAccount: null,
      errorMessage: null,
      reauthPrompt: null,
    };
    deps.onStateChanged();
  };

  const dispose = (): void => {
    markWindowSuperseded?.();
    if (activeOAuthWindow && !activeOAuthWindow.isDestroyed()) {
      activeOAuthWindow.destroy();
    }
    activeOAuthWindow = null;
  };

  const getCoralCredential = (): CoralCredential | null => {
    if (!authSecrets?.coralAccessToken) {
      return null;
    }
    return {
      coralAccessToken: authSecrets.coralAccessToken,
      coralTokenExpiresAtMs: authSecrets.coralTokenExpiresAtMs,
      nsoVersion: authSecrets.nsoVersion ?? null,
    };
  };

  const refreshCoralSession = async (): Promise<boolean> => {
    if (!authSecrets?.sessionToken) {
      return false;
    }
    await applyCoralAuthentication(authSecrets.sessionToken, false);
    return authState.status === 'authenticated';
  };

  return {
    init,
    getSnapshot,
    getCoralCredential,
    refreshCoralSession,
    startOAuthWindow,
    openOAuthSystemBrowser,
    submitOAuthRedirectUrl,
    retryAuthSession,
    setFProviderUrl,
    signOut,
    dispose,
  };
}
