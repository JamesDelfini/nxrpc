import {
  getCredentialDecryptionFailedMessage,
  getEncryptionUnavailableMessage,
} from '../shared/credentialCopy';
import type { AuthSessionState } from '../shared/types';
import type { ElectronHost } from './electronHost';
import {
  authenticateCoralSession,
  createPkceFlow,
  exchangeSessionToken,
  isOAuthRedirectUrl,
  NintendoAuthError,
  normalizeCustomFProviderUrl,
  parseOAuthRedirectUrl,
  type PendingPkceFlow,
} from './nintendoAuth';
import type { ZncaRequestContext } from './nintendoZncaClient';
import { NxapiAuthClient } from './nxapiAuthClient';
import { normalizeNxapiAuthClientId, type SettingsStore } from './settingsStore';
import type { PersistedAuthSession, TokenVault } from './tokenVault';

export interface AuthControllerDeps {
  host: ElectronHost;
  vault: TokenVault;
  settingsStore: SettingsStore;
  clearDiscordPresence: () => Promise<void>;
  fetchFn: typeof globalThis.fetch;
  onStateChanged: () => void;
  onAuthenticated?: () => Promise<void> | void;
  onSignedOut: () => void;
}

export interface AuthSnapshot {
  auth: AuthSessionState;
  fProviderCustomUrl: string | null;
  nxapiAuthClientId: string | null;
  zncaConsentAccepted: boolean;
}

export interface CoralCredential {
  coralAccessToken: string;
  coralTokenExpiresAtMs: number | null;
  nsoVersion: string | null;
}

export interface AuthController {
  init: () => Promise<void>;
  getSnapshot: () => AuthSnapshot;
  getZncaContext: () => ZncaRequestContext;
  getCoralCredential: () => CoralCredential | null;
  refreshCoralAuthSession: () => Promise<boolean>;
  openOAuthSystemBrowser: () => Promise<void>;
  submitOAuthRedirectUrl: (redirectUrl: string) => Promise<void>;
  handleOAuthCallbackUrl: (callbackUrl: string) => Promise<boolean>;
  retryAuthSession: () => Promise<void>;
  setFProviderUrl: (rawUrl: string | null) => Promise<void>;
  setNxapiAuthClientId: (clientId: string | null) => Promise<void>;
  setZncaConsentAccepted: (accepted: boolean) => Promise<void>;
  signOut: () => Promise<void>;
  dispose: () => void;
}

/** Coordinates Watcher Account OAuth PKCE, Coral Auth Session, f-provider config, and encrypted vault state. */
export function createAuthController(deps: AuthControllerDeps): AuthController {
  let pendingPkce: PendingPkceFlow | null = null;
  let fProviderCustomUrl: string | null = null;
  let nxapiAuthClientId: string | null = null;
  let zncaConsentAccepted = false;
  let authSecrets: PersistedAuthSession | null = null;
  const nxapiAuthClient = new NxapiAuthClient(deps.fetchFn, () => deps.host.now());
  let authState: AuthSessionState = {
    status: 'unauthenticated',
    hasSessionToken: false,
    pendingSystemBrowserUrl: false,
    activeFProvider: null,
    watcherAccount: null,
    errorMessage: null,
    reauthPrompt: null,
  };

  const getEffectiveNxapiAuthClientId = (): string | null =>
    nxapiAuthClientId ?? normalizeNxapiAuthClientId(process.env.NXAPI_AUTH_CLIENT_ID);

  const getZncaContext = (): ZncaRequestContext => ({
    fetchFn: deps.fetchFn,
    customUrl: fProviderCustomUrl,
    nxapiAuthClientId: getEffectiveNxapiAuthClientId(),
    consentAccepted: zncaConsentAccepted,
    nxapiAuthClient,
  });

  const getSnapshot = (): AuthSnapshot => ({
    auth: { ...authState },
    fProviderCustomUrl,
    nxapiAuthClientId: getEffectiveNxapiAuthClientId(),
    zncaConsentAccepted,
  });

  const ensureHostedConsentBeforeOAuth = (): boolean => {
    if (fProviderCustomUrl !== null || zncaConsentAccepted) {
      return true;
    }
    authState = {
      ...authState,
      errorMessage:
        'Please accept the nxapi-znca-api data-sharing disclosure before signing in, or configure a custom self-hosted URL.',
    };
    deps.onStateChanged();
    return false;
  };

  const ensureEncryptionAvailable = async (): Promise<boolean> => {
    if (await deps.vault.isEncryptionAvailable()) {
      return true;
    }
    authState = {
      ...authState,
      status: 'vault_unavailable',
      pendingSystemBrowserUrl: false,
      errorMessage: getEncryptionUnavailableMessage(deps.host.platform),
    };
    deps.onStateChanged();
    return false;
  };

  const applyCoralAuthentication = async (
    sessionToken: string,
    notifyAuthenticated = true,
    renewWithGetToken = false,
  ): Promise<void> => {
    try {
      const nextSecrets = await authenticateCoralSession(
        getZncaContext(),
        sessionToken,
        deps.host.now(),
        { renewWithGetToken },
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
        await deps.clearDiscordPresence();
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
    nxapiAuthClientId = loadedConfig.nxapiAuthClientId ?? null;
    zncaConsentAccepted = Boolean(loadedConfig.zncaConsentAccepted);

    const vaultLoad = await deps.vault.load();
    if (vaultLoad.status === 'encryption_unavailable') {
      authState = {
        ...authState,
        status: 'vault_unavailable',
        errorMessage: getEncryptionUnavailableMessage(deps.host.platform),
      };
    } else if (vaultLoad.status === 'decryption_failed') {
      authState = {
        ...authState,
        status: 'reauth_required',
        reauthPrompt: 'Re-authenticate Watcher Account',
        errorMessage: getCredentialDecryptionFailedMessage(deps.host.platform),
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

  const openOAuthSystemBrowser = async (): Promise<void> => {
    if (!(await ensureEncryptionAvailable())) {
      return;
    }
    if (!ensureHostedConsentBeforeOAuth()) {
      return;
    }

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
      nxapiAuthClient.clearCache();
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

  const setNxapiAuthClientId = async (clientId: string | null): Promise<void> => {
    const normalized = normalizeNxapiAuthClientId(clientId);
    nxapiAuthClientId = normalized;
    nxapiAuthClient.clearCache();
    await deps.settingsStore.update({ nxapiAuthClientId: normalized });
    authState = {
      ...authState,
      errorMessage: null,
    };
    deps.onStateChanged();
  };

  const setZncaConsentAccepted = async (accepted: boolean): Promise<void> => {
    zncaConsentAccepted = Boolean(accepted);
    await deps.settingsStore.update({ zncaConsentAccepted });
    authState = {
      ...authState,
      errorMessage: null,
    };
    deps.onStateChanged();
  };

  const signOut = async (): Promise<void> => {
    pendingPkce = null;
    nxapiAuthClient.clearCache();
    await deps.clearDiscordPresence();
    deps.onSignedOut();
    authSecrets = null;
    await deps.vault.clear();
    await deps.settingsStore.update({ targetNsaId: null });
    const encryptionAvailable = await deps.vault.isEncryptionAvailable();
    authState = {
      status: encryptionAvailable ? 'unauthenticated' : 'vault_unavailable',
      hasSessionToken: false,
      pendingSystemBrowserUrl: false,
      activeFProvider: null,
      watcherAccount: null,
      errorMessage: encryptionAvailable ? null : getEncryptionUnavailableMessage(deps.host.platform),
      reauthPrompt: null,
    };
    deps.onStateChanged();
  };

  const dispose = (): void => {
    pendingPkce = null;
    nxapiAuthClient.clearCache();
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

  const refreshCoralAuthSession = async (): Promise<boolean> => {
    if (!authSecrets?.sessionToken) {
      return false;
    }
    await applyCoralAuthentication(authSecrets.sessionToken, false, Boolean(authSecrets.coralAccessToken));
    return authState.status === 'authenticated';
  };

  const handleOAuthCallbackUrl = async (callbackUrl: string): Promise<boolean> => {
    if (!isOAuthRedirectUrl(callbackUrl) || !pendingPkce) {
      return false;
    }
    await submitOAuthRedirectUrl(callbackUrl);
    return true;
  };

  return {
    init,
    getSnapshot,
    getZncaContext,
    getCoralCredential,
    refreshCoralAuthSession,
    openOAuthSystemBrowser,
    submitOAuthRedirectUrl,
    handleOAuthCallbackUrl,
    retryAuthSession,
    setFProviderUrl,
    setNxapiAuthClientId,
    setZncaConsentAccepted,
    signOut,
    dispose,
  };
}
