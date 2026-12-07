---
title: HK Reward Currencies, Miles & Point Valuation
summary: How Hong Kong issuers structure cash-equivalent reward currencies, issuer point pools, and airline miles — and how callers set assumptions.hkd_per_point in score_candidates.
keywords: [RewardCash, RC, 獎賞錢, DBS$, +FUN Dollars, yuu, yuu積分, 簽賬得FUN, Asia Miles, 亞洲萬里通, Avios, KrisFlyer, rebate_percent, points, hkd_per_point, 現金回贈, 里數]
related_term_kinds: []
last_reviewed_at: 2026-12-05
---

# HK Reward Currencies, Miles & Point Valuation

Hong Kong credit cards do not all pay in straight HKD statement credit. Comparing rates across issuers requires knowing what currency a rate actually earns, how it redeems, and what friction sits between earning and spending it.

## Two earning shapes in TapClause (`rates.kind`)

Every rate row in TapClause uses one of two `kind` values:

| `kind` | What the card earns | How `score_candidates` values it |
|---|---|---|
| `rebate_percent` | Direct HKD statement credit or a 1:1 cash-equivalent currency | Computed directly in HKD from `value` |
| `points` | Issuer points, coalition points, or airline miles, priced via the ratio `unit` (`points_per_hkd`, `hkd_per_mile`, `hkd_per_point`) | Requires `assumptions.hkd_per_point`; omitted leaves `calculated_rebate_hkd: null` and `points_value` in `unknown_exclusions` |

Always inspect both the card's reward currency and `unit` — two `points` cards can share the same `unit` (for example, `points_per_hkd`) while earning different currencies (such as yuu Points vs Citi Points), and therefore cannot share one `hkd_per_point` assumption.

## Cash-equivalent proprietary currencies (類現金發卡行積分)

Several major Hong Kong issuers pay in proprietary currencies that behave like cash at baseline but carry extra redemption paths or restrictions:

- **HSBC RewardCash (獎賞錢 / RC):** Baseline 1:1 statement offset, while also convertible into airline miles or eligible merchant offers at issuer-defined ratios.
- **DBS$:** Redeemable directly against posted transactions via DBS Card+ InstaRedeem (一扣即享), or convertible to miles under DBS's conversion schedule and fee rules. (COMPASS Dollar was discontinued in June 2026 and converted 1:1 into DBS$.)
- **Hang Seng +FUN Dollars:** Cash-equivalent credits usable at participating merchants or bill offset, subject to issuer expiry rules.
- **yuu Points (yuu 積分):** Coalition merchant currency (grocery, convenience, pharmacy, retail partners) with fixed redemption tiers rather than open statement credit.
- **Issuer point pools (Citi Points, BOC Gift Points / 簽賬得FUN, SC 360° Rewards, AE Membership Rewards):** Direct cash offset typically yields a lower effective value than transferring to airline partners; check the issuer's current redemption schedule.

## Miles ecosystems & conversion friction (里數生態與兌換成本)

Hong Kong miles earners mainly target **Asia Miles (亞洲萬里通)**, **Avios**, and **KrisFlyer**. Two structural details affect real yield:

1. **Auto-convert vs point pool:** Co-branded or direct-earn cards sweep miles automatically into the frequent-flyer account (often with no conversion fee), whereas flexible issuer-point cards hold points in an issuer pool until the cardholder transfers them.
2. **Conversion friction:** Pool-based transfers can involve per-transfer conversion fees, minimum transfer blocks/increments, transfer lead times, and separate expiry rules on the issuer pool vs the airline programme (activity-based extension vs hard expiry).

## Setting `assumptions.hkd_per_point`

TapClause never invents a point valuation because value depends on both the cardholder's goal and the rate's `unit`:

- **Cash-out goal:** Value `hkd_per_point` at the issuer's cash-offset redemption rate for one point of that card's currency.
- **Miles goal (`hkd_per_mile`):** Pass the cardholder's HKD-per-mile valuation directly (`score_candidates` computes `amount / value × hkd_per_point`).
- **Miles goal (`points_per_hkd` / `hkd_per_point`):** Divide the cardholder's HKD-per-mile valuation by the issuer's points-per-mile conversion ratio (`score_candidates` computes `amount × value × hkd_per_point` for `points_per_hkd`).
- **Mixed currencies in one query:** Do not pass one `hkd_per_point` across cards that earn different currencies or use different `unit` conventions (for example, yuu Points vs Asia Miles). Call `score_candidates` per currency/unit group or convert each card's points manually after reading `lookup_rates`.

## Caller checklist

1. Read `kind`, `unit`, and the card's reward currency from `lookup_rates` or `get_card` before calling `score_candidates`.
2. Confirm whether the cardholder wants cash offset or airline miles.
3. Group `points` cards by reward currency and `unit` so `assumptions.hkd_per_point` matches the formula (`hkd_per_mile` vs `points_per_hkd`).
4. Surface conversion fees, minimum transfer blocks, and expiry rules from the issuer's current terms when miles redemption is involved.
