---
name: fact-proposal
description: Cardex fact changes — build a structured-patch proposal for owner review instead of editing data files. Use whenever asked to add, update, or remove catalog facts (cards, rates, terms, tags, aliases, card fees).
---

# Fact changes — propose, never write

Facts live in prod D1 and change only through propose→approve→apply ([ADR 0002](../../../docs/adr/0002-maintenance-surface.md)). The write path is the `propose_change` tool on `POST /maintainer` (bearer `MAINTAINER_TOKEN`). Production calls also send `CF-Access-Client-Id` and `CF-Access-Client-Secret` ([ADR 0035](../../../docs/adr/0035-maintainer-service-token.md)). The owner approves in `/admin` and the portal applies in one D1 batch. An agent can propose but never approves or applies, and holds no Workers or D1 API token. Never edit `seed/seed.sql` to change facts (generated snapshot — see cardex-data), never send raw SQL (rejected — the proposal channel would itself become a write path).

## propose_change input

```
{
  "proposed_by": "…",            // optional; ignored — the server stamps "maintainer", proposals cannot be impersonated
  "summary":      "…",           // required, ≤ 500 chars — what changed and why the evidence supports it
  "evidence_url": "https://…",   // required, http(s), ≤ 2048 chars — the issuer page for the fact
  "excerpt":      "…",           // optional, ≤ 4000 chars — verbatim issuer text backing the fact
  "patches":      [ … ]          // 1–50 ops
}
```

Failure returns `{ok:false, error:"invalid_proposal"|"invalid_patch", detail}`; a full pending queue (cap 100) means wait for review, not retry. Success returns `{ok:true, proposal_id, deduplicated, status}` — resubmitting identical content while the twin is in flight — pending or claimed mid-approve — returns that twin's `proposal_id` with `deduplicated: true` instead of a second row (a resubmission after the decision is a new proposal).

Submit with `packages/mcp-worker/src/submit-proposal.ts`. Each file is the JSON above. For production, set `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET` as well as `MAINTAINER_TOKEN`. Omit the two Access variables for local dev. The script sends the Access headers only when both are set.

`CF_ACCESS_CLIENT_ID=<id> CF_ACCESS_CLIENT_SECRET=<secret> MAINTAINER_TOKEN=<token> pnpm --dir packages/mcp-worker exec tsx src/submit-proposal.ts <file.json> [...]`

## Lifecycle tools

While a proposal is `pending` the maintainer surface can still act on it — `list_proposals` (`status?`, `limit?`) and `get_proposal` (`id`) read the queue and the owner's `decision_note`; `amend_proposal` (`id` + the same fields as `propose_change`) replaces content wholesale and is validated like a fresh proposal; `withdraw_proposal` (`id`, `note?`) retracts it — recorded `rejected` under the maintainer identity so the audit row stays and the queue slot frees. Amending or withdrawing a decided or in-flight proposal returns `already_decided`; a fix after a decision is a new proposal, and earlier drafts are not kept.

## Patch shape `{op, table, id, key?, set?}`

`table` must be in `FACT_TABLES` (`packages/mcp-worker/src/maintain.ts`): `cards, card_fees, tags, rates, rate_tags, terms, rate_terms, term_merchants, aliases, alias_tags, alias_cards, search_glosses`. `meta`, `reports`, `proposals`, `search_index_dirty`, `terms_fts`, `clause_family`, `derived_state` are off-limits — ops and derived tables a proposal can never patch. Column names come live from `PRAGMA table_info` — check `packages/mcp-worker/migrations/*.sql` for what exists.

- **insert** — `set` non-empty, must cover every NOT-NULL column. Single-pk tables: `id` fills the pk if `set` omits it; a `set` pk that differs from `id` is rejected. Multi-pk tables — `rate_tags{rate_id,tag_id}`, `rate_terms{rate_id,term_id}`, `term_merchants{term_id,merchant}`, `alias_tags{alias_text,tag_id}`, `alias_cards{alias_text,card_id}` — take their target row entirely from `set`, which must carry every pk column; `id` is only the row label.
- **update** — `set` non-empty, may not touch pk columns. Single-pk tables find the row by `id` (`key` must equal `{pk: id}` if given); multi-pk tables must name the full pk in `key`.
- **delete** — no `set`; row found by `id`/`key` as in update.

`card_fees` also passes the fee/waiver pairing rule at proposal time (ADR 0012): `fee_hkd` NULL = unresearched; `0` only with `waiver_policy = 'not_applicable'`; a nonzero fee cannot claim it. The merged row is checked, so updates must keep the pair consistent, not just the patched columns.

`search_glosses` surfaces fire as substrings of the normalized query (ADR 0023) — curate distinctive surfaces. A short ASCII surface like `fee` would fire inside `coffee`; prefer vocabulary unlikely to appear inside unrelated words, and write `gloss` with the morphological variants term text actually uses (unicode61 has no stemming — `register` does not match `registration`).

Apply is atomic per proposal: duplicate inserts or dangling foreign keys inside one proposal roll the whole thing back at decide time (see `decideProposal`). Patches also write `search_index_dirty` marks on apply: a `terms` patch marks its term doc, a `cards` patch marks every term doc under it (a rename rewrites the embedded `card_name`), and `cards`/`card_fees`/`rates`/`rate_tags`/`alias_cards`/`tags` patches mark the owning card doc(s) (ADR 0015, extended by 0024). Index sync is automatic — never propose against it directly.

## Evidence quality

The owner reviews proposals in `/admin`: one issuer URL + the verbatim `excerpt` beats a long summary. An unverifiable fact is rejected, not held.

## Checking locally

Validation rules are covered by `pnpm test` (`maintain.test.ts`); the `verify-proposal-decided-once` skill proves the decide-once guard when editing `decideProposal`. After owner apply, the next `pnpm export-seed` refresh carries the change into local dev.
