---
name: verify-access-boundary
description: Checks the fail-closed admin identity shape in packages/mcp-worker/src/access.ts and index.ts. RS256 only, JWKS from the configured team, and the header/DEV_ADMIN_EMAIL fallback only through devIdentityAllowed. Use when editing access.ts, identitySource, devIdentityAllowed, adminIdentity, or the /admin gating in index.ts.
---

# Admin identity fails closed

`accessIdentity` in `packages/mcp-worker/src/access.ts` verifies `Cf-Access-Jwt-Assertion`. `identitySource` in `packages/mcp-worker/src/index.ts` calls it when `ACCESS_TEAM` and `ACCESS_AUD` are set, and otherwise reads `Cf-Access-Authenticated-User-Email` or `DEV_ADMIN_EMAIL` only through `devIdentityAllowed`. `adminIdentity` then requires `ADMIN_EMAIL`, and `handleAdmin` answers 401 when that returns null.

ADR 0008 locks the harm. The header is attacker-controlled on any path that bypasses the Access app, and a `DEV_ADMIN_EMAIL` leaking into prod vars would mint an identity for any caller. A deployment without Access configured must 401 `/admin`, not trust the header.

The check reads those functions for source facts. It does not run a model and it does not execute the Worker. A green `pnpm test` does not close this window. A refactor can keep the tests passing while the guard moves.

## Run

From the repo root:

```bash
node .agents/skills/verify-access-boundary/check.mjs   # or: pnpm verify:access
```

Exit 0 means every locked fact still holds. Exit 1 prints one named finding per broken fact, in the code's words. Exit 2 means a function the check reads could not be located. The check drifted from the source. Re-read the function before moving the sync commit.

## How to read a failure

- `alg-not-pinned`: `parseAssertion` no longer rejects `header.alg !== "RS256"`.
- `jwks-not-team-pinned`: `loadJwks` no longer fetches only `` `https://${team}/cdn-cgi/access/certs` ``. A token `iss` could then choose the keys.
- `jwks-team-not-from-env`: `accessIdentity` no longer passes `env.ACCESS_TEAM` and `env.ACCESS_AUD` to `verifyWithFreshRetry`.
- `signature-not-verified`: `verifyAccessJwt` no longer returns null on `!(await signatureValid(parsed, jwks))` inside RSASSA-PKCS1-v1_5 verification.
- `iss-not-team-checked`: `claimsEmail` no longer rejects ``payload.iss !== `https://${opts.team}```.
- `exp-not-checked`: `claimsEmail` no longer rejects an expired payload (`!unexpired`).
- `aud-not-checked`: `claimsEmail` no longer rejects an audience mismatch (`!audMatches`).
- `spoofable-header-in-access`: `access.ts` reads `Cf-Access-Authenticated-User-Email`. A comment that names the header is not a read.
- `access-config-not-required`: `accessIdentity` no longer returns null when `ACCESS_TEAM` or `ACCESS_AUD` is unset.
- `configured-source-not-access`: `identitySource` no longer returns `accessIdentity(request, env)` when both secrets are set.
- `header-fallback-unguarded`: a `Cf-Access-Authenticated-User-Email` or `DEV_ADMIN_EMAIL` read anywhere in `index.ts` no longer sits inside `identitySource` after the `!devIdentityAllowed` early return.
- `dev-identity-not-explicit`: `devIdentityAllowed` no longer treats only `ALLOW_DEV_IDENTITY === "true"` as the opt-in.
- `dev-identity-bypass`: `devIdentityAllowed` gained a third `return`, so the opt-in and the loopback set are no longer the only ways through.
- `dev-hosts-drifted`: the loopback set is no longer exactly `localhost`, `127.0.0.1`, `[::1]`, plus `*.localhost`.
- `admin-email-not-enforced`: `adminIdentity` no longer returns null when `email !== env.ADMIN_EMAIL`.
- `admin-null-not-401`: a `handleAdmin` call to `adminIdentity` no longer answers 401 when the result is null.
- `workers-dev-not-pinned`: `wrangler.jsonc` no longer pins `"workers_dev": false`.
- `preview-urls-not-pinned`: `wrangler.jsonc` no longer pins `"preview_urls": false`.

A finding after an edit that kept the guard means this skill no longer matches the function. Re-read it before moving the sync commit.

## Coverage

Checked at commit `76b7f07b139ce05270a7c1aeae1daa93aadfb1a5`. This check's commit adds the skill on top of that tree and changes no source the check reads.

Covers `parseAssertion`, `loadJwks`, `signatureValid`, `verifyAccessJwt`, `verifyWithFreshRetry`, `claimsEmail`, and `accessIdentity` in `access.ts`, plus `devIdentityAllowed`, `identitySource`, `adminIdentity`, and `handleAdmin` in `index.ts`, and the `workers_dev` and `preview_urls` pins in `wrangler.jsonc`. The signature check asserts the call chain, the RSASSA-PKCS1-v1_5 name, and that the verdict gates the return — it does not cover the cryptographic verification itself, JWKS cache timing, `ADMIN_PIN`, rate limits, or the Access app policy in front of the Worker.

When `access.ts` or the identity functions in `index.ts` change after that commit, run this command again. Move the sync commit only after the check still describes the functions at the new commit.

## Current result

Pass. The JWT is pinned to RS256 and verified only against the configured team's certs. With `ACCESS_TEAM` and `ACCESS_AUD` set, `identitySource` returns `accessIdentity`. Without them, the header and `DEV_ADMIN_EMAIL` are reachable only through `devIdentityAllowed`, which is loopback hostnames or `ALLOW_DEV_IDENTITY === "true"`. `adminIdentity` requires `ADMIN_EMAIL`, and both `/admin` branches answer 401 when it returns null.
