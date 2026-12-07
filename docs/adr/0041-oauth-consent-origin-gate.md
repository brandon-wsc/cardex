# 0041 — OAuth consent POST gates on Origin, not exact same-origin fetch metadata

- **Status:** Accepted — amends [0040](./0040-maintainer-oauth-pkce.md) decision 1 (`POST /authorize`)
- **Date:** 2026-12-07

## Context

[ADR 0040](./0040-maintainer-oauth-pkce.md) shipped the consent-submit CSRF gate by reusing the admin portal's fetch-metadata rule: reject unless `Sec-Fetch-Site` is exactly `same-origin` and `Origin` exactly equals the Worker origin. That rule is correct for `/admin/api/*`, where the portal is only ever driven from a normal browser tab. It is wrong for the OAuth consent page: Cursor / Grok Bot connect-card webviews and other in-app browsers submit the same-origin consent form with `Sec-Fetch-Site: none` / `cross-site` / `same-site` or a literal `Origin: null`, so the maintainer could see the consent page yet always receive `403 {"error":"forbidden"}` on Authorize, leaving the connector permanently `needsAuth`.

## Decision

1. **`POST /authorize` consent submit gates on `Origin` alone.** A consent POST (a form carrying `tx`) is rejected with `403 {"error":"forbidden"}` only when `Origin` is a concrete cross-origin value (e.g. `https://www.cursor.com`). A missing `Origin`, the literal `Origin: null`, or `Origin` equal to the Worker origin are accepted, regardless of `Sec-Fetch-Site`. This keeps the actual CSRF protection: a cross-site form POST from a real browser always carries the attacker page's concrete `Origin`, which is rejected; and the approval itself stays bound by the HMAC-signed `tx` (10 min TTL, derived from `MAINTAINER_TOKEN`, binding `client_id` / `redirect_uri` / `code_challenge` / `aud` / `state`) plus the resource owner's `MAINTAINER_TOKEN` submission. `Sec-Fetch-Site` is no longer consulted on this path because in-app webviews report it unreliably for same-origin submissions.
2. **`POST /authorize` without `tx` is the initial authorization request.** It is validated exactly like `GET /authorize` (form fields merged over query parameters) and renders the consent page or the standard OAuth error redirect / `400` — never the `403` CSRF response — because rendering consent carries no approval, exactly like the GET.
3. **Nothing else moves.** The admin portal's stricter exact-`same-origin` rule is unchanged for `/admin/api/*`; `/maintainer` keeps the Cloudflare Access Service Token check plus static Bearer or OAuth access token, fail-closed ([ADR 0035](./0035-maintainer-service-token.md), [0039](./0039-maintainer-fail-closed-and-drop-admin-pin.md)); `/admin` stays on `ACCESS_AUD`; the public `/mcp` contract is untouched; and `client_id` remains a non-credential — a Cloudflare Access Client Id passed as `client_id` is never treated as an OAuth client secret.

## Consequences

- Cursor / Grok Bot connect-card browsers can complete the consent Authorize submit and the PKCE redirect to `https://www.cursor.com/agents/mcp/oauth/callback`, while a genuine cross-site browser CSRF still fails on the concrete cross-origin `Origin`.
- The residual acceptance is deliberate: a non-browser client that omits `Origin` can submit the form, but it still needs a valid `tx` and the `MAINTAINER_TOKEN` itself — the same bar as any direct API caller, and no new capability.
