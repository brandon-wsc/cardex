import type { UI } from "./zh-HK";

const prompt = `Install TapClause so you can look up Hong Kong credit-card facts.

1. Download https://tapclause.com/skill.md and save it as tapclause/SKILL.md in your skills directory.
2. Add the TapClause MCP server (streamable HTTP, no auth): https://tapclause.com/mcp
3. If you can't install skills, connect the MCP server on its own (and read skill.md once); if you can't add MCP servers, call the endpoint over plain HTTP as skill.md describes.

Once installed, silently call list_tags with limit 3 to verify the connection — don't paste the raw output. Tell me what you installed and whether it connected, then ask which cards I hold.

TapClause returns facts only. You compare the cards, and you tell me which terms you couldn't verify.`;

export const en: UI = {
  meta: {
    title: "TapClause — Know which card to tap",
    description:
      "Ask your AI assistant which Hong Kong credit card to use. With TapClause it checks the rebate rates, caps and fine print before it answers. No card numbers, no rankings.",
    imageAlt: "TapClause — Hong Kong credit-card facts MCP server and Agent Skill",
  },
  nav: {
    tagline: "Which card to tap, sorted",
    cards: "Cards",
    guides: "Guides",
    faq: "FAQ",
    primaryLabel: "Primary",
    languageLabel: "Language",
    skip: "Skip to content",
  },
  hero: {
    eyebrow: "HK Credit Card Facts MCP",
    titleLines: ["Know which card ", "to tap."],
    lede: "Ask your AI assistant which card to use for dinner, online shopping or a trip to Japan. With TapClause, it checks the rebate rates, caps and fine print on Hong Kong cards before it answers. No guessing, no copied comparison-site rankings.",
    trust: "No card numbers. TapClause never knows which cards you hold.",
  },
  prompt: {
    heading: "Set it up: paste this into your AI assistant",
    cta: "Copy setup prompt",
    manualCta: "Manual setup",
    previewToggle: "Preview the full prompt",
    copy: "Copy",
    copied: "Copied",
    copyFailed: "Select manually",
    text: prompt,
    foot: "Do it once. After that, just ask. Prefer to set it up by hand?",
    footLink: "See below.",
  },
  demo: {
    label: "Example answer",
    by: "your assistant + TapClause",
    askedLabel: "You asked",
    asked: "“Dinner at TamJai tonight, about $280. Red Card or WAKUWAKU?”",
    colCard: "Card",
    colRate: "Dining",
    colBack: "Back on $280",
    note: "Red's 8% is a designated-merchant rate — it applies because TamJai is on the list.",
    catchHeading: "Before you tap, check",
    unknowns: {
      cap_remaining: "{card} caps this rebate each month. How much have you earned so far?",
      merchant_list: "{card} only pays this rate at listed merchants. Is this one on the list?",
      octopus_topup: "{card} excludes Octopus top-ups. Not relevant to dinner.",
    },
    cardNames: { card_hsbc_red: "Red Card", card_aeon: "WAKUWAKU" },
    foot: "Figures and open checks are TapClause's real response on the cited seed (as of {date}) — verified records, each with the terms link and last-checked date. Confirm with your issuer before relying on one.",
    stamp: ["Data as of", "{date}"],
  },
  pain: {
    eyebrow: "The real catch",
    heading: "The hard part isn't the maths. It's the fine print.",
    items: [
      { q: "“Is it really 8% on dining?”", a: "The ad says 8%. The small print says listed merchants only." },
      { q: "“Have I hit this month's cap?”", a: "Past the cap, the rebate is 0%." },
      { q: "“Did this offer need registering?”", a: "Forget to register and you find out on your statement." },
    ],
  },
  how: {
    eyebrow: "How it works",
    heading: "Set up once. Then just ask.",
    steps: [
      { title: "Paste the prompt", body: "Into Claude, Cursor, or any assistant that supports skills or MCP. It installs TapClause itself." },
      { title: "Ask like you'd ask a friend", quote: "“Going to Japan next week, which card?”" },
      { title: "Get the numbers and the catch", body: "Rates, caps, registration deadlines, and anything it couldn't confirm, so your statement holds no surprises." },
    ],
  },
  compare: {
    eyebrow: "Why TapClause",
    heading: "Your AI can already answer. Why add TapClause?",
    colTopic: "",
    colPlain: "Asking an AI chatbot as-is",
    colCardex: "With TapClause",
    rows: [
      { topic: "Where numbers come from", plain: "Memory, or whatever comparison articles it finds", cardex: "Curated terms, each with a source link and a last-checked date" },
      { topic: "Fine print", plain: "Caps, registration and excluded spend often left out", cardex: "Listed one by one; anything unverified is flagged for you to check" },
      { topic: "HK card rules", plain: "Cross-border HKD fees, DCC, e-wallets, and posting-date traps are often missed", cardex: "Built-in HK card guides covering FX/CBF, e-wallets, cap windows, reward currencies, issuer quirks, and fee waivers" },
      { topic: "Rankings", plain: "Many comparison articles are affiliate content", cardex: "TapClause doesn't rank. Your assistant compares for your spend" },
      { topic: "Local names", plain: "May not know what a cha chaan teng or UnionPay is", cardex: "Cha chaan teng, HSBC, UnionPay: say it the way you normally would" },
    ],
  },
  coverage: {
    eyebrow: "Coverage",
    heading: "What does TapClause cover?",
    summary: "Covering {issuers} issuers, {cards} Hong Kong credit cards, and {tags} spend tags.",
    cta: "Browse all covered cards →",
    issuersLabel: "Issuers and cards",
    tagsLabel: "Spend tags",
  },
  cardsPage: {
    metaTitle: "Covered Hong Kong Credit Cards — TapClause",
    metaDescription:
      "Hong Kong credit-card issuers, cards, and spend tags currently covered by TapClause. Curated facts only — never rankings.",
    eyebrow: "Cards",
    heading: "Covered Hong Kong Credit Cards",
    lede: "Issuers, cards, and spend tags currently indexed in TapClause. Select any card to inspect its curated rebate rates, caps, annual fee policy, and official issuer T&C links — facts only, never rankings.",
    cardCount: "{n} cards",
    cardCountOne: "1 card",
    colCard: "Card",
    colNetwork: "Network",
    colTags: "Tagged spend",
    colFee: "Annual fee",
    colVerified: "Verified",
    generalOnly: "General spend only",
    empty: "—",
  },
  cardDetail: {
    metaTitleSuffix: "Rates, Caps, Annual Fee & Terms — TapClause",
    metaDescription:
      "Structured Hong Kong credit-card fact sheet for {name} ({issuer}): rebate rates, caps, annual fee waiver policy, FX/CBF fees, and exclusions with official T&C sources.",
    heroNote: "Checked {date} against official {issuer} terms. Facts only — TapClause never ranks cards.",
    verifiedLabel: "Verified",
    ratesHeading: "What it earns",
    generalTag: "General spend",
    tagLabels: {
      dining: "Dining",
      supermarket: "Supermarket",
      online: "Online",
      overseas: "Overseas",
      general: "General spend",
      hotel: "Hotel",
      japan: "Japan spend",
      mobile_pay: "Mobile pay",
      entertainment: "Entertainment",
      travel: "Travel",
      transport: "Local transport",
    },
    seeClausesBelow: "See official T&C clauses below",
    ongoingWindow: "Ongoing",
    untilWindow: "Until {date}",
    fromWindow: "From {date}",
    windowBoth: "{from} – {to}",
    snapshotLag:
      "This page is the exported snapshot and can lag live records. For the current row, call get_card(\"{id}\").",
    noRates: "No active rates recorded in this snapshot.",
    capSummary: "Cap HK${cap} / {period}",
    capNoPeriod: "Cap HK${cap}",
    minSpendSummary: "Min spend HK${amount}",
    minSpendPeriod: "Min spend HK${amount} / {period}",
    rateUnits: {
      hkd_per_mile: "HK${value} / mile",
      points_per_hkd: "{value} pts / HK$1",
      hkd_per_point: "HK${value} / pt",
    },
    registerBySummary: "Register by {date}",
    beforeYouTapHeading: "Before you tap",
    annualFeeLabel: "Annual fee",
    feeUnknown: "Not publicly specified",
    waiverPolicies: {
      not_applicable: "Permanently waived",
      spend_threshold: "Waived with spend threshold",
      first_year: "First year waived",
      conditional: "Conditional waiver",
      none_known: "No published waiver",
      unknown: "Not publicly specified",
    },
    periods: {
      calendar_month: "calendar month",
      statement_month: "statement month",
      statement_cycle: "statement cycle",
      calendar_year: "year",
      per_transaction: "transaction",
    },
    ccyScopes: {
      non_hkd: "Foreign-currency fee",
      hkd_outside_hk: "Overseas HKD fee (CBF)",
      local_hkd: "Local HKD spend",
    },
    termKinds: {
      cap: "Cap",
      min_spend: "Minimum spend",
      fx_fee: "FX / CBF fee",
      settlement: "Settlement currency",
      registration_required: "Registration required",
      merchant_list: "Designated merchants only",
      channel: "Channel restriction",
      geo: "Geographic restriction",
      eligibility: "Eligibility",
      exclusion: "Exclusions",
    },
    compareHeading: "Compare this card against the rest of your wallet",
    compareBody:
      "TapClause never names a best card. Connect TapClause to your AI assistant once — next time you're about to pay, ask it to compare {name} with the other cards you hold, caps and FX fees included.",
    compareExampleLabel: "Try asking your AI",
    compareExample: "“Spending $500 here — should I tap {name} or another card in my wallet?”",
    compareCta: "Set up in your AI assistant (1 min) →",
    agentNote: "For AI agents & developers:",
    agentMcpLabel: "Remote MCP",
    agentMdLabel: "Markdown fact sheet",
    sourcesHeading: "Official sources & full T&C notes",
    sourcesNote: "Figures are curated from official issuer pages and T&C documents. Card terms change often — confirm with your issuer before a large spend.",
    fullClausesToggle: "Read all {n} recorded T&C clauses",
    sourceLink: "Official T&C",
    moreFromIssuer: "More {issuer} cards",
    allCardsLink: "Browse all covered cards →",
  },
  faq: {
    metaTitle: "FAQ — TapClause",
    metaDescription:
      "Frequently asked questions about TapClause: whether it ranks cards, privacy and card numbers, accuracy, supported AI assistants, and how terms are updated.",
    eyebrow: "FAQ",
    heading: "FAQ",
    lede: "Answers on how TapClause works, where card facts come from, privacy boundaries, and which AI assistants work with it.",
    items: [
      {
        q: "Will TapClause tell me which card is best?",
        a: "No. TapClause provides facts like rebate rates, caps and terms. Your AI assistant compares them for your spend and the cards you hold, and tells you which conditions it couldn't verify.",
      },
      {
        q: "Do I need to give a card number or log in?",
        a: "No. TapClause takes no card numbers, stores no list of your cards, and sees no transactions. Which cards you hold stays between you and your assistant.",
      },
      {
        q: "Are the numbers accurate?",
        a: "TapClause v1.3.0 is released. Most figures are cited — each verified record links to the issuer's terms with a last-checked date, and anything still unverified is flagged illustrative. Confirm with your issuer before a big spend.",
      },
      {
        q: "Which AI assistants work with it?",
        a: "Installing both the skill and MCP works best (for example in Claude or Cursor). If your assistant doesn't support local skills, connecting the MCP URL on its own still works — including the built-in HK card guides. Assistants without MCP can follow the plain HTTP method in skill.md as long as they can read a URL and send HTTP requests.",
      },
      {
        q: "How is the data updated?",
        a: "Data is curated ahead of time; nothing is scraped from bank sites on request. Every change is checked against the issuer's page and approved by a person before it goes live.",
      },
      {
        q: "Do I need to sign up or get an API key?",
        a: "No. The data connection is public, with no sign-up and no key. The source code is on GitHub under the MIT licence.",
      },
      {
        q: "Is TapClause affiliated with any card issuer?",
        a: "No. TapClause is an open-source project with no affiliation, partnership, or endorsement from any issuer. Card and issuer names are used only to describe facts; the issuer's own terms are final.",
      },
    ],
  },
  manual: {
    eyebrow: "Get started",
    heading: "Set it up by hand",
    sub: "Both together work best. MCP-only assistants can connect directly; assistants without MCP can follow the HTTP steps in skill.md.",
    skillTitle: "The skill (recommended)",
    skillBody: "Teaches your assistant what to check and which catches to flag. Save as tapclause/SKILL.md in its skills directory.",
    mcpTitle: "The data connection (MCP)",
    mcpBody: "Public, no key needed. Works on its own for both card terms and the built-in HK card guides.",
  },
  footer: {
    note: "Card terms change often. Confirm with your issuer before a big spend. TapClause is not affiliated with any issuer; card names describe facts only.",
    cards: "Cards",
    guides: "HK Card Guides",
    faq: "FAQ",
    llms: "llms.txt",
    skill: "skill.md",
  },
  guides: {
    metaTitle: "Hong Kong Credit-Card Guides — TapClause",
    metaDescription:
      "Curated, zero-affiliate reference guides to Hong Kong credit-card mechanics: CBF & DCC settlement scopes, e-wallets & MCC, reward currencies, issuer conventions, cap windows, and annual fee waivers.",
    eyebrow: "Guides",
    heading: "Hong Kong Credit-Card Mechanics",
    lede: "Curated, zero-affiliate reference guides covering the cross-issuer rules that trip up Hong Kong credit-card rebate calculations — served from the same source as TapClause's get_guide MCP tool and /llms.txt.",
    reviewedLabel: "Reviewed",
    rawMarkdownLabel: "Raw Markdown",
    faqHeading: "Common Hong Kong questions",
    referenceHeading: "Full mechanics reference",
    referenceNote: "Complete structured reference covering the underlying issuer rules and TapClause tool parameters.",
    moreHeading: "More Hong Kong credit-card guides",
    mcpCallout: {
      heading: "Need live per-card terms and rebate maths for your wallet?",
      body: "This guide explains Hong Kong market mechanics, not live per-card figures (seed snapshot as of {date}). Connect your AI assistant to TapClause's free, no-auth Remote MCP server to filter by the cards you hold, check caps and exclusions, and compare scenarios live.",
      endpointLabel: "MCP endpoint",
      toolsLabel: "Live tools",
      skillLabel: "Skill",
      serverCardLabel: "MCP Server Card",
      llmsLabel: "llms.txt",
    },
    items: {
      "settlement-and-fx": {
        title: "Settlement Scopes, CBF & DCC",
        summary:
          "How Hong Kong issuers classify local HKD, overseas HKD (CBF), and non-HKD spends — why App Store, Netflix, Agoda, and Taobao HKD bills can trigger cross-border fees, and how to avoid DCC.",
        faqs: [
          {
            q: "Why do HKD charges on App Store, Netflix, Agoda, or Taobao incur a Cross-Border Fee (CBF)?",
            a: "When a merchant is registered or acquired outside Hong Kong but bills in HKD (hkd_outside_hk), Visa and Mastercard commonly assess a Cross-Border Fee (CBF). These transactions also typically fail foreign-currency (non_hkd) bonus rates.",
          },
          {
            q: "Should you pay in HKD (DCC) or local currency when spending overseas?",
            a: "Local currency is generally safer. Choosing HKD triggers Dynamic Currency Conversion (DCC), where the merchant's acquirer applies an unfavourable exchange markup while the charge can still settle as overseas HKD (hkd_outside_hk) and lose foreign-currency bonus rates.",
          },
          {
            q: "How should you calculate net rebate on foreign-currency spend?",
            a: "Subtract the card's foreign-currency transaction fee from the gross rebate rate, and check any minimum spend or cap. TapClause's score_candidates and get_term surface fx_fee and settlement terms so your assistant can net them accurately.",
          },
        ],
      },
      "wallets-and-mcc": {
        title: "Digital Wallets, MCC & Payment Rails",
        summary:
          "How Hong Kong issuers classify Apple Pay, Google Pay, AlipayHK, WeChat Pay HK, PayMe, Octopus AAVS, and e-banking bill payments — and why MCC and exclusions affect eligibility.",
        faqs: [
          {
            q: "Does tapping Apple Pay or Google Pay count as online spend or physical spend?",
            a: "It depends on the channel and issuer rules: in-store NFC taps are typically treated as contactless/mobile-wallet retail spend rather than online spend, whereas in-app or web Apple Pay checkouts are more often classified as online. Always check the card's channel and exclusion terms.",
          },
          {
            q: "Do AlipayHK, WeChat Pay HK, PayMe transfers, or Octopus AAVS earn card rebates?",
            a: "Many Hong Kong issuers exclude e-wallet top-ups, P2P transfers, and Octopus AAVS from bonus rates, or cap them separately. Retail merchant payments via a wallet can also be treated differently from transfers or reloads.",
          },
          {
            q: "Why do tax, insurance, and utility bill payments often earn 0% rebate?",
            a: "Issuers filter transactions by Merchant Category Code (MCC) and payment rail. E-banking bill payments, IRD tax, insurance, government services, and utilities frequently fall under standard exclusion clauses — check mcc and exclusion terms before assuming a rate applies.",
          },
        ],
      },
      "posting-caps-windows": {
        title: "Posting Dates, Caps, Quotas & Stacking",
        summary:
          "How Hong Kong issuers apply transaction vs posting dates, calendar-month vs statement-cycle cap windows, registration gates, FCFS quotas, clawbacks, and exclusive_group stacking.",
        faqs: [
          {
            q: "For month-end purchases, do rebate caps follow the transaction date or posting date?",
            a: "It varies by issuer and promotion. Many offers require spending within the promo period and posting by a cut-off date; purchases in the last 2–3 days of a month often post in the next period and count against the next cap window.",
          },
          {
            q: "Do monthly rebate caps reset by calendar month or statement cycle?",
            a: "Both are common in Hong Kong: calendar-month caps reset on the 1st of each month, while statement-cycle caps reset on your card's billing date. Confirm your remaining cap before relying on a capped bonus rate.",
          },
          {
            q: "Can two bonus offers on the same card stack on one transaction?",
            a: "Not always. Some promotions sit in an exclusive_group where only one rate applies by priority, and others require prior registration or fall under first-come-first-served quotas.",
          },
        ],
      },
      "reward-currencies": {
        title: "HK Reward Currencies, Miles & Point Valuation",
        summary:
          "How Hong Kong issuers structure RewardCash, DBS$, +FUN Dollars, yuu points, and airline miles (Asia Miles, Avios, KrisFlyer) — and how to compare them with assumptions.hkd_per_point.",
        faqs: [
          {
            q: "How do RewardCash, DBS$, and +FUN Dollars differ from plain cashback?",
            a: "They typically carry a fixed statement-credit face value, but can also be converted into airline miles or other rewards whose value depends on how you redeem — and conversions may carry fees or minimum thresholds.",
          },
          {
            q: "How do you compare a miles card (Asia Miles / Avios) against a cashback card?",
            a: "Set your own HKD valuation per mile (for example via assumptions.hkd_per_point in score_candidates). TapClause does not impose a universal mile value; it calculates under your stated assumption so your assistant can compare apples to apples.",
          },
          {
            q: "Does 'X times yuu points' equal X% cashback?",
            a: "No. yuu points use their own earning ratio and redemption thresholds, so convert the point earn into effective HKD value and check designated-merchant or minimum-spend rules before comparing.",
          },
        ],
      },
      "issuer-conventions": {
        title: "Hong Kong Issuer & Network Conventions",
        summary:
          "Cross-card issuer mechanics in Hong Kong: HSBC Red Hot Rewards allocation, DBS Card+ InstaRedeem, Hang Seng +FUN Dollars, UnionPay Dual Currency accounts, and supplementary card rules.",
        faqs: [
          {
            q: "How does HSBC Red Hot Rewards of Your Choice work across categories?",
            a: "Cardholders allocate extra RewardCash multipliers across chosen spending categories (such as Dining, Home, Lifestyle, Shopping, and Overseas) subject to annual allocation windows. An assistant should confirm your allocation rather than assuming the maximum multiplier.",
          },
          {
            q: "How does a UnionPay Dual Currency card differ from Visa or Mastercard?",
            a: "UnionPay Dual Currency cards pair an HKD account with an RMB account so Mainland RMB spends post directly in RMB without foreign-currency conversion fees; non-RMB overseas fees and merchant acceptance also differ from Visa and Mastercard.",
          },
          {
            q: "Do supplementary cards have separate rebate caps from the principal card?",
            a: "Most Hong Kong issuers combine principal and supplementary card spend under one shared cap, while some welcome offers or promos exclude supplementary cards — verify eligibility terms per offer.",
          },
        ],
      },
      "annual-fees-waivers": {
        title: "Annual Fees & Waiver Practices in Hong Kong",
        summary:
          "How Hong Kong credit-card annual fee waivers work in practice — first-year waivers, automated hotlines, CS requests, banking-tier waivers, clawback risks, and card_fees.waiver_policy.",
        faqs: [
          {
            q: "Can you always waive a Hong Kong credit card's annual fee by calling the bank?",
            a: "Many mass-market cards offer automated hotline or CS fee waivers, but waivers are never guaranteed on every card. Premium or miles cards may decline waivers or require a retention spend target.",
          },
          {
            q: "What does card_fees.waiver_policy mean in TapClause?",
            a: "TapClause records only the issuer's stated fee policy (such as first-year waiver, spend threshold, banking-tier conditional, or on-request/none known) without treating anecdotal forum reports as guaranteed terms.",
          },
          {
            q: "What should you check before cancelling a card to avoid an annual fee?",
            a: "Check for unredeemed points or rebates, active instalment plans, autopay mandates, and welcome-offer clawback holding periods before closing the account.",
          },
        ],
      },
    },
  },
  notFound: {
    title: "Page not found",
    body: "The link may be mistyped, or the page has moved.",
    home: "Back home",
  },
};
