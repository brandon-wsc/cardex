// Maintainer utility: submit a fact-change proposal JSON to POST /maintainer.
// Usage: MAINTAINER_TOKEN=<token> pnpm tsx src/submit-proposal.mts <file.json> [more.json ...]
// Payload shape: .agents/skills/fact-proposal (propose_change args). Endpoints:
//   MAINTAINER_URL (default https://cardex.brandonhk.com/maintainer)
import { readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/client";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const token = process.env.MAINTAINER_TOKEN;
if (!token) throw new Error("set MAINTAINER_TOKEN");
const files = process.argv.slice(2);
if (!files.length) throw new Error("usage: submit-proposal.mts <file.json> [...]");

const url = new URL(
  process.env.MAINTAINER_URL ?? "https://cardex.brandonhk.com/maintainer",
);
const transport = new StreamableHTTPClientTransport(url, {
  requestInit: { headers: { Authorization: `Bearer ${token}` } },
});
const client = new Client({ name: "proposal-submitter", version: "0.0.0" });
await client.connect(transport);
for (const f of files) {
  const payload = JSON.parse(readFileSync(f, "utf8"));
  const res = await client.callTool({ name: "propose_change", arguments: payload });
  console.log(`${f}:`, JSON.stringify(res.structuredContent ?? res.content));
}
await client.close();
