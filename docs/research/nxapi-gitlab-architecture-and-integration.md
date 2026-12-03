# Primary-Source Research: `nxapi` Architecture, `nxapi-znca-api` / `nxapi-auth`, Licensing, and Integration Trade-offs for `nxrpc`

**Investigation Date:** 2026-11-29  
**Primary Sources Verified Directly:**
- Canonical repository: [`https://gitlab.fancy.org.uk/samuel/nxapi`](https://gitlab.fancy.org.uk/samuel/nxapi) (GitLab project ID `96`, default branch `main`, HEAD `47c9d35d9d51d33e62dd6d3733b616e0ad31b02b`, committed `2026-09-09T12:41:37+01:00`, `"Coral 3.5.0"`)
- Official mirror: [`https://github.com/samuelthomas2774/nxapi`](https://github.com/samuelthomas2774/nxapi) (description: `"Mirror of https://gitlab.fancy.org.uk/samuel/nxapi.git."`)
- npm package: `https://registry.npmjs.org/nxapi` (`latest` tag `1.6.1`, `next` tag `1.6.1-next.257`)
- Companion attestation server & docs: [`https://github.com/samuelthomas2774/nxapi-znca-api`](https://github.com/samuelthomas2774/nxapi-znca-api) (`docs` branch `21c177265caca2cc95dea65ac1c6884d110143ff` and `main` branch `7d6cf01a0a77d7b3c1438b2ba2740914500e205c`)
- Public discovery & config endpoints:
  - `https://nxapi-znca-api.fancy.org.uk/.well-known/oauth-protected-resource`
  - `https://nxapi-auth.fancy.org.uk/.well-known/oauth-authorization-server`
  - `https://nxapi-znca-api.fancy.org.uk/api/znca/config`
  - `https://fancy.org.uk/api/nxapi/config`
  - `https://nxapi-auth.fancy.org.uk/api/status`
- Local `nxrpc` workspace files examined for comparison (Section 5).

> **Scope & Safety Note:** No embedded client identifiers, secrets, or assertions were inspected, extracted, or recorded. All findings below reflect documented architecture, public endpoints, official `nxapi` usage modes, and license/API terms.

---

## 0. Canonical Source Parity (`gitlab.fancy.org.uk` vs. GitHub Mirror vs. npm)

Direct inspection via GitLab REST API v4, GitHub REST API, and the npm registry confirms:

| Distribution Channel | Revision / Version | Timestamp | Notes & Parity |
|---|---|---|---|
| Canonical GitLab `main` | `47c9d35d9d51d33e62dd6d3733b616e0ad31b02b` (`Coral 3.5.0`) | `2026-09-09T11:41:37Z` | Upstream origin (`git@gitlab.fancy.org.uk:samuel/nxapi.git` in `package.json`). |
| GitHub mirror `main` | `47c9d35d9d51d33e62dd6d3733b616e0ad31b02b` (`Coral 3.5.0`) | `2026-09-09T11:41:37Z` (`pushed_at: 2026-09-09T11:43:28Z`) | **1:1 exact commit parity** across all top 10 commits checked SHA-for-SHA and timestamp-for-timestamp. |
| npm `nxapi@next` | `1.6.1-next.257` | `2026-09-11T13:56:18.527Z` | `gitHead: 47c9d35d9d51d33e62dd6d3733b616e0ad31b02b` — matches current `main` HEAD. |
| npm `nxapi@latest` | `1.6.1` | `2023-03-01T11:44:54.228Z` | `gitHead: 6da54cde098bba3da3b6a141fc044c4d165c8aea` — **stale** (predates Coral v4, June 2025 encryption, and `nxapi-auth`). |
| GitHub Releases / GitLab Releases | `v1.6.1` | `2023-03-01T15:23:25Z` | Last tagged release is `v1.6.1`; newer builds are pushed on `main` / CI pipeline `#18483` and `nxapi@next`. |

---

## 1. How `nxapi` Captures Nintendo Account Login

**Summary:** `nxapi` uses the **exact same Nintendo OAuth 2.0 PKCE `session_token_code` flow** (`npf71b963c1b7b6d119://auth` + `/connect/1.0.0/api/session_token`). It does **not** use any simpler or alternative Nintendo Account login mechanism.

### 1.1 Protocol Details (`src/api/na.ts`, `src/api/coral.ts`)

1. **Client ID & Redirect URI (`src/api/coral.ts`, `src/api/na.ts`):**
   - `ZNCA_CLIENT_ID = '71b963c1b7b6d119'`
   - `redirect_uri = 'npf71b963c1b7b6d119://auth'`
2. **OAuth Scopes (`src/api/coral.ts`):**
   - `na_client_settings.scope = 'openid user user.birthday user.screenName'`
   - **Important post-3.0.1 change:** `nxapi` removed `user.mii` from the Coral authorization scope (`NintendoAccountUserCoral` comments: `// Nintendo Account session token obtained before 3.0.1`). Note that an unused `NSO_SCOPE` array containing `user.mii` still exists at `src/app/main/na-auth.ts`, while `addNsoAccount()` actually calls `NintendoAccountSessionAuthorisationCoral.create()`, which omits `user.mii`.
3. **PKCE Challenge Generation (`generateAuthData` in `src/api/na.ts`):**
   - `state`: 36 random bytes encoded as `base64url`
   - `verifier`: 32 random bytes encoded as `base64url`
   - `challenge`: SHA-256 of `verifier` encoded as `base64url`
   - Authorize URL: `https://accounts.nintendo.com/connect/1.0.0/authorize` with query params `state`, `redirect_uri`, `client_id`, `scope`, `response_type=session_token_code`, `session_token_code_challenge`, `session_token_code_challenge_method=S256`, and `theme=login_form`.
4. **`session_token` Exchange (`getNintendoAccountSessionToken` in `src/api/na.ts`):**
   - `POST https://accounts.nintendo.com/connect/1.0.0/api/session_token`
   - Headers: `Content-Type: application/x-www-form-urlencoded`, `Accept: application/json`, `User-Agent: NASDKAPI; Android`
   - Body: URL-encoded `client_id`, `session_token_code`, `session_token_code_verifier`.

### 1.2 Capture UX Modes (`src/cli/nso/auth.ts`, `src/app/main/na-auth.ts`, `src/app/browser/add-account-manual/index.tsx`)

- **CLI (`nxapi nso auth`, `src/cli/nso/auth.ts`):** Prints the generated `authorize` URL, asks the user to log in and right-click `"Select this person"` to copy the `npf71b963c1b7b6d119://auth#...` URL, and parses `session_token_code` + `state` from `URLSearchParams(authorisedurl.hash.substr(1))` via `authenticator.getSessionToken(authorisedparams)`. (Users with an already-extracted `session_token` can also import it via `nxapi nso token`, `src/cli/nso/token.ts`.)
- **Electron In-App Browser (default, `getSessionTokenCodeByInAppBrowser` in `src/app/main/na-auth.ts`):** Opens a 400×600 `BrowserWindow` using `session.defaultSession` (with a mobile Safari iOS 15.4 user-agent) and intercepts `will-navigate` and `setWindowOpenHandler` when `url.protocol === 'npf71b963c1b7b6d119:' && url.host === 'auth'`, extracting `state` and `session_token_code` from `url.hash`.
- **Electron Default External Browser (`Shift` + Add Account, `getSessionTokenCodeByDefaultBrowser` in `src/app/main/na-auth.ts`):**
  - Attempts to register `npf71b963c1b7b6d119` as OS default protocol handler (`app.setAsDefaultProtocolClient`) and handle callbacks via `app.on('open-url')` / `second-instance` (`src/app/main/index.ts` -> `handleAuthUri()`), removing the protocol registration on `quit`.
  - If another app already owns `npf71b963c1b7b6d119`, protocol registration fails, or `NXAPI_FORCE_MANUAL_AUTH=1`, it falls back to `askUserForRedirectUri()` (`src/app/browser/add-account-manual/index.tsx`), which asks the user to open the authorize URL in their browser and paste the `npf71b963c1b7b6d119://auth#...` redirect URL.
- **Consent Gate (`checkZncaApiUseAllowed` in `src/app/main/na-auth.ts`):** Note that in `addNsoAccount()`, `nxapi` obtains the `session_token_code` first, and *before* exchanging it / contacting `nxapi-znca-api`, prompts the user with a third-party API consent dialog (`ZNCA_API_USE_TEXT`, `src/common/constants.ts`) unless `ZNC_PROXY_URL` is set or consent version `2` was already recorded.

### 1.3 Session Token Validation & Access Token Caching (`src/common/auth/na.ts`)

- `getNaToken()` decodes the `session_token` JWT locally and validates `iss === 'https://accounts.nintendo.com'`, `typ === 'session_token'`, `aud === client_id`, and `exp > Date.now() / 1000` (noting it cannot verify the HMAC-SHA256 signature).
- Exchanges `session_token` via `POST https://accounts.nintendo.com/connect/1.0.0/api/token` (`grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer-session-token'`, `User-Agent: Dalvik/2.1.0 (Linux; U; Android 8.0.0)`), caches `NaToken.<session_token>` for `expires_in * 1000` (900 seconds = 15 minutes), and permanently caches `invalid_grant` responses in `NaTokenError.<session_token>` so revoked tokens are not repeatedly retried.
- Non-TTY invocations enforce a local rate limit (`SHOULD_LIMIT_USE = !process.stdin.isTTY || !process.stderr.isTTY`, `LIMIT_REQUESTS = 4` per 15 minutes for NA and per 60 minutes for Coral, `src/common/auth/util.ts`).

---

## 2. How `nxapi` Handles Coral, `f` Tokens, Request Encryption, and `nxapi-auth`

### 2.1 Post-June 2025 (NSO 3.0.1+ / Coral v4) Protocol Architecture

Reading `src/api/coral.ts`, `src/api/f.ts`, `src/common/constants.ts`, `src/common/remote-config.ts`, and `nxapi-znca-api` (`docs` branch `docs/api.md` & `docs/api-auth.md`) reveals a **major breaking shift since NSO 3.0.1 (June 2025)**:

1. **Coral v4 Endpoints & Payload Changes (`src/api/coral.ts`, `src/api/coral-types.ts`):**
   - `ZNCA_VERSION = '3.5.0'` in source (`src/api/coral.ts`), dynamically overridden at runtime by `https://fancy.org.uk/api/nxapi/config`, which currently returns `coral.znca_version: "3.6.0"` (and `https://nxapi-znca-api.fancy.org.uk/api/znca/config` currently reports `nso_version: "3.6.0"`, build `14330`).
   - `User-Agent`: `com.nintendo.znca/<znca_version>(Android/12)`, `X-Platform: Android`, `X-ProductVersion: <znca_version>` (on login/token and flagged endpoints).
   - **Initial Login (`CoralApi.loginWithNintendoAccountToken`):** Calls `POST https://api-lp1.znc.srv.nintendo.net/v4/Account/Login` with `{ parameter: { naIdToken, language, timestamp, requestId, f } }` (note: `naBirthday` and `naCountry` are **no longer sent** in `/v4/Account/Login`).
   - **Token Renewal (`CoralApi.getTokenWithNintendoAccountToken`):** Calls `POST https://api-lp1.znc.srv.nintendo.net/v4/Account/GetToken` with `{ parameter: { timestamp, f, requestId, naIdToken } }`.
   - **Friend List (`AbstractCoralApi.getFriendList`):** Calls `POST https://api-lp1.znc.srv.nintendo.net/v4/Friend/List` with `RequestFlagAddPlatformSymbol: true` (`X-Platform: Android`, without `X-ProductVersion`) and body `{"parameter":{}}`.
2. **Mandatory Non-Standard Binary Request/Response Encryption (`src/api/coral.ts`, `src/api/f.ts`, `src/common/constants.ts`):**
   - As `ZNCA_API_USE_TEXT` states: *"Since June 2025 (v3.0.1), all data sent to/from the Nintendo Switch App API must also be sent for encryption."*
   - `ZncaApiNxapi` implements `RequestEncryptionProvider` (`supportsEncryption() === true`):
     - For `/v4/Account/Login`, `/v4/Account/GetToken`, and `/v4/Game/GetWebServiceToken`, `nxapi` passes `encrypt_token_request: { url, parameter }` inside `POST /api/znca/f`, receiving `encrypted_token_request` (base64) in the `/f` response (or falls back to `POST /api/znca/encrypt-request`).
     - For all authenticated Coral requests (including `/v4/Friend/List`), `CoralApiRequest.fetch()` calls `POST /api/znca/encrypt-request` with `{ url, token: coralAccessToken, data: jsonBodyString }`, sets `Content-Type: application/octet-stream` and `Accept: application/octet-stream,application/json`, and sends the raw encrypted binary bytes to Nintendo.
     - **Important response quirk (`CoralApiRequest.handleResponse`, `src/api/coral.ts`):** Coral returns `Content-Type: application/json` even when the body is encrypted binary data; when `request_encryption` is active, `nxapi` reads `response.arrayBuffer()` as `Uint8Array` and sends base64-encoded bytes to `POST /api/znca/decrypt-response` before calling `JSON.parse()`.
3. **`imink` and `flapg` Are Disabled (`https://fancy.org.uk/api/nxapi/config`, `src/api/f.ts`):**
   - `ZncaApiImink` and `ZncaApiFlapg` do **not** implement `RequestEncryptionProvider` (`encryptRequest` / `decryptResponse`).
   - The live remote config at `https://fancy.org.uk/api/nxapi/config` currently sets `"coral_auth": { "default": ["nxapi", "https://nxapi-znca-api.fancy.org.uk/api/znca"], "splatnet2statink": null, "flapg": null, "imink": null }`.
4. **OAuth 2.0 Client Authentication via `nxapi-auth` (`src/api/f.ts`, `src/util/nxapi-auth.ts`, `nxapi-znca-api/docs/api-auth.md`):**
   - Since June 2025, `nxapi-znca-api.fancy.org.uk` requires Bearer tokens issued by `nxapi-auth.fancy.org.uk`.
   - `NxapiZncaAuth` (`src/api/f.ts`) discovers the auth server dynamically via OAuth metadata endpoints:
     1. `GET https://nxapi-znca-api.fancy.org.uk/.well-known/oauth-protected-resource` -> returns `authorization_servers: ["https://nxapi-auth.fancy.org.uk"]`, `scopes_supported: ["ca:gf", "ca:er", "ca:dr"]`, `resource_policy_uri: "https://github.com/samuelthomas2774/nxapi-znca-api/blob/docs/docs/public-api-terms.md"`.
     2. `GET https://nxapi-auth.fancy.org.uk/.well-known/oauth-authorization-server` -> returns `token_endpoint: "https://nxapi-auth.fancy.org.uk/api/oauth/token"`, `grant_types_supported: ["client_credentials", "refresh_token"]`, `token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic", "private_key_jwt"]`.
     3. `POST https://nxapi-auth.fancy.org.uk/api/oauth/token` with `grant_type=client_credentials` (or `refresh_token`), `scope=ca:gf ca:er ca:dr` (`generate-f`, `encrypt-request`, `decrypt-response`), and client authentication (`client_id`, optional `client_secret`, or `client_assertion_type=urn:ietf:params:oauth:client-assertion-type:jwt-bearer` + `client_assertion`).
   - `ZncaApiNxapi` also sends `User-Agent`, `X-znca-Client-Version: d8fAZDPzwimzQ7c6` (static in `src/api/coral.ts`), `X-znca-Platform: Android`, and `X-znca-Version: <znca_version>`.

### 2.2 `nxapi` Across Its 4 Usage Modes

#### Mode 1: Official Prebuilt Electron App / npm CLI / Docker Image vs. Building from Source
- **How `nxapi-auth` works in official builds (`src/cli.ts`, `src/app/main/index.ts`, `src/util/nxapi-auth.ts`, `README.md`):**
  - `src/cli.ts` initializes `NxapiClientAssertionProvider` from CI-injected identifiers (`embedded_nxapi_auth_cli_client_id` or `pkg.__nxapi_auth?.cli?.client_id` with scope `ca:gf ca:er ca:dr ca:na`), falling back to `process.env.NXAPI_AUTH_CLIENT_ID` (`ca:gf ca:er ca:dr`).
  - `src/app/main/index.ts` initializes `NxapiClientAssertionProvider` from `embedded_nxapi_auth_app_client_id` (scope `ca:gf ca:er ca:dr`), falling back to `process.env.NXAPI_AUTH_CLIENT_ID`.
  - `NxapiClientAssertionProvider` (`src/util/nxapi-auth.ts`) generates an `HS256` JWT `client_assertion` bound to `git.revision`, `dev`, `release`, and `JSON.stringify(pkg)`.
  - **Why building from source or using the library requires registering a client:** Commit `7569d44c` (`2025-09-08`, `"Remove nxapi-auth client identifiers from source"`) removed client IDs from git source; CI injects them at build time (`a53721f2`). Therefore `README.md` instructs anyone building from source or using `nxapi` as a library to register an OAuth client at `https://nxapi-auth.fancy.org.uk/oauth/clients` (scopes `ca:gf ca:er ca:dr`) and set `NXAPI_AUTH_CLIENT_ID` in `.env` (for CLI/App) or configure auth in code (for library use).
  - **Caveat on published artifacts:** As noted in Section 0, `npm install nxapi` (`latest`) and GitHub Releases (`v1.6.1`, `2023-03-01`) predate Coral v4, request encryption, and `nxapi-auth`; only `nxapi@next` (`1.6.1-next.257`), GitLab CI pipeline builds (e.g., pipeline `#18483` on `main`), or building `main` from source reflect current Coral 3.5.0 support. Also note that npm registry metadata for `1.6.1-next.257` does not contain a `__nxapi_auth` field in `package.json` (whether `embedded_nxapi_auth_cli_client_id` is populated in its compiled `dist/` files was not inspected to avoid touching embedded identifiers).
- **Remote Config Enforcement (`src/common/remote-config.ts`):** Unless `NXAPI_ENABLE_REMOTE_CONFIG=0`, CLI/App/Library fetch `https://fancy.org.uk/api/nxapi/config` on startup and throw `nxapi update required` if `version` is not in `require_version`.

#### Mode 2: `nxapi` as a TypeScript/JavaScript Library (`nxapi` npm package)
- **Module System (`package.json`, `docs/lib/index.md`):** Pure ESM (`"type": "module"`), uses top-level `await` (cannot be bundled to CJS with Rollup), requires `moduleResolution: "node16"` / `"nodenext"` in TypeScript or dynamic `import()` from CJS.
- **Public Exports (`package.json`, `src/exports/*.ts`):**
  - `nxapi` (`src/exports/index.ts`): `setClientAuthentication`, `ClientAssertionProviderInterface`, `ClientAuthProviderInterface`, `ClientCredentialsInterface`, `addUserAgent`, `addUserAgentFromPackageJson`, `ErrorResponse`, `ResponseSymbol`, `getTitleIdFromEcUrl`, `version`, `product` (plus `@internal` `Users`, `Storage`, `LocalStorageProvider`).
  - `nxapi/coral` (`src/exports/coral.ts`): `default` (`CoralApi`), `ZncProxyApi`, `ZncaApi`, `ZncaApiNxapi`, `ZncaApiImink`, `ZncaApiFlapg`, `createZncaApi`, `getPreferredZncaApiFromEnvironment`, `getDefaultZncaApi`, `HashMethod`, `NintendoAccountSessionAuthorisationCoral`, `CoralAuthData`, `PartialCoralAuthData`, `CoralErrorResponse`, all types from `src/api/coral-types.ts`, plus `@internal` `Coral`.
  - `nxapi/nintendo-account` (`src/exports/nintendo-account.ts`), `nxapi/moon`, `nxapi/nooklink`, `nxapi/splatnet2`, `nxapi/splatnet3`.
- **Required Consumer Responsibilities (`README.md`, `docs/lib/index.md`, `docs/lib/coral.md`, `src/api/f.ts`):**
  1. Call `addUserAgent('your-app/1.0.0 (+https://...)')` (sent to `nxapi-znca-api` / `nxapi-auth`).
  2. Call `setClientAuthentication({ id, secret?, scope: 'ca:gf ca:er ca:dr' })` (or pass a `ClientAssertionProviderInterface`, or set `NXAPI_ZNCA_API_CLIENT_ID` / `NXAPI_ZNCA_API_CLIENT_SECRET` / `NXAPI_ZNCA_API_CLIENT_ASSERTION` env vars — note `NXAPI_AUTH_CLIENT_ID` is only read by CLI/Electron entrypoints, whereas `NxapiZncaAuth.create()` reads `NXAPI_ZNCA_API_*` or `setClientAuthentication()`!).
  3. Persist `CoralAuthData` returned by `CoralApi.createWithSessionToken(naSessionToken)` and reuse `CoralApi.createWithSavedToken(authData)` across restarts, wiring `coral.onTokenExpired` to `coral.renewToken(...)` / `coral.getToken(...)`. The library itself does **not** store tokens or load `.env` files.

#### Mode 3: `nxapi` Built-In HTTP Proxy Server (`nxapi nso http-server` + `ZncProxyApi`) and Presence Server (`nxapi presence-server`)
> **Naming Note:** The CLI command is **`nxapi nso http-server`** (there is no `nxapi nso proxy` command; `ZncProxyApi` is the client class for `http-server`). Separately, **`nxapi presence-server`** (`src/cli/presence-server.ts`) is a read-only presence/embed/SplatNet-3-enrichment server (no `nxapi-presence` repo exists on `gitlab.fancy.org.uk`).

- **`nxapi nso http-server` (`src/cli/nso/http-server.ts`, `docs/cli.md`):**
  - Express HTTP server (`--listen`, default `[::]:0`; `--update-interval`, default `30`s; `--require-token`, default `true`).
  - **Exposed `/api/znc/*` Endpoints:**
    - `GET /api/znc/auth` (returns `CoralAuthData` / `SavedToken`)
    - `GET /api/znc/token`, `DELETE /api/znc/token`, `GET /api/znc/tokens`, `POST /api/znc/tokens` (policy-scoped bearer tokens managed via `nxapi nso znc-proxy-tokens`)
    - `POST /api/znc/call` (arbitrary Coral endpoint pass-through)
    - `GET /api/znc/announcements`, `/user`, `/user/presence`
    - `GET /api/znc/friends`, `/friends/favourites`, `/friends/presence`, `/friends/favourites/presence`
    - `GET|PATCH|POST /api/znc/friend/:nsaid`, `GET /api/znc/friend/:nsaid/presence`
    - `GET /api/znc/friends/requests/received`, `/friends/requests/sent`
    - `GET /api/znc/webservices`, `GET /api/znc/webservice/:id/token`
    - `GET /api/znc/activeevent`, `/chats`, `/media`, `/event/:id`, `/user/:id`
    - `GET /api/znc/friendcode`, `GET /api/znc/friendcode/:friendcode`
    - `GET /api/znc/presence/events` (SSE stream emitting `ZncPresenceEventStreamEvent` codes `'0'`..`'4'`)
  - **Proxy Authentication Modes (`src/cli/nso/http-server.ts`):**
    1. `Authorization: na <na_session_token>` — default (`--require-token=true`); proxy executes NA token exchange, `f`-gen, encryption, Coral login/refresh, and `CoralUser` caching (evicting unused `CoralApi` instances 30 min after last request).
    2. `Authorization: Bearer <uuid>` (or `?access_token=` / `?token=`) — scoped `AuthToken` with `AuthPolicy` restricting allowed routes and specific friend NSA IDs (`friends`, `friends_presence`).
    3. `--no-require-token` — allows `?user=<na_id>` query parameter to reuse a `NintendoAccountToken.<na_id>` already stored in `nxapi`'s local `node-persist` storage.
  - **Can another local app call it without Frida/Android setup?** **Yes.** `nxapi nso http-server` uses `nxapi-znca-api.fancy.org.uk` remotely by default (via `nxapi-auth`), so no Android device or Frida setup is needed. Another local app can either call `http://127.0.0.1:<port>/api/znc/...` directly over HTTP or use `new ZncProxyApi(url, naSessionToken)`, which requires **no** `nxapi-auth` client registration on the consumer side (the proxy server handles `nxapi-auth` and request encryption). However, the proxy process itself still requires `nxapi-auth` credentials (or an official CI build) and stores all tokens/logs in `nxapi`'s unencrypted `node-persist` directory.
- **`nxapi presence-server` (`src/cli/presence-server.ts`, `docs/cli.md`):**
  - Serves `GET /api/presence` (only if `--allow-all-users`), `GET /api/presence/:user`, `GET /api/presence/:user/events` (SSE), `/image`, `/title/redirect`, `/embed(.png|.jpeg|.webp)`, and optional `/api/splatnet3-presence/*`.
  - Reads `NintendoAccountToken.<naid>` from local `nxapi` storage for configured `--user` IDs. Only zeroes out `firstPlayedAt`, `totalPlayTime`, `logoutAt`, and `updatedAt` when an `x-nxapi-auth-presence-scope` header is present without `presence_timestamps` — by default, raw `Friend` objects including `totalPlayTime` and `firstPlayedAt` are returned.

#### Mode 4: Custom `nxapi-znca-api` URL (`ZNCA_API_URL`)
- Setting `ZNCA_API_URL` causes `getPreferredZncaApiFromEnvironment()` (`src/api/f.ts`) to call `ZncaApiNxapi.create(process.env.ZNCA_API_URL, ...)`.
- **Two critical implementation caveats verified directly in primary sources:**
  1. **Public `nxapi-znca-api` `main` branch is pre-encryption (`2023-12-03`):** `samuelthomas2774/nxapi-znca-api` `main` (`7d6cf01a`, `v1.5.0`, Coral 2.8.0) only exposes `/api/znca/f`, `/api/znca/health`, `/api/znca/devices`, and `/api/znca/config` (`src/server/server.ts`). It does **not** include `/api/znca/encrypt-request`, `/api/znca/decrypt-response`, `encrypt_token_request`, or OAuth 2 endpoints! The newer Coral 3.0.1+ endpoints are only documented on the `docs` branch (`docs/api.md`, `docs/api-auth.md`) for the hosted `nxapi-znca-api.fancy.org.uk` service.
  2. **`ZncaApiNxapi.create()` always forces OAuth 2 discovery (`src/api/f.ts`):** Even with a custom `ZNCA_API_URL`, `ZncaApiNxapi.create()` instantiates `NxapiZncaAuth.create(url)`, which always calls `GET <origin>/.well-known/oauth-protected-resource` and requires configured client credentials before calling `/f`, `/encrypt-request`, or `/decrypt-response`. Only manual library construction `new ZncaApiNxapi(url, null, ...)` bypasses `NxapiZncaAuth`.

---

## 3. How `nxapi` Handles Friend Presence & Discord Rich Presence

### 3.1 Secondary ("Watcher") Account + `/v4/Friend/List` (`src/common/presence.ts`, `src/api/coral.ts`, `README.md`)

- **Yes, `nxapi` uses `/v4/Friend/List` + a secondary account's friend presence** for Discord Rich Presence:
  - `README.md` explicitly states: *"Using the authenticated user's presence is not supported, as this is no longer available from the API (#1)"* and *"A secondary account is required for Discord Rich Presence; you don't need to sign in to your main account."*
  - In `ZncDiscordPresence.update()` (`src/common/presence.ts`), when `presence_user !== nsaId` (the friend-watching path), it calls `this.user.getFriends()` -> `CoralApi.getFriendList()` -> `POST /v4/Friend/List` (default `update_interval = 30` seconds in `src/cli/nso/presence.ts`), locates `friends.find(f => f.nsaId === this.presence_user)`, and passes `friend.presence` to `discord.updatePresenceForDiscord(...)`.
  - In the Electron UI (`src/app/browser/main/discord-setup.tsx`, `src/app/browser/discord/index.tsx`), `nxapi` detects signed-in accounts that have the target user on their friend list (checking `PresencePermissions.FRIENDS` or `FAVORITE_FRIENDS && f.isFavoriteFriend`) and configures `{ na_id: watcherNaId, friend_nsa_id: targetNsaId }`.
- **`Friends_4` / `Friend_4` / `PresenceOnline_4` Types (`src/api/coral-types.ts`):**
  - `Friends_4`: `{ friends: Friend_4[]; extractFriendsIds: string[] }`
  - `Friend_4`: extends `Friend` (`id`, `nsaId`, `imageUri`, `image2Uri`, `name`, `isFriend`, `isFavoriteFriend`, `isServiceUser`, `isNew`, `friendCreatedAt`, `route`) and adds `isOnlineNotificationEnabled: boolean`, `note: string`, and `presence: PresenceOnline_4 | PresenceOffline`.
  - `PresenceOnline_4`: `{ state: PresenceState.ONLINE | PresenceState.PLAYING, updatedAt: number, logoutAt: number, game: PresenceGame, platform: PresencePlatform }` where **`PresencePlatform` is numeric**: `NX = 1` (Nintendo Switch), `OUNCE = 2` (Nintendo Switch 2).

### 3.2 Handling of `totalPlayTime`, `firstPlayedAt`, `imageUri`, and Discord `statusDisplayType`

- **`totalPlayTime` & `firstPlayedAt` (`src/discord/util.ts`, `src/discord/types.ts`, `src/app/main/ipc.ts`, `src/cli/nso/friends.ts`):**
  - `nxapi` **does not strip** `totalPlayTime` (minutes) or `firstPlayedAt` (epoch seconds). It displays them in CLI tables (`nxapi nso friends`), Electron friend context menus (`src/app/main/ipc.ts`), `presence-server` responses (unless `x-nxapi-auth-presence-scope` omits `presence_timestamps`), and Discord Rich Presence.
  - `getDiscordPresence()` (`src/discord/util.ts`) supports 8 `DiscordPresencePlayTime` modes (default `DETAILED_PLAY_TIME_SINCE`): if `(title.showPlayTime ?? true) && game.totalPlayTime >= 60`, it formats `"Played for <hrduration(totalPlayTime)> since <date>"` (or approximate/hour/Nintendo phrasing) and appends it to the `text` array. Note that `activity.details = text[0]` and `activity.state = text[1]`, so when both `titleName` and `sysDescription` (or `showPlayingOnline`) are present, `sysDescription` occupies `state` (`text[1]`); when `sysDescription` is absent and `showPlayingOnline` isn't emitted, playtime fills `state`.
- **`imageUri` & `image2Uri` (`src/discord/util.ts`, `src/discord/monitor/splatoon3.ts`):**
  - Sets `largeImageKey = title.largeImageKey ?? game.imageUri` directly (passing Coral's HTTPS icon URL to Discord RPC).
  - Sets `largeImageText` with a platform suffix: `'Playing on Nintendo Switch | nxapi ...'` for `PresencePlatform.NX` (`1`) and `'Playing on Nintendo Switch 2 | nxapi ...'` for `PresencePlatform.OUNCE` (`2`).
  - If `show_friend_code` is enabled and `context.user?.image2Uri` exists, sets `smallImageKey = context.user.image2Uri` and `smallImageText = 'SW-' + context.friendcode.id`.
  - For Splatoon 3 (`0100c2500fc20000`), `SplatNet3Monitor` enriches `activity.details`, `largeImageKey` (stage images via `fancy.org.uk` / `splatoon3.ink`), and `smallImageKey` (mode icons).
- **Discord `statusDisplayType` & Client IDs (`src/discord/rpc.ts`, `src/discord/util.ts`, `src/discord/titles.ts`):**
  - `nxapi` patches `discord-rpc` (`DiscordRpcClient` + `IpcTransport`) to send `status_display_type`, `type`, `state_url`, `details_url`, `large_url`, and `small_url` in `SET_ACTIVITY`.
  - When `title.titleName` is truthy (`defaultTitle.titleName = true`), `getDiscordPresence()` sets `activity.statusDisplayType = DiscordApiActivityStatusDisplayType.DETAILS` (`2`) and `activity.details = game.name` (added in commit `be21d69a`, `2025-08-05`). This causes Discord to display `"Playing <game.name>"` next to the user's name in Discord using a single generic platform client (`platform_clients[NX] = '950883021165330493'`, `platform_clients[OUNCE] = '1358060657957928970'`), rather than `"Playing Nintendo Switch"`. Per-title Discord application IDs in `src/discord/titles/*.ts` remain as overrides for select games.
  - Session `startTimestamp` is computed as `Math.min(presence.updatedAt * 1000, Date.now())` (in **milliseconds**, stored in `LastPresence.<nsaid>` and retained while the title ID stays the same, `src/common/presence.ts`).

---

## 4. Licensing & Distribution Constraints

### 4.1 `nxapi` License (`LICENSE`, `package.json`, `src/common/constants.ts`) vs. `nxrpc` (`package.json`)
- `nxapi` is licensed under **`AGPL-3.0-or-later`** (`GNU AFFERO GENERAL PUBLIC LICENSE Version 3, 19 November 2007`; `package.json`: `"license": "AGPL-3.0-or-later"`; `LICENCE_NOTICE`: `"version 3 of the License, or (at your option) any later version"`).
- `nxrpc` is currently licensed under **`MIT`** (`package.json`: `"license": "MIT"`).
- Note: `nxapi-znca-api` (`main` branch) has no `LICENSE` file or `"license"` field in `package.json` (`license: null` on GitHub).

| Integration Approach | License Compatibility & Distribution Impact on `nxrpc` (`MIT`) |
|---|---|
| **1. Import `nxapi` as an npm library** (`import ... from 'nxapi'`) | **Incompatible with keeping `nxrpc` MIT.** Under AGPL-3.0 Section 5c & Section 1 ("Corresponding Source"), bundling/linking `nxapi` into the `nxrpc` Electron app creates a single covered work that **must be licensed as a whole under `AGPL-3.0-or-later`**, with full Corresponding Source provided for `nxrpc` + `nxapi` (Section 6) and network source-offer obligations if ever exposed remotely (Section 13). (MIT is inbound-compatible into AGPL-3.0, so you *can* combine them only if `nxrpc` relicenses its distribution to AGPL-3.0-or-later.) |
| **2. Bundle & spawn `nxapi` CLI / `nxapi nso http-server` locally** | **High risk / still triggers AGPL conveyance & coupling.** First, distributing `nxapi` inside `nxrpc`'s `.dmg`/`.app` is conveying `nxapi` (AGPL-3.0 Sections 4 & 6 require Corresponding Source + copyright/license notices). Second, under AGPL-3.0 Section 1, Corresponding Source includes *"dynamically linked subprograms that the work is specifically designed to require, such as by intimate data communication or control flow between those subprograms and other parts of the work."* Tightly spawning and driving an embedded `nxapi nso http-server` via custom protocol calls risks making the combined product a single AGPL-3.0 work (the Section 5 "aggregate" exception only covers separate, independent works not combined into a larger program). |
| **3. User-installed external `nxapi` HTTP/presence proxy** | **Preserves `MIT` for `nxrpc`,** because `nxrpc` does not convey `nxapi` and simply acts as an HTTP client to a user-configured URL. However, this pushes installation, dual-process lifecycle, credential management, and `nxapi-auth` setup onto the end user. |
| **4. Clean-room re-implementation inside `nxrpc`** | **Preserves `MIT` cleanly.** Implementing Nintendo OAuth PKCE, Coral `/v4/*`, and the public HTTP/OAuth2 protocol documented in `nxapi-znca-api`'s `docs/api.md` + `docs/api-auth.md` without copying `nxapi` AGPL-3.0 code avoids AGPL-3.0 obligations completely (while still requiring compliance with `nxapi-znca-api`'s `public-api-terms.md`). |

### 4.2 `nxapi-znca-api` Public API Terms (`docs/public-api-terms.md` & `docs/api-auth.md`)

Any client (including a clean-room `nxrpc` client or self-built `nxapi`) calling `https://nxapi-znca-api.fancy.org.uk/api/znca` must satisfy the public API terms:

1. **Headers & Payload Rules:**
   - Send `X-znca-Platform` and `X-znca-Version` (may query `/api/znca/config` or `nxapi` config).
   - Send `X-znca-Client-Version` **statically** (never dynamically; per `/api/status`, `nxapi-auth` issues per-client values from 3.1.0, or `3.0.1-3.0.3` / registered values).
   - Do **not** send `timestamp` or `request_id` to `/f` (disallowed since 2.12.0).
   - Send `User-Agent` containing project name, version, and contact URL (`nxrpc/<ver> (+https://...)`).
2. **OAuth 2 Authentication (`nxapi-auth.fancy.org.uk`):**
   - Register an OAuth client at `https://nxapi-auth.fancy.org.uk/oauth/clients` (separate client ID for development; complete description & contact info).
   - Public desktop clients may use `client_id` alone or a client assertion; confidential servers must use `client_secret` or `RS256` JWT `client_assertion`.
   - Do **not** persistently store `nxapi-auth` tokens/refresh tokens; use one token per Coral user; refresh with `refresh_token` when expired (re-requesting with `client_credentials` only if `refresh_token` returns `invalid_grant`).
3. **Mandatory Informed User Consent BEFORE Sign-In:**
   - Because Coral 3.0.1+ sends **all** Coral requests/responses for encryption/decryption, the client **must** inform the user *before* Nintendo Account sign-in (and require explicit acknowledgment before contacting `nxapi-znca-api`) that:
     - Their Nintendo Account `id_token`, Coral token, and **all data sent to and received from the Coral API** will be sent to a third-party API.
     - Must include a link to `https://github.com/samuelthomas2774/nxapi-znca-api`.
4. **Free Access, Caching, & Retry Discipline:**
   - Features using `nxapi-auth`, `nxapi-znca-api`, or Nintendo APIs **must be free of charge** (no paid subscriptions or ads; optional donations allowed).
   - Cache Nintendo/Coral tokens for their full validity period and only renew when expired/required.
   - Avoid unnecessary user NA auth when a dedicated account suffices (`Watcher Account` already aligns well, though users run it locally with their own Watcher Account).
   - Handle `invalid_grant` without retrying; do not auto-retry `nxapi-znca-api` except closed connections before HTTP response or honoring `Retry-After`.

---

## 5. Practical Trade-Offs for `nxrpc`

### 5.1 Current Gaps Observed in `nxrpc` Today

Inspecting `/Users/djmat/Dev/nxrpc/src/main/nintendoAuth.ts`, `/Users/djmat/Dev/nxrpc/src/main/nintendoFriends.ts`, and `/Users/djmat/Dev/nxrpc/src/main/tokenVault.ts` shows why `nxrpc`'s current Coral v3 client cannot work against current Nintendo servers:

1. **Coral v3 & NSO `2.10.1` are obsolete:** `nintendoAuth.ts` hardcodes `DEFAULT_NSO_VERSION = '2.10.1'`, calls unencrypted `/v3/Account/Login` (with `naBirthday` and `naCountry`), and `nintendoFriends.ts` calls unencrypted `/v3/Friend/List` — whereas Nintendo moved to Coral v4 (`/v4/Account/Login`, `/v4/Account/GetToken`, `/v4/Friend/List`, currently `znca_version = "3.6.0"`) with mandatory binary request/response encryption in June 2025 (NSO 3.0.1+).
2. **`imink` is non-functional for Coral v4 & `nxapi-znca-api` requires `nxapi-auth`:** `nintendoAuth.ts` queries `api.imink.app/config` and `api.imink.app/f` first (imink does not support Coral encryption, and `nxapi` itself disables `imink` in remote config), then falls back to `nxapi-znca-api.fancy.org.uk/api/znca/f` **without** `nxapi-auth` Bearer authentication, `X-znca-*` headers, `encrypt_token_request`, `/encrypt-request`, or `/decrypt-response`.
3. **Numeric `PresencePlatform` mismatch in `nintendoFriends.ts`:** `parseConsolePlatform()` checks `'Switch 2'`, `'Switch'`, `'NX'`, whereas Coral `/v4/Friend/List` (`PresenceOnline_4`) returns **`platform: 1` (`NX`) or `2` (`OUNCE`)** as numbers (`src/api/coral-types.ts`), so `nxrpc` would map platform to `null` on v4 responses.
4. **OAuth scope & `User-Agent` differences:** `nintendoAuth.ts` still requests `user.mii` (dropped by `nxapi` in 3.0.1+) and sends `User-Agent: nxrpc/0.1.0` without the contact URL required by `public-api-terms.md`.
5. **What `nxrpc` already gets right (and `nxapi` lacks):**
   - `TokenVault` (`src/main/tokenVault.ts`) enforces Electron `safeStorage` macOS Keychain encryption with **zero plaintext fallback**, whereas `nxapi` stores tokens in plaintext `node-persist` JSON files and warns that debug logs may contain access tokens (`README.md`).
   - `nintendoFriends.ts` strips `totalPlayTime` and `firstPlayedAt` immediately on ingestion (ADR-0001), whereas `nxapi` retains and displays/logs them unless scoped down in `presence-server`.
   - `discordTransport.ts` already sets `statusDisplayType: StatusDisplayType.Details` (`2`) via `@xhayper/discord-rpc` + `discord-api-types/v10`, giving `nxrpc` the same `"Playing <game.name>"` Discord display without needing `nxapi`'s `discord-rpc` v4 monkey-patches.
   - `playSession.ts` + `pollingController.ts` implement adaptive 30s/60s polling, `Retry-After`/jittered backoff, local Play Session tracking, and persisted Grace Periods — functionality `nxapi` does not have (`nxapi` relies on Coral's `updatedAt` timestamp and clears Discord on disconnect/drop).

### 5.2 Comparison Matrix

| Dimension | A. Import `nxapi` Library (`nxapi@next`) | B. Local `nxapi nso http-server` (`ZncProxyApi` / HTTP) | C. Update `nxrpc`'s Own Coral v4 + `nxapi-auth` Client (Recommended) |
|---|---|---|---|
| **License Impact** | **Breaks MIT:** forces `nxrpc` distribution to `AGPL-3.0-or-later`. | **High risk if bundled** (AGPL conveyance + tight coupling); MIT-safe only if user-installed externally. | **Clean MIT:** zero AGPL code; only standard HTTP/OAuth2 against public API specs. |
| **`nxapi-auth` Requirement** | Still requires `nxrpc` to register its own client at `nxapi-auth.fancy.org.uk` (npm build does not grant free rider access for third-party apps). | If user runs official CI `nxapi`, uses `nxapi`'s CLI client; if self-built/bundled, still needs registered `nxapi-auth` client. | `nxrpc` registers one public OAuth client ID at `nxapi-auth.fancy.org.uk` (plus optional custom URL). |
| **macOS App Bundle & Deps** | Pulls 20+ dependencies into `nxrpc` (`sharp` native binaries, `express`, `node-persist`, `discord-rpc`, `splatnet3-types`, `@samuelthomas2774/saltpack`). | Requires shipping/spawning a second Node/Express server or external user install; ~2x process management. | **Zero new heavy deps** (uses built-in Node/Electron `fetch` + `node:crypto`). |
| **Security & Privacy Invariants** | `nxapi` `CoralApi` itself is stateless, **but** `CoralApi.getFriendList()` returns raw `totalPlayTime`/`firstPlayedAt`; `nxapi` remote-config gate (`fancy.org.uk/api/nxapi/config`) can hard-fail startup. | **Regresses security/privacy:** `nxapi` persists tokens in plaintext `node-persist` + debug logs, and exposes `/friends` with playtime unless policy-restricted. | **Preserves all `nxrpc` invariants:** Keychain-only `TokenVault`, immediate stripping of `totalPlayTime`/`firstPlayedAt`, controlled consent gate. |
| **Self-Hosted `ZNCA_API_URL` Compatibility** | Uses `ZncaApiNxapi.create()`, which **requires** `/.well-known/oauth-protected-resource` + `/encrypt-request` + `/decrypt-response` (fails against Dec 2023 `nxapi-znca-api` `main`). | Same (`http-server` uses `ZncaApiNxapi.create()`). | Full control: `nxrpc` can cleanly adapt `customFProviderUrl` to support self-hosted Coral v4 encryption servers with optional auth. |
| **Protocol Maintenance Burden** | Low for Coral endpoint bumps (`nxapi@next` tracks them), **but** tied to `nxapi`'s ESM/remote-config coupling. | Low for Coral endpoint bumps, high operational/UX fragility. | Moderate (must track Coral v4 / `nxapi-znca-api` changes, mitigated by fetching `nso_version` from `/api/znca/config` + `User-Agent` & `X-znca-*` headers). |

### 5.3 Concrete Implementation Takeaways If Updating `nxrpc` Directly (Option C)

1. **Register a dedicated `nxrpc` OAuth client** at `https://nxapi-auth.fancy.org.uk/oauth/clients` (scopes `ca:gf ca:er ca:dr`, plus a separate dev client ID per `public-api-terms.md`) and set a compliant `User-Agent` (`nxrpc/<version> (+<repo-url>)`) and static `X-znca-Client-Version`.
2. **Update pre-sign-in disclosure & `TokenVault`:** Update onboarding consent (before sign-in!) to disclose that `id_token`, Coral token, **and all Coral API request/response payloads** are sent to `nxapi-znca-api.fancy.org.uk` for `f`-generation and encryption/decryption, with a link to `https://github.com/samuelthomas2774/nxapi-znca-api`. (Also remove `imink` as the default primary provider in `nintendoAuth.ts` / `ADR-0002`.)
3. **Implement `nxapi-auth` token lifecycle (in-memory only):** Discover `token_endpoint` via `/.well-known/oauth-protected-resource` -> `/.well-known/oauth-authorization-server` (or cache metadata transiently), fetch `client_credentials` (`scope=ca:gf ca:er ca:dr`), refresh via `refresh_token`, and **never** persist `nxapi-auth` tokens to `TokenVault` (one token per Coral session).
4. **Upgrade Coral auth & friend polling to v4 + binary encryption:**
   - Remove `user.mii` from `createPkceFlow()` scope (`openid user user.birthday user.screenName`).
   - Query `https://nxapi-znca-api.fancy.org.uk/api/znca/config` (with `X-znca-Platform` / `X-znca-Version` / `User-Agent`) for `nso_version` (currently `3.6.0`).
   - Initial login -> `/v4/Account/Login` (`{ parameter: { naIdToken, language, timestamp: 0, requestId: '', f: '' } }`) using `encrypt_token_request` in `/api/znca/f` (do **not** send `timestamp` or `request_id` directly), sending `Content-Type: application/octet-stream`, `Accept: application/octet-stream,application/json`, `X-Platform: Android`, `X-ProductVersion: <nso_version>`, `User-Agent: com.nintendo.znca/<nso_version>(Android/12)`, and decrypting the binary response via `/api/znca/decrypt-response`.
   - Token renewal -> `/v4/Account/GetToken` (instead of re-calling `Login`).
   - Friend list polling -> `/v4/Friend/List` encrypted via `/api/znca/encrypt-request` (passing `url`, `token: coralAccessToken`, `data: '{"parameter":{}}'`) and decrypted via `/api/znca/decrypt-response` (reading `arrayBuffer()` regardless of `Content-Type: application/json`), plus updating `parseConsolePlatform()` in `nintendoFriends.ts` to accept numeric `1` (`Switch`) and `2` (`Switch 2`)!

---

## 6. Primary Source Citations Index

- **Canonical `nxapi` repository (`47c9d35d9d51d33e62dd6d3733b616e0ad31b02b`, `2026-09-09`):**
  - [`README.md`](https://gitlab.fancy.org.uk/samuel/nxapi/-/blob/47c9d35d9d51d33e62dd6d3733b616e0ad31b02b/README.md) · [`LICENSE`](https://gitlab.fancy.org.uk/samuel/nxapi/-/blob/47c9d35d9d51d33e62dd6d3733b616e0ad31b02b/LICENSE) · [`package.json`](https://gitlab.fancy.org.uk/samuel/nxapi/-/blob/47c9d35d9d51d33e62dd6d3733b616e0ad31b02b/package.json) · [`Dockerfile`](https://gitlab.fancy.org.uk/samuel/nxapi/-/blob/47c9d35d9d51d33e62dd6d3733b616e0ad31b02b/Dockerfile)
  - [`docs/cli.md`](https://gitlab.fancy.org.uk/samuel/nxapi/-/blob/47c9d35d9d51d33e62dd6d3733b616e0ad31b02b/docs/cli.md) · [`docs/lib/index.md`](https://gitlab.fancy.org.uk/samuel/nxapi/-/blob/47c9d35d9d51d33e62dd6d3733b616e0ad31b02b/docs/lib/index.md) · [`docs/lib/coral.md`](https://gitlab.fancy.org.uk/samuel/nxapi/-/blob/47c9d35d9d51d33e62dd6d3733b616e0ad31b02b/docs/lib/coral.md)
  - [`src/api/na.ts`](https://gitlab.fancy.org.uk/samuel/nxapi/-/blob/47c9d35d9d51d33e62dd6d3733b616e0ad31b02b/src/api/na.ts) · [`src/api/coral.ts`](https://gitlab.fancy.org.uk/samuel/nxapi/-/blob/47c9d35d9d51d33e62dd6d3733b616e0ad31b02b/src/api/coral.ts) · [`src/api/coral-types.ts`](https://gitlab.fancy.org.uk/samuel/nxapi/-/blob/47c9d35d9d51d33e62dd6d3733b616e0ad31b02b/src/api/coral-types.ts) · [`src/api/f.ts`](https://gitlab.fancy.org.uk/samuel/nxapi/-/blob/47c9d35d9d51d33e62dd6d3733b616e0ad31b02b/src/api/f.ts) · [`src/api/znc-proxy.ts`](https://gitlab.fancy.org.uk/samuel/nxapi/-/blob/47c9d35d9d51d33e62dd6d3733b616e0ad31b02b/src/api/znc-proxy.ts)
  - [`src/common/auth/na.ts`](https://gitlab.fancy.org.uk/samuel/nxapi/-/blob/47c9d35d9d51d33e62dd6d3733b616e0ad31b02b/src/common/auth/na.ts) · [`src/common/auth/coral.ts`](https://gitlab.fancy.org.uk/samuel/nxapi/-/blob/47c9d35d9d51d33e62dd6d3733b616e0ad31b02b/src/common/auth/coral.ts) · [`src/common/auth/util.ts`](https://gitlab.fancy.org.uk/samuel/nxapi/-/blob/47c9d35d9d51d33e62dd6d3733b616e0ad31b02b/src/common/auth/util.ts)
  - [`src/common/constants.ts`](https://gitlab.fancy.org.uk/samuel/nxapi/-/blob/47c9d35d9d51d33e62dd6d3733b616e0ad31b02b/src/common/constants.ts) · [`src/common/remote-config.ts`](https://gitlab.fancy.org.uk/samuel/nxapi/-/blob/47c9d35d9d51d33e62dd6d3733b616e0ad31b02b/src/common/remote-config.ts) · [`src/common/globals.ts`](https://gitlab.fancy.org.uk/samuel/nxapi/-/blob/47c9d35d9d51d33e62dd6d3733b616e0ad31b02b/src/common/globals.ts) · [`src/common/presence.ts`](https://gitlab.fancy.org.uk/samuel/nxapi/-/blob/47c9d35d9d51d33e62dd6d3733b616e0ad31b02b/src/common/presence.ts) · [`src/common/users.ts`](https://gitlab.fancy.org.uk/samuel/nxapi/-/blob/47c9d35d9d51d33e62dd6d3733b616e0ad31b02b/src/common/users.ts) · [`src/common/notify.ts`](https://gitlab.fancy.org.uk/samuel/nxapi/-/blob/47c9d35d9d51d33e62dd6d3733b616e0ad31b02b/src/common/notify.ts)
  - [`src/discord/rpc.ts`](https://gitlab.fancy.org.uk/samuel/nxapi/-/blob/47c9d35d9d51d33e62dd6d3733b616e0ad31b02b/src/discord/rpc.ts) · [`src/discord/types.ts`](https://gitlab.fancy.org.uk/samuel/nxapi/-/blob/47c9d35d9d51d33e62dd6d3733b616e0ad31b02b/src/discord/types.ts) · [`src/discord/util.ts`](https://gitlab.fancy.org.uk/samuel/nxapi/-/blob/47c9d35d9d51d33e62dd6d3733b616e0ad31b02b/src/discord/util.ts) · [`src/discord/titles.ts`](https://gitlab.fancy.org.uk/samuel/nxapi/-/blob/47c9d35d9d51d33e62dd6d3733b616e0ad31b02b/src/discord/titles.ts) · [`src/discord/titles/nintendo.ts`](https://gitlab.fancy.org.uk/samuel/nxapi/-/blob/47c9d35d9d51d33e62dd6d3733b616e0ad31b02b/src/discord/titles/nintendo.ts) · [`src/discord/monitor/splatoon3.ts`](https://gitlab.fancy.org.uk/samuel/nxapi/-/blob/47c9d35d9d51d33e62dd6d3733b616e0ad31b02b/src/discord/monitor/splatoon3.ts)
  - [`src/util/nxapi-auth.ts`](https://gitlab.fancy.org.uk/samuel/nxapi/-/blob/47c9d35d9d51d33e62dd6d3733b616e0ad31b02b/src/util/nxapi-auth.ts) · [`src/exports/index.ts`](https://gitlab.fancy.org.uk/samuel/nxapi/-/blob/47c9d35d9d51d33e62dd6d3733b616e0ad31b02b/src/exports/index.ts) · [`src/exports/coral.ts`](https://gitlab.fancy.org.uk/samuel/nxapi/-/blob/47c9d35d9d51d33e62dd6d3733b616e0ad31b02b/src/exports/coral.ts) · [`src/exports/nintendo-account.ts`](https://gitlab.fancy.org.uk/samuel/nxapi/-/blob/47c9d35d9d51d33e62dd6d3733b616e0ad31b02b/src/exports/nintendo-account.ts) · [`src/client/coral.ts`](https://gitlab.fancy.org.uk/samuel/nxapi/-/blob/47c9d35d9d51d33e62dd6d3733b616e0ad31b02b/src/client/coral.ts)
  - [`src/cli.ts`](https://gitlab.fancy.org.uk/samuel/nxapi/-/blob/47c9d35d9d51d33e62dd6d3733b616e0ad31b02b/src/cli.ts) · [`src/cli/nso/auth.ts`](https://gitlab.fancy.org.uk/samuel/nxapi/-/blob/47c9d35d9d51d33e62dd6d3733b616e0ad31b02b/src/cli/nso/auth.ts) · [`src/cli/nso/token.ts`](https://gitlab.fancy.org.uk/samuel/nxapi/-/blob/47c9d35d9d51d33e62dd6d3733b616e0ad31b02b/src/cli/nso/token.ts) · [`src/cli/nso/friends.ts`](https://gitlab.fancy.org.uk/samuel/nxapi/-/blob/47c9d35d9d51d33e62dd6d3733b616e0ad31b02b/src/cli/nso/friends.ts) · [`src/cli/nso/presence.ts`](https://gitlab.fancy.org.uk/samuel/nxapi/-/blob/47c9d35d9d51d33e62dd6d3733b616e0ad31b02b/src/cli/nso/presence.ts) · [`src/cli/nso/http-server.ts`](https://gitlab.fancy.org.uk/samuel/nxapi/-/blob/47c9d35d9d51d33e62dd6d3733b616e0ad31b02b/src/cli/nso/http-server.ts) · [`src/cli/nso/znc-proxy-tokens.ts`](https://gitlab.fancy.org.uk/samuel/nxapi/-/blob/47c9d35d9d51d33e62dd6d3733b616e0ad31b02b/src/cli/nso/znc-proxy-tokens.ts) · [`src/cli/presence-server.ts`](https://gitlab.fancy.org.uk/samuel/nxapi/-/blob/47c9d35d9d51d33e62dd6d3733b616e0ad31b02b/src/cli/presence-server.ts)
  - [`src/app/main/index.ts`](https://gitlab.fancy.org.uk/samuel/nxapi/-/blob/47c9d35d9d51d33e62dd6d3733b616e0ad31b02b/src/app/main/index.ts) · [`src/app/main/na-auth.ts`](https://gitlab.fancy.org.uk/samuel/nxapi/-/blob/47c9d35d9d51d33e62dd6d3733b616e0ad31b02b/src/app/main/na-auth.ts) · [`src/app/main/monitor.ts`](https://gitlab.fancy.org.uk/samuel/nxapi/-/blob/47c9d35d9d51d33e62dd6d3733b616e0ad31b02b/src/app/main/monitor.ts) · [`src/app/main/ipc.ts`](https://gitlab.fancy.org.uk/samuel/nxapi/-/blob/47c9d35d9d51d33e62dd6d3733b616e0ad31b02b/src/app/main/ipc.ts) · [`src/app/browser/add-account-manual/index.tsx`](https://gitlab.fancy.org.uk/samuel/nxapi/-/blob/47c9d35d9d51d33e62dd6d3733b616e0ad31b02b/src/app/browser/add-account-manual/index.tsx) · [`src/app/browser/main/discord-setup.tsx`](https://gitlab.fancy.org.uk/samuel/nxapi/-/blob/47c9d35d9d51d33e62dd6d3733b616e0ad31b02b/src/app/browser/main/discord-setup.tsx) · [`src/app/browser/discord/index.tsx`](https://gitlab.fancy.org.uk/samuel/nxapi/-/blob/47c9d35d9d51d33e62dd6d3733b616e0ad31b02b/src/app/browser/discord/index.tsx)
- **GitHub Mirror (`47c9d35d9d51d33e62dd6d3733b616e0ad31b02b`):** [`https://github.com/samuelthomas2774/nxapi`](https://github.com/samuelthomas2774/nxapi)
- **`nxapi-znca-api` (`docs` `21c17726` & `main` `7d6cf01a`):**
  - [`docs/api.md`](https://github.com/samuelthomas2774/nxapi-znca-api/blob/docs/docs/api.md) · [`docs/api-auth.md`](https://github.com/samuelthomas2774/nxapi-znca-api/blob/docs/docs/api-auth.md) · [`docs/public-api-terms.md`](https://github.com/samuelthomas2774/nxapi-znca-api/blob/docs/docs/public-api-terms.md) · [`docs/end-user-help.md`](https://github.com/samuelthomas2774/nxapi-znca-api/blob/docs/docs/end-user-help.md)
  - [`main/package.json`](https://github.com/samuelthomas2774/nxapi-znca-api/blob/main/package.json) · [`main/src/server/server.ts`](https://github.com/samuelthomas2774/nxapi-znca-api/blob/main/src/server/server.ts)
- **Local `nxrpc` workspace:**
  - [package.json](file:///Users/djmat/Dev/nxrpc/package.json) · [0001-watcher-account-observation.md](file:///Users/djmat/Dev/nxrpc/docs/adr/0001-watcher-account-observation.md) · [0002-pluggable-f-token-provider.md](file:///Users/djmat/Dev/nxrpc/docs/adr/0002-pluggable-f-token-provider.md) · [nintendoAuth.ts](file:///Users/djmat/Dev/nxrpc/src/main/nintendoAuth.ts) · [nintendoFriends.ts](file:///Users/djmat/Dev/nxrpc/src/main/nintendoFriends.ts) · [tokenVault.ts](file:///Users/djmat/Dev/nxrpc/src/main/tokenVault.ts) · [discordTransport.ts](file:///Users/djmat/Dev/nxrpc/src/main/discordTransport.ts) · [pollingController.ts](file:///Users/djmat/Dev/nxrpc/src/main/pollingController.ts) · [previewState.ts](file:///Users/djmat/Dev/nxrpc/src/main/previewState.ts)

