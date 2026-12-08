# TapClause — PRD

Status: Draft v0.6 · Owner: Brandon · Last updated: 2026-12-07

TapClause is a pair: a **playbook** that teaches a personal agent how to reason about Hong Kong credit cards, and a **facts backend** — a Cloudflare Worker in `packages/mcp-worker`, a public remote MCP endpoint backed by D1. The playbook ships in `skills/tapclause` ([ADR 0001](adr/0001-product-shape.md)); this document specifies the backend and its contract. Query data is a generated export of the prod D1 facts in `seed/seed.sql` — verified rows carry a real `source_url` and `last_verified_at`; rows still being researched are flagged `illustrative` and must not be cited as issuer terms.

---

## 1. Problem & Goal

Personal agents get asked "which card for this spend". Today they guess, or they scrape — and what they scrape in Hong Kong is affiliate-ranked comparison content and issuer T&C PDFs: biased toward commission, and easy to parse wrong.

**Goal:** an agent installs a playbook (what to check: registration requirements, foreign-currency fees, caps, exclusions, effective windows) backed by a public facts endpoint it can query mid-conversation. Facts from TapClause; judgment stays with the caller ([ADR 0001](adr/0001-product-shape.md)).

**Non-goal:** telling anyone which card to get.

## 2. Callers & Context

Callers are **anyone's** personal agents. One playbook, three ways in:

| Caller | Context | How it reaches TapClause |
|---|---|---|
| **Harness agent** | Installs `skills/tapclause` into its agent | Remote MCP at `/mcp` |
| **Web chatbot** | Claude / ChatGPT / Gemini / Grok — user adds a connector or custom app | Remote MCP — public, unauthenticated ([ADR 0001](adr/0001-product-shape.md)) |
| **Anything else** | Can read the playbook but connect nothing | Pasteable playbook text — degraded but still useful |

The endpoint is public read-only: no accounts, no tokens. Writes live on two authenticated surfaces — `/maintainer` for the maintenance agent (proposals only) and `/admin` for the owner (approvals) — never on the public path ([ADR 0002](adr/0002-maintenance-surface.md)).

### Suggest → confirm

TapClause never sees a wallet. The flow the playbook teaches:

1. The caller asks TapClause which cards and rates apply to a spend (`resolve_alias`, `lookup_rates`).
2. The caller suggests candidate cards to its user; the user confirms which they hold.
3. The caller scores the confirmed set via `card_ids`, or scans the catalog for the unheld comparison.

Wallet state lives in the caller's memory. TapClause stores none of it ([ADR 0001](adr/0001-product-shape.md)).

### Design implications

- Every list tool takes `limit` (default 5, max 100, clamped).
- Records carry ids so the next call can be `get_card` / `get_term`.
- Every payload carries `provenance` and `seed_as_of`, so a caller knows how stale an answer could be. `provenance` is computed per payload from the returned records — see §4 — and each rate and term row carries its own `source_url`, `last_verified_at`, and `illustrative` flag ([ADR 0005](adr/0005-record-provenance.md)).

## 3. Data Model

Language is in [`CONTEXT.md`](../CONTEXT.md). This section is the v1 data model; the physical tables are in [`packages/mcp-worker/migrations`](../packages/mcp-worker/migrations/).

### 3.1 Records

| Record | Fields | Notes |
|---|---|---|
| **Tag** | `id`, `label`, `kind` | Canonical spend class. `kind` is `channel` or `category`. Tags overlap |
| **Card** | `id`, `name`, `issuer`, `network` | A product, not someone's plastic |
| **Rate** | `id`, `card_id`, `kind`, `value`, `unit`, `tag_ids`, `term_ids`, `exclusive_group`, `priority` | `kind` is `rebate_percent` or `points`. `value` + `unit` preserve the published figure and its unit (e.g. `4` + `hkd_per_mile`, `2` + `points_per_hkd`) — never a normalized bare float. Rates sharing an `exclusive_group` never stack on one spend — the caller keeps the single applicable row with the best `priority` (1 is highest precedence, modelling issuer precedence clauses such as MMPOWER's fixed tier order). Rows tied on `priority` still cannot stack; the caller chooses among them (highest `calculated_rebate_hkd` is the sane pick). `exclusive_group` NULL means the rate belongs to no set — it can stack with grouped and ungrouped rows alike. `priority` orders rows inside a group only and is NULL for ungrouped rates |
| **Term** | `id`, `card_id`, `kind`, `text`, `source_url`, `last_verified_at`, `effective_from`, `effective_to`, kind fields | Kinds are audited against real issuer mechanics ([term-kind-audit.md](term-kind-audit.md)): `cap`, `exclusion`, `fx_fee`, `min_spend`, `registration_required`, `channel`, `mcc`, `quota`, `merchant_list`, `geo`, `targeted`, `eligibility`, `settlement`. Kind fields are sparse: `cap_hkd`, `threshold_hkd` (min_spend), `quota_n`, `register_by`, `post_within_days`, `anchor` + `anchor_days` (rolling windows), `period`, `exclusion_key`, `ccy_scope`. `merchant_list` members live in `term_merchants`. `ccy_scope` (`non_hkd` \| `hkd_outside_hk` \| `local_hkd`) names the settlement class a currency-scoped kind talks about. On `settlement` it is the class the spend must settle in (`NULL` defaults to `non_hkd`, the foreign-currency-rebate case). On `fx_fee` it is the class that triggers the fee: `hkd_outside_hk` prices the ~1% cross-border charge issuers pass through on HKD bills at merchants outside Hong Kong, while `non_hkd`/unset prices a non-HKD bill — the pre-scope behavior |
| **Card fee** | `id`, `card_id`, `kind`, `fee_hkd`, `waiver_policy`, `waiver_source_url`, `text`, `source_url`, `last_verified_at`, `effective_from`, `effective_to` | A charge on the card itself — a record, not a rate condition, so it lives in `card_fees`, not `terms` ([ADR 0012](adr/0012-card-fees.md)). `kind` is `annual`. `fee_hkd` NULL means a fee exists but the amount is unresearched; `0` pairs with `waiver_policy` `not_applicable`. `source_url` cites the fee (issuer KFS/tariff); `waiver_source_url` cites the waiver claim — a community post is acceptable there. Fee rows never enter `score_candidates` math; the caller combines them with scoring itself |
| **Alias** | `text`, `tag_ids`, `card_ids`, `issuers`, `networks` | Free text → those refs. Tag/card mappings live in D1 (`alias_tags`, `alias_cards`); issuer/network mappings live in `src/aliases.ts` — both sets are near-closed, so one file keeps the whole map reviewable. Values are canonical strings matching `cards.issuer` / `cards.network`. Any side may be empty |
| **Report** | `id`, `target_id`, `field`, `claimed_value`, `evidence_url`, `note`, `reported_at` | Quarantine table. Query tools never read it; only the maintenance loop does |

`period` vocabulary observed in the wild (open string, not an enum): `statement_month`, `statement_cycle`, `calendar_month`, `promo_period`, `promo_phase`, `event_date`, `rolling_window`, `per_transaction`, `none`.

`waiver_policy` vocabulary (closed enum): `not_applicable` (the fee is 0), `first_year`, `spend_threshold`, `conditional` (other issuer-published conditions, e.g. relationship balance), `on_request` (community-reported), `none_known` (researched, no waiver found), `unknown` (not researched). Nuance goes in the row's `text`, never in new values. An unresearched card has no fee row at all — coverage is three-state: absent row = not researched; `fee_hkd = 0` + `not_applicable` = verified no-fee; `waiver_policy = 'unknown'` = fee known, waiver unchecked ([ADR 0012](adr/0012-card-fees.md)).

### 3.4 Language of facts

Fact fields are English-canonical ([ADR 0003](adr/0003-facts-language.md)). Non-English coverage lives in the lookup layer: `aliases` maps zh merchant, nickname, and spend-word text to tags and cards; `ISSUER_ALIASES`/`NETWORK_ALIASES` map zh issuer and network names; `term_merchants` holds one row per known name form of a whitelist member; `search_glosses` maps zh surfaces to English retrieval tokens for `search_terms` ([ADR 0023](adr/0023-search-terms-query-expansion.md)). The caller renders the end-user's language — payloads stay English.

### 3.2 What a rate does not include

The rate row does not embed the term body. The caller follows `term_ids` with `get_term`. That keeps `lookup_rates` small.

### 3.3 Effective windows

Rates, terms, and card fees carry `effective_from`/`effective_to` — promo uplifts expire at rate level in the wild ([audit §c](term-kind-audit.md)). The window bounds and `as_of` are Hong Kong business dates: whole `YYYY-MM-DD` calendar dates in `Asia/Hong_Kong`, not UTC instants or caller-local datetimes ([ADR 0033](adr/0033-business-dates.md)). Other date-only fact values, including `register_by`, `last_verified_at`, and `seed_as_of`, use the same business-date calendar. Rate and term rows are filtered by `as_of` (default: the current Hong Kong business date) in list and score tools; an `as_of` carrying a time or offset is `invalid_date`. `effective_to` NULL is open-ended. `get_card` and `get_term` by id return the record regardless — an explicit fetch is for auditing, not filtering. A stale seed degrades to fewer answers, not wrong ones ([ADR 0001](adr/0001-product-shape.md)). Event timestamps such as `created_at`, `decided_at`, and `reported_at` remain UTC ISO8601 instants.

## 4. Tools

Shared envelope on every success and failure:

```json
{ "provenance": { "kind": "synthetic-seed" | "mixed-seed" | "cited-seed", "illustrative": true | false, "note": "…" }, "seed_as_of": "2026-10-31" }
```

`provenance` is computed per payload, not a fixed constant. A rate or term record is **verified** when `source_url` is a real URL — anything but the seed placeholder host `example.invalid` — and `last_verified_at` is set; every other record is `illustrative: true`. `last_verified_at` is a Hong Kong business date, not a UTC timestamp. The envelope summarizes the fact records the payload returned: `cited-seed` (`illustrative: false`) when all are verified, `mixed-seed` (`illustrative: true`) when some are, and `synthetic-seed` (`illustrative: true`) when all are — or when the payload carries no fact records at all (errors, empty pages, tag and alias lists, report acknowledgements). The per-record `illustrative` flag is the truth; the envelope is the summary. `note` is a caller-facing caveat describing the page's verification state — descriptive prose, not a machine-readable code; `kind` and `illustrative` carry the contract. `get_guide` is the single static-knowledge exception: it reads curated git-backed Guides without touching D1, so it omits `provenance` and `seed_as_of` and instead reports each guide's `last_reviewed_at` Hong Kong business date and a domain-mechanics `note` ([ADR 0037](adr/0037-domain-guides-sot.md)).

`limit` above 100 is clamped. The payload echoes `limit_requested` and `clamped: true`. `limit` below 1 is `invalid_limit`. Omitted `limit` becomes 5. There is no offset by design — the catalog is small, and follow-up reads are by `id`.

Tool inputs are strict objects: an unrecognized key (`tag` instead of `tag_id`, `cards` instead of `card_ids`) is a protocol-level `InvalidParams` error, never a silently dropped filter. The error names the rejected keys and lists the valid ones.

| Tool | Input | Returns |
|---|---|---|
| `lookup_rates` | `tag_id?`, `card_ids?: string[]`, `issuer?`, `as_of?`, `limit?` — at least one of `tag_id` / `card_ids` / `issuer` is required | Matching rates, all filters AND. Each row: rate id, card id and name, issuer, kind, value, unit, tag ids, term ids, `effective_from`, `effective_to` (§3.3 — `null` is open-ended), `exclusive_group`, `priority`, `source_url`, `last_verified_at`, `illustrative`. `total` is the pre-limit count. The payload echoes the applied filters as `filters: { tag_id, card_ids, issuer, issuer_canonical, as_of }`. `issuer` compares against the canonical `cards.issuer` string (normalized) or resolves through the issuer alias map via the same `aliasHits` rule as `resolve_alias` — exact, or either-contains when both sides are ≥2 characters — never catalog-wide substring; `issuer_canonical` lists the canonical issuer names the input resolved to. Unknown `tag_id` → empty page plus `unknown_tag_id` |
| `get_card` | `id` | One card, all its rate rows in the `lookup_rates` shape — including out-of-window rows, whose `effective_from`/`effective_to` dates are what mark them as expired (§3.3) — the term ids those rates cite, and `fees`: the card's `card_fees` rows inline, each carrying `illustrative` and folded into the payload's `provenance` (§3.1; returned regardless of window, like the rate rows). Unknown id → `not_found` |
| `get_term` | `id` | One term. Unknown id → `not_found` |
| `list_tags` | `limit?` | Tag id + label |
| `resolve_alias` | `query`, `limit?` | Each hit: the alias text, tag ids, card ids, issuers, networks. DB aliases and the code-side issuer/network maps are merged by alias text. No hit → `matches: []`. Match is normalized (trim, lowercase, collapsed spaces): exact, or either string contains the other when both are at least 2 characters |
| `search_terms` | `query`, `as_of?`, `card_id?`, `limit?`, `detail?: "terms" \| "candidates"`, `min_similarity?` | Semantic Term discovery ([ADR 0014](adr/0014-semantic-term-search.md)): the query is first **expanded** with curated vocabulary — `search_glosses` surfaces and card/tag aliases found in the query resolve to English retrieval tokens appended to the query text that both retrieval arms see ([ADR 0023](adr/0023-search-terms-query-expansion.md)); a failed lookup degrades to the raw query with a logged error. The expanded query is embedded and tokenized; candidates are the nearest term vectors **fused** (reciprocal rank fusion, k=60) with a lexical FTS5 arm over a D1-derived index whose documents add curated card and tag-path aliases ([ADR 0018](adr/0018-search-terms-lexical-arm.md)). Every candidate is revalidated against D1 — `card_id` scope and the `as_of` window are enforced at hydration, and ids that fail (deleted, expired, another card's) echo as `dropped_ids`. Surviving terms are then grouped into *clause families* — terms on **different cards** whose normalized wording overlaps (Jaccard ≥ 0.45 over signature tokens: case, card name, digits, and punctuation removed) **and** which agree on every fact column (`kind`, `cap_hkd`, `threshold_hkd`, `quota_n`, `register_by`, `post_within_days`, `anchor`, `anchor_days`, `period`, `exclusion_key`, `ccy_scope`) and on the number tokens in `text` share a family; the field agreement is a hard gate — similarity alone never merges ([ADR 0019](adr/0019-search-terms-clause-family.md), gated by [ADR 0020](adr/0020-search-terms-gated-clause-family.md)). The partition is **materialized** in `clause_family` — rebuilt on each applied proposal and on the scheduled reconcile from the terms active at rebuild time, so a term inactive at the last rebuild has no row and is its own family ([ADR 0026](adr/0026-materialized-clause-family.md)). One representative per family is returned — the member earliest in the fused order — and each returned row carries `sibling_term_ids`: every other active same-family term id, sorted by id, regardless of `card_id` scope or whether it was retrieved. Listed members are filtered exactly by the request's `as_of` window, but family membership is the current-corpus partition — under a non-default `as_of` the grouping is best-effort, not the partition that date's corpus would have implied ([ADR 0026](adr/0026-materialized-clause-family.md)). `limit` counts representatives and `total` counts families that survived revalidation — `total` exceeding the returned count means more families exist than the page shows — a survival count, never a relevance estimate — so callers cover enumeration breadth with a higher `limit`, up to `total`; grouping re-ranks only — no term is removed from the answer, and callers fan out siblings with `get_term`. Default `detail: "terms"` returns the rows in the `get_term` shape plus `similarity` and `sibling_term_ids`; `"candidates"` returns `{term_id, card_id, kind, similarity, sibling_term_ids}` pointers for a follow-up `get_term`. `similarity` is the dense score only — a retrieval signal, never a fact, confidence measure, or applicability claim; lexical-only hits carry `similarity: null`, and no calibrated cutoff exists. `min_similarity` (0–1) is a caller-side filter on that score applied before hydration: sub-floor ids — including lexical-only ids, which have no score — are removed and are not echoed in `dropped_ids`. A failed or empty lexical arm degrades to a dense-only answer. An empty answer means nothing survived revalidation, not that no such term exists. Unknown `card_id` → empty page plus `unknown_card_id` |
| `search_cards` | `query`, `as_of?`, `issuer?`, `tag_id?`, `limit?`, `detail?: "cards" \| "candidates"`, `min_similarity?` | Semantic Card discovery ([ADR 0024](adr/0024-card-discovery.md)): the query is embedded and matched against per-card summary docs — derived text built from the card's name, issuer, network, fee and waiver phrase, rate values on tag labels, and `alias_cards` surfaces — held in the same `cardex-terms` index under `doc_kind="card"`; retrieval is a single dense arm (no lexical arm, no expansion dependency). `issuer` (alias-resolved as in `lookup_rates`) and `tag_id` scopes plus the `as_of` window — the card must carry at least one in-window rate — are enforced at D1 hydration; hits that fail revalidation echo as `dropped_ids`, and `doc_kind` is re-verified so term docs never surface here nor card docs in `search_terms`. `detail: "cards"` (default) returns the `get_card` shape plus `matched_evidence` and `fact_counts`; `"candidates"` returns `{card_id, similarity, matched_evidence}` pointers. `matched_evidence.matched_term_ids` echoes the same query's term hits belonging to the card — evidence of *why* it surfaced, never a vote in ranking. `similarity` is a raw retrieval signal; `min_similarity` is a caller-side floor. A failed soft-dep arm (expansion lookup, evidence query) degrades with `degraded_arms` echoed — a degraded path still runs D1 revalidation |
| `score_candidates` | `amount_hkd` or `amount`, `currency?`, `tag_ids?`, `card_ids?`, `alias?`, `merchant?`, `merchant_outside_hk?`, `assumptions?`, `as_of?`, `limit?` | One row per matching rate. See §5 |
| `get_guide` | `slug?` | Curated Hong Kong credit-card domain guides ([ADR 0037](adr/0037-domain-guides-sot.md)). Omitted `slug` returns `{ ok: true, guides, note }` listing each guide's `slug`, `title`, `summary`, `keywords`, `related_term_kinds`, `last_reviewed_at`, and `url`. Provided `slug` returns `{ ok: true, guide: { slug, title, summary, keywords, related_term_kinds, last_reviewed_at, url, body }, note }` where `body` is the Markdown without YAML frontmatter. Unknown `slug` → `{ ok: false, error: "not_found", valid_slugs }` (with `isError: true`). Pure static read from `skills/tapclause/references/*.md` — zero D1 queries, no `provenance`/`seed_as_of` |
| `report_issue` | exactly one of `card_id` / `rate_id` / `term_id`, `field`, `claimed_value`, `evidence_url?`, `note?` | `{ ok: true, report_id }`. Writes only to the reports table. There is no public read-back tool |

Failures are `{ ok: false, error, detail? }` plus the same provenance. They are not a thrown stack. A failure payload also sets the MCP `isError` flag, so a caller that only checks the protocol layer still sees the call failed. Partial successes — `ok: true` payloads carrying flags such as `unknown_tag_id`/`unknown_tag_ids` or `unmatched_checked_exclusions`, or an empty page — do **not** set `isError`: the tool answered, and the flag is part of the answer.

`report_issue` asks for evidence (`evidence_url`) and its description tells callers not to include personal data. It is a suggestion box that feeds the maintenance loop — never a write path to facts ([ADR 0001](adr/0001-product-shape.md)).

Public intake is bounded. `evidence_url`, when present, must be an `http:`/`https:` URL of at most 2048 characters — the admin portal renders it as a link, so other schemes are rejected rather than stored. Free text is capped: `field` ≤ 100, `claimed_value` ≤ 500, `note` ≤ 2000 characters. Volume is capped too: at most 500 reports in a rolling 24-hour window — over the cap is `invalid_report` until triage drains the queue.

## 5. score_candidates

Inputs:

- `amount_hkd` or `amount` — exactly one is required and must be a finite number > 0, else `invalid_amount`. `amount_hkd` is already in HKD; `amount` is denominated in `currency` ([ADR 0006](adr/0006-score-currency.md)).
- `currency` — an ISO 4217 three-letter code, normalized to upper case. Absent means the caller asserted nothing about billing currency; the spend is still treated as HKD units. A value that is not three letters → `invalid_currency`. `assumptions.hkd_per_foreign_unit` — HKD per one unit of `currency`; required when `amount` is given with a non-HKD `currency`, else `missing_fx_rate`. The spend converts as `amount × rate`, rounded half-up to cents, before any scoring. `amount_hkd` with a non-HKD `currency` means the caller converted the amount itself.
- `card_ids?` — restricts scoring to those cards. This is the held-set path after the user confirms their wallet; TapClause never learns why the set was chosen. Alias hits contribute their `card_ids` to the same scope.
- Tags come from `tag_ids` and from `alias` (via the same match as `resolve_alias`). No tags at all → `missing_spend`, or `unmapped_merchant` when `merchant` was passed — that failure echoes the merchant and lists `valid_tag_ids`, so the caller can ask its user to classify the spend; TapClause never guesses the category from the merchant name. Resolved tag ids that do not exist are echoed as `unknown_tag_ids` — the call still scores the tags that resolved, and an all-unknown list returns `ok` with empty `candidates`. Same ok-plus-flag contract as `lookup_rates`' `unknown_tag_id`.
- `as_of` — filters windowed terms. A Hong Kong business date; default the current Hong Kong business date.
- `merchant?` — a merchant name to check `merchant_list` whitelists against. Members carry every known name form (en/zh), so the caller passes the name as the user said it. A hit clears the term; a miss keeps it unknown (a fuzzy match can prove membership, never non-membership). The payload echoes `merchant_checked`.
- `merchant_outside_hk?` — the caller asserts the merchant is located or registered outside Hong Kong (an overseas site settling in HKD counts). With `currency` it derives the transaction's settlement class, which `settlement` and `hkd_outside_hk`-scoped `fx_fee` terms are evaluated against; the payload echoes it. It says nothing about `merchant_list` whitelists — a name and a location are different assertions.
- `assumptions.month_to_date_rebate_hkd` — rebate already earned this period, used only to apply a cap.
- `assumptions.month_to_date_spend_hkd` — eligible spend already made this period, used only to check cumulative `min_spend` gates.
- `assumptions.hkd_per_point` — how the caller values one unit (point or mile) of a `points` rate's `unit`.
- `assumptions.checked_exclusions` — keys the caller asserts do **not** apply. Clears any term by `<kind>:<term id>` (and plain `exclusion_key` for exclusions). Keys that matched no scored term are echoed on the envelope as `unmatched_checked_exclusions`.

The transaction's *settlement class* derives from `currency` and `merchant_outside_hk`: `non_hkd` on a non-HKD bill, `hkd_outside_hk` on an `HKD` bill with `merchant_outside_hk` `true`, `local_hkd` on an `HKD` bill with `false`. The class is undetermined when `currency` is absent, and `HKD` with the flag unset leaves it ambiguous between the two HKD classes. Currency-scoped kinds compare the term's `ccy_scope` against the classes the transaction could be.

All scoring arithmetic is exact decimal math over BigInt rationals ([ADR 0011](adr/0011-decimal-scoring.md)) — IEEE-754 doubles cannot express `0.1` or a `.xx5` midpoint, so binary float would mis-round boundary cases and mis-judge threshold comparisons. Reported money (`calculated_rebate_hkd`, the echoed `amount_hkd`) is rounded half-up to cents at the boundary; comparisons and subtractions never see float error. Non-finite numeric input (`NaN`, `Infinity`) in the spend or `assumptions` is `invalid_amount`; a non-finite `hkd_per_foreign_unit` is `missing_fx_rate`.

For each matching rate:

| Situation | What the row does |
|---|---|
| `rebate_percent` | `calculated_rebate_hkd = amount × value / 100` |
| `points` and `hkd_per_point` is set | `calculated_rebate_hkd` computed per the rate's `unit` (e.g. `amount × value × hkd_per_point` for `points_per_hkd`; `amount / value × hkd_per_point` for `hkd_per_mile`) |
| `points` and `hkd_per_point` is absent | `calculated_rebate_hkd: null`. `unknown_exclusions` includes `points_value` |
| Cap term, month-to-date **absent** | Do not clamp. `unknown_exclusions` includes `cap_remaining:<term id>` |
| Cap term, month-to-date **present** | Clamp to `max(0, cap_hkd − month_to_date)` |
| Cap term, `cap_hkd` unset | Do not clamp. `unknown_exclusions` includes `cap:<term id>` |
| `min_spend`, `per_transaction`, amount **below** `threshold_hkd` | `calculated_rebate_hkd: null`. `failed_terms` includes `min_spend_unmet:<term id>` |
| `min_spend`, `per_transaction`, amount meets threshold | Cleared silently |
| `min_spend`, cumulative, `month_to_date_spend_hkd` **absent** | `unknown_exclusions` includes `min_spend:<term id>` |
| `min_spend`, cumulative, spend + amount **below** threshold | `calculated_rebate_hkd: null`. `failed_terms` includes `min_spend_unmet:<term id>` |
| `min_spend`, cumulative, spend + amount meets threshold | Cleared silently |
| `merchant_list`, `merchant` **absent** | `unknown_exclusions` includes `merchant_list:<term id>` |
| `merchant_list`, `merchant` hits a whitelist member | Cleared silently |
| `merchant_list`, `merchant` misses all members | Still `unknown_exclusions` — a miss proves nothing. `merchant_checked` echoes the input |
| `fx_fee` scoped `S` (`NULL` = `non_hkd`), transaction cannot be class `S` | Cleared silently — this billing pattern cannot trigger the fee |
| `fx_fee` scoped `S`, transaction is or could be class `S` | `unknown_exclusions` includes `fx_fee:<term id>` — there is no numeric fee field to deduct, so the caller costs it |
| `settlement` scoped `S` (`NULL` = `non_hkd`), class undetermined | `unknown_exclusions` includes `settlement:<term id>` |
| `settlement` scoped `S`, transaction cannot be class `S` | `calculated_rebate_hkd: null`. `failed_terms` includes `settlement_unmet:<term id>` |
| `settlement` scoped `S`, transaction is class `S` | Cleared silently |
| Any other kind not settled | `unknown_exclusions` includes `<kind>:<term id>` |
| Term outside its effective window at `as_of` | Not applied. `unknown_exclusions` includes `term_outside_window:<term id>` |
| Exclusion key **not** in `checked_exclusions` | Leave the number. List the key in `unknown_exclusions` |
| Exclusion key **in** `checked_exclusions` | Treat it as cleared. Do not list it |

Every row echoes `failed_terms` (deterministic failures — distinct from `unknown_exclusions`, which means "the caller must verify"), `exclusive_group`, `priority`, the rate's `effective_from`/`effective_to` window, and the rate's `source_url`, `last_verified_at`, and `illustrative`. The payload echoes the effective `amount_hkd`, `currency`, `fx_rate` (the `hkd_per_foreign_unit` used, or `null`), and `merchant_outside_hk`. Rows are ordered by `card_id`, then `rate_id`. There is no `winner`, no rank, and no "best" field. The caller sorts if it wants to.

Each row also carries `conditions` — one entry per term the rate cites, in `term_ids` order: `{ term_id, kind, key, status }`. `key` is the `checked_exclusions` token that settles the condition (`<kind>:<term id>`; for an `exclusion`, the `exclusion_key` — `exclusion:<term id>` also settles it). `status` is one of ([ADR 0009](adr/0009-candidate-conditions.md)):

| Status | Meaning |
|---|---|
| `passed` | Verified satisfied — min_spend met, merchant_list hit, fx_fee cleared by explicit `HKD` |
| `applied` | Evaluated and adjusted the number — a cap clamped `calculated_rebate_hkd` |
| `failed` | Verified **not** satisfied — the row's `failed_terms` entry |
| `unchecked` | The tool cannot verify it — the row's `unknown_exclusions` entry |
| `caller_settled` | Cleared by a matching `checked_exclusions` assertion |
| `outside_window` | Inactive at `as_of`; not applied |

When `checked_exclusions` contains keys that matched no term on any scored rate, the envelope lists them as `unmatched_checked_exclusions` — a mistyped or stale key is surfaced, never silently ignored. The field is omitted when every asserted key was consumed.

A cleared exclusion is the caller saying "this does not apply", not TapClause deciding the spend is eligible — `caller_settled` records an assertion, not a verification.

## 6. States

| State | Behaviour |
|---|---|
| No rates match | `ok: true`, `records: []`, `total: 0` |
| Unknown input key on any tool | Protocol `InvalidParams` error — the handler never runs |
| `lookup_rates` with no `tag_id` / `card_ids` / `issuer` | `ok: false`, `error: "missing_filter"` |
| Unknown card or term id | `ok: false`, `error: "not_found"` |
| Card with no fee rows | `ok: true`, `fees: []` — "not researched" is an explicit answer ([ADR 0012](adr/0012-card-fees.md)) |
| Unknown tag on lookup | `ok: true`, empty page, `unknown_tag_id` set |
| Unknown tag ids on score | `ok: true`, `unknown_tag_ids` lists them; all-unknown → empty `candidates` |
| Alias matches nothing | `ok: true`, `matches: []` |
| `search_terms` with an empty `query` | `ok: false`, `error: "invalid_query"` |
| `search_terms` retrieval unconfigured or the embed/index/hydration call fails | `ok: false`, `error: "search_unavailable"` — never a silent lexical fallback |
| `search_terms` lexical arm missing, empty, or erroring | `ok: true` — dense-only answer, degradation logged ([ADR 0018](adr/0018-search-terms-lexical-arm.md)) |
| `search_terms` expansion lookup missing or erroring | `ok: true` — raw-query answer, degradation logged ([ADR 0023](adr/0023-search-terms-query-expansion.md)) |
| Candidate nominated only by the lexical arm | Returned with `similarity: null`; dropped outright when `min_similarity` is set |
| Candidates sharing a clause family | One representative per family — the member earliest in the fused order; other members stay reachable via the representative's `sibling_term_ids`, never dropped ([ADR 0019](adr/0019-search-terms-clause-family.md), gated by [ADR 0020](adr/0020-search-terms-gated-clause-family.md), ordering per [ADR 0025](adr/0025-search-terms-drop-rerank.md), partition materialized per [ADR 0026](adr/0026-materialized-clause-family.md)) |
| Clause variants on different cards with identical fact fields | Grouped into one family even when wording differs — similarity proposes, the schema gate decides ([ADR 0020](adr/0020-search-terms-gated-clause-family.md)) |
| Similar clauses whose fact columns or text numbers differ | Never grouped — the field gate keeps distinct facts in separate families ([ADR 0020](adr/0020-search-terms-gated-clause-family.md)) |
| `sibling_term_ids` | Every active same-family term id, sorted by id — corpus-wide within the materialized `clause_family` partition, so `card_id` scope and retrieval misses do not hide members; out-of-window terms are excluded from the list. Membership is the current-corpus partition rebuilt on apply and reconcile — a non-default `as_of` filters listed ids exactly but sees the current grouping, best-effort ([ADR 0026](adr/0026-materialized-clause-family.md)) |
| Vector candidates failing D1 revalidation | Dropped before the page; echoed as `dropped_ids`, never returned |
| `search_terms` with `min_similarity` | Candidates scoring below the floor are dropped before hydration; `dropped_ids` still only echoes revalidation failures |
| `search_cards` with an empty `query` | `ok: false`, `error: "invalid_query"` |
| `search_cards` retrieval unconfigured or the embed/index/hydration call fails | `ok: false`, `error: "search_unavailable"` — never a silent structured fallback |
| `search_cards` soft-dep arm (expansion lookup, evidence term-query) missing or erroring | `ok: true` — degraded answer, `degraded_arms` echoes which arms ran; a failed evidence query means empty `matched_term_ids`, not an error |
| `search_cards` `issuer` / `tag_id` that resolve to nothing | `ok: true`, empty candidates — echoes like `unknown_tag_id`, same contract as `lookup_rates` |
| `search_cards` hits failing D1 revalidation | Dropped before the page; echoed as `dropped_ids`, never returned — an empty result means "nothing survived revalidation", never "no such card exists" |
| `search_cards` with `min_similarity` | Candidates scoring below the floor are dropped before hydration |
| `limit` above 100 | Clamped, `clamped: true` |
| Score with no tag and no usable alias | `ok: false`, `error: "missing_spend"` |
| Score with a `merchant` and no usable tags | `ok: false`, `error: "unmapped_merchant"` — echoes the merchant and lists `valid_tag_ids` |
| Score with both or neither of `amount_hkd` / `amount`, or a non-positive or non-finite amount | `ok: false`, `error: "invalid_amount"` |
| Score `currency` that is not three letters | `ok: false`, `error: "invalid_currency"` |
| Score non-HKD `amount` without `hkd_per_foreign_unit` | `ok: false`, `error: "missing_fx_rate"` |
| Cap or exclusion the caller did not settle | Row still returned. The gap is in `unknown_exclusions` |
| Report accepted | `ok: true`, `report_id`. Lands in quarantine, never in query tables |
| Report missing target, `field`, or `claimed_value` | `ok: false`, `error: "invalid_report"` |
| Report with a non-http(s) `evidence_url` or an over-limit field | `ok: false`, `error: "invalid_report"` |
| Report queue over 500 in 24 h | `ok: false`, `error: "invalid_report"` — try again later |
| Per-IP budget exceeded (any surface) | HTTP `429` before the tool runs — best-effort, per Worker isolate |
| Admin API non-GET from a cross-site caller | HTTP `403` — `Sec-Fetch-Site`/`Origin` must say same-origin |
| Identical `propose_change` while a twin is in flight | `ok: true` with the twin's `proposal_id`, `deduplicated: true`, `status` — no second row; a twin is in flight while `pending` or claimed mid-approve; after the owner decides, identical content is a new proposal ([ADR 0028](adr/0028-proposal-intake-dedup.md)) |

## 7. Seed Strategy

Current seed is **cited**: `seed/seed.sql` is a generated export of prod D1 covering the cards most people actually hold — roughly the 15–20 most-held HK cards (the power-law head), not the whole market. Every verified value carries a real `source_url` and `last_verified_at`. The owner signs off each figure by approving the proposal that carries it ([ADR 0002](adr/0002-maintenance-surface.md)).

Rows still being researched stay `illustrative: true` with the `example.invalid` placeholder `source_url`. Do not cite these figures.

`pnpm demo` migrates and seeds local D1, boots `wrangler dev`, and prints payloads from a real MCP client.

## 8. Maintenance Loop

Facts stay true through a loop, not a crawl ([ADR 0002](adr/0002-maintenance-surface.md)):

1. **Triage** — the owner reviews public `report_issue` submissions in `/admin` and independently verifies any leads before assigning work. The maintenance agent (grokbot) may run scheduled checks against issuer sources and work from owner-selected tasks; it cannot read the `reports` quarantine through `/maintainer`.
2. **Propose** — it calls `propose_change` on the `/maintainer` endpoint with evidence: target id, old → new value, `source_url`, excerpt. The proposal lands as a `pending` row carrying structured patches — never raw SQL. Success returns `proposal_id` with `deduplicated` and `status`: a resubmission with identical content — same `summary`, `evidence_url`, `excerpt`, and `patches`, field order aside — while its twin is in flight — `pending` or claimed mid-approve — collapses onto the existing row instead of stacking a duplicate, and after the owner decides the same content is a new proposal ([ADR 0028](adr/0028-proposal-intake-dedup.md)). Proposal intake is bounded like `report_issue`: `evidence_url` must be `http:`/`https:` (≤ 2048 chars), `summary` ≤ 500 and `excerpt` ≤ 4000 chars, a proposal carries at most 50 patches, and the queue holds at most 100 pending proposals — over the cap is `invalid_proposal` until the owner reviews. Other violations are `invalid_proposal` too. Business-date patch columns accept only a valid `YYYY-MM-DD` Hong Kong business date or `null`; timestamps and impossible dates are `invalid_patch`. Beyond shape, a patch must be one D1 can write — validation mirrors the facts schema: required columns reject `null`, enum columns reject values outside the table's `CHECK` list, foreign keys must reference a row that exists or one an earlier patch in the same proposal inserts (never one it deletes), and the value CHECKs on rates, terms, and card_fees (positive amounts, unit-per-kind, priority shape, effective-window order) hold against the merged row. The mirror runs in both directions: a delete is rejected while rows outside the proposal — or rows an earlier patch inserts — still reference its target, so retiring a fact means deleting its dependents earlier in the same proposal, and a composite primary key carrying a `null` component cannot locate a row and is rejected like a missing key. `proposed_by` is recorded as the maintainer credential's identity — the caller's own claim is ignored, so one token can never impersonate another proposer.
3. **Approve** — the owner reviews the proposal in the `/admin` portal and approves or rejects it. The approve is the only write path to facts.
4. **Apply** — on approval the Worker applies the whitelisted patches in a transaction and marks the proposal `applied`. Because facts can shift while a proposal sits pending, approval re-validates every patch against the live schema mirror before applying — a patch that no longer writes cleanly fails `invalid_patch` and the claim releases back to `pending`.

The apply also maintains derived state: `search_index_dirty` marks land inside the same apply batch ([ADR 0015](adr/0015-term-index-sync.md), [0024](adr/0024-card-discovery.md)), and the `terms_fts`/`clause_family` rebuilds run best-effort alongside it — a miss self-heals on the scheduled reconcile, never a wrong fact ([ADR 0018](adr/0018-search-terms-lexical-arm.md), [0026](adr/0026-materialized-clause-family.md), [0027](adr/0027-fts-rebuild-skip.md)).

While a proposal is `pending` the maintainer can still act on it. `list_proposals` (filterable by `status`, newest first) and `get_proposal` return its own submissions — including `status`, `decided_by`, and `decision_note`, so a rejection is feedback the agent can read rather than guess at. `amend_proposal` replaces `summary`, `evidence_url`, `excerpt`, and `patches` wholesale; the replacement is validated exactly like a fresh `propose_change` — same bounds, same patch rules, same dedup fingerprint — and `proposed_by`/`created_at` never change; colliding with a different in-flight row's fingerprint fails `invalid_proposal`. `withdraw_proposal` retracts the proposal. Both are conditional writes on `status = 'pending'`, like the decide path: a proposal the owner has decided — or has claimed mid-approve — fails `already_decided` rather than racing the decision, and the status gate runs before content validation so a decided row answers `already_decided` whatever the input. Withdrawal records `rejected` with `decided_by` set to the maintainer identity, so the audit row survives and portal history distinguishes a self-withdrawal from an owner rejection; decided proposals are immutable, and a fix after rejection is a new proposal. The `proposals` table is the audit — it holds the row as the owner sees and decides it; earlier drafts are not kept.

`report_issue` submissions remain in the admin queue. `/admin/api/reports` serves the portal; `/maintainer` exposes fact reads and the proposal tools (`propose_change`, `list_proposals`, `get_proposal`, `amend_proposal`, `withdraw_proposal`), not `list_reports`. The owner may hand a verified task to the agent, but does not forward raw reports as instructions. `skills/tapclause-maintainer` is the agent's runbook — a separate artifact from the caller-facing playbook. Its keyset cursor is a `(before, before_id)` pair — `reported_at` has second-level precision, so a half cursor cannot order same-second rows and is rejected as `invalid_cursor` rather than silently dropping them.

## 9. Suggested Tech (v1)

| Concern | Choice | Reason |
|---|---|---|
| Runtime | Cloudflare Workers (`wrangler dev` locally) | Remote MCP per [ADR 0001](adr/0001-product-shape.md) |
| Language | TypeScript | Workers standard |
| Protocol | `createMcpHandler` (agents SDK) wrapping `McpServer` (`@modelcontextprotocol/server`, SDK v2) | Stateless streamable HTTP at `/mcp`; `McpAgent` is deprecated |
| Store | D1 | Query store and offline seed per [ADR 0001](adr/0001-product-shape.md) |
| Query | Async functions in `query.ts` against `env.DB` | Tool I/O authority; the demo and the Worker call the same functions |
| Seed | `seed/seed.sql` via `wrangler d1 execute --local` | Idempotent, auditable in git |
| Term discovery | Workers AI `@cf/baai/bge-m3` + Vectorize index of Term pointers | Semantic candidate recall only — D1 revalidates every hit ([ADR 0014](adr/0014-semantic-term-search.md)) |
| Tests | vitest over `query.ts` + CI job | §5 logic is pure; behavior is the gate ([TESTING.md](TESTING.md)) |

Dependencies are pinned. `.npmrc` refuses a release younger than 7 days.

## 10. Scope & Priorities

| P | Feature |
|---|---|
| **P0** (done) | D1 schema + synthetic seed, the six tools, provenance on every payload, `limit` cap, `wrangler dev` + `pnpm demo` |
| **P1** (done) | Contract deltas — `card_ids`, `as_of`, `limit` → 100, rate `unit`, `last_verified_at`, `seed_as_of`, `reports` table + `report_issue`, expanded term kinds (post-audit); vitest + CI test job |
| **P2** (done) | Cited seed (popular-cards-first), real `database_id` + workers.dev route, playbook content in `skills/tapclause`, `skills/tapclause-maintainer` + the live maintenance loop — `/maintainer` endpoint, `proposals` table, `/admin` portal, scheduled seed export ([ADR 0002](adr/0002-maintenance-surface.md)) |
| **P3** | Abuse-driven rate-limit tuning, pasteable packaging for non-MCP clients, freshness cadence tuning |

## 11. Out of Scope

A consumer "which card" app, a wallet, a second approver on the portal (one owner, per ADR 0002), auth on the read path, request-time scraping, embedding search beyond the `search_terms` and `search_cards` paths ([ADR 0014](adr/0014-semantic-term-search.md), [ADR 0024](adr/0024-card-discovery.md)), personal data of any kind, and any copy that names a best card.

## 12. Open Questions

The [term-kind audit](term-kind-audit.md) fixed the original 12 kinds, effective windows on rates, and the `period` vocabulary; [ADR 0017](adr/0017-settlement-scope.md) later added `settlement`, so the enum now has 13 kinds. The cited-seed card list has landed, `score_candidates` is shipped, and ADR 0029 freezes the rate `unit` vocabulary in the schema.

1. `resolve_alias`: keep exact-or-contains, or tighten short tokens like `red`?
2. Maintenance cadence — weekly or biweekly scheduled passes, and what reactive triggers exist beyond the owner asking?
3. Watchlist mechanics deferred to `text`: `mission` (nth-transaction rewards), banded/marginal rebate, recurring day-of-month schedules — revisit if the cited seed shows them often.
