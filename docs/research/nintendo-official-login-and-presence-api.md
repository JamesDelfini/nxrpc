# Primary-Source Research: Official Nintendo Account Login, Switch Online Presence APIs, and First-Party Alternatives

**Investigation Date:** 2026-11-29  
**Research Method:** Primary-source web verification across official Nintendo (`developer.nintendo.com`, `accounts.nintendo.com`, `nintendo.com`, `support.nintendo.com`, `nintendo.co.jp`, `nintendo.today`) and Discord (`discord.com`, `support.discord.com`) documentation, cross-referenced against local `nxrpc` architecture docs ([nxapi-gitlab-architecture-and-integration.md](file:///Users/djmat/Dev/nxrpc/docs/research/nxapi-gitlab-architecture-and-integration.md), [nintendoAuth.ts](file:///Users/djmat/Dev/nxrpc/src/main/nintendoAuth.ts)).

---

## Executive Summary

**Direct Answer:**
1. **No official developer or public API exists** for third-party desktop or web applications to register Nintendo Account OAuth clients or read Nintendo Switch / Nintendo Switch 2 friend lists and live gameplay presence.
2. **No first-party alternative exists** to the unofficial Nintendo Switch App mobile backend ("Coral", `api-lp1.znc.srv.nintendo.net`) with native Android/Frida `f`-token attestation (and mandatory binary request/response encryption introduced in v3.0.1 on May 29, 2025).
3. **No official Nintendo Switch or Switch 2 Discord Connection / Rich Presence integration exists** on Discord as of late 2026 (unlike PlayStation Network and Xbox, which have official Discord Account Connections).
4. **Crucial technical separation:** Nintendo Account login itself (`https://accounts.nintendo.com`) **does** work over standard HTTPS OAuth 2.0 + PKCE (`S256`) **without Frida, `f` tokens, or Coral binary encryption**. However, `accounts.nintendo.com` has no open OAuth developer registration, only issues tokens for pre-registered first-party/contracted client IDs, and exposes only basic Nintendo Account identity fields via `https://api.accounts.nintendo.com/2.0.0/users/me`—not Switch Online friend lists or gameplay presence.

| Capability | Official Public / Third-Party API? | Requires Frida / `f`-Token? | Where It Actually Lives / Blocker |
|---|---|---|---|
| Register third-party web/desktop OAuth `client_id` | **No** | N/A | No self-service developer OAuth console; [developer.nintendo.com](https://developer.nintendo.com/) is gated to NDA game developers/publishers |
| Nintendo Account login (`authorize` -> `session_token` -> `token`) | **No public registration** (uses pre-registered client IDs) | **No** (standard HTTPS OAuth 2.0 PKCE `S256`) | `https://accounts.nintendo.com/connect/1.0.0/authorize` -> `/api/session_token` -> `/api/token` |
| Read own Nintendo Account profile (`id`, `nickname`, `country`, etc.) | **No public registration** | **No** (Bearer `access_token`) | `https://api.accounts.nintendo.com/2.0.0/users/me` (profile identity only; zero Switch presence data) |
| Read Switch / Switch 2 friend list & live game presence | **No** | **Yes** (`f`-token + v3.0.1+ binary encryption) | Coral (`https://api-lp1.znc.srv.nintendo.net`), internal backend for the closed *Nintendo Switch App* |
| Official browser/web presence dashboard | **No** | N/A | Neither `accounts.nintendo.com` nor `my.nintendo.com` displays Switch friend online status |
| Official Discord Account Connection / Rich Presence | **No** | N/A | Absent from [discord.com/connections](https://discord.com/connections); only PlayStation Network & Xbox have native console links |

---

## 1. Nintendo Developer Portal, NDA Gating, and `NASDK`

### 1.1 Eligibility, Registration, and Publishing-Only Scope

The official [Nintendo Developer Portal](https://developer.nintendo.com/) (`https://developer.nintendo.com/`) is *"Nintendo's one and only developer program"* for creators building software for Nintendo hardware platforms ([https://developer.nintendo.com/faq](https://developer.nintendo.com/faq)).

- **Who can register:** Individuals of legal age and organizations/companies may register for free at [https://developer.nintendo.com/register](https://developer.nintendo.com/register) with no prior commercial development experience or corporate business address required ([https://developer.nintendo.com/faq](https://developer.nintendo.com/faq)).
- **Mandatory NDA & Terms:** Immediately after creating a developer account and signing in, developers must accept Nintendo's **Non-Disclosure Agreement (NDA)** and Terms of Service before accessing any platform SDKs, technical documentation, or developer forums ([https://developer.nintendo.com/the-process](https://developer.nintendo.com/the-process)). All documentation, libraries, headers, and developer workflows inside the portal are confidential.
- **Separate Platform Access Approval:** Baseline portal registration does **not** grant access to console SDKs. Per [https://developer.nintendo.com/the-process](https://developer.nintendo.com/the-process), *"Access to Nintendo Switch information requires a separate application after registration."* Following the Nintendo Switch 2 reveal on January 16, 2025, Nintendo added a dedicated *"Developing for Nintendo Switch 2"* notice stating that Switch 2 development environment requests were initially closed and subject to Nintendo's vetted partner/portal approval pipeline ([https://developer.nintendo.com/](https://developer.nintendo.com/)).
- **Game Publishing Workflow Only:** The portal's documented lifecycle ([https://developer.nintendo.com/the-process](https://developer.nintendo.com/the-process)) is strictly for shipping games/software onto Nintendo consoles via the Nintendo eShop or retail media—requiring a publishing agreement, age rating (e.g., IARC), and formal Nintendo product review/guideline compliance prior to release.
- **No Open Web/Desktop Companion API Program:** `developer.nintendo.com` provides **no** public OAuth client registration dashboard, **no** REST/GraphQL/WebSocket API for third-party desktop or web apps, and **no** developer API to query Nintendo Switch Online friend lists or console gameplay presence.

### 1.2 Nintendo Account SDK (`NASDK`) Availability

- **What `NASDK` is:** The **Nintendo Account SDK** (`NASDK`, appearing in Nintendo software/OSS package namespaces such as `com.nintendo.nx.nasdk` listed on Nintendo's Open Source Software distribution portal at [https://support.nintendo.com/jp/common/v3/html/oss.html](https://support.nintendo.com/jp/common/v3/html/oss.html)) is Nintendo's proprietary, NDA-restricted authentication and account-linking library used inside licensed Nintendo Switch titles and first-party/licensed smart-device apps (such as `com.nintendo.znca`).
- **Not available for public desktop/web apps:** `NASDK` is proprietary Nintendo software governed by the Nintendo Developer Portal NDA ([https://developer.nintendo.com/the-process](https://developer.nintendo.com/the-process)). It is not open source, not published for general web/desktop developers, and cannot be bundled into an unapproved third-party open-source desktop application.
- **Curated B2B account linking vs. open OAuth:** While select commercial partners link Nintendo Accounts for specific cross-platform titles or services under direct agreements with Nintendo, Nintendo does not offer self-service partner OAuth client onboarding.

---

## 2. First-Party `accounts.nintendo.com` Endpoints & Scopes vs. Coral

A frequent source of confusion is conflating **Nintendo Account authentication** (`accounts.nintendo.com` / `api.accounts.nintendo.com`) with **Nintendo Switch Online companion services** (`api-lp1.znc.srv.nintendo.net`, "Coral"). They are distinct layers with very different technical requirements and data boundaries.

### 2.1 OIDC Discovery & `accounts.nintendo.com` Endpoints

- **No public OIDC Discovery Document:** `https://accounts.nintendo.com/.well-known/openid-configuration` does **not** publish a public OpenID Connect discovery JSON document and returns **404 Not Found**. Nintendo uses a custom OAuth 2.0 / OIDC-adjacent flow with hardcoded endpoints rather than standard `.well-known` discovery.
- **Core First-Party Auth & Profile Endpoints:**
  1. **Authorization (PKCE):** `GET https://accounts.nintendo.com/connect/1.0.0/authorize`
     - Accepts standard PKCE parameters (`session_token_code_challenge`, `session_token_code_challenge_method=S256`), `response_type=session_token_code`, `client_id`, `redirect_uri` (custom app URI scheme `npf<client_id>://auth`), `scope`, and `state`.
     - **Works without Frida:** Users sign in directly on `https://accounts.nintendo.com` in a normal browser or Electron auth window (exactly as implemented in [nintendoAuth.ts](file:///Users/djmat/Dev/nxrpc/src/main/nintendoAuth.ts)).
  2. **Session Token Exchange:** `POST https://accounts.nintendo.com/connect/1.0.0/api/session_token`
     - Exchanges the single-use `session_token_code` plus the PKCE `session_token_code_verifier` for a long-lived `session_token` JWT.
     - **Works without Frida** (standard HTTPS `POST` with `User-Agent: NASDKAPI; Android`).
  3. **Access & ID Token Exchange:** `POST https://accounts.nintendo.com/connect/1.0.0/api/token`
     - Exchanges `session_token` using `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer-session-token` for a short-lived `access_token` and `id_token` (JWT).
     - **Works without Frida.**
  4. **User Profile Endpoint:** `GET https://api.accounts.nintendo.com/2.0.0/users/me`
     - Accepts `Authorization: Bearer <access_token>` and returns basic JSON attributes for the **authenticated user's own Nintendo Account only**: `id`, `nickname`, `country`, `language`, `birthday` (`YYYY-MM-DD`, with `user.birthday`), `gender`, `is_child`, `is_email_validated`, and `email` (when `user.email` is granted).

### 2.2 OAuth Scopes on `accounts.nintendo.com`

Observed Nintendo Account scopes across Nintendo's mobile and system clients include:
- **Session / OIDC / SSO scopes:** `openid`, `offline`, `napps`, `urn:oauth:init-sso`
- **Profile scopes:** `user`, `user.birthday`, `user.email`, `user.screenName`, `user.mii`, `user.links` / `user.links[].id`, `user.terms`, `user.loginId`

**What is missing:** None of these scopes grant access to a Nintendo Switch friend list, friend codes, online status, or active game presence. `api.accounts.nintendo.com/2.0.0/users/me` is strictly an account-identity endpoint.

### 2.3 Why Friend Presence Still Requires Coral (`api-lp1.znc.srv.nintendo.net`) + Attestation

- Switch / Switch 2 friend lists and live gameplay presence are served exclusively by **Coral** (`https://api-lp1.znc.srv.nintendo.net`), the internal backend for the *Nintendo Switch App* (`com.nintendo.znca`).
- To exchange a Nintendo Account `id_token` (`naIdToken`) for a Coral session via `/v4/Account/Login` (and `/v4/Account/GetToken`), Nintendo requires:
  1. An **`f` attestation token** derived inside the official Android app's native code / Google Play Integrity / SafetyNet challenge (requiring native execution or Frida instrumentation, as hosted by `nxapi-znca-api`), **and**
  2. Since *Nintendo Switch App* v3.0.1 (May 29, 2025 / June 2025), **mandatory proprietary binary request/response encryption** (`Content-Type: application/octet-stream`) on all Coral endpoints including `/v4/Friend/List`.
- Furthermore, `accounts.nintendo.com` has **no** public client registration: unofficial desktop tools must reuse an existing first-party client ID (e.g., `71b963c1b7b6d119`, the Nintendo Switch App client ID).
- For the full Coral v4 / `nxapi-auth` / `nxapi-znca-api` protocol details and `nxrpc` integration trade-offs, see [nxapi-gitlab-architecture-and-integration.md](file:///Users/djmat/Dev/nxrpc/docs/research/nxapi-gitlab-architecture-and-integration.md).

### 2.4 Nintendo Account Terms & Upcoming 2027 Sign-In Change

- **Nintendo Account User Agreement:** Hosted at [https://accounts.nintendo.com/term_chooser/eula](https://accounts.nintendo.com/term_chooser/eula) (e.g., US terms at [https://accounts.nintendo.com/term/eula/US](https://accounts.nintendo.com/term/eula/US); privacy policy at [https://accounts.nintendo.com/term_chooser/privacy_policy](https://accounts.nintendo.com/term_chooser/privacy_policy) / [https://accounts.nintendo.com/term/privacy_policy/US](https://accounts.nintendo.com/term/privacy_policy/US)). The User Agreement prohibits users from reverse engineering, decompiling, disassembling, bypassing or tampering with security protections, or using unauthorized software/services interacting with Nintendo Account Services, reserving suspension/termination and device-restriction remedies.
- **2027 Third-Party Sign-In Removal:** Nintendo announced via [https://accounts.nintendo.com/](https://accounts.nintendo.com/) that sign-in and account creation via **Google and Apple third-party login buttons will end on January 26, 2027**, requiring users to sign in directly with a Nintendo Account email/Sign-In ID + password or passkey. (This affects federated social login UI options on `accounts.nintendo.com`, not the underlying OAuth PKCE flow for password/passkey logins.)

---

## 3. Official Nintendo Web Portals, Switch 2, Mobile Apps, and Discord Connections (Late 2026)

### 3.1 Nintendo Web Portals (`accounts.nintendo.com`, `my.nintendo.com`, `nintendo.com`)

- Neither [https://accounts.nintendo.com/](https://accounts.nintendo.com/) nor [https://my.nintendo.com/](https://my.nintendo.com/) provides any web portal or browser UI to view Switch/Switch 2 friends' online status, live currently-playing title, or full play activity history, and [https://www.nintendo.com/us/online/](https://www.nintendo.com/us/online/) documents no public web API.

### 3.2 First-Party Mobile Apps & Nintendo Switch 2 Ecosystem

Nintendo expanded its first-party smartphone and console social ecosystem across 2025–2026, but **every official presence or activity feature remains locked inside closed first-party apps**:

| Official Product | Launch / Update | Official Sources | Capabilities & API Status |
|---|---|---|---|
| **Nintendo Switch App** *(formerly Nintendo Switch Online)* | Renamed **May 29, 2025** (v3.0.1) for Switch 2 launch | [Support EN](https://support.nintendo.com/en/nintendo-switch-app-smartphone-application), [Support JP](https://support.nintendo.com/jp/app), [Google Play (`com.nintendo.znca`)](https://play.google.com/store/apps/details?id=com.nintendo.znca), [Switch Online](https://www.nintendo.com/us/online/) | Shows friend online status and current game (Switch & Switch 2), online push notifications, friend codes/QR/notes, Switch 2 Album screenshot/video transfers, GameChat notifications, and game services (*Zelda Notes*, *Splatoon*, *Animal Crossing*). **Closed mobile client backed by Coral; no public API.** |
| **Nintendo Switch 2 & GameChat** | Console launch (June 2025) | [Switch 2 Hub](https://www.nintendo.com/us/gaming-systems/switch-2/), [GameChat](https://www.nintendo.com/us/gaming-systems/switch-2/features/gamechat/) | Native C-button voice chat (up to 12), screen/USB camera sharing (up to 4), SMS-verified safety & parental controls, and console online-status visibility (*All Friends*, *Best Friends*, *No One*). **No Discord integration and no external presence export.** |
| **Nintendo Today!** | Launched **March 27, 2025** | [nintendo.today](https://www.nintendo.today/), [Nintendo News](https://www.nintendo.com/us/whatsnew/new-features-added-to-nintendo-today/), [Google Play (`com.nintendo.znba`)](https://play.google.com/store/apps/details?id=com.nintendo.znba), [App Store](https://apps.apple.com/app/id6737351509) | Daily Nintendo news, Switch 2 updates, comics, home-screen widgets, and animated franchise calendar (syncable to iOS/Google Calendar as of May 2025). **Zero friend presence, gameplay telemetry, or third-party APIs.** |
| **Nintendo Store App** | 2025–2026 global rollout | [Google Play (`com.nintendo.znej`)](https://play.google.com/store/apps/details?id=com.nintendo.znej), [App Store](https://apps.apple.com/app/nintendo-store/id6473673413) | Shows the signed-in user's own historical **Play Activity** across Switch, Switch 2, and legacy 3DS/Wii U (prior to Feb 2020 when NNID is linked), plus store/wishlists. **Own historical playtime only; no live friend presence or public API.** |

### 3.3 Discord Account Connections & Rich Presence (`discord.com`)

- **Discord Account Connections** ([https://discord.com/connections](https://discord.com/connections), documented on [https://support.discord.com/](https://support.discord.com/) under *"Account Connections on Discord FAQ"*):
  - **Supported console & gaming integrations:** **PlayStation Network** (PS4/PS5 profile & activity; *"Discord and PlayStation® Network Connection FAQ"*), **Xbox** (Xbox One/Series X|S profile, activity & console voice; *"Discord and Xbox Connection FAQ"*), **Meta Quest**, **Roblox**, and **Steam** (alongside Twitch, YouTube, Spotify, Crunchyroll, Bluesky, Reddit, GitHub, etc.).
  - **Third-party developer connections:** Discord's [Application Role Connection Metadata](https://discord.com/developers/docs/resources/application-role-connection-metadata) API lets third-party Discord bots verify custom developer-owned metadata for Linked Roles, which still requires the developer's own data source—it does not pull console presence from Nintendo.
- **Nintendo Switch / Switch 2 status as of late 2026:** There is **no official Nintendo Account, Nintendo Switch, or Nintendo Switch 2 connection** in Discord Connections and no native Rich Presence integration. Any desktop/macOS Discord Rich Presence for Switch or Switch 2 (including `nxrpc` and `nxapi`) remains reliant on unofficial Coral polling.

---

## 4. Architectural Implications for `nxrpc`

1. **No official escape hatch exists:** There is no Nintendo Developer Portal OAuth app, `accounts.nintendo.com` scope, Nintendo Switch 2 / GameChat export, or Discord Connection that `nxrpc` can migrate to in order to drop Coral v4 or `f`-token attestation.
2. **Existing `nxrpc` login split is fundamentally sound, while Coral v4 upgrade is mandatory:**
   - [nintendoAuth.ts](file:///Users/djmat/Dev/nxrpc/src/main/nintendoAuth.ts) already performs the `accounts.nintendo.com` OAuth PKCE flow natively in Electron without Frida.
   - However, because Nintendo does not expose Switch friend presence on `accounts.nintendo.com` or any public API, maintaining [0001-watcher-account-observation.md](file:///Users/djmat/Dev/nxrpc/docs/adr/0001-watcher-account-observation.md) and upgrading the pluggable attestation layer ([0002-pluggable-f-token-provider.md](file:///Users/djmat/Dev/nxrpc/docs/adr/0002-pluggable-f-token-provider.md)) to Coral v4 + `nxapi-auth` + binary request/response encryption (detailed in [nxapi-gitlab-architecture-and-integration.md](file:///Users/djmat/Dev/nxrpc/docs/research/nxapi-gitlab-architecture-and-integration.md)) remains the only viable path without running Android/Frida locally on the user's machine.
3. **Consent disclosure & terms awareness:** Because Coral v4 encryption routes all Coral request/response payloads through `nxapi-znca-api` (or a user-supplied `ZNCA_API_URL`) and Nintendo's User Agreement restricts unofficial access, keeping the Watcher Account isolation model ([0001-watcher-account-observation.md](file:///Users/djmat/Dev/nxrpc/docs/adr/0001-watcher-account-observation.md)) and explicit pre-sign-in disclosure ([0002-pluggable-f-token-provider.md](file:///Users/djmat/Dev/nxrpc/docs/adr/0002-pluggable-f-token-provider.md)) remains essential.

---

## 5. Primary Source Citations Index

- **Nintendo Developer Portal:**
  - Portal home & *"Developing for Nintendo Switch 2"* notice: [`https://developer.nintendo.com/`](https://developer.nintendo.com/)
  - Registration: [`https://developer.nintendo.com/register`](https://developer.nintendo.com/register)
  - Development, NDA & publishing workflow: [`https://developer.nintendo.com/the-process`](https://developer.nintendo.com/the-process)
  - Eligibility & program FAQ: [`https://developer.nintendo.com/faq`](https://developer.nintendo.com/faq)
  - Developer Portal Privacy Notice: [`https://developer.nintendo.com/privacy-notice`](https://developer.nintendo.com/privacy-notice)
  - Nintendo Open Source Software (OSS) distribution (including `NASDK` / smart-device / Switch OSS packages): [`https://support.nintendo.com/jp/common/v3/html/oss.html`](https://support.nintendo.com/jp/common/v3/html/oss.html)
- **Nintendo Account & First-Party Endpoints / Legal Terms:**
  - Nintendo Account portal & 2027 Google/Apple sign-in retirement notice: [`https://accounts.nintendo.com/`](https://accounts.nintendo.com/)
  - OIDC Discovery check (404 Not Found): `https://accounts.nintendo.com/.well-known/openid-configuration`
  - OAuth PKCE & Token endpoints: `https://accounts.nintendo.com/connect/1.0.0/authorize`, `https://accounts.nintendo.com/connect/1.0.0/api/session_token`, `https://accounts.nintendo.com/connect/1.0.0/api/token`
  - Nintendo Account User Profile API: `https://api.accounts.nintendo.com/2.0.0/users/me`
  - Nintendo Account User Agreement (EULA): [`https://accounts.nintendo.com/term_chooser/eula`](https://accounts.nintendo.com/term_chooser/eula) · [`https://accounts.nintendo.com/term/eula/US`](https://accounts.nintendo.com/term/eula/US)
  - Nintendo Account Privacy Policy: [`https://accounts.nintendo.com/term_chooser/privacy_policy`](https://accounts.nintendo.com/term_chooser/privacy_policy) · [`https://accounts.nintendo.com/term/privacy_policy/US`](https://accounts.nintendo.com/term/privacy_policy/US)
  - Coral (Nintendo Switch App API backend): `https://api-lp1.znc.srv.nintendo.net`
- **Official Nintendo Switch / Switch 2 / Smart-Device Apps & Support:**
  - Nintendo Switch Online hub: [`https://www.nintendo.com/us/online/`](https://www.nintendo.com/us/online/) · [`https://www.nintendo.com/switch/online`](https://www.nintendo.com/switch/online)
  - Nintendo Switch 2 & GameChat: [`https://www.nintendo.com/us/gaming-systems/switch-2/`](https://www.nintendo.com/us/gaming-systems/switch-2/) · [`https://www.nintendo.com/us/gaming-systems/switch-2/features/gamechat/`](https://www.nintendo.com/us/gaming-systems/switch-2/features/gamechat/)
  - Nintendo Switch App support & Play Store: [`https://support.nintendo.com/en/nintendo-switch-app-smartphone-application`](https://support.nintendo.com/en/nintendo-switch-app-smartphone-application) · [`https://support.nintendo.com/jp/app`](https://support.nintendo.com/jp/app) · [`com.nintendo.znca`](https://play.google.com/store/apps/details?id=com.nintendo.znca)
  - Nintendo Support portals: [`https://support.nintendo.com/`](https://support.nintendo.com/) · [`https://en-americas-support.nintendo.com/`](https://en-americas-support.nintendo.com/)
  - My Nintendo web portal: [`https://my.nintendo.com/`](https://my.nintendo.com/)
  - Nintendo Today! app: [`https://www.nintendo.today/`](https://www.nintendo.today/) · [`New features added to Nintendo Today!`](https://www.nintendo.com/us/whatsnew/new-features-added-to-nintendo-today/) · [`com.nintendo.znba`](https://play.google.com/store/apps/details?id=com.nintendo.znba) · [`App Store id6737351509`](https://apps.apple.com/app/id6737351509)
  - Nintendo Store app (Play Activity): [`com.nintendo.znej`](https://play.google.com/store/apps/details?id=com.nintendo.znej) · [`App Store id6473673413`](https://apps.apple.com/app/nintendo-store/id6473673413)
- **Discord Connections & Developer Docs:**
  - Discord Connections settings: [`https://discord.com/connections`](https://discord.com/connections)
  - Discord Help Center (articles *"Account Connections on Discord FAQ"*, *"Discord and Xbox Connection FAQ"*, *"Discord and PlayStation® Network Connection FAQ"*, *"Connections & Linked Roles: Community Members"*): [`https://support.discord.com/`](https://support.discord.com/)
  - Discord Application Role Connection Metadata API: [`https://discord.com/developers/docs/resources/application-role-connection-metadata`](https://discord.com/developers/docs/resources/application-role-connection-metadata)
- **Local `nxrpc` Cross-References:**
  - [nxapi-gitlab-architecture-and-integration.md](file:///Users/djmat/Dev/nxrpc/docs/research/nxapi-gitlab-architecture-and-integration.md) · [nintendoAuth.ts](file:///Users/djmat/Dev/nxrpc/src/main/nintendoAuth.ts) · [0001-watcher-account-observation.md](file:///Users/djmat/Dev/nxrpc/docs/adr/0001-watcher-account-observation.md) · [0002-pluggable-f-token-provider.md](file:///Users/djmat/Dev/nxrpc/docs/adr/0002-pluggable-f-token-provider.md) · [GLOSSARY.md](file:///Users/djmat/Dev/nxrpc/GLOSSARY.md)
