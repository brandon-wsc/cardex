import { applyD1Migrations, env } from "cloudflare:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import type { D1Migration } from "@cloudflare/vitest-plugin";
import { beforeEach, describe, expect, it } from "vitest";
import { buildMaintainerServer } from "./maintainer-server";

beforeEach(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  const statements = env.SEED_SQL.split(";")
    .map((s) => s.trim())
    .filter(Boolean);
  await env.DB.batch(statements.map((sql) => env.DB.prepare(sql)));
});

const connect = async () => {
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const server = buildMaintainerServer(env.DB);
  await server.connect(serverTransport);
  const client = new Client({ name: "cardex-test", version: "0.0.0" });
  await client.connect(clientTransport);
  return { client, server };
};

const call = (client: Client, name: string, args: Record<string, unknown>) =>
  client
    .callTool({ name, arguments: args })
    .then((r) => r.structuredContent as Record<string, unknown>);

describe("maintainer MCP capabilities", () => {
  it("does not expose public reports to the maintainer agent", async () => {
    const { client, server } = await connect();
    try {
      const tools = await client.listTools();
      expect(tools.tools.map((tool) => tool.name)).not.toContain("list_reports");
      await expect(
        client.callTool({ name: "list_reports", arguments: {} }),
      ).rejects.toThrow("Tool list_reports not found");
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("exposes the proposal lifecycle tools", async () => {
    const { client, server } = await connect();
    try {
      const tools = await client.listTools();
      const names = tools.tools.map((tool) => tool.name);
      for (const tool of [
        "propose_change",
        "list_proposals",
        "get_proposal",
        "amend_proposal",
        "withdraw_proposal",
      ]) {
        expect(names).toContain(tool);
      }
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("describes business-date patch columns on proposal writes", async () => {
    const { client, server } = await connect();
    try {
      const { tools } = await client.listTools();
      for (const name of ["propose_change", "amend_proposal"]) {
        const tool = tools.find((candidate) => candidate.name === name);
        expect(tool?.description).toContain(
          "YYYY-MM-DD Hong Kong business date",
        );
        expect(tool?.description).toContain("effective_from");
        expect(tool?.description).toContain("last_verified_at");
      }
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("runs the propose → amend → withdraw loop over the wire", async () => {
    const { client, server } = await connect();
    try {
      const proposed = await call(client, "propose_change", {
        proposed_by: "mallory",
        summary: "DBS quota raised to 15,000",
        evidence_url: "https://example.invalid/evidence",
        patches: [
          {
            op: "update",
            table: "terms",
            id: "term_dbs_quota",
            set: { quota_n: 15000 },
          },
        ],
      });
      expect(proposed.ok).toBe(true);
      const id = proposed.proposal_id as string;

      const stamped = await call(client, "get_proposal", { id });
      expect(
        (stamped.proposal as Record<string, unknown>).proposed_by,
      ).toBe("maintainer");

      const amended = await call(client, "amend_proposal", {
        id,
        summary: "DBS quota raised to 18,000",
        evidence_url: "https://example.invalid/new-evidence",
        patches: [
          {
            op: "update",
            table: "terms",
            id: "term_dbs_quota",
            set: { quota_n: 18000 },
          },
        ],
      });
      expect(amended.ok).toBe(true);

      const view = await call(client, "get_proposal", { id });
      const proposal = view.proposal as Record<string, unknown>;
      expect(proposal.summary).toBe("DBS quota raised to 18,000");
      expect(proposal.status).toBe("pending");

      const list = await call(client, "list_proposals", {
        status: "pending",
      });
      const ids = (list.proposals as { id: string }[]).map((p) => p.id);
      expect(ids).toContain(id);
      expect(ids).not.toContain("prop_seed_001");
      const foreign = await call(client, "get_proposal", {
        id: "prop_seed_001",
      });
      expect(foreign.ok).toBe(false);
      expect(foreign.error).toBe("not_found");

      const withdrawn = await call(client, "withdraw_proposal", { id });
      expect(withdrawn.ok).toBe(true);

      const again = await call(client, "amend_proposal", {
        id,
        summary: "too late",
        evidence_url: "https://example.invalid/new-evidence",
        patches: [
          {
            op: "update",
            table: "terms",
            id: "term_dbs_quota",
            set: { quota_n: 18000 },
          },
        ],
      });
      expect(again.ok).toBe(false);
      expect(again.error).toBe("already_decided");
    } finally {
      await client.close();
      await server.close();
    }
  });
});
