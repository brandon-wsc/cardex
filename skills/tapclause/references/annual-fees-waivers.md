---
title: Annual Fees & Waiver Practices in Hong Kong
summary: How Hong Kong credit-card annual fee waivers work in practice — automated hotlines, CS requests, banking-tier waivers, and cancellation risks — and how they map to card_fees.waiver_policy.
keywords: [annual fee, 年費, waiver, 豁免年費, 免年費, waiver_policy, first_year, spend_threshold, conditional, on_request, none_known, hotline, 語音熱線, retention, 剪卡, card_fees]
related_term_kinds: []
last_reviewed_at: 2026-12-05
---

# Annual Fees & Waiver Practices in Hong Kong

Many Hong Kong credit cards publish a headline annual fee (`fee_hkd`) that cardholders rarely pay in practice — while a smaller group of premium or miles cards enforce hard annual fees. Distinguishing official issuer waivers from community-reported goodwill waivers prevents misleading advice.

## TapClause `card_fees` and `waiver_policy` vocabulary

Annual fees live in `card_fees` (returned by `get_card`), separate from rate `terms`. Each fee record carries two distinct citations: `source_url` (the issuer's official fee schedule) and `waiver_source_url` (evidence for the waiver claim, which may be an issuer page or a community report).

| `waiver_policy` | Meaning | How callers should phrase it |
|---|---|---|
| `not_applicable` | Card carries no annual fee (perpetually fee-free / 永久免年費) | State that no annual fee applies per the issuer schedule |
| `first_year` | Issuer waives the first year (or stated initial years) automatically | Note the waived period and that later years require checking or requesting a waiver |
| `spend_threshold` | Issuer publishes an annual spend target that automatically waives the fee | Cite the threshold from the fee `text` / `source_url` |
| `conditional` | Waived when holding a qualifying relationship (such as a priority/premier banking tier or payroll account) | State the required relationship condition |
| `on_request` | Community-reported goodwill waiver (phone hotline, app, or CS) — **not** a contractual guarantee | Explicitly frame as commonly waived on request, not guaranteed |
| `none_known` | No routine waiver path is known (common on hard-fee premium or travel cards) | Treat the annual fee as a real recurring cost |
| `unknown` | Waiver practice has not been verified | Advise the cardholder to check with the issuer |

## How Hong Kong fee waivers work in practice (香港豁免年費實務)

1. **Automated phone hotline / in-app self-service (語音熱線 / App 自助):** For mainstream mass-market cards, issuers often provide an automated IVR menu or in-app button that approves a waiver immediately once the fee posts.
2. **CS / Live Chat request (聯絡客服申請):** When automated waiver is unavailable or declined, cardholders contact customer service to request a discretionary waiver; approval typically depends on recent spend and account standing.
3. **Banking relationship tiers (理財戶口豁免):** Holding an issuer's wealth/priority tier (for example, Premier, Priority, or Preferred banking) often waives annual fees automatically on designated cards while the tier is maintained.
4. **Hard-fee cards (硬年費卡):** High-tier travel, lounge, or co-branded miles cards often refuse waivers because the fee funds bundled perks or renewal miles.

## Timing, retention & cancellation considerations (申請時機與剪卡注意事項)

- **When to request:** Wait until the annual fee actually appears on the monthly statement, then contact the issuer **before** the statement due date so the fee is reversed without late charges.
- **If a waiver is refused:** Ask whether a product downgrade / no-fee switch is available before cancelling.
- **Before cancelling a card (剪卡):** Redeem or transfer remaining points/RewardCash (some issuers forfeit balances on closure), settle any active merchant instalment plans (cancellation can accelerate remaining instalments), and move recurring autopay instructions.

## Caller checklist

1. Call `get_card` and inspect `fees[]` (`fee_hkd`, `waiver_policy`, `text`, `source_url`, `waiver_source_url`).
2. Never present `on_request` as a guaranteed permanent fee waiver.
3. Remind cardholders comparing a hard-fee (`none_known`) card to weigh the recurring `fee_hkd` against expected annual rebates and perks.
