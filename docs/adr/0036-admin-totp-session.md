# 0036 — Admin TOTP second factor and HMAC session cookie

- **Status:** Accepted — extends [0002](./0002-maintenance-surface.md), [0008](./0008-admin-identity-fail-closed.md); amended by [0039](./0039-maintainer-fail-closed-and-drop-admin-pin.md)
- **Date:** 2026-12-04

## Context

`/admin` and `/admin/api/*` relied on Cloudflare Access RS256 JWT verification ([ADR 0008](./0008-admin-identity-fail-closed.md)) plus an optional per-approval `ADMIN_PIN`. If Cloudflare Access's RS256 key, Access policy, or the owner's email OTP is compromised, an attacker could reach `/admin/api/*` directly. A static `ADMIN_PIN` is weak against guessing and adds friction to every approval.

The 2026-12-02 ONCD, NSA, and CISA statement asks operators to inventory public-key algorithms. This gate does not replace the Access RS256 check. It adds a symmetric second factor in front of it.

## Decision

1. **Symmetric TOTP second factor.** `ADMIN_TOTP_SECRET` is a Base32 RFC 6238 secret (HMAC-SHA1, 30s step, ±1 step skew) of at least 128 bits. When `ACCESS_TEAM` and `ACCESS_AUD` are set, a missing or shorter secret fails closed. `/admin/api/*` other than `/me` and `/unlock` returns `401` `totp_misconfigured`, and `/unlock` does too. When those Access secrets are unset and `ADMIN_TOTP_SECRET` is unset, `/admin/api/*` stays gated only by `adminIdentity` (local dev and vitest). A short secret fails closed in that mode as well. A long enough secret requires a valid admin session cookie on every `/admin/api/*` route other than `/me` and `/unlock`, or the route returns `401` `totp_required`.
2. **D1 replay and brute-force guard.** Store a single-row `admin_totp_state` table (`migrations/0017_admin_totp.sql`) tracking `last_step`, `fail_count`, and `locked_until`. Each TOTP time-step is single-use (`step > last_step` via atomic conditional update, and `locked_until <= now` so an in-flight success cannot clear a lock already written). The failure that reaches 5 locks `/unlock` and returns `429` `totp_locked`. Later attempts during the 15-minute lock also return `429`. The table is ops state. `scripts/export-seed.sh` deletes it on seed reload and `seed/fixtures.sql` reinserts the empty row.
3. **HMAC-SHA256 HttpOnly session cookie.** `POST /admin/api/unlock` verifies the TOTP code and issues an `HttpOnly; SameSite=Strict; Path=/` cookie (`__Host-cardex_admin` over HTTPS) containing `{ email, exp }` (2-hour TTL) signed with an HMAC-SHA256 key derived from `ADMIN_TOTP_SECRET`.
4. **Algorithm inventory.** Access assertions stay RS256 (`RSASSA-PKCS1-v1_5` with SHA-256) in `access.ts`. TOTP is HMAC-SHA1. The session cookie is HMAC-SHA256 derived from the TOTP secret. TLS terminates at Cloudflare.

## Consequences

- A compromised Access session or owner mailbox still needs a valid TOTP code before `/admin/api/*` can be read or mutated. RS256 remains the identity signature.
- The owner unlocks once per 2-hour session. `ADMIN_PIN` was removed by [ADR 0039](./0039-maintainer-fail-closed-and-drop-admin-pin.md); TOTP is the only second factor.
- Production requires `pnpm migrate` and `wrangler secret put ADMIN_TOTP_SECRET` with a secret of at least 128 bits. Until that secret is set, a deploy with Access configured returns `401` on `/admin/api/*`.
