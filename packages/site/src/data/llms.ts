import skillMd from "../../../../skills/tapclause/SKILL.md?raw";
import { cardPageUrl, catalog, tools } from "./catalog";
import { guideCopy, guidePageUrl, guides } from "./guides";
import { links, SITE, VERSION } from "./links";
import { t } from "../i18n";

const faq = t("en")
  .faq.items.map((item) => `- **${item.q}** ${item.a}`)
  .join("\n");

const toolsList = [
  "| Tool | Call it when | Key args |",
  "| --- | --- | --- |",
  ...tools.map((tool) => `| \`${tool.name}\` | ${tool.when} | ${tool.keyArgs} |`),
].join("\n");

const guidesList = guides
  .map((g) => {
    const zh = guideCopy("zh-HK", g);
    return `- [${g.title}](${guidePageUrl("en", g.slug)}) / [${zh.title}](${guidePageUrl("zh-HK", g.slug)}) ([Markdown](${g.url})): ${g.summary}`;
  })
  .join("\n");

const issuersList = catalog.issuers.join(", ");
const tagsList = catalog.tags.map((tag) => `\`${tag.id}\` (${tag.label})`).join(", ");
const cardsList = catalog.cards
  .map(
    (c) =>
      `- [${c.name}](${cardPageUrl("en", c.slug)}) / [中文](${cardPageUrl("zh-HK", c.slug)}) ([Markdown](${c.mdUrl})) — ${c.issuer} (${c.network}), \`${c.id}\``,
  )
  .join("\n");

export const llmsTxt = `# TapClause

> TapClause helps people decide which Hong Kong credit card to use by giving their AI assistant structured, sourced facts about rebate rates, caps, and card terms. The assistant compares and answers; TapClause itself never ranks cards or names a best card.

TapClause is a pair: an Agent Skill that teaches an assistant what to check before it answers (caps, registration, exclusions, effective dates), and a public remote MCP server that returns the facts. It is open source under the MIT licence.

Keywords (EN / 繁體中文): Hong Kong credit cards, credit card rebate, MCP server, Agent Skill, 香港信用卡, 信用卡回贈, 現金回贈, 里數, 網購, 食飯, 海外簽賬, 跨境港幣交易費 (CBF), 動態貨幣轉換 (DCC), 電子錢包, Apple Pay, AlipayHK, PayMe, 八達通自動增值, 交稅, 年費豁免.

Status: v${VERSION} released. Verified records link to the issuer's terms with a last-checked date; any unverified record is marked \`provenance.illustrative: true\`.

## Set up

- [Skill](${links.skill}): save as \`tapclause/SKILL.md\` in the assistant's skills directory. Also usable as plain instructions for assistants without skill support.
- MCP endpoint: \`POST ${links.mcp}\` (streamable HTTP, stateless, no auth, no sign-up).
- MCP client config: \`{ "mcpServers": { "tapclause": { "url": "${links.mcp}" } } }\`
- [MCP Server Card](${links.serverCard}): machine-readable server descriptor.
- [Full context bundle](${links.llmsFull}): \`llms.txt\`, \`SKILL.md\`, and all domain guides combined in one file.

## Tools

${toolsList}

## Coverage

Snapshot as of ${catalog.seedAsOf} (live facts live in D1 and update through human-approved proposals; call \`lookup_rates\`, \`search_cards\`, or \`list_tags\` for current rows):

- Issuers (${catalog.issuers.length}): ${issuersList}
- Cards in snapshot: ${catalog.cards.length}
- Spend tags (${catalog.tags.length}): ${tagsList}

## What it does not do

- Does not rank cards or recommend a best card.
- Does not take card numbers, store which cards a user holds, or see transactions.
- Does not scrape bank sites at request time; facts are curated and every change is human-approved against the issuer's page.

## Guides

Curated Hong Kong credit-card domain mechanics (same source as \`skills/tapclause/references/\` and the \`get_guide\` MCP tool; [browse all guides](${links.guides})):

${guidesList}

## Card Fact Sheets

Individual Hong Kong credit-card fact sheets (HTML + raw Markdown, generated from the curated D1 snapshot; call \`get_card\` or \`score_candidates\` over MCP for live records):

${cardsList}

## FAQ

${faq}

## Pages

- [Home (繁體中文，香港)](${SITE}/): landing page in spoken Hong Kong Cantonese
- [Home (English)](${SITE}/en): English landing page
- [Covered Cards (繁體中文，香港)](${SITE}/cards): covered Hong Kong issuers, cards, and spend tags
- [Covered Cards (English)](${SITE}/en/cards): English coverage directory of issuers, cards, and spend tags
- [Guides (繁體中文，香港)](${links.guides}): Hong Kong credit-card mechanics guides with Cantonese Q&As + English reference
- [Guides (English)](${SITE}/en/guides): English Hong Kong credit-card mechanics guides (HTML + raw Markdown)
- [FAQ (繁體中文，香港)](${SITE}/faq): frequently asked questions in Cantonese
- [FAQ (English)](${SITE}/en/faq): frequently asked questions in English
- [Source code](${links.github}): Worker, skill, product spec (docs/PRD.md) and decision records (docs/adr/)
`;

const fullGuides = guides.map((g) => g.raw.trim()).join("\n\n---\n\n");

export const llmsFullTxt = `${llmsTxt}
---

## Agent Skill (SKILL.md)

${skillMd.trim()}

---

## Domain Guides (Full Text)

${fullGuides}
`;
