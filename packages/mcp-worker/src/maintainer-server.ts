import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import {
  amendProposal,
  getProposal,
  listProposals,
  MAINTAINER_IDENTITY,
  proposeChange,
  withdrawProposal,
} from "./maintain.js";
import {
  payload,
  registerReadTools,
  strictInput,
  trackServerTools,
} from "./server.js";
import type { SearchDeps } from "./server.js";
import type { ToolUsage } from "./usage.js";

const patch = strictInput({
  op: z.enum(["insert", "update", "delete"]),
  table: z.string(),
  id: z.string(),
  key: z
    .record(z.string(), z.union([z.string(), z.number(), z.null()]))
    .optional(),
  set: z
    .record(z.string(), z.union([z.string(), z.number(), z.null()]))
    .optional(),
});

// /maintainer's MCP surface: fact reads plus proposals. Public reports are
// reviewed through /admin, never exposed to the maintenance agent.
export function buildMaintainerServer(
  db: D1Database,
  deps: SearchDeps = {},
  usage?: ToolUsage,
): McpServer {
  const server = new McpServer({
    name: "tapclause-maintainer",
    version: "0.0.1",
  });
  trackServerTools(server, usage);
  registerReadTools(server, db, deps);

  server.registerTool(
    "propose_change",
    {
      description:
        "Propose a fact change for owner review. Patches are structured ops — {op: insert|update|delete, table, id, key?, set?} — whitelisted to facts tables and named columns; raw SQL is rejected simultaneously with everything else. Business-date patch columns (effective_from, effective_to, register_by, last_verified_at) accept only YYYY-MM-DD Hong Kong business dates or null. Evidence URL is required. Resubmitting identical content while a twin is in flight — pending or mid-approve — returns that proposal's proposal_id with deduplicated: true instead of stacking a duplicate. The owner approves or rejects in the portal; nothing here writes facts directly.",
      inputSchema: strictInput({
        proposed_by: z.string().optional(),
        summary: z.string(),
        evidence_url: z.string(),
        excerpt: z.string().optional(),
        patches: z.array(patch),
      }),
    },
    async (args) => payload(await proposeChange(db, args)),
  );

  server.registerTool(
    "list_proposals",
    {
      description:
        "List the maintainer's own proposals, newest first — id, summary, status, decided_by, decision_note, patch count. Filter by status to see the pending queue or the owner's decisions.",
      inputSchema: strictInput({
        status: z
          .enum(["pending", "approved", "rejected", "applied"])
          .optional(),
        limit: z.number().int().optional(),
      }),
    },
    async (args) =>
      payload(
        await listProposals(db, {
          ...args,
          proposed_by: MAINTAINER_IDENTITY,
        }),
      ),
  );

  server.registerTool(
    "get_proposal",
    {
      description:
        "Read one proposal by id — full patches joined to the live target rows (current state, not decided-state), plus status and the owner's decision_note. Use it to learn why a proposal was rejected before resubmitting.",
      inputSchema: strictInput({ id: z.string() }),
    },
    async (args) =>
      payload(await getProposal(db, args.id, MAINTAINER_IDENTITY)),
  );

  server.registerTool(
    "amend_proposal",
    {
      description:
        "Replace a pending proposal's summary, evidence_url, excerpt and patches wholesale — validated exactly like a fresh propose_change, including the YYYY-MM-DD Hong Kong business date rule for effective_from, effective_to, register_by, and last_verified_at. Only pending proposals can be amended: a decided or in-flight proposal fails already_decided. Identity and created_at never change; earlier drafts are not kept.",
      inputSchema: strictInput({
        id: z.string(),
        summary: z.string(),
        evidence_url: z.string(),
        excerpt: z.string().optional(),
        patches: z.array(patch),
      }),
    },
    async (args) =>
      payload(await amendProposal(db, args.id, args, MAINTAINER_IDENTITY)),
  );

  server.registerTool(
    "withdraw_proposal",
    {
      description:
        "Retract a pending proposal — recorded as rejected under the maintainer identity so the audit row survives; the queue slot frees immediately. Only pending proposals can be withdrawn: a decided or in-flight proposal fails already_decided. Optional note explains the withdrawal.",
      inputSchema: strictInput({
        id: z.string(),
        note: z.string().max(500).optional(),
      }),
    },
    async (args) =>
      payload(await withdrawProposal(db, args.id, args, MAINTAINER_IDENTITY)),
  );

  return server;
}
