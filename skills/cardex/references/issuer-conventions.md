---
title: Hong Kong Issuer & Network Conventions
summary: Structural issuer-level mechanics (HSBC Red Hot Rewards, DBS Card+ InstaRedeem, Hang Seng +FUN, UnionPay Dual Currency vs Visa/Mastercard/AE) that span multiple cards.
keywords: [HSBC, 滙豐, 最紅自主獎賞, Red Hot Rewards of Your Choice, 賞滋味, 賞家居, 賞享受, 賞購物, 賞世界, DBS, 星展, Card+, 一扣即享, InstaRedeem, Hang Seng, 恒生, +FUN Dollars, UnionPay, 銀聯, Dual Currency, 雙幣卡, American Express, AE, 主卡, 附屬卡]
related_term_kinds: [eligibility, channel, geo, settlement]
last_reviewed_at: 2026-12-05
---

# Hong Kong Issuer & Network Conventions

Some Hong Kong credit-card rules belong to an issuer's ecosystem or a card network rather than a single card row. Recognizing these conventions helps callers interpret T&C wording without misreading card-level facts.

## Issuer-level reward structures

- **HSBC (滙豐) — Red Hot Rewards of Your Choice (最紅自主獎賞):** Cardholders allocate bonus multiplier units across five official categories — Dining (賞滋味), Home (賞家居), Lifestyle (賞享受), Shopping (賞購物), and Overseas, Mainland China & Macau spend (賞世界, scoped to non-HK spend rather than general travel) — and manage promo opt-ins and RewardCash (RC) redemption through the Reward+ app (check HSBC's terms for per-card vs combined RC handling).
- **DBS (星展) — DBS Card+ & InstaRedeem (一扣即享):** DBS centralizes promo registration and real-time rebate offset inside the DBS Card+ app. InstaRedeem offsets eligible posted transactions using DBS$ rather than waiting for an automatic monthly statement credit.
- **Hang Seng (恒生) — +FUN Dollars & campaign registration:** Hang Seng promotions frequently require separate campaign registration per promo phase and pair bonus rates with cumulative monthly or phase spend thresholds.
- **BOC (中銀香港), Standard Chartered (渣打), Citi (花旗):**
  - **BOC:** Operates many UnionPay Dual Currency cards alongside BoC Pay; check whether a promo requires BoC Pay binding or applies to direct card spend.
  - **Standard Chartered:** Some promotions cap rebates per card while others cap per customer across all SC cards — read the `cap` term text.
  - **Citi:** Multiple cards share Citi's point-conversion ecosystem, while cash-rebate cards credit separately; verify whether a promo is per-card or per-customer.

Always verify live percentages, cap amounts, and eligible categories via `lookup_rates`, `get_card`, and `get_term` — issuer structures persist longer than their numeric parameters.

## Card network conventions in Hong Kong

| Network | Hong Kong structural behaviour |
|---|---|
| **UnionPay Dual Currency (銀聯雙幣卡)** | Maintains separate HKD and RMB sub-accounts. Mainland China RMB transactions post directly to the RMB account (avoiding standard Visa/MC foreign-currency conversion fees, though the cardholder settles the RMB balance separately). Acceptance outside Greater China is narrower than Visa/MC. |
| **Visa / Mastercard** | Broadest local and overseas acceptance, including online global platforms; standard `non_hkd` foreign-currency fees and `hkd_outside_hk` CBF rules commonly apply (see `settlement-and-fx`). |
| **American Express (AE)** | Distinct merchant acceptance footprint in Hong Kong (smaller merchants and some local chains may not accept AE) and separate fee/point schedules managed directly by AE. |

## Principal vs supplementary cards (主卡與附屬卡)

- **Shared caps & pools:** Supplementary card spend typically aggregates into the principal cardholder's monthly/promo caps and reward balance.
- **Eligibility limits:** Welcome offers, targeted promos (`targeted`), and registration actions (`registration_required`) are usually restricted to the principal cardholder (`eligibility`).

## Caller checklist

1. Use this guide to decode issuer jargon in term text (for example, 最紅自主獎賞, 一扣即享, Dual Currency RMB settlement).
2. Confirm whether the cardholder holds the principal or supplementary card and whether they have already allocated annual category choices (such as HSBC's buckets).
3. Never hardcode or assume percentages, caps, or promo dates from issuer reputation — fetch current D1 records with `lookup_rates`, `get_card`, and `get_term`.
