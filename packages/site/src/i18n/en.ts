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
    how: "How it works",
    guides: "Guides",
    faq: "FAQ",
    languageLabel: "Language",
    skip: "Skip to content",
  },
  hero: {
    titleLines: ["Know which card ", "to tap."],
    accentLine: 1,
    lede: "Ask your AI assistant which card to use for dinner, online shopping or a trip to Japan. With TapClause, it checks the rebate rates, caps and fine print on Hong Kong cards before it answers. No guessing, no copied comparison-site rankings.",
    trust: "No card numbers. TapClause never knows which cards you hold.",
  },
  prompt: {
    heading: "Set it up: paste this into your AI assistant",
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
    heading: "The hard part isn't the maths. It's the fine print.",
    items: [
      { q: "“Is it really 8% on dining?”", a: "The ad says 8%. The small print says listed merchants only." },
      { q: "“Have I hit this month's cap?”", a: "Past the cap, the rebate is 0%." },
      { q: "“Did this offer need registering?”", a: "Forget to register and you find out on your statement." },
    ],
  },
  how: {
    heading: "Set up once. Then just ask.",
    steps: [
      { title: "Paste the prompt", body: "Into Claude, Cursor, or any assistant that supports skills or MCP. It installs TapClause itself." },
      { title: "Ask like you'd ask a friend", quote: "“Going to Japan next week, which card?”" },
      { title: "Get the numbers and the catch", body: "Rates, caps, registration deadlines, and anything it couldn't confirm, so your statement holds no surprises." },
    ],
  },
  compare: {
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
    heading: "What does TapClause cover?",
    sub: "The issuers, cards and spend tags in the {date} snapshot. Data updates only through human review — this is coverage, not a recommendation.",
    issuersLabel: "Issuers and cards",
    tagsLabel: "Spend tags",
  },
  faq: {
    heading: "FAQ",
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
    heading: "Set it up by hand",
    sub: "Both together work best. MCP-only assistants can connect directly; assistants without MCP can follow the HTTP steps in skill.md.",
    skillTitle: "The skill (recommended)",
    skillBody: "Teaches your assistant what to check and which catches to flag. Save as tapclause/SKILL.md in its skills directory.",
    mcpTitle: "The data connection (MCP)",
    mcpBody: "Public, no key needed. Works on its own for both card terms and the built-in HK card guides.",
  },
  footer: {
    note: "Card terms change often. Confirm with your issuer before a big spend. TapClause is not affiliated with any issuer; card names describe facts only.",
    guides: "HK Card Guides",
    llms: "llms.txt",
    skill: "skill.md",
  },
  notFound: {
    title: "Page not found",
    body: "The link may be mistyped, or the page has moved.",
    home: "Back home",
  },
};
