---
status: accepted
---

# Use Coral v4 Binary Encryption & Attestation via `nxapi-znca-api` + `nxapi-auth`

Nintendo's Coral v4 API (`/v4/Account/Login`, `/v4/Account/GetToken`, `/v4/Friend/List`) requires both NSO Android app attestation (`f`) and binary `application/octet-stream` request encryption / response decryption tied to current `nso_version` releases, and the legacy `imink` service no longer tracks current Coral v4 versions.

Rather than bundling an Android emulator, Frida runtime, or `AGPL-3.0-or-later` `nxapi` packages inside MIT-licensed `nxrpc`, we implement clean-room Coral v4 and `nxapi-znca-api` integration (`POST /f` with `encrypt_token_request`, `GET /config`, `POST /encrypt-request`, `POST /decrypt-response`) with:

- Default hosted `https://nxapi-znca-api.fancy.org.uk/api/znca` authenticated via clean-room RFC 9728 / RFC 8414 OAuth 2.0 discovery (`client_credentials` + in-memory `refresh_token` against `nxapi-auth`, scope `ca:gf ca:er ca:dr`) using a user-supplied `nxapi-auth` Public Client ID (`NXAPI_AUTH_CLIENT_ID` or app setting) and strict non-spoofing `User-Agent` / `X-znca-Client-Version` headers.
- Mandatory pre-sign-in acknowledgment of `nxapi-znca-api` public API terms before sending short-lived `id_token`, Coral access tokens, or Coral request/response payloads to hosted `nxapi-znca-api` (while never transmitting the `Watcher Account`'s long-lived `session_token` or writing `nxapi-auth` tokens to disk).
- Custom self-hosted `nxapi-znca-api` URL override that skips hosted consent and automatically skips Bearer OAuth when `/.well-known/oauth-protected-resource` returns HTTP `404`.

## Consequences

- Transient `f`-provider, `nxapi-auth`, encryption, or NSO version mismatch (`9427`/`9403`) errors pause polling without invalidating the stored `Auth Session` or discarding `session_token`.
- Only `session_token`, Coral credentials, and non-secret setup preferences (`fProviderCustomUrl`, `nxapiAuthClientId`, `zncaConsentAccepted`) persist; `nxapi-auth` bearer and refresh tokens remain memory-only.
