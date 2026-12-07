---
title: Settlement Scopes, CBF & DCC
summary: How Hong Kong issuers classify local HKD, overseas HKD (CBF), and non-HKD spends — and how to pass currency and merchant_outside_hk to score_candidates.
keywords: [CBF, DCC, Cross-Border Fee, Dynamic Currency Conversion, 跨境港幣交易費, 海外港幣簽賬, 動態貨幣轉換, 外幣手續費, 外幣簽賬, local_hkd, hkd_outside_hk, non_hkd]
related_term_kinds: [settlement, fx_fee]
last_reviewed_at: 2026-12-05
---

# Settlement Scopes, CBF & DCC

Hong Kong card issuers price a transaction along two independent axes: **billing currency** (HKD vs non-HKD) and **merchant location / acquirer region** (Hong Kong vs outside Hong Kong). Getting either axis wrong causes callers to misclassify rebates or miss fees.

## The three settlement classes (`ccy_scope`)

TapClause models the three classes issuers distinguish:

| Class | Meaning | Bilingual / marketing terms | How to pass to `score_candidates` |
|---|---|---|---|
| `local_hkd` | Billed in HKD by a Hong Kong-registered merchant | Local HKD spend / 本地港幣簽賬 | `currency: "HKD"`, `merchant_outside_hk: false` |
| `hkd_outside_hk` | Billed in HKD by a merchant registered or acquiring outside Hong Kong | Cross-border HKD / 海外商戶港幣簽賬 / 跨境港幣交易 | `currency: "HKD"`, `merchant_outside_hk: true` |
| `non_hkd` | Billed in any foreign currency (JPY, USD, EUR, GBP, etc.) | Foreign currency spend / 外幣簽賬 | `currency: "<ISO-4217>"` (e.g. `"JPY"`) |

`amount_hkd` only gives the converted HKD figure — it does **not** assert billing currency. Always pass `currency` when known, and pass `merchant_outside_hk` whenever an HKD bill may land at an overseas merchant. Omitting `currency` keeps both `settlement` and `fx_fee` terms in `unknown_exclusions`; passing `currency: "HKD"` without `merchant_outside_hk` still deterministically fails `non_hkd` `settlement` terms (`settlement_unmet`) and clears default (`non_hkd`) `fx_fee` terms, leaving only `local_hkd` / `hkd_outside_hk` terms in `unknown_exclusions`.

## Cross-Border Fee (CBF / 跨境港幣交易費)

When a merchant acquired outside Hong Kong bills in HKD (`hkd_outside_hk`), Visa and Mastercard typically pass through a cross-border assessment fee (industry norm ~1%, though exact issuer policies vary; UnionPay and American Express historically handle this differently).

- **Common HK traps:** Global digital platforms and travel sites — such as App Store, Netflix, Spotify, Steam, Uber, Airbnb, and overseas OTAs (Agoda, Booking.com, Trip.com) — frequently charge HKD while settling through an overseas acquirer.
- **Double hit:** An `hkd_outside_hk` spend often **fails** `non_hkd` foreign-currency bonus rates (`settlement_unmet` in `failed_terms`) while **still** triggering a `hkd_outside_hk`-scoped `fx_fee` term.
- **How to verify:** Always check each card's `fx_fee` and `settlement` terms via `get_term` or `score_candidates` rather than assuming a network-wide fee figure.

## Foreign-Currency Fee (`non_hkd` / 外幣交易手續費)

A `non_hkd` bill usually incurs an issuer foreign-currency conversion fee (commonly ~1.95% on Visa/Mastercard, ~2% on AE, lower or waived on some UnionPay or specialty cards). TapClause `fx_fee` terms flag the fee in `unknown_exclusions` without deducting a number — net the issuer's stated fee against the gross rebate before comparing cards.

## Dynamic Currency Conversion (DCC / 動態貨幣轉換)

At overseas physical terminals or foreign websites, merchants may offer to bill in HKD instead of local currency. This is **DCC**:

1. The merchant's acquirer sets an unfavourable exchange-rate markup (HKMA has noted typical markups around 1.5%–4%, and 5% or more on less-common currencies).
2. Because the bill lands as `hkd_outside_hk`, it can **still** trigger CBF and **disqualify** `non_hkd` overseas bonus rates.
3. Unless the user explicitly confirmed they chose HKD billing, assume overseas travel spend settles in local foreign currency (`non_hkd`) and warn against DCC when relevant.

## Caller checklist

1. Ask or infer both **billing currency** and **whether the merchant is registered outside Hong Kong**.
2. Pass `currency` into `score_candidates` — paired with `amount` + `assumptions.hkd_per_foreign_unit` for non-HKD spends, and `merchant_outside_hk` for HKD spends.
3. Inspect `failed_terms` (`settlement_unmet`) before quoting any foreign-currency bonus rate.
4. Read `get_term` on every `fx_fee` entry in `unknown_exclusions` and net the fee from the gross rebate.
