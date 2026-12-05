import { SITE } from "./links";

export interface SiteGuide {
  slug: string;
  title: string;
  summary: string;
  url: string;
  raw: string;
}

const rawModules = import.meta.glob<string>(
  "../../../../skills/cardex/references/*.md",
  { query: "?raw", import: "default", eager: true },
);

function parseMeta(raw: string): { title: string; summary: string } {
  const normalized = raw.replace(/\r\n/g, "\n");
  const match = normalized.match(/^---\n([\s\S]*?)\n---\n/);
  if (!match) return { title: "", summary: "" };
  let title = "";
  let summary = "";
  for (const line of match[1].split("\n")) {
    const idx = line.indexOf(":");
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const val = line.slice(idx + 1).trim().replace(/^["']|["']$/g, "");
    if (key === "title") title = val;
    if (key === "summary") summary = val;
  }
  return { title, summary };
}

export const guides: SiteGuide[] = Object.entries(rawModules)
  .map(([path, raw]) => {
    const file = path.split("/").pop() ?? "";
    const slug = file.replace(/\.md$/, "");
    const { title, summary } = parseMeta(raw);
    return {
      slug,
      title,
      summary,
      url: `${SITE}/guides/${slug}.md`,
      raw,
    };
  })
  .sort((a, b) => a.slug.localeCompare(b.slug));
