# 0040 — Maintainer MCP OAuth 2.1 Authorization Code + PKCE alongside Access Service Auth

- **Status:** Accepted — extends [0035](./0035-maintainer-service-token.md), [0039](./0039-maintainer-fail-closed-and-drop-admin-pin.md); consent CSRF rule amended by [0041](./0041-oauth-consent-origin-gate.md)
- **Date:** 2026-12-07

## Context

`/maintainer` requires both a Cloudflare Access Service Token (`CF-Access-Client-Id` / `CF-Access-Client-Secret` verified at the edge and re-verified inside the Worker via `Cf-Access-Jwt-Assertion` against `ACCESS_MAINTAINER_AUD`) and `Authorization: Bearer <MAINTAINER_TOKEN>` ([ADR 0035](./0035-maintainer-service-token.md), fail-closed in [ADR 0039](./0039-maintainer-fail-closed-and-drop-admin-pin.md)).

Remote MCP clients that drive connectors from a cloud backend (such as Cursor / Grok Bot) assume an authenticated remote MCP speaks MCP OAuth (RFC 9728 / RFC 8414 / OAuth 2.1 Authorization Code + PKCE). After passing the Cloudflare Access edge check with `CF-Access-*` headers, the client receives `401` on `/maintainer` and opens an OAuth connect card pointing the user's browser to `/authorize` with `redirect_uri=https://www.cursor.com/agents/mcp/oauth/callback`. Because the Worker had no OAuth endpoints or `WWW-Authenticate` metadata, `/authorize` fell through to the static site's 404 page and the connector could never complete.

## Decision

1. **Coexisting OAuth 2.1 Authorization Code + PKCE for `/maintainer`.** Add stateless OAuth endpoints on the Worker (with no D1 writes and no cookies):
   - `GET /.well-known/oauth-protected-resource/maintainer` (RFC 9728) — advertises `resource: "<origin>/maintainer"`, `authorization_servers: ["<origin>"]`, `bearer_methods_supported: ["header"]`, `scopes_supported: ["maintainer"]`.
   - `GET /.well-known/oauth-authorization-server` (RFC 8414) — advertises `/authorize`, `/token`, `/register`, `code_challenge_methods_supported: ["S256"]`, `token_endpoint_auth_methods_supported: ["none"]`.
   - `POST /register` (RFC 7591) — stateless public-client registration that validates `redirect_uris` against the strict allowlist and returns a public `client_id`. `client_id` is never a credential and is never compared against Cloudflare Access credentials.
   - `GET` / `POST /authorize` — validates `response_type=code`, `client_id`, `code_challenge` (`S256`), optional `resource` (`<origin>/maintainer`), optional `scope` (`maintainer`), and a strict `redirect_uri` allowlist (`https://www.cursor.com/agents/mcp/oauth/callback`, optional HTTPS entries in `OAUTH_REDIRECT_URIS`, and loopback HTTP only under `devIdentityAllowed`). Renders a same-origin consent page where the resource owner authenticates by submitting `MAINTAINER_TOKEN`.
   - `POST /token` — supports `grant_type=authorization_code` (verifying HMAC-signed 60 s code, `client_id`, `redirect_uri`, `aud`, PKCE S256 `code_verifier`, and per-isolate single-use `jti`) and `grant_type=refresh_token`.
   - All OAuth endpoints return `404` when `MAINTAINER_TOKEN` is unset.
2. **Token model and cryptographic derivation.** The resource owner is the Cardex maintainer who holds `MAINTAINER_TOKEN`. All OAuth artifacts are stateless HMAC-SHA256 tokens signed with domain-separated keys derived from `MAINTAINER_TOKEN`:
   - Consent CSRF transaction (`cardex-maintainer-oauth-tx-v1`, 10 min TTL)
   - Authorization code (`cardex-maintainer-oauth-code-v1`, 60 s TTL)
   - Access token (`cardex-maintainer-oauth-access-v1`, 1 h TTL, `aud: "<origin>/maintainer"`, `scope: "maintainer"`)
   - Refresh token (`cardex-maintainer-oauth-refresh-v1`, 30 d TTL, `aud: "<origin>/maintainer"`, `scope: "maintainer"`)
   Rotating `MAINTAINER_TOKEN` immediately invalidates static Bearer callers and all issued OAuth codes, access tokens, and refresh tokens.
3. **Unweakened `/maintainer` gate.** `maintainerAuthorized` accepts either the static `Authorization: Bearer <MAINTAINER_TOKEN>` (preserving `submit-proposal.ts` and CLI callers) or a valid OAuth `access_token` bound to `<origin>/maintainer`. Regardless of which Bearer form succeeded, the Cloudflare Access Service Token check (`accessServiceToken` against `ACCESS_MAINTAINER_AUD` when Access is configured, or `devIdentityAllowed` otherwise) remains mandatory and fail-closed ([ADR 0039](./0039-maintainer-fail-closed-and-drop-admin-pin.md)). Failed `/maintainer` auth continues to return `401` JSON `{ "error": "unauthorized" }` and adds `WWW-Authenticate: Bearer resource_metadata="<origin>/.well-known/oauth-protected-resource/maintainer"`.
4. **Surface isolation.** `/admin` remains on `ACCESS_AUD` + `ADMIN_EMAIL` + `ADMIN_TOTP_SECRET` ([ADR 0008](./0008-admin-identity-fail-closed.md), [ADR 0036](./0036-admin-totp-session.md)); OAuth tokens cannot authorize `/admin`. Public `/mcp` is unchanged and serves no `WWW-Authenticate` or protected-resource metadata.

## Consequences

- Cursor / Grok Bot remote MCP connectors can complete the OAuth connect card and call `/maintainer` tools while Cloudflare Access Service Auth continues to enforce edge + Worker fail-closed verification.
- Zero D1 writes, zero schema changes, and zero cookies are added. Single-use enforcement on authorization codes is per-isolate best-effort alongside the 60 s TTL and PKCE S256 verifier binding; even a hypothetical cross-isolate replay within 60 s requires the PKCE `code_verifier` and yields a token that still cannot reach `/maintainer` without the Access Service Token.
- `wrangler.jsonc` adds the OAuth paths to `assets.run_worker_first` so Cloudflare Assets' `404-page` handling does not intercept them before the Worker runs.
