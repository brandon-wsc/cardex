export const SITE = "https://cardex.brandonhk.com";
export const VERSION = "1.3.0";

export const links = {
  github: "https://github.com/brandon-wsc/cardex",
  mcp: `${SITE}/mcp`,
  skill: `${SITE}/skill.md`,
  llms: `${SITE}/llms.txt`,
  llmsFull: `${SITE}/llms-full.txt`,
  guides: `${SITE}/guides`,
  serverCard: `${SITE}/.well-known/mcp/server-card.json`,
} as const;

export const mcpConfig = `{ "mcpServers": { "cardex": { "url": "${links.mcp}" } } }`;
