# TapClause

A remote source of structured Hong Kong credit-card facts for other agents.

## Language

**Caller**:
An agent that invokes TapClause tools. TapClause has no person using it directly.
_Avoid_: User, customer

**Card**:
A credit-card product issued by an issuer, addressed by `id`.
_Avoid_: Product, account, the caller's card

**Issuer**:
The institution that issues a card.
_Avoid_: Bank, provider

**Rate**:
One earning or rebate rule on a card.
_Avoid_: Reward, cashback, offer

**Term**:
A condition on a card or rate: a cap, an exclusion, or a validity window.
_Avoid_: Fine print, footnote

**Tag**:
A canonical spend class, such as dining, online, or overseas. Tags overlap; one spend can match several.
_Avoid_: Category, label

**Alias**:
A free-text name — a merchant, a nickname, an abbreviation — that maps to one or more tags or cards.
_Avoid_: Keyword, synonym

**Seed**:
The generated snapshot of curated facts exported from production for local development and off-site backup — not the source of truth. Each value stays traceable to a public source.
_Avoid_: Scrape, dump, index, source of truth

**Assumption**:
An input the caller states up front when it asks for a score. The score reports the assumptions it used.
_Avoid_: Default, guess

**Unknown exclusion**:
A term the score could not check. The caller decides what to do with it.
_Avoid_: Edge case, caveat

**Exclusive group**:
A named set of rates that cannot stack on one spend — at most one row in the group earns. The caller keeps the applicable row with the best `priority` (1 wins). A rate with no group stacks freely.
_Avoid_: Tier, combo, category bucket

**Fee**:
A charge an issuer puts on a card, such as an annual fee. A record on the card itself, not a condition on a rate.
_Avoid_: Charge, cost

**Waiver**:
A way a fee is not charged — issuer-stated (first year, spend threshold) or community-reported (waived on request). The record states which kind of claim it is and who said it.
_Avoid_: Discount, exemption

**Settlement scope**:
How a transaction is billed — `local_hkd` (HKD at a Hong Kong merchant), `hkd_outside_hk` (HKD at a merchant outside Hong Kong), or `non_hkd` (a foreign currency). Issuers price the three differently: a foreign-currency rebate needs a foreign-currency bill, and an HKD bill at an outside-Hong-Kong merchant attracts its own cross-border fee.
_Avoid_: DCC, currency conversion (those describe mechanics, not the spend's class)

**Business date**:
A whole calendar date in Hong Kong (`Asia/Hong_Kong`), written `YYYY-MM-DD`. It has no time of day or offset.
_Avoid_: Local timestamp, UTC date

**Effective window**:
The period a rate, term, or fee is valid for — `effective_from` to `effective_to`, inclusive whole business dates. Either side NULL means open-ended; an inverted window is a data bug, not a state the record can hold.
_Avoid_: Promo period, validity (those sound like properties of an offer; the window is just the record's bounds)

**Clause family**:
A set of terms on different cards that instantiate the same clause concept — near-identical wording *plus* identical structured facts (kind, amounts, period, scope, and the numbers in the text). Different amounts mean different facts and never group. `search_terms` returns one representative per family and lists the remaining members as `sibling_term_ids`; grouping ranks the result list, it never removes a term.
_Avoid_: Duplicate, cluster, collapse

**Guide**:
A curated domain-knowledge document explaining a Hong Kong credit-card mechanic — such as settlement scopes, reward currencies, or payment-rail rules — with English and Hong Kong Chinese terminology. Guides cover structural mechanics, never volatile card-specific rates, caps, or dates.
_Avoid_: Wiki, article, doc, playbook

**Cardex**:
The project's former name, still present in Cloudflare resource names (`cardex-*` worker, D1 database, Vectorize indexes) and legacy file or skill names. This is deliberate — renaming live resources requires migration, so the infrastructure layer keeps the old name while the brand layer uses TapClause. Do not treat remaining `cardex` references as an unfinished rename to clean up.
_Avoid_: Treating as dead naming to purge
