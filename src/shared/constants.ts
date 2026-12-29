/** Public Discord Application Client ID for the built-in default "nxrpc" Rich Presence identity. */
export const DEFAULT_DISCORD_CLIENT_ID = '1576684866018222313';

/** Public repository URL for nxrpc (used in User-Agent and GitHub links/buttons). */
export const NXRPC_REPO_URL = 'https://github.com/JamesDelfini/nxrpc';

export const NXRPC_RELEASES_URL = `${NXRPC_REPO_URL}/releases`;

export const NXRPC_LATEST_RELEASE_API_URL =
  'https://api.github.com/repos/JamesDelfini/nxrpc/releases/latest';

/** Discord Rich Presence activity button label pointing to the nxrpc GitHub repository. */
export const NXRPC_GITHUB_BUTTON_LABEL = 'Get nxrpc';

/** Default hosted nxapi-znca-api base URL (without trailing slash or endpoint suffix). */
export const NXAPI_ZNCA_API_BASE_URL = 'https://nxapi-znca-api.fancy.org.uk/api/znca';

/** Required client version header per nxapi-znca-api public API terms. */
export const NXAPI_ZNCA_CLIENT_VERSION = 'd8fAZDPzwimzQ7c6';

/** Fallback NSO app version used if /config cannot be fetched. */
export const DEFAULT_NSO_VERSION = '3.6.0';

/** Descriptive User-Agent identifying nxrpc cleanly per nxapi-znca-api public API terms. */
export const NXRPC_USER_AGENT = `nxrpc/1.3.1 (+${NXRPC_REPO_URL})`;

