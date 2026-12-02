# ADR 0033 — Business dates are Hong Kong dates; event timestamps stay UTC

- **Status:** Accepted
- **Date:** 2026-12-02

## Context

Rates, terms, and card fees carry date-only effective windows, and read tools filter them by `as_of`. The PRD originally said the default was "today" without saying whose today; the implementation used the UTC calendar date. Hong Kong is UTC+8, so for the first eight hours of every Hong Kong day the default `as_of` was the previous date and a promo could appear active after its Hong Kong end date.

Treating every value as a UTC instant would mix two different domain concepts. `created_at`, `decided_at`, and `reported_at` record when a system event happened; `effective_from`, `effective_to`, `as_of`, and `last_verified_at` name whole calendar dates in the Hong Kong credit-card domain. Accepting datetimes in `as_of` would add a second input contract and force every caller to reason about conversion it usually does not need.

## Decision

1. **Date-only business fields are Hong Kong business dates.** `as_of`, `effective_from`, `effective_to`, `register_by`, `last_verified_at`, `seed_as_of`, and any future date-only fact field are whole `YYYY-MM-DD` calendar dates in `Asia/Hong_Kong`; they carry no time or offset.
2. **An omitted `as_of` means the current Hong Kong business date.** An `as_of` carrying a time or offset remains `invalid_date`; callers that mean today omit the field rather than converting a timestamp themselves.
3. **Effective windows are inclusive whole-business-date windows.** Maintainers copy issuer promotion dates directly and do not convert them to UTC timestamps.
4. **System-event timestamps remain UTC ISO8601 instants.** `created_at`, `decided_at`, and `reported_at` are instants, not business dates.
5. **Conversion logic is centralized in the Worker.** `BUSINESS_TIME_ZONE` is the single source for the business calendar, with utilities converting UTC instants to business dates and business-date starts back to UTC instants. It is a code constant, not runtime configuration: changing the business calendar is a product-contract change.

## Consequences

- A request during Hong Kong midnight-to-8am now uses the same date a Hong Kong cardholder means, including for derived-state rebuilds whose input is the active-date partition.
- The wire format stays `YYYY-MM-DD`; callers do not need timezone conversion for ordinary "today" traffic.
- Exact intra-day offer cutoffs remain outside the structured model. Until such a contract exists, the precise cutoff belongs in term text rather than in a fake-precision timestamp.
- Payloads still expose UTC instants for audit events. Rendering those instants for a human is the caller or site's presentation concern, not a fact-contract concern.
