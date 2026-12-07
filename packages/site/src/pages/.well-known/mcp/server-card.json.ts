import type { APIRoute } from "astro";
import { tools } from "../../../data/catalog";
import { links, SITE, VERSION } from "../../../data/links";

const card = {
  serverInfo: {
    name: "tapclause",
    title: "TapClause",
    version: VERSION,
  },
  description:
    "Curated Hong Kong credit-card facts (rebate rates, caps, exclusions, annual fees, and domain mechanics) for AI assistants. Facts only — never names a best card or stores personal data.",
  homepage: `${SITE}/`,
  repository: links.github,
  license: "MIT",
  transport: {
    type: "streamable-http",
    url: links.mcp,
    stateless: true,
  },
  authentication: {
    required: false,
  },
  documentation: {
    llms_txt: links.llms,
    llms_full_txt: links.llmsFull,
    skill_md: links.skill,
    guides_url: links.guides,
  },
  tools: tools.map((tool) => ({
    name: tool.name,
    description: tool.when,
  })),
};

export const GET: APIRoute = () =>
  new Response(`${JSON.stringify(card, null, 2)}\n`, {
    headers: { "content-type": "application/json; charset=utf-8" },
  });
