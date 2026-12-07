import annualFeesWaivers from "../../../skills/tapclause/references/annual-fees-waivers.md";
import issuerConventions from "../../../skills/tapclause/references/issuer-conventions.md";
import postingCapsWindows from "../../../skills/tapclause/references/posting-caps-windows.md";
import rewardCurrencies from "../../../skills/tapclause/references/reward-currencies.md";
import settlementAndFx from "../../../skills/tapclause/references/settlement-and-fx.md";
import walletsAndMcc from "../../../skills/tapclause/references/wallets-and-mcc.md";

const GUIDE_BASE_URL = "https://tapclause.com/guides";
const GUIDE_NOTE =
  "Curated Hong Kong credit-card domain mechanics (not D1 issuer facts). Verify card-specific rates, caps, and terms via lookup_rates, get_card, or get_term.";

export interface GuideMeta {
  slug: string;
  title: string;
  summary: string;
  keywords: string[];
  related_term_kinds: string[];
  last_reviewed_at: string;
  url: string;
}

export interface Guide extends GuideMeta {
  body: string;
}

export type GetGuideResult =
  | { ok: true; guides: GuideMeta[]; note: string }
  | { ok: true; guide: Guide; note: string }
  | { ok: false; error: "not_found"; valid_slugs: string[] };

const RAW_GUIDES: Record<string, string> = {
  "annual-fees-waivers": annualFeesWaivers,
  "issuer-conventions": issuerConventions,
  "posting-caps-windows": postingCapsWindows,
  "reward-currencies": rewardCurrencies,
  "settlement-and-fx": settlementAndFx,
  "wallets-and-mcc": walletsAndMcc,
};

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

function parseFrontmatter(raw: string): {
  fields: Record<string, string>;
  body: string;
} {
  const normalized = raw.replace(/\r\n/g, "\n");
  const match = normalized.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!match) return { fields: {}, body: normalized.trim() };

  const fields: Record<string, string> = {};
  for (const line of match[1].split("\n")) {
    const idx = line.indexOf(":");
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const val = line.slice(idx + 1).trim().replace(/^["']|["']$/g, "");
    fields[key] = val;
  }
  return { fields, body: match[2].trim() };
}

function buildGuide(slug: string, raw: string): Guide {
  const { fields, body } = parseFrontmatter(raw);
  return {
    slug,
    title: fields.title ?? "",
    summary: fields.summary ?? "",
    keywords: parseInlineList(fields.keywords ?? ""),
    related_term_kinds: parseInlineList(fields.related_term_kinds ?? ""),
    last_reviewed_at: fields.last_reviewed_at ?? "",
    url: `${GUIDE_BASE_URL}/${slug}.md`,
    body,
  };
}

const GUIDES: Guide[] = Object.entries(RAW_GUIDES)
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([slug, raw]) => buildGuide(slug, raw));

const GUIDE_BY_SLUG = new Map<string, Guide>(GUIDES.map((g) => [g.slug, g]));

function toMeta(guide: Guide): GuideMeta {
  const { body: _body, ...meta } = guide;
  return meta;
}

export function listGuides(): GuideMeta[] {
  return GUIDES.map(toMeta);
}

export function getGuide(slug?: string): GetGuideResult {
  if (slug === undefined) {
    return { ok: true, guides: listGuides(), note: GUIDE_NOTE };
  }
  const guide = GUIDE_BY_SLUG.get(slug.trim());
  if (!guide) {
    return {
      ok: false,
      error: "not_found",
      valid_slugs: GUIDES.map((g) => g.slug),
    };
  }
  return { ok: true, guide, note: GUIDE_NOTE };
}
