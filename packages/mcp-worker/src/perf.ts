// Curl-posture perf probe: raw streamable-HTTP POSTs against a running
// Worker — no MCP client, no initialize handshake (uat-cases A2: a bare
// tools/call with both Accept headers works stateless). Times each request
// end to end and reports min/p50/p95/max/mean per call.
//
// Every request carries x-cardex-probe so usage counters bucket the run as
// self-traffic (ADR 0016). Read tools only — report_issue is a write and
// stays out. /mcp is rate-limited to 120 req/min per IP (index.ts RATE.mcp):
// (calls x iterations) + warmup must fit under that or the tail rows are
// timing 429s, not tools.
//
// Usage: pnpm perf [baseUrl] [iterations]
//   baseUrl    default http://127.0.0.1:8787 (pnpm dev); pass the
//              verify-cardex port (8791) or the prod URL to compare.
//              Local numbers are the workerd + local-D1 floor — no TLS,
//              edge, Vectorize, or AI — a shape check, not prod latency.
//   iterations default 7 timed rounds after 1 untimed warmup round;
//              calls x (iterations+1) must stay under 120 req/min
// Env: CARDEX_PERF_URL, CARDEX_PERF_CONCURRENCY (parallel calls per
//      batch, default 1), CARDEX_PERF_DELAY_MS (sleep between calls —
//      needed for n>=50 percentile runs under the rate limit)

import { setTimeout as sleep } from "node:timers/promises";

const BASE = (
  process.argv[2] ??
  process.env.CARDEX_PERF_URL ??
  "http://127.0.0.1:8787"
).replace(/\/$/, "");
const ITERATIONS = Math.max(1, Number(process.argv[3] ?? 7) || 7);
const CONCURRENCY = Math.max(
  1,
  Number(process.env.CARDEX_PERF_CONCURRENCY ?? 1) || 1,
);
const DELAY_MS = Math.max(
  0,
  Number(process.env.CARDEX_PERF_DELAY_MS ?? 0) || 0,
);
// /mcp budget is 120 req/min per IP (index.ts RATE.mcp).
const RATE_BUDGET = 120;

const HEADERS = {
  accept: "application/json, text/event-stream",
  "content-type": "application/json",
  "x-cardex-probe": "1",
};

interface Call {
  title: string;
  method?: string; // defaults to tools/call
  params: Record<string, unknown>;
}

const tool = (name: string, args: Record<string, unknown>) => ({
  name,
  arguments: args,
});

// Mirrors demo.ts's spread so the numbers map to the documented flow, plus
// tools/list (what a bare caller pays first), the vector-backed search
// pair (search_unavailable is a legal local result — timed, not failed),
// a wide-limit read, and the domain-error paths a real caller hits.
const calls: Call[] = [
  { title: "tools/list", method: "tools/list", params: {} },
  { title: "resolve_alias 茶餐廳", params: tool("resolve_alias", { query: "茶餐廳" }) },
  { title: "lookup_rates dining", params: tool("lookup_rates", { tag_id: "dining" }) },
  { title: "get_card card_hsbc_red", params: tool("get_card", { id: "card_hsbc_red" }) },
  { title: "get_term term_hsbc_dining_cap", params: tool("get_term", { id: "term_hsbc_dining_cap" }) },
  { title: "score_candidates 茶餐廳 $800", params: tool("score_candidates", { amount_hkd: 800, alias: "茶餐廳" }) },
  { title: "score_candidates overseas $1000", params: tool("score_candidates", { amount_hkd: 1000, tag_ids: ["overseas"] }) },
  { title: "list_tags", params: tool("list_tags", {}) },
  { title: "lookup_rates dining limit 50", params: tool("lookup_rates", { tag_id: "dining", limit: 50 }) },
  { title: "lookup_rates no filter → missing_filter", params: tool("lookup_rates", {}) },
  { title: "resolve_alias no match", params: tool("resolve_alias", { query: "xyzzy_no_such_alias" }) },
  { title: "get_card missing → not_found", params: tool("get_card", { id: "card_no_such_card" }) },
  { title: "search_terms 年費", params: tool("search_terms", { query: "年費", detail: "candidates" }) },
  { title: "search_cards 年費", params: tool("search_cards", { query: "年費", detail: "candidates" }) },
];

// clean: 200 + ok:true. domain: 200 + ok:false — contract-valid per PRD
// (search_unavailable, missing_filter...), timed not failed. hard:
// non-200, isError, or an unparsed/error body — a real failure.
type Outcome = "clean" | "domain" | "hard";

interface Sample {
  ms: number;
  status: number;
  outcome: Outcome;
  error: string | null;
}

// The streamable-HTTP server may answer POSTs as one SSE message or as
// plain JSON. Both carry the JSON-RPC envelope; pull result/error out.
async function rpcBody(res: Response): Promise<Record<string, unknown>> {
  const contentType = res.headers.get("content-type") ?? "";
  if (contentType.includes("text/event-stream")) {
    const text = await res.text();
    const data = text
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n");
    return JSON.parse(data) as Record<string, unknown>;
  }
  return (await res.json()) as Record<string, unknown>;
}

interface ResultView {
  structuredContent?: { ok?: boolean; error?: string };
  isError?: boolean;
}

type OutcomeView = Pick<Sample, "outcome" | "error">;

const hardFail = (error: string): OutcomeView => ({ outcome: "hard", error });

// Domain errors arrive as isError:true AND structuredContent.ok:false —
// payload() flags every ok:false result isError (server.ts), so ok:false
// wins the classification; bare isError means no payload.
function classifyResult(result: ResultView | undefined): OutcomeView {
  if (result === undefined) return hardFail("no_result");
  const structured = result.structuredContent;
  if (structured !== undefined && structured.ok === false) {
    return { outcome: "domain", error: structured.error ?? "domain" };
  }
  if (result.isError === true) return hardFail("isError");
  return { outcome: "clean", error: null };
}

function classify(body: Record<string, unknown>): OutcomeView {
  const rpcError = body.error as { message?: string } | undefined;
  if (rpcError) return hardFail(rpcError.message ?? "rpc_error");
  return classifyResult(body.result as ResultView | undefined);
}

let rpcId = 0;
async function runCall(call: Call): Promise<Sample> {
  const t0 = performance.now();
  let res: Response;
  try {
    res = await fetch(`${BASE}/mcp`, {
      method: "POST",
      headers: HEADERS,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: ++rpcId,
        method: call.method ?? "tools/call",
        params: call.params,
      }),
    });
  } catch {
    return { ms: performance.now() - t0, status: 0, outcome: "hard", error: "unreachable" };
  }
  const ms = performance.now() - t0;
  if (res.status !== 200) {
    await res.body?.cancel().catch(() => {});
    return { ms, status: res.status, outcome: "hard", error: `http ${res.status}` };
  }
  try {
    const verdict = classify(await rpcBody(res));
    return { ms, status: res.status, ...verdict };
  } catch {
    return { ms, status: res.status, outcome: "hard", error: "unparsed_body" };
  }
}

const pct = (sorted: number[], p: number) =>
  sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];

function printRow(title: string, times: number[], n: number, note = "") {
  const mean = times.reduce((a, b) => a + b, 0) / times.length;
  console.log(
    `${title.padEnd(38)} ${String(n).padStart(3)} ${times[0].toFixed(0).padStart(6)}ms ${pct(times, 50).toFixed(0).padStart(6)}ms ${pct(times, 95).toFixed(0).padStart(6)}ms ${times[times.length - 1].toFixed(0).padStart(6)}ms ${mean.toFixed(0).padStart(6)}ms  ${note}`,
  );
}

// Warmup: cold isolate + D1 prepare on first hit skews round 1.
async function warmup() {
  for (const call of calls) {
    const s = await runCall(call);
    console.log(
      `warmup ${call.title.padEnd(38)} ${s.ms.toFixed(0).padStart(6)}ms  ${s.status} ${s.error ?? ""}`,
    );
  }
}

async function runRounds(samples: Map<string, Sample[]>) {
  for (let round = 0; round < ITERATIONS; round++) {
    for (let i = 0; i < calls.length; i += CONCURRENCY) {
      await Promise.all(
        calls.slice(i, i + CONCURRENCY).map(async (call) => {
          samples.get(call.title)!.push(await runCall(call));
        }),
      );
      if (DELAY_MS > 0) await sleep(DELAY_MS);
    }
  }
}

function noteFor(rows: Sample[]): string {
  const hardRows = rows.filter((r) => r.outcome === "hard");
  if (hardRows.length) return `HARD ${hardRows[0].error} x${hardRows.length}`;
  const domainRows = rows.filter((r) => r.outcome === "domain");
  if (domainRows.length) return `${domainRows[0].error} x${domainRows.length}`;
  return "ok";
}

function report(samples: Map<string, Sample[]>) {
  console.log(
    `\n${"call".padEnd(38)} ${"n".padStart(3)} ${"min".padStart(7)} ${"p50".padStart(7)} ${"p95".padStart(7)} ${"max".padStart(7)} ${"mean".padStart(7)}  result`,
  );
  let all: number[] = [];
  let domain = 0;
  let hard = 0;
  for (const call of calls) {
    const rows = samples.get(call.title)!;
    const times = rows.map((r) => r.ms).sort((a, b) => a - b);
    all = all.concat(times);
    domain += rows.filter((r) => r.outcome === "domain").length;
    hard += rows.filter((r) => r.outcome === "hard").length;
    printRow(call.title, times, rows.length, noteFor(rows));
  }
  all.sort((a, b) => a - b);
  printRow("ALL", all, all.length);
  if (domain > 0) {
    console.log(`\n${domain} domain-error response(s) — contract-valid, timed not failed`);
  }
  if (hard > 0) {
    console.error(`${hard} HARD failure(s) — non-200, isError, or unparsed body`);
    process.exit(1);
  }
}

async function main() {
  const total = calls.length * (ITERATIONS + 1);
  console.log(
    `cardex perf → ${BASE}/mcp  (${ITERATIONS} rounds after warmup, ${total} requests total)\n`,
  );
  if (total > RATE_BUDGET) {
    console.warn(
      `WARN ${total} requests exceeds the ${RATE_BUDGET}/min /mcp limit — tail rows will time 429s\n`,
    );
  }
  await warmup();
  const samples = new Map<string, Sample[]>(calls.map((c) => [c.title, []]));
  await runRounds(samples);
  report(samples);
}

await main();

export {};
