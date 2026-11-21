---
name: pr-review
description: "Review the branch diff before opening a PR — standards and spec axes via two parallel sub-agents — then stamp HEAD. The pr-gate hook blocks gh pr create until this has stamped."
---

# PR review

Review the current branch diff on two axes — **Standards** and **Spec** —
as two parallel sub-agents so they don't pollute each other's context,
aggregate their findings, then stamp HEAD so `.agents/hooks/pr-gate.sh`
lets `gh pr create` through.

## Scope

`git diff origin/dev...HEAD` (three-dot: merge-base to HEAD). One PR = one review;
a new commit invalidates the stamp, so review the final diff.

## Steps

### 1. Pin the diff

`git fetch origin dev`, then `git log origin/dev..HEAD --oneline` and
`git diff origin/dev...HEAD`. Empty diff → stop, nothing to review.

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

### 4. Spawn both sub-agents in parallel

Spawn two review passes in parallel — `run_subagent` with a read-only
profile (`subagent_explore` in Devin) or the harness's equivalent
mechanism; the spec pass only runs when a spec was found in step 2.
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

### 6. Stamp

Only when the report is clean or every finding is accepted:

```bash
git rev-parse HEAD > "$(git rev-parse --git-dir)/code-review-stamp"
```

The stamp is a ran-it receipt, not a quality gate — same trust model as the
comment-sicko stamp. Re-stamp after every new commit.
