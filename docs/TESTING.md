# Testing policy

> **Status:** `pnpm test` — vitest + `@cloudflare/vitest-plugin`, running inside workerd against real D1 (migrations + `packages/mcp-worker/test/seed.sql`, a frozen fixture; `seed/seed.sql` is the prod snapshot and drifts with exports). `pnpm demo` remains the end-to-end check.
> **Principle:** gate on tool behavior. Coverage is a diagnostic signal, not a floor — no repo-wide coverage-percentage gate; per-function risk does gate — `pnpm crap` at `--max 30` ([ADR 0022](adr/0022-crap-gate.md)). No live issuer HTTP in CI.

Specs live next to `query.ts` and are sourced from the PRD tables — one row, one `it()`. The map is mechanical: [`prd-rows.json`](prd-rows.json) keys every PRD §4–§6 table row (first cell, verbatim) to a spec-title substring, and `pnpm prd-rows` (CI job `prd-map`) fails on a row with no entry, an entry whose row is gone, or a substring no `it()` carries. Held contract deltas are `it.fails` (expected red; when the delta lands the flip forces you to unmark) or `it.todo` when the schema/function does not exist yet. `server.test.ts` covers the wire-level contract — it drives `buildServer` through a real `Client` + `InMemoryTransport` pair so input-schema behaviour (strict keys, InvalidParams) is tested where the SDK applies it.

`pnpm crap` is the per-function risk gate — CI runs it at `--max 30` on every PR ([ADR 0022](adr/0022-crap-gate.md)), not a repo-wide coverage floor. [`scripts/crap-report.mjs`](../scripts/crap-report.mjs) joins ESLint `complexity` (same modified variant as the lint gate, run at max:0 so every function reports, eslint-disabled ones included via `suppressedMessages`) with istanbul statement coverage inside each function body, scoring `comp²·(1−cov)³ + comp` (CRAP / Change Risk Anti-Patterns). A function over comp 30 is red even fully covered (CRAP's floor is the complexity itself) and an under-tested complex one is red sooner, so a test or refactor lands on the riskiest function first; it never reads a repo-wide number.

The lint gate itself fails `pnpm lint` on any `packages/mcp-worker/src` function over modified complexity 6 — `*.test.ts` keeps the previous ceiling of 12, since property-test oracles deliberately re-implement the rules they check and `it()` bodies are linear guard-then-assert sequences.

Assert the envelope, not the machinery: error codes and structured fields, not `detail` phrasing; tool re-reads (`get_term`, `getProposal`, `listReports`), not raw `SELECT`; invariants like `records.length === total`, not fixture counts. If a behavior-preserving change turns a spec red, the spec was written too low — fix the spec, not the code.

The root [`AGENTS.md`](../AGENTS.md) lists the core loop; add a script there only if every task needs it — the rest stay discoverable in `package.json`.

## Tiers

| Tier | What | Gate |
|------|------|------|
| **1 — Pure** | Filter, `limit`, and alias resolution over a checked-in fixture | **Fail** |
| **2 — Tools** | Each MCP tool returns a compact page and honors `limit`. `get_card` / `get_term` fetch by `id` | **Fail** |
| **Smoke** | `pnpm smoke [url]` — scripted calls against a *deployed* Worker (`pnpm demo` is the same idea against local `wrangler dev`). `GET /` serves; `/mcp` initializes with the exact `tools/list` set; `list_tags` returns non-empty; `/maintainer` and `/admin` fail closed. Facts are asserted shape-only — never a pinned id. The `search_*` checks warn instead of failing: `search_unavailable` is a legal degraded state (ADR 0014, 0024), and a dry `search_*` arm, foreign-doc-kind ids in `dropped_ids`, or a non-empty `degraded_arms` echo warn as silent retrieval-filter signatures (a missing `doc_kind` metadata index errors nowhere — it just matches wrong). All requests send `x-cardex-probe` so usage counters bucket them as self (ADR 0016) | `deploy.yml` step after `wrangler deploy` + daily `smoke.yml`; a red step fails the run — no auto-rollback |
| **Omit** | Wrangler deploy glue. Anything that fetches an issuer site | Not a PR check |

`score_candidates` tests assert that the result echoes `assumptions` and lists `unknown_exclusions`. They do not assert a winner.

Seed fixtures are committed. A test that needs the network to pass is a bug in the test.

`pnpm data:check` is the facts-integrity gate for the prod snapshot, not a spec tier: `scripts/data-check.mjs` migrate+seeds the local D1, then runs semantic rules — orphan FKs on every declared relation, `unit` matching rate `kind`, `rates.value` positive and numeric, ordered `effective_from`/`effective_to` windows, `exclusive_group` pairing with an integer `priority`, and valid `YYYY-MM-DD` calendar dates in date-only fact fields (`effective_*`, `last_verified_at`, `register_by`, `seed_as_of`; ADR 0033). Rules that DDL can express are also enforced as schema CHECKs (0005 card_fees pairing; 0015 for the numeric and window rules — ADR 0029; 0016 for business-date shape — ADR 0034) and flagged `ddlEnforced`; the queries stay as the audit mirror for snapshot forensics, and the rules without a DDL twin (orphan refs, alias joins) remain advisory-only. Violations fail with the offending row ids. The script self-tests first — every rule must trip on a planted violation in an in-memory copy, and a `ddlEnforced` rule must see the schema itself reject the plant (`--selftest-only` runs just that), so a silently broken check cannot go green. CI runs it on every PR with no path filter.

`pnpm adr:check` (CI `conventions` job) holds `docs/adr/` to the active-only format rules in `docs/adr/README.md`: it fails on status/supersession metadata lines and wording, and it plants violations through its own rules before scanning, same selftest contract as `data-check`.
