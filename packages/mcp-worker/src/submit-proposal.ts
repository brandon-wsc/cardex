// Payload shape: .agents/skills/fact-proposal (propose_change args)
import { readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/client";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const token = process.env.MAINTAINER_TOKEN;
if (!token) throw new Error("set MAINTAINER_TOKEN");
const files = process.argv.slice(2);
if (!files.length) throw new Error("usage: submit-proposal.ts <file.json> [...]");

const url = new URL(
  process.env.MAINTAINER_URL ?? "https://cardex.brandonhk.com/maintainer",
);
const headers: Record<string, string> = {
  Authorization: `Bearer ${token}`,
  "x-cardex-probe": "1",
};
if (process.env.CF_ACCESS_CLIENT_ID && process.env.CF_ACCESS_CLIENT_SECRET) {
  headers["CF-Access-Client-Id"] = process.env.CF_ACCESS_CLIENT_ID;
  headers["CF-Access-Client-Secret"] = process.env.CF_ACCESS_CLIENT_SECRET;
}
const transport = new StreamableHTTPClientTransport(url, {
  requestInit: { headers },
});
const client = new Client({ name: "proposal-submitter", version: "0.0.0" });
await client.connect(transport);
for (const f of files) {
  const payload = JSON.parse(readFileSync(f, "utf8"));
  const res = await client.callTool({ name: "propose_change", arguments: payload });
  console.log(`${f}:`, JSON.stringify(res.structuredContent ?? res.content));
}
await client.close();
