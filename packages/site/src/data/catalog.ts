import seedSql from "../../../../seed/seed.sql?raw";
import skillMd from "../../../../skills/tapclause/SKILL.md?raw";

export interface CatalogCard {
  name: string;
  issuer: string;
  network: string;
}

export interface CatalogTag {
  id: string;
  label: string;
  kind: string;
}

export interface ToolSummary {
  name: string;
  when: string;
  keyArgs: string;
}

function unescapeSql(value: string): string {
  return value.replace(/''/g, "'");
}

function parseSeedSnapshot(sql: string): {
  seedAsOf: string;
  cards: CatalogCard[];
  issuers: string[];
  tags: CatalogTag[];
} {
  const seedAsOf =
    sql.match(/VALUES\('seed_as_of','([^']+)'\)/)?.[1] ?? "";

  const cards: CatalogCard[] = [];
  for (const m of sql.matchAll(
    /INSERT INTO "cards" \("id","name","issuer","network"\) VALUES\('[^']*','((?:''|[^'])*)','((?:''|[^'])*)','((?:''|[^'])*)'\);/g,
  )) {
    cards.push({
      name: unescapeSql(m[1]),
      issuer: unescapeSql(m[2]),
      network: unescapeSql(m[3]),
    });
  }
  cards.sort((a, b) => a.name.localeCompare(b.name));

  const issuers = [...new Set(cards.map((c) => c.issuer))].sort((a, b) =>
    a.localeCompare(b),
  );

  const tags: CatalogTag[] = [];
  for (const m of sql.matchAll(
    /INSERT INTO "tags" \("id","label","kind"\) VALUES\('((?:''|[^'])*)','((?:''|[^'])*)','((?:''|[^'])*)'\);/g,
  )) {
    tags.push({
      id: unescapeSql(m[1]),
      label: unescapeSql(m[2]),
      kind: unescapeSql(m[3]),
    });
  }
  tags.sort((a, b) => a.id.localeCompare(b.id));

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
