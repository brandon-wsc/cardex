---
name: open-pr
description: "Open a PR for the current branch — the pr-gate hook blocks gh pr create until a no-comments sweep and a review pass have each stamped HEAD, so this walks the sequence: sweep, review, create, then autopilot to merge-ready."
---

# Open a PR

`.agents/hooks/pr-gate.sh` blocks `gh pr create` until two stamps in
`git rev-parse --git-dir` each equal HEAD: `comment-sicko-stamp` and
`code-review-stamp`. This skill walks the sequence that produces them, then
creates the PR.

## Sequence

### 1. Confirm the branch

`git fetch origin dev`, `git log origin/dev..HEAD --oneline`. The branch
should be fresh off latest `dev`, one PR per change — see
`docs/EXECUTION.md` for branch and commit conventions.

### 2. Comment sweep

Run `.agents/skills/no-comments`: it spawns the `comment-sicko` subagent.
When it finishes successfully, stamp HEAD **in the working tree you just
swept** — hooks cannot see your shell's cwd, so stamping is the skill's
job here, same as `code-review` does for itself:

```bash
git rev-parse HEAD > "$(git rev-parse --git-dir)/comment-sicko-stamp"
```

Act on its findings before moving on — accepted kills get fixed or
deleted, not stamped over.

### 3. Review

Run `.agents/skills/code-review` on the default scope (`origin/dev...HEAD`).
When the report is clean or every finding is accepted it stamps HEAD.
Blocking findings → fix, commit, re-run. If the report ends with the
adversarial-review flag, run `.agents/skills/interrogate` and put its
findings — or "no verified findings" — in the PR thread. Advisory: the
gate does not wait on it.

### 4. Stamps expire on every commit

Each stamp is compared to HEAD exactly — a new commit, an amend, or a
rebase invalidates both. Re-run whichever pass went stale; the sweep
re-stamps only by running the comment-sicko subagent again and stamping
the new HEAD, and the review only by re-running `code-review`.

### 5. Create

```bash
gh pr create --base dev --title "type(scope): summary" --body "$(cat <<'EOF'
## Summary
<what + why>

#### Test plan
<checklist>

ADR: <link or N/A>
Breaking: <yes/no>
EOF
)"
```

Title and body conventions, `Closes #N` linking, live-surface evidence,
and the contract gate all live in `docs/EXECUTION.md` §Pull requests —
this skill does not duplicate them.

### 6. Follow to merge-ready

Creating the PR is not the end — hand off to the `autopilot` skill, which
loops on conflicts → comments → CI until the PR is merge-ready, and
reports that state instead of merging. Merging is the owner's job;
autopilot never does it.

## When the gate blocks

`gh pr create` is routed through `.agents/hooks/pr-gate-check.sh`, which
verifies stamps in the working tree the command actually runs in — so it
fails the command with a `pr-gate:` reason on stderr rather than a hook
denial. The reason names the missing or stale stamp — `no-comments` for
`comment-sicko-stamp`, `code-review` for `code-review-stamp`. Run that
pass, then retry `gh pr create`.
