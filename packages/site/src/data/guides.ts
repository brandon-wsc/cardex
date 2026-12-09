import { type Locale, localePath, t } from "../i18n";
import { catalog, tools } from "./catalog";
import { links, SITE } from "./links";

export interface GuideFaq {
  q: string;
  a: string;
}

export interface SiteGuide {
  slug: string;
  title: string;
  summary: string;
  keywords: string[];
  related_term_kinds: string[];
  last_reviewed_at: string;
  htmlPath: string;
  url: string;
  body: string;
  raw: string;
}

const rawModules = import.meta.glob<string>(
  "../../../../skills/tapclause/references/*.md",
  { query: "?raw", import: "default", eager: true },
);

function parseInlineList(value: string): string[] {
  const trimmed = value.trim();
  const inner =
    trimmed.startsWith("[") && trimmed.endsWith("]")
      ? trimmed.slice(1, -1)
      : trimmed;
  return inner
    .split(",")
    .map((item) => item.trim().replace(/^["']|["']$/g, ""))
    .filter(Boolean);
}

function parseMeta(raw: string): {
  title: string;
  summary: string;
  keywords: string[];
  related_term_kinds: string[];
  last_reviewed_at: string;
  body: string;
} {
  const normalized = raw.replace(/\r\n/g, "\n");
  const match = normalized.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!match) {
    return {
      title: "",
      summary: "",
      keywords: [],
      related_term_kinds: [],
      last_reviewed_at: "",
      body: normalized.trim(),
    };
  }
  const fields: Record<string, string> = {};
  for (const line of match[1].split("\n")) {
    const idx = line.indexOf(":");
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const val = line.slice(idx + 1).trim().replace(/^["']|["']$/g, "");
    fields[key] = val;
  }
  return {
    title: fields.title ?? "",
    summary: fields.summary ?? "",
    keywords: parseInlineList(fields.keywords ?? ""),
    related_term_kinds: parseInlineList(fields.related_term_kinds ?? ""),
    last_reviewed_at: fields.last_reviewed_at ?? "",
    body: match[2].trim(),
  };
}

export const guides: SiteGuide[] = Object.entries(rawModules)
  .map(([path, raw]) => {
    const file = path.split("/").pop() ?? "";
    const slug = file.replace(/\.md$/, "");
    const meta = parseMeta(raw);
    return {
      slug,
      ...meta,
      htmlPath: `/guides/${slug}`,
      url: `${SITE}/guides/${slug}.md`,
      raw,
    };
  })
  .sort((a, b) => a.slug.localeCompare(b.slug));

export const latestGuideReviewDate: string = guides
  .map((g) => g.last_reviewed_at)
  .filter(Boolean)
  .sort()
  .at(-1) ?? "";

export function guidePagePath(locale: Locale, slug?: string): string {
  return localePath(locale, slug ? `/guides/${slug}` : "/guides");
}

export function guidePageUrl(locale: Locale, slug?: string): string {
  return `${SITE}${guidePagePath(locale, slug)}`;
}

export function guideCopy(
  locale: Locale,
  guide: SiteGuide,
): { title: string; summary: string; faqs: GuideFaq[] } {
  const items = t(locale).guides.items as Record<
    string,
    { title: string; summary: string; faqs: GuideFaq[] } | undefined
  >;
  const localized = items[guide.slug];
  return {
    title: localized?.title ?? guide.title,
    summary: localized?.summary ?? guide.summary,
    faqs: localized?.faqs ?? [],
  };
}

export function guideMarkdownWithMcpFooter(guide: SiteGuide): string {
  const snapshot = catalog.seedAsOf ? ` (seed snapshot as of ${catalog.seedAsOf})` : "";
  // Tool names come from the SKILL.md table (catalog.tools), which
  // skills-docs.test.ts drift-tests against the registered tools — a
  // hand-written list here would silently go stale on the next tool change.
  const toolNames = tools
    .map((tool) => (tool.name === "get_guide" ? `get_guide("${guide.slug}")` : tool.name))
    .map((name) => `\`${name}\``)
    .join(", ");
  return `${guide.raw.trimEnd()}

---

## Live Card Facts (TapClause MCP)

This guide covers Hong Kong market mechanics${snapshot}, not live per-card rates.
For live card terms, wallet filtering, and net-rebate calculations, connect to TapClause's public, no-auth Remote MCP server:

- MCP endpoint: \`POST ${links.mcp}\` (streamable HTTP, stateless, no auth)
- MCP Server Card: ${links.serverCard}
- Agent Skill: ${links.skill}
- Tools: ${toolNames}
`;
}
