---
name: tapclause
description: Query the TapClause remote MCP for Hong Kong credit-card rebate facts — rates, caps, exclusions, spend tags, merchant aliases, and promo conditions. Use when an agent needs to look up what a HK credit card earns on a spend, check a cap or exclusion, verify whether a promo applies, or report a stale figure. Facts only — TapClause never names a best card.
---

# TapClause

Remote MCP of structured Hong Kong credit-card facts. You connect, ask narrow questions, and do your own ranking. TapClause returns records; it never recommends a card — **you** own the judgment and the user conversation.

## Connect

- **Endpoint:** `POST {BASE_URL}/mcp` — streamable HTTP transport, stateless, no auth.
- **Local dev:** `http://localhost:8787/mcp` after `pnpm migrate && pnpm seed && pnpm dev` in the tapclause repo.
- **Hosted:** `https://tapclause.com/mcp` (custom domain; workers.dev is disabled).

Example client config:

```json
{ "mcpServers": { "tapclause": { "url": "https://tapclause.com/mcp" } } }
```

### No MCP client?

The endpoint is plain HTTP — if you can POST, you can call it. Stateless: a single request is a complete call, no `initialize` handshake.

```bash
curl {BASE_URL}/mcp \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call",
       "params":{"name":"list_tags","arguments":{"limit":3}}}'
```

Both `accept` entries are required. The response is a single SSE frame: take the `data:` line, `JSON.parse` it, and read `result.structuredContent` (the `content[0].text` echo carries the same payload). Swap `tools/call` for `tools/list` to discover schemas. CORS is open, so a browser `fetch` works too.

## Tools

Every list tool takes filters and `limit` (default 5, max 100 — higher is clamped and the payload echoes `limit_requested` + `clamped`). Every filter takes `as_of` as a Hong Kong business date (`YYYY-MM-DD`; default: the current date in `Asia/Hong_Kong`); records outside their effective window are dropped from lists and scores but stay fetchable by `id`. Follow up with `get_card` / `get_term` by `id`; tools never return the whole catalog. Date-only values in payloads — `effective_from`, `effective_to`, `register_by`, `last_verified_at`, `seed_as_of` — are Hong Kong business dates in the same calendar; audit timestamps such as `reported_at` stay UTC instants. Each payload echoes `seed_as_of` — the date the underlying data was last refreshed.

Inputs are strict: an unrecognized argument key is a protocol `InvalidParams` error, never a silently dropped filter. A typo like `tag` for `tag_id` fails the call — it does not quietly widen your query. The error names the rejected keys and lists the valid ones.

| Tool | Call it when | Key args |
| --- | --- | --- |
| `resolve_alias` | Deterministic anchor — the user names a card, merchant, or spend word exactly (`茶餐廳`, `hsbc red`, `淘寶`) and you need its tag or card ids | `query`, `limit` |
| `lookup_rates` | Structured fact read — you already know the tag, cards, or issuer and need the rate rows | `tag_id`, `card_ids`, `issuer`, `as_of`, `limit` — at least one filter required |
| `get_card` | Verification / follow-up — one card's details, fee records, and its rate summaries by `id` | `id` |
| `get_term` | Verification / follow-up — a rate cites `term_ids` you cannot evaluate, or a search returned candidate term ids | `id` |
| `search_terms` | Auxiliary discovery — a free-text clause or condition (`要唔要登記`, "octopus top-up") → candidate term ids; every hit is revalidated against D1 and rows carry `sibling_term_ids` for the same-clause family | `query`, `card_id`, `as_of`, `detail` (`terms` default / `candidates`), `min_similarity`, `limit` |
| `search_cards` | Primary discovery — a free-text description of what the card is for (`出糧`, `唱K`, "the red HSBC one") → candidate card ids; every hit is revalidated against D1 and carries `matched_evidence` | `query`, `issuer`, `tag_id`, `as_of`, `detail` (`cards` default / `candidates`), `min_similarity`, `limit` |
| `list_tags` | You need the canonical spend tags | `limit` |
| `score_candidates` | You want the rebate math for a spend under your own assumptions | `amount_hkd` **or** `amount` + `currency`, `tag_ids`, `card_ids`, `alias`, `merchant`, `merchant_outside_hk`, `assumptions`, `as_of`, `limit` |
| `get_guide` | Domain mechanics — HK credit-card rules spanning issuers (CBF/DCC, settlement scopes, reward currencies, wallets). Omit `slug` for the catalog | `slug?` |
| `report_issue` | The user (or you) believes a fact is wrong or stale | one of `card_id`/`rate_id`/`term_id`, `field`, `claimed_value`, `evidence_url`, `note` |

Choose the entry point by what is unknown. `search_cards` is the primary discovery path for free-text card questions; the other tools are auxiliary routes into the same D1 facts.

- **Card or use case is unknown** (`出糧邊張好`, `唱K碌咩卡`, "the red HSBC one"): `search_cards` first. Default `detail: "cards"` already returns the `get_card` shape plus `matched_evidence`; use `detail: "candidates"` only for the smaller pointer payload, then `get_card` each pointer before naming it. `get_term` every `matched_term_ids` entry you intend to cite — the id list is evidence of why the card surfaced, not the clause text.
- **The user names a card, merchant, or spend word exactly**: `resolve_alias` is the deterministic anchor — confirm ambiguous card hits with the user before treating them as held (below).
- **The unknown is a clause or condition** (`要唔要登記`, "octopus top-up"): `search_terms`, scoped by `card_id` when the card is known; `get_term` every candidate before quoting it.
- **Card and spend tag are already known**: `lookup_rates` for the rate set → `score_candidates` with explicit `assumptions` for the math.

Discovery tools nominate; D1 answers. A `search_cards` / `search_terms` hit or a `resolve_alias` match is a candidate pointer — the final claim always comes from `get_card`, `get_term`, `lookup_rates`, or `score_candidates` rows.

## Suggest, then confirm the wallet

TapClause never learns which cards the user holds — there is no wallet endpoint.

1. To **compare held cards**: ask the user which cards they have, map each name through `resolve_alias` or `search_cards`, and confirm any ambiguous hit with the user *before* using it. Then pass the confirmed ids as `card_ids` to `lookup_rates` / `score_candidates`.
2. To **suggest cards they don't hold**: `search_cards` the use case, rank the results yourself, and present candidates. A suggestion is not a claim the user owns the card — phrase it as "cards that earn well here include…".

Never infer holdings from alias or search hits alone. A candidate card id is not an identification until the user confirms it — do not answer a held-card question from an unconfirmed candidate, not even with a hedge like "assuming you mean…".

## Reading a score row

Each `score_candidates` row has three lists-worth of signals. Read all of them before quoting a number:

- `calculated_rebate_hkd` — the math, or `null`. Null is not "zero"; check why.
- `failed_terms` — **dead** conditions: the spend deterministically fails (e.g. `min_spend_unmet:<term id>`). Do not present that rate as available. Distinct from unknowns — failed means settled-and-false.
- `unknown_exclusions` — conditions TapClause **cannot verify**: `<kind>:<term id>` entries, `cap_remaining:<id>`, `points_value`, `term_outside_window:<id>`. These mean "verify before you quote," not "the rate fails."
- `exclusive_group` + `priority` — rows sharing an `exclusive_group` cannot stack: one spend earns at most one row per group. Keep the applicable row with the best `priority` (1 is highest precedence); rows tied on `priority` still do not stack — pick one (the higher `calculated_rebate_hkd`). A `null` group means the rate is in no set and stacks with anything. Never add competing rows together.
- `merchant_checked` — echoes the `merchant` you passed, so the user can see what was checked.
- `currency` / `fx_rate` / `amount_hkd` — the payload echoes the billing currency, the `hkd_per_foreign_unit` used, and the effective HKD spend. Non-HKD spends convert as `amount × hkd_per_foreign_unit`; TapClause never picks an FX rate — you declare it. **`amount_hkd` states the amount, not the billing currency** — when the user says the bill lands in HKD (incl. HKD-settled overseas websites), pass `currency: "HKD"` explicitly, or `settlement`-class terms stay `unknown` instead of failing deterministically.

## Settling terms

`assumptions.checked_exclusions` clears a term by its `exclusion_key` or by `<kind>:<term id>`. Every other kind needs a different input — the kind tells you what to check:

| Kind | What it is | What settles it |
| --- | --- | --- |
| `cap` | Rebate ceiling per period | `month_to_date_rebate_hkd` — TapClause clamps automatically when provided |
| `min_spend` | Spend floor before the rate applies | Per-transaction floors auto-check against the spend's HKD amount (fail → `min_spend_unmet`). Cumulative floors need `month_to_date_spend_hkd`; without it the term stays unknown |
| `merchant_list` | Named-merchant whitelist | Pass `merchant`. A hit clears it; **a miss keeps it unknown** — fuzzy matching can prove membership, never non-membership. Check `merchant_checked` and consider asking the user for the receipt name |
| `exclusion` | A condition that kills the rate | `checked_exclusions` with the `exclusion_key` — only when the user confirms it does not apply |
| `fx_fee` | Foreign-currency fee — two scopes. Default prices a non-HKD bill; a `hkd_outside_hk`-scoped term prices the ~1% cross-border charge on an **HKD bill at a merchant outside Hong Kong** (incl. HKD-settled overseas websites) | Default scope: pass `currency`; explicit `HKD` clears it, non-HKD leaves it unknown. `hkd_outside_hk` scope: also pass `merchant_outside_hk` — `false` clears it, `true` or unset keeps it unknown. Terms carry no fee figure either way, so net it from the rebate yourself |
| `registration_required` | Opt-in / promo code needed | Ask the user if they registered; settle via `checked_exclusions` |
| `channel` / `mcc` | Booking channel / merchant category | You judge from the spend context and the term `text` |
| `quota` | First-N registrants (FCFS) | Cannot be verified — quota usage is not public. Warn the user it may be full |
| `settlement` | Rate requires a specific settlement class — `ccy_scope` names it (`non_hkd` for a foreign-currency rebate, `local_hkd` for local-only spend, `hkd_outside_hk` for cross-border HKD) | Pass `currency`, and `merchant_outside_hk` when an HKD bill's class matters. A transaction that cannot be the required class is a hard fail — `settlement_unmet` lands in `failed_terms`, so the gross figure must not be quoted. Undetermined class (no `currency`, or `HKD` with the flag unset) leaves it unknown |
| `geo` | Issuer's geographic eligibility definition (e.g. card-present UK/EEA excluded) | Definitions differ per issuer — read the term `text`/`source_url`, don't assume. Distinct from `settlement`: geography is where the merchant is, settlement is what currency the bill lands in |
| `targeted` | Selected-cardholders-only promo | Ask the user whether they received the invite |
| `eligibility` | Who may hold/get the rate (principal-only, new-customer, account gate) | Check against what you know about the user |

A term stays in `unknown_exclusions` until you settle it. Quoting a number with unresolved unknowns is fine — quoting it *without mentioning* them is not.

## Resolving names

`resolve_alias` returns every hit as a list — it never picks for you.

- **Confirm card hits with the user.** A card id from an alias or `search_cards` is a candidate, not an identification — unless the user's words match the alias text exactly. "My HSBC card" surfacing `card_hsbc_red` does not mean they hold the Red card; ask which card they mean.
- **Issuer-only queries are ambiguous by nature.** If the query is an issuer name and hits land on a specific card, treat the hits as suggestions to confirm, not answers.
- **Multiple hits are good news,** not noise — they expose the ambiguity. Offer them to the user rather than choosing one.
- **`matches: []` means TapClause does not know the name.** Fall back to asking the user for a spend description or the card's full name; do not guess a tag.

## Guides

Curated Hong Kong credit-card domain mechanics live in `references/<slug>.md` (and via `get_guide` over MCP or `{BASE_URL}/guides/<slug>.md` over HTTP). Read a guide when you need market-wide mechanics — never treat a guide as card-specific D1 facts.

| Slug | Covers |
| --- | --- |
| `annual-fees-waivers` | HK annual fee waiver practices (hotlines, CS, banking tiers, retention/cancellation) and the `card_fees.waiver_policy` vocabulary |
| `issuer-conventions` | Structural issuer & network mechanics across cards (HSBC 最紅自主獎賞, DBS 一扣即享, Hang Seng +FUN, UnionPay Dual Currency vs Visa/MC/AE, principal vs supplementary) |
| `posting-caps-windows` | Transaction vs posting dates, cap/threshold windows (`calendar_month`, `statement_cycle`, `promo_phase`), registration, FCFS quotas, clawbacks, and `exclusive_group` + `priority` stacking |
| `reward-currencies` | HK reward currencies (RC, DBS$, +FUN, yuu, issuer points), miles ecosystems (Asia Miles, Avios, KrisFlyer), conversion friction, and setting `assumptions.hkd_per_point` |
| `settlement-and-fx` | Local HKD vs overseas HKD (`hkd_outside_hk`, CBF) vs non-HKD settlement classes, DCC traps, and how to set `currency` + `merchant_outside_hk` |
| `wallets-and-mcc` | Apple/Google Pay vs AlipayHK/WeChat Pay/PayMe, Octopus AAVS, e-banking bill pay, MCC pass-through vs exclusions, and resolving `unknown_exclusions` |

## Reporting a bad fact

`report_issue` writes to a quarantine table that feeds the maintenance loop — it never mutates facts directly. File it when the user spots a wrong figure or you find fresher issuer terms. Always include `evidence_url` (the issuer page). Never put personal data in `note`.

## Contract

- **Facts only.** No `winner`, no ranking, no best-card language. `score_candidates` echoes `assumptions_used` — check it before quoting a number.
- **`illustrative` is per-record.** Every rate and term row echoes `source_url`, `last_verified_at`, and its own `illustrative` flag; the envelope `provenance.kind` only summarizes the page — `synthetic-seed` when nothing returned is verified, `mixed-seed` when some rows are, `cited-seed` when all are. Cited rows are real issuer figures; `illustrative` rows are still unverified. Never present an `illustrative` number as an issuer's real terms; confirm with the issuer.
- **Freshness.** Rate and term rows carry `source_url`, `last_verified_at`, `effective_from`/`effective_to`. An old `last_verified_at` or a promo `as_of` past `effective_to` means treat the fact as stale.
- **`lookup_rates` needs a filter.** At least one of `tag_id` / `card_ids` / `issuer` — an empty call is `{ "ok": false, "error": "missing_filter" }`, not the whole catalog. The page echoes the applied `filters` (`tag_id`, `card_ids`, `issuer`, `issuer_canonical`, `as_of`); read it back before trusting the rows.
- **`issuer` is not substring.** Pass a canonical issuer name or a known alias (`hsbc`, `sc`, `匯豐`) — resolved like `resolve_alias` (normalized exact, or either-contains when both sides are ≥2 chars). `issuer_canonical` shows what it resolved to. A stray `issuer:"a"` matches nothing, which is the point: check the echo and `total` before ranking.
- **Unresolved tags are flagged.** `score_candidates` echoes `unknown_tag_ids` for tag ids that do not exist; all-unknown → `ok` with empty `candidates`. Same flag-not-error contract as `unknown_tag_id` on `lookup_rates`.
- **`search_terms` is discovery, not applicability.** A hit means "possibly relevant Term", never that the term applies to a spend — retrieval evidence proves nothing. `dropped_ids` echoes nominated hits D1 rejected (expired, deleted, wrong card); an empty answer means nothing survived revalidation, not "no such term exists". `similarity` is the dense score — a rank signal, not confidence: hits arriving via the lexical arm alone carry `similarity: null`, in evals wrong answers scored up to ~0.64 while real ones sat as low as ~0.51, so there is no cutoff you can trust. `min_similarity` (0–1) is your knob to drop low scorers — it also drops lexical-only hits, which have no score; it is not a relevance guarantee. `search_unavailable` means retrieval is unconfigured — it does not fall back to fuzzy matching.
- **`search_terms` groups clause families.** Terms sharing the same clause across cards return one representative per family; every returned row's `sibling_term_ids` lists the other active members corpus-wide — `get_term` each id for the per-card enumeration (e.g. "which cards charge this fee"). `total` counts the families that survived revalidation, not rows — a survival count, never a relevance estimate. `total` larger than the returned count means more families exist than the page shows: for enumeration questions ("which cards charge this fee"), re-call with a larger `limit` — up to `total` — rather than judging from the first page alone.
- **`search_cards` is primary discovery, not endorsement.** Same revalidation contract as `search_terms`: a hit means "possibly relevant Card", never that it is best or that any rate applies. `dropped_ids` echoes pointers D1 rejected; `matched_evidence.matched_term_ids` shows which of the same query's term hits sit on that card — thin evidence stays thin, so `get_term` them before citing a condition. Scopes (`issuer`, `tag_id`, `as_of`) are enforced at hydration, so a hit survives only if the card really carries what you scoped. An empty answer means nothing survived revalidation, never "no such card exists" — and a non-empty page is a candidate page, not an enumeration: never claim "all cards" or "no card" from a search page.
- **Not found is a payload,** not an exception: `{ "ok": false, "error": "not_found" }`. Same for `invalid_date`, `invalid_limit`, `invalid_amount`, `invalid_currency`, `missing_filter`, `missing_spend`, and `missing_fx_rate`.
