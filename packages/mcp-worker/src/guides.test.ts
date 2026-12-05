import { applyD1Migrations, env } from "cloudflare:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { beforeEach, describe, expect, it } from "vitest";
import { getGuide, listGuides } from "./guides";
import { buildServer } from "./server";
import { isBusinessDate } from "./time";

const CANONICAL_TERM_KINDS = new Set([
  "cap",
  "exclusion",
  "fx_fee",
  "min_spend",
  "registration_required",
  "channel",
  "mcc",
  "quota",
  "merchant_list",
  "geo",
  "targeted",
  "eligibility",
  "settlement",
]);

function claimedGuideSlugs(skillMd: string): string[] {
  const section = skillMd
    .split(/^## /m)
    .find((s) => s.startsWith("Guides"));
  if (!section) return [];
  return [...section.matchAll(/^\| `([a-z0-9-]+)`/gm)].map((m) => m[1]);
}

async function callMcp(name: string, args: Record<string, unknown>) {
  const server = buildServer(env.DB);
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "cardex-test", version: "0.0.0" });
  await client.connect(clientTransport);
  try {
    return await client.callTool({ name, arguments: args });
  } finally {
    await client.close();
    await server.close();
  }
}

describe("get_guide (ADR 0037)", () => {
  beforeEach(async () => {
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  });

  it("lists all guides with metadata and no body or D1 provenance when slug is omitted", async () => {
    const res = await callMcp("get_guide", {});
    expect(res.isError).not.toBe(true);
    const body = res.structuredContent as Record<string, unknown>;
    expect(body.ok).toBe(true);
    expect(body.provenance).toBeUndefined();
    expect(body.seed_as_of).toBeUndefined();
    expect(typeof body.note).toBe("string");

    const guides = body.guides as Array<Record<string, unknown>>;
    expect(guides.length).toBeGreaterThan(0);
    const pilot = guides.find((g) => g.slug === "settlement-and-fx");
    expect(pilot).toBeDefined();
    expect(pilot?.title).toBeTruthy();
    expect(pilot?.summary).toBeTruthy();
    expect(Array.isArray(pilot?.keywords)).toBe(true);
    expect(pilot?.url).toBe(
      "https://cardex.brandonhk.com/guides/settlement-and-fx.md",
    );
    expect(pilot?.body).toBeUndefined();
  });

  it("returns metadata plus frontmatter-stripped body for a known slug", async () => {
    const res = await callMcp("get_guide", { slug: "settlement-and-fx" });
    expect(res.isError).not.toBe(true);
    const body = res.structuredContent as Record<string, unknown>;
    expect(body.ok).toBe(true);
    expect(body.provenance).toBeUndefined();
    expect(body.seed_as_of).toBeUndefined();

    const guide = body.guide as Record<string, unknown>;
    expect(guide.slug).toBe("settlement-and-fx");
    expect(typeof guide.body).toBe("string");
    expect((guide.body as string).startsWith("---")).toBe(false);
    expect(guide.body as string).toContain("# Settlement Scopes, CBF & DCC");
  });

  it("returns not_found with valid_slugs and isError for an unknown slug", async () => {
    const res = await callMcp("get_guide", { slug: "no-such-guide" });
    expect(res.isError).toBe(true);
    const body = res.structuredContent as Record<string, unknown>;
    expect(body.ok).toBe(false);
    expect(body.error).toBe("not_found");
    expect(body.valid_slugs).toContain("settlement-and-fx");
  });

  it("rejects unrecognized input keys on get_guide", async () => {
    const res = await callMcp("get_guide", { topic: "settlement-and-fx" });
    expect(res.isError).toBe(true);
    const text = ((res.content as { type: string; text?: string }[]) ?? [])
      .map((b) => b.text ?? "")
      .join("");
    expect(text).toContain("Unrecognized key");
    expect(text).toContain("slug");
  });

  it("stays in sync with skills/cardex/references/*.md and validates frontmatter", () => {
    const diskSlugs = Object.keys(env.GUIDE_FILES).sort();
    const bundled = listGuides();
    const bundledSlugs = bundled.map((g) => g.slug).sort();
    expect(bundledSlugs).toEqual(diskSlugs);

    for (const meta of bundled) {
      const frontmatter = env.GUIDE_FILES[meta.slug].match(
        /^---\n([\s\S]*?)\n---/,
      )?.[1];
      expect(frontmatter, `missing frontmatter in ${meta.slug}`).toBeTruthy();
      expect(frontmatter).not.toMatch(/^slug:/m);
      expect(meta.title.length).toBeGreaterThan(0);
      expect(meta.summary.length).toBeGreaterThan(0);
      expect(meta.keywords.length).toBeGreaterThan(0);
      expect(isBusinessDate(meta.last_reviewed_at)).toBe(true);
      for (const kind of meta.related_term_kinds) {
        expect(
          CANONICAL_TERM_KINDS.has(kind),
          `unknown related_term_kind "${kind}" in ${meta.slug}`,
        ).toBe(true);
      }
      const loaded = getGuide(meta.slug);
      expect(loaded.ok).toBe(true);
    }
  });

  it("keeps SKILL.md ## Guides table in sync with skills/cardex/references/*.md", () => {
    const diskSlugs = Object.keys(env.GUIDE_FILES).sort();
    const skillSlugs = claimedGuideSlugs(env.CARDEX_SKILL).sort();
    expect(skillSlugs).toEqual(diskSlugs);
  });
});
