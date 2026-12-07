---
title: Posting Dates, Caps, Quotas & Stacking
summary: How Hong Kong issuers apply transaction vs posting dates, cap windows, registration gates, FCFS quotas, clawbacks, and exclusive_group stacking rules.
keywords: [transaction date, 簽賬日, posting date, 入賬日, statement cycle, 月結單週期, calendar month, 曆月, promo phase, 推廣期, registration, 登記, quota, 名額, 先到先得, clawback, 扣回, exclusive_group, priority]
related_term_kinds: [cap, min_spend, registration_required, quota, targeted, eligibility]
last_reviewed_at: 2026-12-05
---

# Posting Dates, Caps, Quotas & Stacking

A Hong Kong credit-card rate rarely applies unconditionally. Timing boundaries, cumulative caps, opt-in gates, and non-stacking groups frequently decide whether a spend actually earns the headline figure.

## Transaction date vs posting date (簽賬日 vs 入賬日)

Issuers anchor eligibility and cap windows to either the **transaction date** (簽賬日) or the **posting date** (入賬日):

- **Month-end crossover risk:** A spend made near month-end or statement cut-off — especially hotels, airlines, overseas merchants, or online orders charged on dispatch — may post several days later and fall into the **next** window or outside a promo's `post_within_days` deadline.
- **How TapClause models it:** Terms can carry `anchor`, `anchor_days`, and `post_within_days`, alongside `effective_from` and `effective_to` (inclusive Hong Kong business dates). Read the term `text` via `get_term` when a spend sits near a boundary.

## Cap & minimum-spend windows (`period`)

Caps (`cap_hkd`) and cumulative minimum spends (`threshold_hkd`) reset on a window named by `period`:

| Window | Meaning | Bilingual terms |
|---|---|---|
| `calendar_month` | First to last calendar day of the month (HKT) | Calendar month / 曆月 |
| `statement_cycle` / `statement_month` | Each cardholder's personal billing cycle; cut-off dates differ per account | Statement cycle / 月結單週期 |
| `promo_period` / `promo_phase` | A fixed promotional window or phase defined in the T&C | Promo period / 推廣期 / 階段 |
| `rolling_window` / `event_date` | Rolling day window or single-event cap/threshold | Rolling window / 指定日期 |
| `per_transaction` | Evaluated independently on each single transaction | Per transaction / 單一簽賬 |
| `none` | No recurring period window applies to the term | Non-periodic / 不設週期 |

In `score_candidates`, per-transaction `min_spend` floors auto-evaluate against the spend's HKD amount (`min_spend_unmet` in `failed_terms`). Cumulative `min_spend` floors and `cap` ceilings require `assumptions.month_to_date_spend_hkd` and `assumptions.month_to_date_rebate_hkd`; without them, TapClause keeps those terms in `unknown_exclusions`.

## Gated offers, quotas & clawbacks

- **Registration (`registration_required`):** Many Hong Kong promos require opt-in via issuer app or webpage (sometimes before spending, or by `register_by`). Unregistered spend earns only the underlying base rate.
- **First-come-first-served quotas (`quota` / 名額先到先得):** Limited-quota promos carry `quota_n`, but live consumption is not public, so TapClause cannot verify availability automatically. A caller can still settle a `quota` term via `assumptions.checked_exclusions` if the cardholder confirms eligibility; otherwise warn that the quota may already be full.
- **Targeted & eligibility gates (`targeted`, `eligibility`):** Selected-cardholder invites (特選客戶, typically via SMS/email/app push) or new-customer / principal-cardholder rules apply only to qualifying accounts.
- **Clawbacks (扣回獎賞):** Refunded, cancelled, or reversed transactions — and closing a card shortly after receiving a bonus — allow issuers to debit previously credited rebates or points.

## Stacking vs non-stacking (`exclusive_group` & `priority`)

TapClause models a named set of mutually exclusive rates with `exclusive_group` and `priority`:

- **Same `exclusive_group`:** Rates in the same group **cannot stack** on one spend. Keep only the applicable row with the lowest `priority` number (`1` wins). If applicable rows tie on `priority`, they still do not stack — pick one.
- **`exclusive_group: null`:** The rate belongs to no exclusive set and stacks freely with other applicable rates (for example, a base rate plus an additive bonus promo).
- **Never sum competing rows** that share an `exclusive_group`.

## Caller checklist

1. Check `as_of` against `effective_from`/`effective_to` and warn on month-end or pre-authorisation posting lag.
2. Ask for current-window spend/rebate totals and pass `month_to_date_spend_hkd` / `month_to_date_rebate_hkd` when known.
3. Inspect `failed_terms` first, then surface every `registration_required`, `quota`, `targeted`, and `eligibility` item in `unknown_exclusions`.
4. Respect `exclusive_group` + `priority` before combining rates on the same card.
