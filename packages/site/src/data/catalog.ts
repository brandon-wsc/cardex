import seedSql from "../../../../seed/seed.sql?raw";
import skillMd from "../../../../skills/tapclause/SKILL.md?raw";
import { type Locale, localePath } from "../i18n";
import { links, SITE } from "./links";

export interface CatalogTag {
  id: string;
  label: string;
  kind: string;
}

export interface CardFee {
  id: string;
  cardId: string;
  kind: string;
  feeHkd: number | null;
  waiverPolicy: string;
  waiverSourceUrl: string | null;
  text: string;
  sourceUrl: string | null;
  lastVerifiedAt: string | null;
  effectiveFrom: string | null;
  effectiveTo: string | null;
}

export interface CardRate {
  id: string;
  cardId: string;
  kind: string;
  value: number;
  unit: string;
  sourceUrl: string | null;
  lastVerifiedAt: string | null;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  exclusiveGroup: string | null;
  priority: number | null;
  tags: CatalogTag[];
  termIds: string[];
}

export interface CardTerm {
  id: string;
  cardId: string;
  kind: string;
  text: string;
  sourceUrl: string | null;
  lastVerifiedAt: string | null;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  capHkd: number | null;
  thresholdHkd: number | null;
  quotaN: number | null;
  registerBy: string | null;
  postWithinDays: number | null;
  anchor: string | null;
  anchorDays: number | null;
  period: string | null;
  exclusionKey: string | null;
  ccyScope: string | null;
}

export interface CatalogCard {
  id: string;
  slug: string;
  name: string;
  issuer: string;
  network: string;
  htmlPath: string;
  mdUrl: string;
  aliases: string[];
  fees: CardFee[];
  rates: CardRate[];
  terms: CardTerm[];
  lastVerifiedAt: string;
  sourceUrls: string[];
}

export interface ToolSummary {
  name: string;
  when: string;
  keyArgs: string;
}

type SqlCell = string | null;

function parseSqlTuples(sql: string, table: string): SqlCell[][] {
  const rows: SqlCell[][] = [];
  const prefix = `INSERT INTO "${table}" `;
  for (const line of sql.split("\n")) {
    if (!line.startsWith(prefix)) continue;
    const vi = line.indexOf("VALUES(");
    if (vi < 0) continue;
    const end = line.lastIndexOf(");");
    if (end <= vi + 7) continue;
    const body = line.slice(vi + 7, end);
    const cols: SqlCell[] = [];
    let i = 0;
    while (i < body.length) {
      if (body[i] === "'") {
        let cell = "";
        i++;
        while (i < body.length) {
          if (body[i] === "'" && body[i + 1] === "'") {
            cell += "'";
            i += 2;
          } else if (body[i] === "'") {
            i++;
            break;
          } else {
            cell += body[i++];
          }
        }
        cols.push(cell);
        if (body[i] === ",") i++;
      } else {
        let j = body.indexOf(",", i);
        if (j < 0) j = body.length;
        const raw = body.slice(i, j).trim();
        cols.push(raw === "NULL" ? null : raw);
        i = j + 1;
      }
    }
    rows.push(cols);
  }
  return rows;
}

function toNumber(cell: SqlCell | undefined): number | null {
  if (cell === null || cell === undefined || cell === "") return null;
  const n = Number(cell);
  return Number.isFinite(n) ? n : null;
}

function cardSlug(id: string): string {
  return id.replace(/^card_/, "").replace(/_/g, "-");
}

const TERM_KIND_ORDER = [
  "cap",
  "min_spend",
  "fx_fee",
  "settlement",
  "registration_required",
  "merchant_list",
  "channel",
  "geo",
  "eligibility",
  "exclusion",
];

function termKindRank(kind: string): number {
  const idx = TERM_KIND_ORDER.indexOf(kind);
  return idx === -1 ? TERM_KIND_ORDER.length : idx;
}

function parseSeedSnapshot(sql: string): {
  seedAsOf: string;
  cards: CatalogCard[];
  issuers: string[];
  tags: CatalogTag[];
} {
  const seedAsOf =
    sql.match(/VALUES\('seed_as_of','([^']+)'\)/)?.[1] ?? "";

  const tags: CatalogTag[] = parseSqlTuples(sql, "tags").map((r) => ({
    id: r[0] ?? "",
    label: r[1] ?? "",
    kind: r[2] ?? "",
  }));
  tags.sort((a, b) => a.id.localeCompare(b.id));
  const tagById = new Map(tags.map((t) => [t.id, t]));

  const rateTagMap = new Map<string, CatalogTag[]>();
  for (const r of parseSqlTuples(sql, "rate_tags")) {
    const rateId = r[0] ?? "";
    const tag = tagById.get(r[1] ?? "");
    if (!rateId || !tag) continue;
    const list = rateTagMap.get(rateId) ?? [];
    list.push(tag);
    rateTagMap.set(rateId, list);
  }

  const rateTermMap = new Map<string, string[]>();
  for (const r of parseSqlTuples(sql, "rate_terms")) {
    const rateId = r[0] ?? "";
    const termId = r[1] ?? "";
    if (!rateId || !termId) continue;
    const list = rateTermMap.get(rateId) ?? [];
    list.push(termId);
    rateTermMap.set(rateId, list);
  }

  const aliasCardMap = new Map<string, string[]>();
  for (const r of parseSqlTuples(sql, "alias_cards")) {
    const aliasText = r[0] ?? "";
    const cardId = r[1] ?? "";
    if (!aliasText || !cardId) continue;
    const list = aliasCardMap.get(cardId) ?? [];
    list.push(aliasText);
    aliasCardMap.set(cardId, list);
  }

  const feesByCard = new Map<string, CardFee[]>();
  for (const r of parseSqlTuples(sql, "card_fees")) {
    const fee: CardFee = {
      id: r[0] ?? "",
      cardId: r[1] ?? "",
      kind: r[2] ?? "",
      feeHkd: toNumber(r[3]),
      waiverPolicy: r[4] ?? "unknown",
      waiverSourceUrl: r[5] ?? null,
      text: r[6] ?? "",
      sourceUrl: r[7] ?? null,
      lastVerifiedAt: r[8] ?? null,
      effectiveFrom: r[9] ?? null,
      effectiveTo: r[10] ?? null,
    };
    const list = feesByCard.get(fee.cardId) ?? [];
    list.push(fee);
    feesByCard.set(fee.cardId, list);
  }

  const ratesByCard = new Map<string, CardRate[]>();
  for (const r of parseSqlTuples(sql, "rates")) {
    const id = r[0] ?? "";
    const cardId = r[1] ?? "";
    const rateTags = (rateTagMap.get(id) ?? []).sort((a, b) =>
      a.label.localeCompare(b.label),
    );
    const rate: CardRate = {
      id,
      cardId,
      kind: r[2] ?? "",
      value: toNumber(r[3]) ?? 0,
      unit: r[4] ?? "",
      sourceUrl: r[5] ?? null,
      lastVerifiedAt: r[6] ?? null,
      effectiveFrom: r[7] ?? null,
      effectiveTo: r[8] ?? null,
      exclusiveGroup: r[9] ?? null,
      priority: toNumber(r[10]),
      tags: rateTags,
      termIds: rateTermMap.get(id) ?? [],
    };
    const list = ratesByCard.get(cardId) ?? [];
    list.push(rate);
    ratesByCard.set(cardId, list);
  }

  const termsByCard = new Map<string, CardTerm[]>();
  for (const r of parseSqlTuples(sql, "terms")) {
    const term: CardTerm = {
      id: r[0] ?? "",
      cardId: r[1] ?? "",
      kind: r[2] ?? "",
      text: r[3] ?? "",
      sourceUrl: r[4] ?? null,
      lastVerifiedAt: r[5] ?? null,
      effectiveFrom: r[6] ?? null,
      effectiveTo: r[7] ?? null,
      capHkd: toNumber(r[8]),
      thresholdHkd: toNumber(r[9]),
      quotaN: toNumber(r[10]),
      registerBy: r[11] ?? null,
      postWithinDays: toNumber(r[12]),
      anchor: r[13] ?? null,
      anchorDays: toNumber(r[14]),
      period: r[15] ?? null,
      exclusionKey: r[16] ?? null,
      ccyScope: r[17] ?? null,
    };
    const list = termsByCard.get(term.cardId) ?? [];
    list.push(term);
    termsByCard.set(term.cardId, list);
  }

  const cards: CatalogCard[] = parseSqlTuples(sql, "cards").map((r) => {
    const id = r[0] ?? "";
    const slug = cardSlug(id);
    const fees = feesByCard.get(id) ?? [];
    const rates = (ratesByCard.get(id) ?? []).sort((a, b) => {
      if (a.unit !== b.unit) return a.unit.localeCompare(b.unit);
      return String(b.value).localeCompare(String(a.value), undefined, {
        numeric: true,
      });
    });
    const terms = (termsByCard.get(id) ?? []).sort(
      (a, b) => termKindRank(a.kind) - termKindRank(b.kind) || a.id.localeCompare(b.id),
    );
    const aliases = [...new Set(aliasCardMap.get(id) ?? [])].sort((a, b) =>
      a.localeCompare(b),
    );
    const verifiedDates = [
      ...rates.map((x) => x.lastVerifiedAt),
      ...terms.map((x) => x.lastVerifiedAt),
      ...fees.map((x) => x.lastVerifiedAt),
    ].filter((d): d is string => Boolean(d));
    const lastVerifiedAt = verifiedDates.sort().at(-1) ?? seedAsOf;
    const sourceUrls = [
      ...new Set(
        [
          ...rates.map((x) => x.sourceUrl),
          ...terms.map((x) => x.sourceUrl),
          ...fees.flatMap((x) => [x.sourceUrl, x.waiverSourceUrl]),
        ].filter((u): u is string => Boolean(u)),
      ),
    ];

    return {
      id,
      slug,
      name: r[1] ?? "",
      issuer: r[2] ?? "",
      network: r[3] ?? "",
      htmlPath: `/cards/${slug}`,
      mdUrl: `${SITE}/cards/${slug}.md`,
      aliases,
      fees,
      rates,
      terms,
      lastVerifiedAt,
      sourceUrls,
    };
  });
  cards.sort((a, b) => a.name.localeCompare(b.name));

  const issuers = [...new Set(cards.map((c) => c.issuer))].sort((a, b) =>
    a.localeCompare(b),
  );

  return { seedAsOf, cards, issuers, tags };
}

function parseSkillTools(markdown: string): ToolSummary[] {
  const section = markdown
    .split(/^## /m)
    .find((part) => part.startsWith("Tools"));
  if (!section) return [];

  const tools: ToolSummary[] = [];
  for (const m of section.matchAll(
    /^\| `([a-z][a-z0-9_]*)` \| ([^|]+) \| ([^|]+) \|$/gm,
  )) {
    tools.push({
      name: m[1].trim(),
      when: m[2].trim(),
      keyArgs: m[3].trim(),
    });
  }
  return tools;
}

export const catalog = parseSeedSnapshot(seedSql);
export const tools = parseSkillTools(skillMd);

export function toolNames(guideSlug?: string): string[] {
  return tools.map((tool) =>
    tool.name === "get_guide" && guideSlug
      ? `get_guide("${guideSlug}")`
      : tool.name,
  );
}

export function cardPagePath(locale: Locale, slug?: string): string {
  return localePath(locale, slug ? `/cards/${slug}` : "/cards");
}

export function cardPageUrl(locale: Locale, slug?: string): string {
  return `${SITE}${cardPagePath(locale, slug)}`;
}

export function openOnSnapshot(from: string | null, to: string | null): boolean {
  const asOf = catalog.seedAsOf;
  if (!asOf) return true;
  if (from && from > asOf) return false;
  if (to && to < asOf) return false;
  return true;
}

export function formatRateValue(value: number, unit: string): string {
  if (unit === "percent") return `${value}%`;
  if (unit === "hkd_per_mile") return `HK$${value} / mile`;
  if (unit === "points_per_hkd") return `${value} pts / HK$1`;
  if (unit === "hkd_per_point") return `HK$${value} / pt`;
  return `${value} ${unit}`;
}

export function formatWindow(from: string | null, to: string | null): string {
  if (from && to) return `${from} – ${to}`;
  if (from) return `From ${from}`;
  if (to) return `Until ${to}`;
  return "Ongoing";
}

export function cardMarkdown(card: CatalogCard): string {
  const lines: string[] = [
    "---",
    `id: ${card.id}`,
    `slug: ${card.slug}`,
    `name: "${card.name.replace(/"/g, '\\"')}"`,
    `issuer: "${card.issuer.replace(/"/g, '\\"')}"`,
    `network: ${card.network}`,
    `last_verified_at: ${card.lastVerifiedAt}`,
    `seed_as_of: ${catalog.seedAsOf}`,
    `aliases: [${card.aliases.map((a) => `"${a.replace(/"/g, '\\"')}"`).join(", ")}]`,
    "---",
    "",
    `# ${card.name}`,
    "",
    `- **Issuer:** ${card.issuer}`,
    `- **Network:** ${card.network}`,
    `- **Card ID (MCP):** \`${card.id}\``,
    `- **Last verified:** ${card.lastVerifiedAt} (seed snapshot as of ${catalog.seedAsOf})`,
  ];

  if (card.aliases.length > 0) {
    lines.push(`- **Also known as:** ${card.aliases.join(", ")}`);
  }

  lines.push("", "## Rebate & Earning Rates", "");
  if (card.rates.length === 0) {
    lines.push("No rates recorded in this snapshot.");
  } else {
    lines.push("| Rate | Spend tags | Effective window | Verified | Source |");
    lines.push("| --- | --- | --- | --- | --- |");
    for (const rate of card.rates) {
      const tagStr =
        rate.tags.length > 0
          ? rate.tags.map((t) => `${t.label} (\`${t.id}\`)`).join(", ")
          : "General";
      const src = rate.sourceUrl ? `[Official T&C](${rate.sourceUrl})` : "—";
      lines.push(
        `| ${formatRateValue(rate.value, rate.unit)} | ${tagStr} | ${formatWindow(rate.effectiveFrom, rate.effectiveTo)} | ${rate.lastVerifiedAt ?? "—"} | ${src} |`,
      );
    }
  }

  if (card.fees.length > 0) {
    lines.push("", "## Annual Fee & Waiver", "");
    for (const fee of card.fees) {
      const amount = fee.feeHkd === null ? "Unknown" : `HK$${fee.feeHkd.toLocaleString("en-US")}`;
      lines.push(`- **Fee (${fee.kind}):** ${amount} · **Waiver policy:** \`${fee.waiverPolicy}\``);
      if (fee.text) lines.push(`  ${fee.text}`);
      const refs = [
        fee.sourceUrl ? `[KFS / Fee schedule](${fee.sourceUrl})` : null,
        fee.waiverSourceUrl && fee.waiverSourceUrl !== fee.sourceUrl
          ? `[Waiver terms](${fee.waiverSourceUrl})`
          : null,
      ].filter(Boolean);
      if (refs.length > 0) lines.push(`  Sources: ${refs.join(" · ")}`);
    }
  }

  lines.push("", "## Terms, Caps & Exclusions", "");
  if (card.terms.length === 0) {
    lines.push("No terms recorded in this snapshot.");
  } else {
    for (const term of card.terms) {
      const meta: string[] = [];
      if (term.capHkd !== null) meta.push(`cap: HK$${term.capHkd.toLocaleString("en-US")}`);
      if (term.thresholdHkd !== null)
        meta.push(`threshold: HK$${term.thresholdHkd.toLocaleString("en-US")}`);
      if (term.period) meta.push(`period: ${term.period}`);
      if (term.registerBy) meta.push(`register by: ${term.registerBy}`);
      if (term.ccyScope) meta.push(`currency scope: ${term.ccyScope}`);
      if (term.exclusionKey) meta.push(`exclusion: ${term.exclusionKey}`);
      const window = formatWindow(term.effectiveFrom, term.effectiveTo);
      if (window !== "Ongoing") meta.push(`window: ${window}`);
      const metaSuffix = meta.length > 0 ? ` (${meta.join("; ")})` : "";
      const src = term.sourceUrl ? ` — [Source](${term.sourceUrl})` : "";
      lines.push(`- **[${term.kind}]** ${term.text}${metaSuffix}${src}`);
    }
  }

  lines.push(
    "",
    "---",
    "",
    "## Live Card Facts (TapClause MCP)",
    "",
    `This fact sheet is generated from TapClause's curated D1 snapshot (as of ${catalog.seedAsOf}). TapClause returns facts only and never ranks cards.`,
    `For live records, wallet comparison, and net-rebate calculations with explicit assumptions, connect your AI assistant to TapClause's public, no-auth Remote MCP server:`,
    "",
    `- MCP endpoint: \`POST ${links.mcp}\` (streamable HTTP, stateless, no auth)`,
    `- Fetch this card live: \`get_card("${card.id}")\``,
    `- Compare against other cards in a wallet: \`score_candidates\``,
    `- MCP Server Card: ${links.serverCard}`,
    `- Agent Skill: ${links.skill}`,
    "",
  );

  return lines.join("\n");
}
