# Agent skills

Repo-local skills. Procedures every task needs live in `AGENTS.md`; a
skill here owns one branch-specific procedure, triggered by its
`description`.

Notes that don't belong in a `SKILL.md` — provenance, why a fork
exists — live in this file so agents don't pay context for them.

## Claude-compatible bridge

`.claude/skills/<name>` is a relative symlink back to each skill here so
Claude Code discovers the same files; Devin also imports `.claude/skills`
when `read_config_from.claude` is on. `.claude/agents/comment-sicko.md`
is the same bridge for Claude Code's subagent directory. `.agents/` stays
the source of truth — add or rename the source first, then update the
symlink.

## Adapted skills

### `code-review` ← [Matt Pocock](https://www.mattpocock.com/)'s [`mattpocock/skills`](https://github.com/mattpocock/skills) (`skills/engineering/code-review`)

His: the two-axis Standards/Spec structure, the Fowler smell baseline,
the parallel sub-agent prompts.

Ours: the fixed `origin/dev` base ref, GitHub-issue spec discovery, and
the `code-review-stamp` step that `pr-gate.sh` requires.

Why adapted, not installed: the upstream skill is repo-agnostic — it
asks for a fixed point this repo has already chosen (`origin/dev`), and
discovers the spec through `docs/agents/issue-tracker.md`, a wiring doc
his `setup-matt-pocock-skills` writes and this repo doesn't carry.
Upstream is also wired to satisfy no gate; here a review that doesn't
stamp leaves `gh pr create` blocked. Forking let the skill answer both
and stay one file, at the cost of tracking upstream improvements by
hand — acceptable while this is the only adapted skill.
