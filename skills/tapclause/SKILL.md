---
name: tapclause
description: Query the TapClause remote MCP for Hong Kong credit-card rebate facts — rates, caps, exclusions, spend tags, merchant aliases, and promo conditions. Use when an agent needs to look up what a HK credit card earns on a spend, check a cap or exclusion, verify whether a promo applies, or report a stale figure. Facts only — TapClause never names a best card.
---

# TapClause

Remote MCP of structured Hong Kong credit-card facts. You connect, ask narrow questions, and do your own ranking. TapClause returns records; it never recommends a card — **you** own the judgment and the user conversation.

## Connect

- **Endpoint:** `POST {BASE_URL}/mcp` — streamable HTTP, stateless, no auth (`https://tapclause.com/mcp`, or `http://localhost:8787/mcp` in local dev).

```json
{ "mcpServers": { "tapclause": { "url": "https://tapclause.com/mcp" } } }
```

No MCP client? The endpoint is stateless plain HTTP (JSON-RPC + SSE, no `initialize` handshake) — see `references/api/contract.md` for a `curl` template.

## Tools

List tools take filters and `limit` (default 5, max 100); filters take `as_of` (`YYYY-MM-DD`, HK date; default: today in `Asia/Hong_Kong`). Follow up with `get_card` / `get_term` by `id`; inputs are strict (`InvalidParams` on unknown keys).

| Tool | Call it when | Key args |
| --- | --- | --- |
| `resolve_alias` | User names a card, merchant, or spend word (`茶餐廳`, `hsbc red`, `淘寶`) → tag or card ids | `query`, `limit` |
| `lookup_rates` | Tag, cards, or issuer is already known → rate rows | `tag_id`, `card_ids`, `issuer`, `as_of`, `limit` (≥1 filter required) |
| `get_card` | Follow-up — one card's details, fees, and rate summaries by `id` | `id` |
| `get_term` | Follow-up — full clause text and dates for a `term_id` | `id` |
| `search_terms` | Free-text clause or condition (`要唔要登記`, "octopus top-up") → candidate term ids | `query`, `card_id`, `as_of`, `detail`, `min_similarity`, `limit` |
| `search_cards` | Free-text card or use case (`出糧`, `唱K`, "the red HSBC one") → candidate card ids | `query`, `issuer`, `tag_id`, `as_of`, `detail`, `min_similarity`, `limit` |
| `list_tags` | You need the canonical spend tags | `limit` |
| `score_candidates` | Rebate math for a spend under explicit assumptions | `amount_hkd` **or** `amount` + `currency`, `tag_ids`, `card_ids`, `alias`, `merchant`, `merchant_outside_hk`, `assumptions`, `as_of`, `limit` |
| `get_guide` | Market-wide HK card mechanics (CBF/DCC, settlement, currencies, wallets); omit `slug` for catalog | `slug?` |
| `report_issue` | A fact is wrong or stale | one of `card_id`/`rate_id`/`term_id`, `field`, `claimed_value`, `evidence_url`, `note` |

### Choosing an entry point

- **Card or use case unknown** (`出糧邊張好`, `唱K碌咩卡`, "the red HSBC one"): `search_cards` first (`detail: "cards"` default returns the `get_card` shape + `matched_evidence`; `detail: "candidates"` returns pointers to pass to `get_card`). `get_term` every `matched_term_ids` entry before citing it.
- **Exact card, merchant, or spend word**: `resolve_alias` first. Multiple hits expose ambiguity — offer them to the user rather than choosing one. `matches: []` means TapClause does not know the name; ask the user to describe the spend or full card name instead of guessing a tag.
- **Clause or condition unknown** (`要唔要登記`, "octopus top-up"): `search_terms` (scoped by `card_id` when known), then `get_term` every candidate before quoting it.
- **Card and spend tag known**: `lookup_rates` → `score_candidates` with explicit `assumptions`.

Discovery tools nominate; D1 answers. Always ground final claims in `get_card`, `get_term`, `lookup_rates`, or `score_candidates` rows.

## Suggest, then confirm the wallet

TapClause has no wallet endpoint and never knows which cards the user holds.

1. **Comparing held cards:** ask which cards the user has, map each through `resolve_alias` or `search_cards`, and confirm any ambiguous or issuer-only hit (e.g. "my HSBC card") *before* using it — unless the user's words match the alias text exactly. Then pass confirmed ids as `card_ids`.
2. **Suggesting unheld cards:** `search_cards` the use case, rank the results yourself, and frame them as suggestions ("cards that earn well here include…"), never as held.

Never infer holdings from alias or search hits alone — do not answer a held-card question from an unconfirmed candidate, not even with "assuming you mean…".

## Reading a score row

Check every signal before quoting a number:

- `calculated_rebate_hkd` — computed rebate, or `null` (not "zero"; inspect why).
- `failed_terms` — **dead** conditions: spend deterministically fails (e.g. `min_spend_unmet:<id>`, `settlement_unmet:<id>`). Never present that rate as available.
- `unknown_exclusions` — conditions TapClause **cannot verify** (`<kind>:<id>`, `cap_remaining:<id>`, `points_value`, `term_outside_window:<id>`). Verify before quoting, or surface them explicitly.
- `exclusive_group` + `priority` — rows sharing an `exclusive_group` cannot stack: keep the applicable row with the best `priority` (`1` is highest; on ties, pick the higher `calculated_rebate_hkd`). `null` stacks with anything. Never sum competing rows.
- `merchant_checked` — echoes the `merchant` you passed.
- `currency` / `fx_rate` / `amount_hkd` — echoes billing currency, `hkd_per_foreign_unit`, and effective HKD spend (`amount × hkd_per_foreign_unit`; you supply the FX rate). **`amount_hkd` states amount, not billing currency** — pass `currency: "HKD"` explicitly when the bill lands in HKD (including HKD-settled overseas sites), or `settlement` terms stay unknown instead of failing deterministically.

## Settling terms

`assumptions.checked_exclusions` clears a term by `exclusion_key` or `<kind>:<term id>`. Otherwise match by `kind`:

| Kind | Meaning | How to settle |
| --- | --- | --- |
| `cap` | Period rebate ceiling | Pass `month_to_date_rebate_hkd` (auto-clamps) |
| `min_spend` | Spend floor | Per-tx floors auto-check (fail → `min_spend_unmet`); cumulative floors need `month_to_date_spend_hkd` |
| `merchant_list` | Named-merchant whitelist | Pass `merchant`. Hit clears it; **miss stays unknown** (fuzzy match never proves non-membership) — check `merchant_checked` or ask for the receipt name |
| `exclusion` | Condition that kills the rate | `checked_exclusions` with `exclusion_key` only after user confirms it does not apply |
| `fx_fee` | FX fee (`non_hkd` default, or `hkd_outside_hk` ~1% cross-border HKD fee) | Default: pass `currency` (`HKD` clears it). `hkd_outside_hk`: also pass `merchant_outside_hk` (`false` clears it). Terms carry no fee figure — net it yourself |
| `registration_required` | Opt-in / promo code | Ask user if registered; settle via `checked_exclusions` |
| `channel` / `mcc` | Booking channel / MCC | Judge from spend context and term `text` |
| `quota` | First-N registrants (FCFS) | Unverifiable — warn the user the quota may be full |
| `settlement` | Required settlement class (`ccy_scope`: `non_hkd`, `local_hkd`, `hkd_outside_hk`) | Pass `currency`, plus `merchant_outside_hk` for HKD bills. Mismatch → hard fail (`settlement_unmet` in `failed_terms`; do not quote); undetermined → stays unknown |
| `geo` | Geographic eligibility (e.g. UK/EEA excluded) | Read term `text`/`source_url` — issuer definitions differ (distinct from `settlement`) |
| `targeted` | Invite-only promo | Ask user whether they received the invite |
| `eligibility` | Cardholder gate (principal-only, new-to-bank, account tier) | Check against what you know about the user |

Quoting a number with unresolved `unknown_exclusions` is fine — quoting it *without mentioning* them is not.

## Guides

Curated HK credit-card domain mechanics live in `references/<slug>.md` (also via `get_guide` or `{BASE_URL}/guides/<slug>.md`). Never treat a guide as card-specific D1 facts.

| Slug | Covers |
| --- | --- |
| `annual-fees-waivers` | HK annual fee waivers and `card_fees.waiver_policy` vocabulary |
| `issuer-conventions` | Structural issuer/network rules (HSBC 最紅自主獎賞, DBS 一扣即享, Hang Seng +FUN, UnionPay Dual Currency, principal vs supplementary) |
| `posting-caps-windows` | Transaction vs posting dates, cap windows (`calendar_month`, `statement_cycle`, `promo_phase`), quotas, clawbacks, `exclusive_group` stacking |
| `reward-currencies` | HK reward currencies (RC, DBS$, +FUN, yuu), miles programs, conversion friction, setting `assumptions.hkd_per_point` |
| `settlement-and-fx` | Local HKD vs overseas HKD (`hkd_outside_hk`, CBF) vs non-HKD, DCC traps, setting `currency` + `merchant_outside_hk` |
| `wallets-and-mcc` | Apple/Google Pay vs AlipayHK/WeChat Pay/PayMe, Octopus AAVS, bill pay, MCC exclusions |

## Reporting a bad fact

`report_issue` writes to a quarantine queue — it never mutates facts directly. Include `evidence_url` (issuer page) and never put personal data in `note`.

## Contract

- **Facts only.** No `winner`, no ranking, no best-card language. Check `assumptions_used` before quoting a `score_candidates` figure.
- **Provenance & freshness.** Never present an `illustrative: true` row as real issuer terms — confirm with the issuer. Treat an old `last_verified_at` or `as_of` past `effective_to` as stale.
- **Discovery ≠ applicability or enumeration.** `search_terms` / `search_cards` hits mean "possibly relevant", never that a term applies or a card is best. Never treat `similarity` as confidence, and never claim "all cards" or "no card" from a search page.
- **API & retrieval reference.** For raw HTTP/`curl`, pagination and date fields, `provenance.kind`, `issuer`/`unknown_tag_ids` resolution, `similarity`/`dropped_ids`/`sibling_term_ids`, and error payload codes, read `references/api/contract.md`.
