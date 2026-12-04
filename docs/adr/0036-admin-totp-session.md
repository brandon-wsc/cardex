# 0036 — Admin TOTP second factor and HMAC session cookie

- **Status:** Accepted — extends [0002](./0002-maintenance-surface.md), [0008](./0008-admin-identity-fail-closed.md)
- **Date:** 2026-12-04

## Context

`/admin` and `/admin/api/*` relied on Cloudflare Access RS256 JWT verification ([ADR 0008](./0008-admin-identity-fail-closed.md)) plus an optional per-approval `ADMIN_PIN`. If Cloudflare Access's RS256 key, Access policy, or the owner's email OTP is compromised, an attacker could reach `/admin/api/*` directly; meanwhile, a static `ADMIN_PIN` is weak against guessing and adds friction to every approval rather than once per session.

## Decision

1. **Symmetric TOTP second factor.** Add an optional `ADMIN_TOTP_SECRET` Worker secret (Base32 RFC 6238 TOTP, HMAC-SHA1, 30s step, ±1 step skew). When set, `/admin/api/*` routes other than `/me` and `/unlock` fail closed with `401` unless a valid admin session cookie is present.
2. **D1 replay and brute-force guard.** Store a single-row `admin_totp_state` table (`migrations/0017_admin_totp.sql`) tracking `last_step`, `fail_count`, and `locked_until`. Each TOTP time-step is single-use (`step > last_step` via atomic conditional update), and 5 consecutive failures lock `/unlock` globally for 15 minutes (`429`).
3. **HMAC-SHA256 HttpOnly session cookie.** `POST /admin/api/unlock` verifies the TOTP code and issues an `HttpOnly; SameSite=Strict; Path=/` cookie (`__Host-cardex_admin` over HTTPS) containing `{ email, exp }` (2-hour TTL) signed with an HMAC-SHA256 key derived from `ADMIN_TOTP_SECRET`.
4. **Local dev compatibility.** When `ADMIN_TOTP_SECRET` is unset (local dev and vitest), `/admin/api/*` remains gated by `adminIdentity` as before.

## Consequences

- Even if Cloudflare Access or the owner's mailbox is compromised, `/admin/api/*` cannot be read or mutated without a valid TOTP code, and the second factor uses symmetric HMAC rather than RSA/ECC.
- The owner unlocks `/admin` once per 2-hour session instead of entering a static PIN on every approval.
- Production deployment requires running `pnpm migrate` on D1 and setting `ADMIN_TOTP_SECRET` via `wrangler secret put ADMIN_TOTP_SECRET`.
