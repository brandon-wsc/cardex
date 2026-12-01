# ADR 0030 — Public reads run on a D1 session; replication held off

- **Status:** Accepted — code ships the Sessions API; `read_replication` on `cardex-db` stays `disabled` until non-HK traffic justifies the beta.
- **Date:** 2026-11-30

## Context

`cardex-db` runs pinned in APAC. A caller's Worker executes at the nearest edge, but every D1 query — absent read replication — hops back to the primary region. For a personal agent outside Asia that is ~150-250ms of RTT per tool call. D1's answer is read replicas, which only serve queries issued through the Sessions API (`env.DB.withSession(...)`); queries on the plain `D1Database` handle always reach the primary.

Vectorize needs nothing: it is already globally distributed — a query is processed in the data center it enters, reading index data from R2 via Cache. Workers AI inference is likewise local to the entering DC. The only region-pinned leg of a `search_*` call is the D1 revalidation.

Read replication is still beta at the time of writing, and prod traffic is Hong Kong-based; enabling it now buys nothing for current callers while adding replica-lag semantics to the read path.

## Decision

1. **`/mcp` builds its server on `env.DB.withSession("first-unconstrained")`.** One session per MCP request — each `tools/call` is a fresh logical session, so no bookmark crosses requests. `first-unconstrained` lets D1 route to a replica the day replication is enabled; until then every query lands on the primary and the session is a no-op.
2. **Writes through the session are safe.** `report_issue` shares the handle — sessions forward writes to the primary and keep sequential consistency within the request.
3. **`/maintainer`, `/admin/api`, and `scheduled` keep the primary handle.** Write-lite tools and read-after-write flows (decide a proposal, list it) belong on the primary; owner traffic volume makes replica latency irrelevant.
4. **The query layer types the seam as `Db = Pick<D1Database, "prepare" | "batch">` (`src/db.ts`).** `D1Database` and `D1DatabaseSession` both satisfy it; `exec`/`dump` remain primary-only surface area no query path uses.
5. **Replication enablement is an ops toggle, not a code change.** It lives at the database level (dashboard/API) — `wrangler.jsonc` cannot express it — so this ADR is the record that the hold is deliberate, not an oversight.

## Consequences

- With `read_replication: disabled` (verified via `wrangler d1 info`, 2026-11-30) behavior is identical to before; the session only forwards to primary.
- When the toggle flips, public reads can serve stale data for the replica-lag window — acceptable for facts that change only through the propose→approve→apply loop.
- Enabling later requires no deploy; the only follow-up is flipping the database-level setting and confirming `running_in_region`/`read_replication` via `wrangler d1 info`.
