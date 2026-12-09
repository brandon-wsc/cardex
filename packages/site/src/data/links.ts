export const SITE = "https://tapclause.com";
export const VERSION = "1.4.0";

export const links = {
  github: "https://github.com/brandon-wsc/tapclause",
  mcp: `${SITE}/mcp`,
  skill: `${SITE}/skill.md`,
  llms: `${SITE}/llms.txt`,
  llmsFull: `${SITE}/llms-full.txt`,
  guides: `${SITE}/guides`,
  serverCard: `${SITE}/.well-known/mcp/server-card.json`,
} as const;

export const mcpConfig = `{ "mcpServers": { "tapclause": { "url": "${links.mcp}" } } }`;
