# TapClause API Contract & Retrieval Reference

Read this file on demand when you need raw HTTP details, exact pagination/date fields, filter resolution rules, search retrieval semantics, or error payload codes. Day-to-day tool routing and term settlement live in `../../SKILL.md`.

## Raw HTTP (no MCP client)

The `/mcp` endpoint is plain stateless HTTP — a single POST is a complete call, with no `initialize` handshake.

```bash
curl {BASE_URL}/mcp \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call",
       "params":{"name":"list_tags","arguments":{"limit":3}}}'
```

Both `accept` entries are required. The response is a single SSE frame: take the `data:` line, `JSON.parse` it, and read `result.structuredContent` (the `content[0].text` echo carries the same payload). Swap `tools/call` for `tools/list` to discover schemas. CORS is open, so a browser `fetch` works too.

## Pagination, dates, and strict inputs

- **Pagination:** Every list tool takes `limit` (default 5, max 100). Higher values are clamped and the payload echoes `limit_requested` + `clamped`.
- **Business dates vs UTC timestamps:** Every filter takes `as_of` as a Hong Kong business date (`YYYY-MM-DD`; default: the current date in `Asia/Hong_Kong`). Records outside their effective window are dropped from lists and scores but stay fetchable by `id`. Date-only values in payloads — `effective_from`, `effective_to`, `register_by`, `last_verified_at`, `seed_as_of` — are Hong Kong business dates in the same calendar; audit timestamps such as `reported_at` stay UTC instants. Each payload echoes `seed_as_of` — the date the underlying data was last refreshed.
- **Strict inputs:** An unrecognized argument key is a protocol `InvalidParams` error, never a silently dropped filter. A typo like `tag` for `tag_id` fails the call rather than quietly widening the query. The error names the rejected keys and lists the valid ones.

## Provenance envelope

Every rate and term row echoes `source_url`, `last_verified_at`, and its own `illustrative` flag. The envelope `provenance.kind` summarizes the page:

- `synthetic-seed` — no returned row is verified
- `mixed-seed` — some returned rows are verified, some are `illustrative`
- `cited-seed` — all returned rows are verified

Cited rows are real issuer figures; `illustrative` rows are still unverified and must never be presented as an issuer's real terms.

## Filters, issuer aliases, and unresolved tags

- **`lookup_rates` needs a filter:** At least one of `tag_id`, `card_ids`, or `issuer`. An empty call returns `{ "ok": false, "error": "missing_filter" }`, never the whole catalog. The response echoes the applied `filters` (`tag_id`, `card_ids`, `issuer`, `issuer_canonical`, `as_of`); read it back before trusting the rows.
- **`issuer` is not substring:** Pass a canonical issuer name or a known alias (`hsbc`, `sc`, `匯豐`) — resolved like `resolve_alias` (normalized exact match, or either-contains when both sides are ≥2 chars). `issuer_canonical` shows what it resolved to. A stray `issuer: "a"` matches nothing by design: check `issuer_canonical` and `total` before ranking.
- **Unresolved tags are flagged, not errors:** `score_candidates` echoes `unknown_tag_ids` for tag ids that do not exist; all-unknown returns `ok: true` with empty `candidates`. Same flag-not-error contract as `unknown_tag_id` on `lookup_rates`.

## Search & retrieval mechanics

### `search_terms`

- **Discovery, not applicability:** A hit means "possibly relevant Term", never that the term applies to a spend — retrieval evidence proves nothing.
- **`dropped_ids`:** Echoes nominated hits D1 rejected (expired, deleted, wrong card). An empty answer means nothing survived revalidation, not "no such term exists".
- **`similarity` and `min_similarity`:** `similarity` is the dense score — a rank signal, not confidence. Hits arriving via the lexical arm alone carry `similarity: null`. In evals, wrong answers scored up to ~0.64 while real ones sat as low as ~0.51, so there is no cutoff you can trust. `min_similarity` (0–1) is a caller-side knob to drop low scorers — it also drops lexical-only hits, which have no score; it is not a relevance guarantee.
- **`search_unavailable`:** Returned when retrieval bindings are unconfigured — it does not fall back to fuzzy matching.
- **Clause-family grouping:** Terms sharing the same clause across cards return one representative per family; every returned row's `sibling_term_ids` lists the other active members corpus-wide — `get_term` each id for per-card enumeration (e.g. "which cards charge this fee"). `total` counts the families that survived revalidation, not rows — a survival count, never a relevance estimate. When `total` is larger than the returned count, more families exist than the page shows: for enumeration questions, re-call with a larger `limit` (up to `total`, clamped at 100) rather than judging from the first page alone.

### `search_cards`

- **Primary discovery, not endorsement:** Same revalidation contract as `search_terms` — a hit means "possibly relevant Card", never that it is best or that any rate applies.
- **`dropped_ids` and `matched_evidence`:** `dropped_ids` echoes pointers D1 rejected. `matched_evidence.matched_term_ids` shows which of the same query's term hits sit on that card — thin evidence stays thin, so `get_term` them before citing a condition.
- **Hydration-enforced scopes:** `issuer`, `tag_id`, and `as_of` are enforced at hydration, so a hit survives only if the card really carries what you scoped.
- **Non-enumeration:** An empty answer means nothing survived revalidation, never "no such card exists", and a non-empty page is a candidate page, never an exhaustive list — do not claim "all cards" or "no card" from a search page.

## Error payloads

Domain errors return a structured payload (with MCP `isError: true`) rather than an exception: `{ "ok": false, "error": "<code>" }`. Known codes:

- `not_found`
- `invalid_date`
- `invalid_limit`
- `invalid_amount`
- `invalid_currency`
- `missing_filter`
- `missing_spend`
- `missing_fx_rate`
- `unmapped_merchant` (echoes `valid_tag_ids`)
- `search_unavailable`
