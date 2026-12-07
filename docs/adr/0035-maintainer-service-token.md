# 0035 — Maintainer endpoint gated by Cloudflare Access Service Token

- **Status:** Accepted — extends [0002](./0002-maintenance-surface.md); amended by [0039](./0039-maintainer-fail-closed-and-drop-admin-pin.md); extended by [0040](./0040-maintainer-oauth-pkce.md)
- **Date:** 2026-12-04

## Context

`POST /maintainer` was gated solely by a shared `Authorization: Bearer <MAINTAINER_TOKEN>` secret checked inside the Worker ([ADR 0002](./0002-maintenance-surface.md)). Any unauthenticated or brute-force traffic reached the Worker directly, and token rotation/revocation required re-uploading the Worker secret.

## Decision

1. **Edge + Worker defense-in-depth.** Put `/maintainer` behind a dedicated Cloudflare Access application (`cardex.brandonhk.com/maintainer`, **Service Auth** policy) using a Cloudflare Access Service Token (`CF-Access-Client-Id` / `CF-Access-Client-Secret`).
2. **Dedicated audience.** Configure `ACCESS_MAINTAINER_AUD` as a separate secret from `ACCESS_AUD` (`/admin`) so a service token minted for `/maintainer` cannot satisfy `/admin` and vice versa.
3. **Require both when configured.** When `ACCESS_MAINTAINER_AUD` is set, `handleMaintainer` requires both a valid `Cf-Access-Jwt-Assertion` (verified via `accessServiceToken` against `ACCESS_TEAM` JWKS and `ACCESS_MAINTAINER_AUD`, without requiring an `email` claim) and `Authorization: Bearer <MAINTAINER_TOKEN>`. When `ACCESS_MAINTAINER_AUD` is unset (local dev and tests), `MAINTAINER_TOKEN` continues to gate `/maintainer`.

## Consequences

- Unauthenticated callers are blocked at the Cloudflare edge before invoking the Worker.
- Service tokens can be rotated or revoked in the Cloudflare Zero Trust dashboard without changing `MAINTAINER_TOKEN`.
- Clients calling `/maintainer` in production (including `submit-proposal.ts`) pass `CF-Access-Client-Id` and `CF-Access-Client-Secret` alongside `Authorization: Bearer`.
