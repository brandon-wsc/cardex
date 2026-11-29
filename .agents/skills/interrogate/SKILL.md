---
name: interrogate
description: "Adversarial review — try to break a diff and prove every finding with a run, not prose. Use when code-review's adversarial trigger fires, when a suspected lifecycle or cost problem can't be confirmed from the diff alone, or on request."
---

# Interrogate

Try to break the change. A finding survives only when a run proves it.
Report findings; do not fix. Advisory — nothing here gates a merge (same
posture as audit-gate and money-scan, ADR 0010/0013).

## Frame

Scope is the branch diff (`git diff origin/dev...HEAD`) unless the caller
names another fixed point. Restate the intent from the commits and the
spec — the wired flow runs before `gh pr create`, so there is usually no
PR description; take it when invoked after one exists. Ask when the
intent is unclear.

## Break it

Work inside the current worktree. The runs available in this repo:

- **vitest in workerd on real D1** — write a spec beside the existing
  `src/*.test.ts` and run `pnpm test`. Strongest repro: the failure ships
  as a runnable artifact.
- **local D1** — `pnpm migrate && pnpm seed`, then from
  `packages/mcp-worker` run
  `wrangler d1 execute cardex-db --local --command "..."`
  (`EXPLAIN QUERY PLAN` for rows scanned, or plain selects for lifecycle
  state a patch left behind).
- **`pnpm demo`** — scripted MCP calls against a `wrangler dev` this run
  started, for wire-level claims.
- **counted calls** — spy on `prepare()`/`bind()` in a spec to prove
  per-request D1 round trips, or on the apply batch to prove ordering.

Keep repros inside the worktree. A spec written to prove a bug is
disposable unless it belongs in the suite — say which in the report.

## Verify

A finding survives only with three things: the exact command, the output
it printed, and the output the intent requires. Drop anything not run —
style, naming, and prose concerns belong to code-review's standards axis,
not here. Merge findings that share a root cause. "No verified findings"
is a valid result.

## Report

- **Intent** — the restatement.
- **Findings** — for each verified finding: command, output, how it
  breaks the intent.
- **Dropped** — count per category and why.
