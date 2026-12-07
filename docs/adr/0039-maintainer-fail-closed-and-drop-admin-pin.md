# 0039 — Maintainer fails closed on missing Access config; drop ADMIN_PIN

- **Status:** Accepted — amends [0035](./0035-maintainer-service-token.md) §3 and [0036](./0036-admin-totp-session.md); extended by [0040](./0040-maintainer-oauth-pkce.md)
- **Date:** 2026-12-06

## Context

Two auth-surface loosenesses remained after [ADR 0035](./0035-maintainer-service-token.md) and [ADR 0036](./0036-admin-totp-session.md) shipped:

1. `maintainerAuthorized` skipped the Cloudflare Access service-token check whenever `ACCESS_MAINTAINER_AUD` was unset, even on a routable production hostname or when `ACCESS_TEAM` was already configured. By contrast, `/admin` identity ([ADR 0008](./0008-admin-identity-fail-closed.md)) and `/admin` TOTP ([ADR 0036](./0036-admin-totp-session.md)) both fail closed off loopback and on partial Access configuration.
2. `ADMIN_PIN` stayed wired into `/admin/api/me`, `/admin/api/proposals/:id/decide`, and `AdminApp.tsx` as an optional legacy per-approval check that silently skipped verification when unset. With `ADMIN_TOTP_SECRET` now enforced fail-closed in production and `ADMIN_PIN` deliberately unset, the PIN branch is dead weight that looks like a fail-open second factor.

## Decision

1. **Fail closed on `/maintainer`.** `maintainerAuthorized` requires `Authorization: Bearer <MAINTAINER_TOKEN>` on every request, and requires a valid `Cf-Access-Jwt-Assertion` verified via `accessServiceToken` whenever `ACCESS_MAINTAINER_AUD` or `ACCESS_TEAM` is set. When both Access secrets are unset, bearer-only auth applies only through `devIdentityAllowed` (loopback hostnames or explicit `ALLOW_DEV_IDENTITY=true`) — any routable hostname returns `401`.
2. **Remove `ADMIN_PIN`.** Drop `ADMIN_PIN`, `pinFailure`, `pin_required`, the PIN rate-limit bucket, and the modal PIN input from the Worker and `/admin` UI. Access JWT + `ADMIN_TOTP_SECRET` session cookie ([ADR 0036](./0036-admin-totp-session.md)) is the sole admin second factor.

## Consequences

- Dropping or omitting `ACCESS_MAINTAINER_AUD` in production now fails closed (`401`) on `/maintainer` instead of silently downgrading to bearer-only.
- Local `wrangler dev` on loopback (`localhost`, `127.0.0.1`, `[::1]`) continues to work bearer-only while `ACCESS_TEAM` and `ACCESS_MAINTAINER_AUD` are unset.
- `/admin/api/me` drops `pin_required`; `/admin/api/proposals/:id/decide` no longer checks a `pin` field.
