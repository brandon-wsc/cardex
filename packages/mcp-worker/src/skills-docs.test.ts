import { applyD1Migrations, env } from "cloudflare:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import type { D1Migration } from "@cloudflare/vitest-plugin";
import type { McpServer } from "@modelcontextprotocol/server";
import { beforeEach, describe, expect, it } from "vitest";
import { buildMaintainerServer } from "./maintainer-server";
import { buildServer } from "./server";

// Drift guard for the consumer skills in skills/: each SKILL.md must name
// every tool its server registers, and its ## Tools table may not claim a
// tool the server does not have. Rename or add a tool and this goes red
// until the doc catches up.
beforeEach(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  const statements = env.SEED_SQL.split(";")
    .map((s) => s.trim())
    .filter(Boolean);
  await env.DB.batch(statements.map((sql) => env.DB.prepare(sql)));
});

async function registeredTools(server: McpServer): Promise<string[]> {
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "cardex-test", version: "0.0.0" });
  await client.connect(clientTransport);
  try {
    const { tools } = await client.listTools();
    return tools.map((tool) => tool.name);
  } finally {
    await client.close();
    await server.close();
  }
}

// The tapclause rows use the exact pattern the site's parseSkillTools
// accepts (packages/site/src/data/catalog.ts) — llms.txt, server-card.json,
// guide footers, and callouts render from that parse; the maintainer
// skill's table is two-column and lists only its maintenance tools.
function claimedTools(skillMd: string, row: RegExp): string[] {
  const section = skillMd
    .split(/^## /m)
    .find((s) => s.startsWith("Tools"));
  if (!section) return [];
  return [...section.matchAll(row)].map((m) => m[1]);
}

const SITE_ROW = /^\| `([a-z][a-z0-9_]*)` \| ([^|]+) \| ([^|]+) \|$/gm;
const MAINTAINER_ROW = /^\| `([a-z][a-z0-9_]*)` \| .+ \|$/gm;

describe.each([
  ["tapclause", SITE_ROW, () => buildServer(env.DB), () => env.CARDEX_SKILL],
  [
    "tapclause-maintainer",
    MAINTAINER_ROW,
    () => buildMaintainerServer(env.DB),
    () => env.MAINTAINER_SKILL,
  ],
])("%s consumer skill stays in sync with its server", (_, row, build, skillMd) => {
  it("names every registered tool somewhere in the doc", async () => {
    for (const name of await registeredTools(build())) {
      expect(skillMd(), `missing \`${name}\``).toContain(`\`${name}\``);
    }
  });

  it("claims no tool in its ## Tools table that the server lacks", async () => {
    const registered = await registeredTools(build());
    for (const name of claimedTools(skillMd(), row)) {
      expect(registered, `doc claims \`${name}\``).toContain(name);
    }
  });
});

describe("tapclause ## Tools table is the renderable inventory", () => {
  it("lists every registered tool in a row the site parser accepts", async () => {
    const claimed = claimedTools(env.CARDEX_SKILL, SITE_ROW);
    expect(claimed.length).toBeGreaterThan(0);
    for (const name of await registeredTools(buildServer(env.DB))) {
      expect(claimed, `missing \`${name}\` in the ## Tools table`).toContain(name);
    }
  });
});
