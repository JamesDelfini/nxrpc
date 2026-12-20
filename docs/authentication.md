# Authentication & Attestation Architecture

`nxrpc` observes your Nintendo Switch / Switch 2 gameplay presence without ever asking you to sign in with your main Nintendo Account and without bundling an Android emulator or native Frida instrumentation.

This document explains **how authentication works**, **why third-party providers like `nxapi-znca-api` and `nxapi-auth` exist**, **what data is sent where**, and **how to self-host or override providers**.

---

## 1. Why a Free Secondary `Watcher Account`?

Nintendo's Switch Online API (codename **Coral**) does not expose your own active game presence directly to your own authenticated session. Instead, Coral exposes **your friends' live presence** via `/v4/Friend/List`.

To work safely and cleanly:
1. You create a **free secondary Nintendo Account** (called the **`Watcher Account`** — no paid Nintendo Switch Online subscription is required).
2. You add a secondary local user profile on your Switch or Switch 2 and link the `Watcher Account` to it once (System Settings → Users → Add User → Link Nintendo Account). This one-time console link activates Nintendo's Network Service Account (avoiding Coral `9407 / NSA_NOT_LINKED`).
3. You friend your main Switch profile (the **`Target Profile`**) from the `Watcher Account`.
4. `nxrpc` signs in **only** as the `Watcher Account`, polls `/v4/Friend/List`, finds your `Target Profile`, and mirrors the active game title to Discord Rich Presence.

Your main Nintendo Account credentials never touch `nxrpc`.

---

## 2. Why `nxapi-znca-api` and `nxapi-auth` Exist

Sign-in happens in two distinct stages:

### Stage A — Official Nintendo OAuth 2.0 PKCE via System Browser (`accounts.nintendo.com`)
- `nxrpc` opens Nintendo's official OAuth 2.0 PKCE authorization page (`accounts.nintendo.com`, `response_type=session_token_code`, `npf71b963c1b7b6d119://auth`, scope `openid user user.birthday user.screenName`) in your **native system browser** rather than an embedded sign-in window, so macOS and Windows passkeys, Touch ID, password managers, and 2FA work natively.
- After signing in with your **`Watcher Account`** and clicking **Select this account**, your browser returns automatically to `nxrpc` via the registered `npf71b963c1b7b6d119://` custom URL protocol (macOS `open-url` / Windows single-instance protocol handoff). If your browser or portable Windows setup does not auto-redirect custom protocol URLs, you can right-click **Select this account**, copy the link, and paste it into the always-visible manual Redirect URL fallback field in the app.
- No third-party service is involved here.
- `nxrpc` exchanges the authorization code and PKCE verifier directly with `accounts.nintendo.com` for a long-lived `session_token`, which is encrypted immediately using OS credential encryption (macOS Keychain on macOS, Windows DPAPI on Windows via Electron's async `safeStorage` API — zero plaintext fallback).

### Stage B — Nintendo Coral v4 Login & Friend Polling (`api-lp1.znc.srv.nintendo.net`)
Nintendo's Coral v4 API (`/v4/Account/Login`, `/v4/Account/GetToken`, `/v4/Friend/List`) enforces two client-side anti-tampering checks derived from Nintendo's official Switch Online Android app:
1. **`f`-token attestation:** Login and token renewal require a signed `f` hash computed by native code inside the Nintendo Switch Online Android app for a specific NSO app version (e.g., `3.6.0`).
2. **Binary request/response encryption:** Since June 2025 (NSO `3.0.1+`), all Coral v4 requests and responses use a non-standard binary `application/octet-stream` envelope tied to the active NSO app version. Plaintext JSON requests are rejected by Nintendo (`status 9427: Upgrade required`).

Because embedding an Android runtime/emulator inside a lightweight desktop companion app is impractical, `nxrpc` delegates `f`-generation and Coral v4 binary encryption/decryption to an **`Attestation Provider`**:
- **Default hosted provider:** [`nxapi-znca-api`](https://github.com/samuelthomas2774/nxapi-znca-api) (`https://nxapi-znca-api.fancy.org.uk/api/znca`), maintained by the `nxapi` project.
- **Why `nxapi-auth` is required:** To prevent abuse and keep the hosted service free, `nxapi-znca-api.fancy.org.uk` requires free OAuth 2.0 `client_credentials` Bearer tokens issued by [`nxapi-auth`](https://nxapi-auth.fancy.org.uk/) (discovered automatically via RFC 9728 `/.well-known/oauth-protected-resource` and RFC 8414 `/.well-known/oauth-authorization-server`, scopes `ca:gf ca:er ca:dr`).
- **Clean-room MIT implementation:** `nxrpc` implements the documented HTTP and OAuth 2.0 protocol cleanly from scratch without bundling or linking `AGPL-3.0-or-later` `nxapi` packages.

---

## 3. Data Flow & Privacy Guarantees

| Data Item | Where It Goes | Stored on Disk? |
|---|---|---|
| Nintendo `session_token` | **Only** `accounts.nintendo.com` | Encrypted with macOS Keychain / Windows DPAPI (`auth-session.vault`, zero plaintext fallback). **Never** sent to any `Attestation Provider`. |
| Short-lived `id_token` & Coral access token | `accounts.nintendo.com`, Nintendo Coral v4, and your configured `Attestation Provider` (for `f` signing & binary encryption) | Coral access token stored encrypted in `auth-session.vault` only. |
| Coral v4 `/v4/Friend/List` payloads | Nintendo Coral v4 ↔ your configured `Attestation Provider` (for binary encryption/decryption) | **Never** persisted to disk. |
| `totalPlayTime` & `firstPlayedAt` | Stripped immediately during `/v4/Friend/List` parsing in Main | **Never** stored, logged, sent over IPC, or published to Discord. |
| `nxapi-auth` Bearer & refresh tokens | `nxapi-auth.fancy.org.uk` → `nxapi-znca-api.fancy.org.uk` | **Memory-only** — never written to `settings.json` or `auth-session.vault`. |
| `nxapi-auth` Client ID & optional Custom Discord Client ID | User-entered settings (`discordClientId` overrides the built-in public `nxrpc` Discord app) | Non-secret IDs saved locally in `settings.json`. |

Before `nxrpc` ever contacts hosted `nxapi-znca-api`, the onboarding screen presents the [`nxapi-znca-api` Public API Terms](https://github.com/samuelthomas2774/nxapi-znca-api/blob/docs/docs/public-api-terms.md) and requires explicit consent.

---

## 4. Setting Up Client IDs

Configure these once in the in-app Guided Setup wizard or **Activity & System Settings** (non-secret IDs are persisted locally in `settings.json`):

### A. `nxapi-auth` Public Client ID (for hosted `nxapi-znca-api`)
1. Open [`https://nxapi-auth.fancy.org.uk/oauth/clients`](https://nxapi-auth.fancy.org.uk/oauth/clients) and choose **Sign in or register with Discord** if prompted.
2. Review the Discord permissions and click **Authorize** to return to the OAuth clients page.
3. Create a new OAuth client (**Settings → API Access** stays hidden on the main page until you create your first client).
4. Select **`Public`** as the client type — no client secret needed.
5. Under **Scope → `nxapi-znca-api`**, check **`f-generation`** (`ca:gf`), **`Request encryption`** (`ca:er`), and **`Response decryption`** (`ca:dr`), then click **Save**.
6. Copy the generated **Client ID** from the top of the page and paste it into **Guided Setup Step 1** or **Activity & System Settings → nxapi-auth Public Client ID**.

> *Advanced / developer note: You can also supply the Public Client ID via the `NXAPI_AUTH_CLIENT_ID` environment variable.*

### B. Custom Discord Client ID (Optional)
Discord locks the bold top title of every Rich Presence card to the **Application Name** registered in the Discord Developer Portal (local RPC IPC cannot override it dynamically).

- By default, `nxrpc` connects using the built-in public **`nxrpc`** **Discord Application** ID so Rich Presence works immediately out of the box.
- To display a custom name such as **`Nintendo Switch`** or **`Nintendo Switch 2`** instead of `nxrpc`:
  1. Open the [Discord Developer Portal](https://discord.com/developers/applications) and click **New Application**.
  2. Create a **Discord Application** named what you want shown on Discord (for example **`Nintendo Switch`** or **`Nintendo Switch 2`**). *No Bot user or bot token is needed — Rich Presence only uses the Application Name and Application ID.*
  3. In **General Information**, copy the **Application ID**.
  4. Paste the **Application ID** into **Guided Setup Step 3** or **Activity & System Settings → Custom Discord Client ID (optional)** (click **Use Default (nxrpc)** anytime to revert).

---

## 5. Using a Self-Hosted `Attestation Provider`

If you run your own Coral v4-compatible `nxapi-znca-api` server:
1. During **Guided Setup Step 1**, click **Using a self-hosted Attestation Provider?** (or later open **Activity & System Settings → Custom f-Provider URL**) and enter your server base URL (e.g. `https://your-znca-server.example/api/znca`).
2. Hosted `nxapi-znca-api` consent is automatically waived.
3. If your server returns HTTP `404` on `/.well-known/oauth-protected-resource`, `nxrpc` automatically skips `nxapi-auth` Bearer authorization.
