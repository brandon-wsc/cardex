# ADR 0022 — Per-function CRAP risk gates merges

- **Status:** Accepted
- **Date:** 2026-11-24
- **Amends:** —
- **Supersedes:** —

## Context

`pnpm crap` has shipped as a local report: [`scripts/crap-report.mjs`](../../scripts/crap-report.mjs) joins ESLint modified `complexity` (run at max:0 so every function reports, `eslint-disable`d ones included via `suppressedMessages`) with istanbul statement coverage inside each function body, scoring `comp²·(1−cov)³ + comp` — the CRAP / Change Risk Anti-Patterns metric. TESTING.md named `--max 30` the customary fail line, but no workflow ran it, so the line had no teeth. The `score_candidates` pipeline drifted to comp 40 and its per-term-kind evaluation callback to comp 51 behind `eslint-disable` comments, and an uncovered `termSearchDeps` wiring closure sat at CRAP 42.

ADR 0013 keeps the money-math scan advisory because it is a name-matched heuristic — false positives would train reviewers to ignore a red gate. CRAP is not a heuristic: complexity and coverage are mechanical counts, so a threshold is a fact about the diff, not a judgment call. TESTING.md's principle already carves out the boundary — no repo-wide coverage-percentage floor, but per-function use is fine.

## Decision

1. A `crap` job in `ci.yml` runs `pnpm crap` at the default `--max 30` on every PR — the job creates an empty `packages/site/dist` first, since the vitest pool only needs the `assets.directory` to exist (specs inject a stub `ASSETS` binding; ADR 0004). The real `astro check` + `astro build` gate lives in the `site` job. Any `packages/mcp-worker/src` function over CRAP 30 fails the check — `demo.ts`/`smoke.ts` are carved out (scripts, not shipped paths; coverage cannot join them), and a function the coverage join misses scores at worst case rather than exempting.
2. The two functions that could never pass — `scoreCandidates` (comp 40) and its term-evaluation callback (comp 51), both ~95% covered so the score was the complexity itself — were decomposed: `resolveScoreSpend`, `resolveScoreScope`, `loadScoreRates`, `loadScoreTerms`, `calcBaseRebate`, `scoreRate`, `candidateRow`, `addAliasSpendTagsAndCardScope`, `pushCondition`, `inWindow`, and `evalTerm` dispatching to per-kind evaluators in `TERM_EVALUATORS` (`cap`, `exclusion`, `min_spend` via `voidRebateIfGateUnmet`, `merchant_list`, `fx_fee`, `settlement`, settleable-default). Each piece sits under the lint cap or carries a scoped `eslint-disable` with a reason; behavior is unchanged — the PRD-sourced spec suite is the net.
3. `termSearchDeps`'s binding wiring is spec-covered, so the rerank closure no longer sits uncovered at CRAP 42.

## Consequences

- A function over comp ~30 fails CI at any coverage — CRAP's floor is the complexity itself — and a complex function must also be exercised to stay under. The eslint cap (6) remains the goal; 30 is the ceiling on how bad a suppressed function may get.
- A function the complexity/coverage join misses is scored at worst case (`cov` 0) rather than exempted — the gate fails closed on instrumentation drift, not open. The join itself was also fixed here: it read `.col` where istanbul emits `.column`, silently dropping boundary-line statements and single-line functions from coverage.
- `decideProposal` sits at 29.5 — under the line today, first to trip if it grows. That is the gate working, not a license to carve out an exception; the fix is the same split.
- Coverage is still not a repo-wide gate (TESTING.md stands): only under-tested *complex* functions can fail.
