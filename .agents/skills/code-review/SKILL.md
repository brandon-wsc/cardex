---
name: code-review
description: "Review a diff on two axes — Standards and Spec — via two parallel sub-agents. Default scope is the branch diff (origin/dev...HEAD), which is what the pr-gate hook requires stamped before gh pr create; pass another fixed point for an ad-hoc 'review since X'."
---

# Code review

Review a diff on two axes — **Standards** and **Spec** — as two parallel
sub-agents so they don't pollute each other's context, aggregate their
findings, and — when the reviewed range is the branch diff — stamp HEAD so
`.agents/hooks/pr-gate.sh` lets `gh pr create` through.

## Scope

Default: `git diff origin/dev...HEAD` (three-dot: merge-base to HEAD). A
caller may pass another fixed point — commit, branch, tag — for an ad-hoc
review (`git diff <point>...HEAD`); that mode reports findings but does not
stamp, since the gate only accepts a review of the full branch diff.

## Steps

### 1. Pin the diff

`git fetch origin dev`, then `git log <point>..HEAD --oneline` and
`git diff <point>...HEAD`. Confirm `<point>` resolves
(`git rev-parse <point>`) and the diff is non-empty — a bad ref or empty
diff fails here, not inside two sub-agents.

### 2. Find the spec

In order: `Closes #N` / `#N` in commit subjects or the branch slug →
`gh issue view N`; a spec doc under `docs/`; else ask the caller. No spec →
skip the spec sub-agent and note it in the report.

### 3. Standards sources

`AGENTS.md` hard boundaries + working agreements, `docs/EXECUTION.md`,
the touched packages' `AGENTS.md`, `docs/PRD.md` if behavior changed.
On top of whatever the repo documents, the smell baseline below always
applies, under two rules:

- **The repo overrides.** A documented standard wins; where it endorses
  something the baseline would flag, suppress the smell.
- **Always a judgement call.** Each smell is a labelled heuristic, never a
  hard violation. Skip anything tooling already enforces.

Each smell reads *what it is* → *how to fix*; match it against the diff:

- **Mysterious Name**: a name doesn't reveal what it does or holds. → rename it; if no honest name comes, the design's murky.
- **Duplicated Code**: the same logic shape in more than one hunk or file. → extract the shared shape, call it from both.
- **Feature Envy**: a method reaches into another object's data more than its own. → move the method onto the data it envies.
- **Data Clumps**: the same fields/params keep travelling together. → bundle them into one type, pass that.
- **Primitive Obsession**: a primitive or string standing in for a domain concept. → give the concept its own small type.
- **Repeated Switches**: the same `switch`/`if`-cascade on the same type recurs. → polymorphism, or one map both sites share.
- **Shotgun Surgery**: one logical change forces scattered edits across files. → gather what changes together into one module.
- **Divergent Change**: one file is edited for several unrelated reasons. → split so each module changes for one reason.
- **Speculative Generality**: abstraction or params added for needs the spec doesn't have. → delete it; inline back until a real need shows.
- **Message Chains**: long `a.b().c().d()` navigation the caller shouldn't depend on. → hide the walk behind one method.
- **Middle Man**: a function or class that mostly just delegates onward. → cut it, call the real target direct.
- **Refused Bequest**: an implementer that ignores or overrides most of what it inherits. → drop the inheritance, compose.
- **Request-Time Derived State**: a read path recomputes over corpus-scale data whose inputs change through a write path or the clock — not per request. The hunk can look clean (indexed query, correct output) and still be wrong: per-request cost must scale with the request's own selectivity, never with corpus size. → materialize at write/reconcile time; the read path does bounded indexed lookups ([ADR 0026](../../../docs/adr/0026-materialized-clause-family.md) is the worked example).

### 4. Spawn both sub-agents in parallel

Spawn two review passes in parallel via the harness's read-only
sub-agent mechanism (`run_subagent` with the `subagent_explore`
profile in Devin; a read-only agent via the Agent tool in Claude Code);
the spec pass only runs when a spec was found in step 2.
Sub-agents don't inherit repo docs — inline what they need.

**Standards prompt** carries: the diff command and commit list; the
standards-source file paths (they can read them); the smell baseline above
pasted in full. Brief: "(a) every place the diff violates a documented
standard — cite the file and the rule; (b) any baseline smell — name it,
quote the hunk. Documented-standard breaches can be hard violations;
baseline smells are always judgement calls, and a documented repo standard
overrides the baseline. Skip anything tooling enforces. Under 400 words."

**Spec prompt** carries: the diff command and commit list; the fetched spec
contents or issue URL. Brief: "(a) requirements the spec asked for that are
missing or partial; (b) behaviour in the diff that wasn't asked for (scope
creep); (c) requirements that look implemented but where the implementation
looks wrong. Quote the spec line for each finding. Under 400 words."

### 5. Aggregate

Report under `## Standards` and `## Spec` headings, verbatim or lightly
cleaned — do **not** merge or rerank: a change can follow every standard
yet implement the wrong thing, or nail the spec while breaking conventions;
separate axes stop one masking the other. End with a one-line summary:
findings per axis and the worst issue within each axis. A change that
weakens a hard boundary or misses the spec is blocking — fix before
stamping.

**Adversarial trigger — advisory, never blocking.** Both axes above are
read-only: a lifecycle, sequencing, or per-request-cost bug can be
invisible in a correct-looking diff. When the diff touches
`packages/mcp-worker/src/` or `packages/mcp-worker/migrations/`, end the
report with
`adversarial review triggered — run .agents/skills/interrogate`. The
stamp does not wait on it — same posture as audit-gate and money-scan
(ADR 0010/0013).

### 6. Stamp — branch-diff mode only

Only when the reviewed range was `origin/dev...HEAD` and the report is
clean or every finding is accepted:

```bash
git rev-parse HEAD > "$(git rev-parse --git-dir)/code-review-stamp"
```

The stamp is a ran-it receipt, not a quality gate — same trust model as the
comment-sicko stamp. The hook compares the stamp to HEAD exactly, so any
new commit — including an amend or a rebase — requires re-running the
review.
