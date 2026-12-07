---
title: Digital Wallets, MCC & Payment Rails
summary: How Hong Kong issuers classify Apple Pay, Google Pay, AlipayHK, WeChat Pay HK, PayMe, Octopus AAVS, and e-banking bill payments — and how callers evaluate channel, mcc, and exclusion terms.
keywords: [Apple Pay, Google Pay, Samsung Pay, AlipayHK, 支付寶香港, WeChat Pay HK, 微信支付, PayMe, Octopus AAVS, 八達通自動增值, MCC, 商戶類別碼, online spend, 網上簽賬, bill payment, 繳費, 交稅, 保險, channel, exclusion]
related_term_kinds: [channel, mcc, exclusion, merchant_list]
last_reviewed_at: 2026-12-05
---

# Digital Wallets, MCC & Payment Rails

Hong Kong issuers evaluate a transaction on two independent signals: the **payment rail (`channel`)** used to submit the card and the **Merchant Category Code (`mcc`)** assigned by the merchant's acquirer. Paying at the same store through a different rail can change both the MCC and whether the spend counts as online, mobile, or excluded.

## Tokenised NFC wallets vs stored-value / P2P wallets (手機支付 vs 電子錢包)

| Rail | Typical MCC behaviour | Bilingual / marketing terms | Common classification trap |
|---|---|---|---|
| **Apple Pay / Google Pay / Samsung Pay** | Tokenised card; usually **passes through** the underlying merchant's MCC | Mobile payment / 手機支付 / 流動支付 | Some issuers distinguish in-app Apple Pay from physical tap-to-pay for "online spend" (網上簽賬) rates |
| **AlipayHK / WeChat Pay HK / PayMe** | Wallet acquirer typically **replaces** the merchant MCC with a wallet or P2P/transfer code | E-wallet / 電子錢包 / 轉賬 | Frequently excluded from base/online rates or capped under a separate e-wallet allowance |
| **Octopus AAVS (八達通自動增值)** | Fixed auto-add-value merchant classification | Automatic Add Value Service / 八達通自動增值 | Commonly excluded from welcome offers and bonus categories; manual top-up via Apple Pay in the Octopus app can be classified differently from AAVS depending on the issuer |
| **E-banking bill payment (網上銀行繳費)** | Issuer bill-pay rail, not card-network retail | Online bill pay / 網上繳費 / 交稅 / 水電煤 | Widely excluded from retail rebate rates unless a specific bill-pay rate exists |

## Common Hong Kong exclusion categories (常見不合資格簽賬)

Even when paid directly by card number, issuers routinely exclude specific MCC groups from eligible retail spend (合資格零售簽賬):

- **Government & tax:** Inland Revenue Department tax payments (交稅), government fees, and statutory bodies.
- **Insurance & tuition:** Insurance premiums (保險) and school/university tuition fees (學費) are excluded on many cards or capped separately.
- **Utilities & telecom:** Water, electricity, gas (水電煤), and recurring bill-pay merchants when routed through e-banking.
- **Quasi-cash & financing:** Cash advances, balance transfers, merchant interest-free instalments (免息分期), gambling, and cryptocurrency or securities purchases.

Exact inclusions and exclusions vary by issuer and card — never assume a category is included or excluded without reading the card's `exclusion`, `mcc`, and `channel` terms.

## Mapping to `unknown_exclusions` and `checked_exclusions`

TapClause cannot observe the final acquirer MCC or payment rail from a spend amount alone, so `channel`, `mcc`, `exclusion`, and `merchant_list` terms remain in `unknown_exclusions` on `score_candidates`:

- Pass `merchant` when a `merchant_list` term is present — a hit settles membership, while a miss keeps it unknown because receipt/acquirer names vary.
- Only pass an `exclusion_key` or `<kind>:<term id>` in `assumptions.checked_exclusions` after confirming the spend's rail and category with the cardholder.
- Read `get_term` on every unresolved `channel`, `mcc`, or `exclusion` id before quoting a rate.

## Caller checklist

1. Ask **how** the spend will be paid (direct card entry, Apple/Google Pay tap, in-app wallet, AlipayHK/WeChat Pay/PayMe, AAVS, or e-banking).
2. Do not assume paying on a phone equals "online spend" (網上簽賬), or that an e-wallet preserves the merchant's retail MCC.
3. Call `get_term` on every `channel`, `mcc`, `exclusion`, and `merchant_list` entry in `unknown_exclusions`.
4. Flag any unverified rail or MCC risk explicitly alongside the quoted rebate.
