---
name: pr-review
description: "Review the branch diff before opening a PR — standards and spec axes — then stamp HEAD. The pr-gate hook blocks gh pr create until this has stamped."
---

# PR review

Review the current branch diff on two axes, report findings, then stamp
HEAD so `.agents/hooks/pr-gate.sh` lets `gh pr create` through.

## Scope

`git diff dev...HEAD` (three-dot: merge-base to HEAD). One PR = one review;
a new commit invalidates the stamp, so review the final diff.

## Steps

1. Pin the diff: `git merge-base dev HEAD`, `git log dev..HEAD --oneline`,
   `git diff dev...HEAD`. Empty diff → stop, nothing to review.
2. Find the spec, in order: `Closes #N` / `#N` in commit subjects or the
   branch slug → `gh issue view N`; a spec doc under `docs/`; else ask the
   caller. No spec → skip the spec axis and say so.
3. Standards axis — check the diff against `AGENTS.md` hard boundaries,
   `docs/EXECUTION.md` conventions, the package `AGENTS.md` files, and
   `docs/PRD.md` if behavior changed. Repo rules win over generic style
   opinions; skip anything tooling already enforces.
4. Spec axis — does the diff do what the spec asked, no more and no less?
   Flag scope escapes and missing requirements.
5. Report findings by severity. A change that weakens a hard boundary or
   misses the spec is blocking — fix before stamping.
6. Stamp only when the report is clean or every finding is accepted:

   ```bash
   git rev-parse HEAD > "$(git rev-parse --git-dir)/code-review-stamp"
   ```

   The stamp is a ran-it receipt, not a quality gate — same trust model as
   the comment-sicko stamp. Re-stamp after every new commit.

For deep diffs, fan the two axes out to parallel sub-agents and aggregate
their reports — the reviewer still reports and stamps in steps 5–6.
