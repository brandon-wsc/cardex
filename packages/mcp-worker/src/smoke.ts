import { Client } from "@modelcontextprotocol/client";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

// Post-deploy / scheduled smoke check against a deployed Worker (TESTING.md
// tier "Smoke"). Hard checks gate; the search_* checks only warn because
// search_unavailable is a legal degraded state (ADR 0014, 0024). Every request
// carries x-cardex-probe so usage counters bucket it as self-traffic
// (ADR 0016 decision 5 — all owner health checks send it).
//
// Assertions are shape-only on facts (records non-empty) but exact on the
// contract (the tool-name set): facts change via the proposal loop, the
// tool surface does not.

const BASE = (
  process.argv[2] ??
  process.env.CARDEX_SMOKE_URL ??
  "https://cardex.brandonhk.com"
).replace(/\/$/, "");

const PROBE = { headers: { "x-cardex-probe": "1" } };

// Loopback targets get a dev identity automatically (DEV_ADMIN_EMAIL in
// .dev.vars), so a 200 on /admin is intentional there, not an Access hole —
// warn instead of fail. Any real hostname treats 200 as a hole; the
// ALLOW_DEV_IDENTITY escape (ADR 0008) is an explicit opt-in, not default.
const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\]|.*\.localhost)$/.test(
  new URL(BASE).hostname,
);

const EXPECTED_TOOLS = [
  "get_card",
  "get_term",
  "list_tags",
  "lookup_rates",
  "report_issue",
  "resolve_alias",
  "score_candidates",
  "search_cards",
  "search_terms",
];

let failures = 0;
const pass = (name: string, note = "") =>
  console.log(`PASS ${name}${note ? ` — ${note}` : ""}`);
const fail = (name: string, note = "") => {
  failures += 1;
  console.error(`FAIL ${name}${note ? ` — ${note}` : ""}`);
};
const warn = (name: string, note = "") =>
  console.warn(`WARN ${name}${note ? ` — ${note}` : ""}`);
const adminCheck = LOOPBACK ? warn : fail;

async function tryFetch(
  path: string,
  init?: RequestInit,
): Promise<Response | null> {
  try {
    return await fetch(`${BASE}${path}`, { ...init, ...PROBE });
  } catch {
    return null;
  }
}
const describe = (res: Response | null) =>
  res ? `status ${res.status}` : "unreachable";

const home = await tryFetch("/", { redirect: "manual" });
if (home?.status === 200) pass("GET /");
else fail("GET /", describe(home));

// Auth surfaces fail closed. /maintainer rejects with 401 when
// MAINTAINER_TOKEN is configured and 404 when it is not; either way the
// MCP handler must not answer. /admin must not serve the portal: Access
// redirects (3xx) or the Worker 401s (ADR 0008) — 200 means a hole.
const maintainer = await tryFetch("/maintainer");
if (maintainer?.status === 401 || maintainer?.status === 404) {
  pass("GET /maintainer unauthenticated", describe(maintainer));
} else {
  fail("GET /maintainer unauthenticated", describe(maintainer));
}

for (const path of ["/admin", "/admin/api/me"]) {
  const res = await tryFetch(path, { redirect: "manual" });
  if (res?.status === 200) {
    adminCheck(
      `GET ${path} unauthenticated`,
      LOOPBACK ? "returned 200 (dev identity)" : "returned 200",
    );
  } else if (res) {
    pass(`GET ${path} unauthenticated`, describe(res));
  } else {
    fail(`GET ${path} unauthenticated`, "unreachable");
  }
}

const client = new Client({ name: "cardex-smoke", version: "0.0.1" });
try {
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), {
      requestInit: PROBE,
    }),
  );
  pass("MCP initialize");

  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name).sort();
  if (JSON.stringify(names) === JSON.stringify(EXPECTED_TOOLS)) {
    pass("tools/list", names.join(", "));
  } else {
    fail("tools/list", `got ${names.join(", ")}`);
  }

  const tags = await client.callTool({ name: "list_tags", arguments: {} });
  const tagPayload = tags.structuredContent as
    | { ok?: boolean; records?: unknown[] }
    | undefined;
  if (tagPayload?.ok === true && (tagPayload.records?.length ?? 0) > 0) {
    pass("list_tags", `${tagPayload.records!.length} records`);
  } else {
    fail("list_tags", JSON.stringify(tagPayload));
  }

  try {
    const res = await client.callTool({
      name: "search_terms",
      arguments: { query: "年費", detail: "candidates" },
    });
    const body = res.structuredContent as
      | {
          ok?: boolean;
          error?: string;
          total?: number;
          dropped_ids?: string[];
          degraded_arms?: string[];
        }
      | undefined;
    if (body?.ok === true) {
      // Foreign doc ids leaking past the doc_kind filter mean the
      // index's doc_kind metadata index is missing — the equality arm
      // answers empty the same way, and neither arm errors (2026-11
      // incident). Negated-prefix so a third doc kind can't slip by.
      const leaked = (body.dropped_ids ?? []).filter(
        (id) => !id.startsWith("term_"),
      );
      const degraded = body.degraded_arms ?? [];
      if (leaked.length > 0) {
        warn(
          "search_terms",
          `foreign doc ids leaking into term arm (doc_kind filter not applied): ${leaked.join(", ")}`,
        );
      } else if (degraded.length > 0) {
        warn("search_terms", `degraded_arms: ${degraded.join(", ")}`);
      } else if ((body.total ?? 0) > 0) {
        pass("search_terms", `index answering, ${body.total} families`);
      } else {
        warn(
          "search_terms",
          "ok but zero candidates — cold index or retrieval failure",
        );
      }
    } else if (body?.error === "search_unavailable") {
      warn("search_terms", "degraded: search_unavailable");
    } else {
      warn("search_terms", `unexpected payload ${JSON.stringify(body)}`);
    }
  } catch (e) {
    warn("search_terms", `call threw: ${e}`);
  }

  // search_cards shares the index: ok+empty is legal (cold index, a query
  // nothing survives) but was also the exact signature of the missing
  // doc_kind metadata index — warn, never fail, on a dry arm.
  try {
    const res = await client.callTool({
      name: "search_cards",
      arguments: { query: "年費", detail: "candidates" },
    });
    const body = res.structuredContent as
      | {
          ok?: boolean;
          error?: string;
          total?: number;
          dropped_ids?: string[];
          degraded_arms?: string[];
        }
      | undefined;
    if (body?.ok === true) {
      const leaked = (body.dropped_ids ?? []).filter(
        (id) => !id.startsWith("card_"),
      );
      const degraded = body.degraded_arms ?? [];
      if (leaked.length > 0) {
        warn(
          "search_cards",
          `foreign doc ids leaking into card arm (doc_kind filter not applied): ${leaked.join(", ")}`,
        );
      } else if (degraded.length > 0) {
        warn("search_cards", `degraded_arms: ${degraded.join(", ")}`);
      } else if ((body.total ?? 0) > 0) {
        pass("search_cards", `index answering, ${body.total} candidates`);
      } else {
        warn(
          "search_cards",
          "ok but zero candidates — cold index or dead doc_kind filter",
        );
      }
    } else if (body?.error === "search_unavailable") {
      warn("search_cards", "degraded: search_unavailable");
    } else {
      warn("search_cards", `unexpected payload ${JSON.stringify(body)}`);
    }
  } catch (e) {
    warn("search_cards", `call threw: ${e}`);
  }
} catch (e) {
  fail("MCP connect", `${e}`);
} finally {
  await client.close().catch(() => {});
}

console.log(failures === 0 ? "\nsmoke: all hard checks passed" : `\nsmoke: ${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
