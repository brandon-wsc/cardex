import { applyD1Migrations, env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import type { D1Migration } from "@cloudflare/vitest-plugin";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { buildMaintainerServer } from "./maintainer-server";
import { PUBLIC_TOOLS } from "./public-tools";
import { buildServer } from "./server";

// Wire-level contract specs for PRD v0.4: every tool input schema is strict.
// A mistyped key (tag instead of tag_id, cards instead of card_ids) must
// surface as an InvalidParams error — never silently strip to a filter-less
// call, which used to dump the whole catalog.
beforeEach(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  const statements = env.SEED_SQL.split(";")
    .map((s) => s.trim())
    .filter(Boolean);
  await env.DB.batch(statements.map((sql) => env.DB.prepare(sql)));
});

async function connect() {
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const server = buildServer(env.DB);
  await server.connect(serverTransport);
  const client = new Client({ name: "cardex-test", version: "0.0.0" });
  await client.connect(clientTransport);
  return { client, server };
}

function errorText(res: unknown): string {
  const content = (res as { content?: { type: string; text?: string }[] })
    .content;
  return (content ?? [])
    .filter((block) => block.type === "text")
    .map((block) => block.text ?? "")
    .join("");
}

describe("public tool surface", () => {
  it("exposes only the PRD tools — no report reads or proposals", async () => {
    const { client, server } = await connect();
    try {
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual([...PUBLIC_TOOLS].sort());
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("advertises release version and core operating instructions on initialize", async () => {
    const { client, server } = await connect();
    try {
      expect(client.getServerVersion()).toEqual({
        name: "tapclause",
        version: "1.3.0",
      });
      const instructions = client.getInstructions() ?? "";
      expect(instructions).toContain("facts only");
      expect(instructions).toContain("merchant_outside_hk");
      expect(instructions).toContain("unknown_exclusions");
      expect(instructions).toContain("get_guide");
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("describes as_of as a Hong Kong business date", async () => {
    const { client, server } = await connect();
    try {
      const { tools } = await client.listTools();
      for (const name of [
        "lookup_rates",
        "search_terms",
        "search_cards",
        "score_candidates",
      ]) {
        const schema = tools.find((tool) => tool.name === name)?.inputSchema as
          | { properties?: { as_of?: { description?: string } } }
          | undefined;
        expect(schema?.properties?.as_of?.description).toContain(
          "Hong Kong business date",
        );
      }
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("describes date-only fact fields as Hong Kong business dates", async () => {
    const { client, server } = await connect();
    try {
      const { tools } = await client.listTools();
      for (const name of [
        "lookup_rates",
        "get_card",
        "get_term",
        "search_terms",
        "search_cards",
        "score_candidates",
      ]) {
        const tool = tools.find((candidate) => candidate.name === name);
        expect(tool?.description).toContain(
          "Hong Kong business dates in YYYY-MM-DD form",
        );
        expect(tool?.description).toContain("audit timestamps are UTC instants");
      }
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("describes search_terms and search_cards as stable discovery", async () => {
    for (const build of [
      () => buildServer(env.DB),
      () => buildMaintainerServer(env.DB),
    ]) {
      const [clientTransport, serverTransport] =
        InMemoryTransport.createLinkedPair();
      const server = build();
      await server.connect(serverTransport);
      const client = new Client({ name: "cardex-test", version: "0.0.0" });
      await client.connect(clientTransport);
      try {
        const { tools } = await client.listTools();
        for (const name of ["search_terms", "search_cards"]) {
          const description =
            tools.find((tool) => tool.name === name)?.description ?? "";
          expect(description).not.toMatch(/experimental/i);
          expect(description.startsWith("Discovery of ")).toBe(true);
        }
      } finally {
        await client.close();
        await server.close();
      }
    }
  });
});

describe("D1 session handle", () => {
  // ADR 0030: the public server may be handed a D1DatabaseSession
  // (env.DB.withSession("first-unconstrained")) so read replicas can answer.
  // A session has no exec/dump — every tool path must run on prepare/batch
  // alone, and a session write (report_issue) still lands on the primary.
  it("serves reads and a session write through a withSession handle", async () => {
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    const session = env.DB.withSession("first-unconstrained");
    const server = buildServer(session);
    await server.connect(serverTransport);
    const client = new Client({ name: "cardex-test", version: "0.0.0" });
    await client.connect(clientTransport);
    try {
      const read = await client.callTool({
        name: "lookup_rates",
        arguments: { tag_id: "online" },
      });
      expect(read.structuredContent).toMatchObject({ ok: true, total: 2 });

      const card = await client.callTool({
        name: "get_card",
        arguments: { id: "card_hsbc_red" },
      });
      expect(card.structuredContent).toMatchObject({ ok: true });

      const report = await client.callTool({
        name: "report_issue",
        arguments: {
          card_id: "card_hsbc_red",
          field: "annual_fee",
          claimed_value: "0",
        },
      });
      expect(report.structuredContent).toMatchObject({ ok: true });
    } finally {
      await client.close();
      await server.close();
    }
  });
});

describe("strict tool input", () => {
  it("errors on a mistyped lookup_rates key instead of dumping the catalog", async () => {
    const { client, server } = await connect();
    try {
      // The footgun from the raw POST /mcp evidence: {"tag": "online"} used
      // to strip to {} and return every rate in the catalog.
      for (const args of [
        { tag: "online" },
        { cards: ["card_hsbc_red"] },
      ]) {
        const res = await client.callTool({
          name: "lookup_rates",
          arguments: args,
        });
        expect(res.isError).toBe(true);
        expect(res.structuredContent).toBeUndefined();
        expect(errorText(res)).toMatch(/invalid|unrecognized/i);
      }
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("flags a missing_filter failure with isError while keeping the structured payload", async () => {
    const { client, server } = await connect();
    try {
      const res = await client.callTool({
        name: "lookup_rates",
        arguments: {},
      });
      // Domain failure, not a protocol error: the structured ok:false
      // payload survives, but isError still tells the caller it failed.
      expect(res.isError).toBe(true);
      expect(res.structuredContent).toMatchObject({
        ok: false,
        error: "missing_filter",
      });
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("does not flag a partial success — an unknown tag still answers ok", async () => {
    const { client, server } = await connect();
    try {
      const res = await client.callTool({
        name: "lookup_rates",
        arguments: { tag_id: "tag_that_does_not_exist" },
      });
      expect(res.isError).not.toBe(true);
      expect(res.structuredContent).toMatchObject({
        ok: true,
        unknown_tag_id: "tag_that_does_not_exist",
        records: [],
      });
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("flags a score_candidates failure with isError", async () => {
    const { client, server } = await connect();
    try {
      const res = await client.callTool({
        name: "score_candidates",
        arguments: { amount_hkd: 800 },
      });
      expect(res.isError).toBe(true);
      expect(res.structuredContent).toMatchObject({
        ok: false,
        error: "missing_spend",
      });
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("accepts the documented currency and settlement inputs", async () => {
    const { client, server } = await connect();
    try {
      const res = await client.callTool({
        name: "score_candidates",
        arguments: {
          amount: 100,
          currency: "USD",
          tag_ids: ["dining"],
          merchant_outside_hk: true,
          assumptions: { hkd_per_foreign_unit: 7.8 },
        },
      });
      expect(res.isError).not.toBe(true);
      expect(res.structuredContent).toMatchObject({
        ok: true,
        amount_hkd: 780,
        currency: "USD",
        merchant_outside_hk: true,
      });
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("still answers a well-formed lookup_rates call", async () => {
    const { client, server } = await connect();
    try {
      const res = await client.callTool({
        name: "lookup_rates",
        arguments: { tag_id: "online" },
      });
      expect(res.structuredContent).toMatchObject({ ok: true, total: 2 });
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("errors on unknown keys in the other tools' input", async () => {
    const { client, server } = await connect();
    try {
      for (const [name, args] of [
        ["get_card", { card: "card_hsbc_red" }],
        ["score_candidates", { amount_hkd: 800, tag: "dining" }],
      ] as const) {
        const res = await client.callTool({ name, arguments: args });
        expect(res.isError).toBe(true);
        expect(errorText(res)).toMatch(/invalid|unrecognized/i);
      }
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("lists the valid keys on an unrecognized-key error", async () => {
    const { client, server } = await connect();
    try {
      // "tag" for tag_id is the documented footgun — the error should say
      // what was rejected and what the tool actually takes.
      const res = await client.callTool({
        name: "lookup_rates",
        arguments: { tag: "online" },
      });
      expect(res.isError).toBe(true);
      const text = errorText(res);
      expect(text).toContain('"tag"');
      expect(text).toContain("tag_id");
      expect(text).toContain("card_ids");

      const scored = await client.callTool({
        name: "score_candidates",
        arguments: { amount_hkd: 800, cards: ["card_hsbc_red"] },
      });
      expect(scored.isError).toBe(true);
      expect(errorText(scored)).toContain("card_ids");
    } finally {
      await client.close();
      await server.close();
    }
  });
});
