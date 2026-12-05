// ADR 0016: coarse server-side usage counters into Workers Analytics
// Engine. Columns are positional (AE has no named columns) — the legend
// lives in docs/adr/0016-usage-counters.md.
//
// Everything written here is a whitelisted bucket: arg key NAMES but never
// values, bucketed User-Agent/clientInfo strings, and coarse geo mapped from
// request.cf.country. Never IPs, raw UA, session ids, or free text — the
// search_terms / resolve_alias / report_issue strings stay out by construction.
import {
  DEFAULT_MAX_REQUEST_BODY_SIZE,
  readRequestBody,
} from "@modelcontextprotocol/server";

export interface DataPoint {
  blobs: string[];
  doubles: number[];
  indexes?: string[];
}

export type UsageSink = Pick<AnalyticsEngineDataset, "writeDataPoint">;

export type Surface = "mcp" | "maintainer" | "admin" | "asset_miss";

export interface ToolUsage {
  sink: UsageSink | undefined;
  surface: Surface;
  reqId: string;
  ua: string;
  country: string;
  traffic: string;
  protocol: string;
  client: string;
}

export interface RequestUsage {
  tool: ToolUsage;
  observe(body: unknown): void;
  finish(response: Response, latencyMs: number, body: unknown): Promise<void>;
}

export interface McpBody {
  parsed: boolean;
  value: unknown;
}

const NONE = "-";

const UA_MATCHES: [string, string][] = [
  ["claude", "claude"],
  ["cursor", "cursor"],
  ["chatgpt", "chatgpt"],
  ["openai", "chatgpt"],
  ["grok", "grok"],
  ["inspector", "inspector"],
  ["censys", "scanner"],
  ["masscan", "scanner"],
  ["zmap", "scanner"],
  ["python", "python"],
  ["httpx", "python"],
  ["aiohttp", "python"],
  ["node", "node"],
  ["undici", "node"],
  ["axios", "node"],
  ["mozilla", "browser"],
  ["safari", "browser"],
];

const CLIENT_BUCKETS: Record<string, string> = {
  claude: "claude",
  "claude-ai": "claude",
  "claude-desktop": "claude",
  "claude-code": "claude",
  "anthropic/claudeai": "claude",
  "anthropic/api": "anthropic_api",
  cursor: "cursor",
  "cursor-vscode": "cursor",
  chatgpt: "chatgpt",
  openai: "chatgpt",
  "openai-mcp": "chatgpt",
  codex: "codex",
  "codex-cli": "codex",
  "codex-mcp-client": "codex",
  inspector: "inspector",
  "mcp-inspector": "inspector",
  "inspector-client": "inspector",
  vscode: "vscode",
  "visual studio code": "vscode",
  "visual studio code - insiders": "vscode",
  grok: "grok",
  "gemini-cli": "gemini",
  "gemini-cli-mcp-client": "gemini",
  cline: "cline",
  "continue-client": "continue",
  "continue-cli-client": "continue",
  goose: "goose",
};

const bucketed = (value: string, matches: [string, string][]) => {
  for (const [needle, bucket] of matches) {
    if (value.includes(needle)) return bucket;
  }
  return "other";
};

// UA describes the transport; x-cardex-probe is a separate traffic dimension.
export function uaBucket(request: Request): string {
  const ua = (request.headers.get("user-agent") ?? "").toLowerCase();
  if (!ua) return NONE;
  return bucketed(ua, UA_MATCHES);
}

// MCP clientInfo.name is caller-controlled free text — exact known names map
// to buckets; everything else becomes "other" and is never recorded raw.
export function clientBucket(name: unknown): string {
  if (typeof name !== "string" || !name) return NONE;
  return CLIENT_BUCKETS[name.toLowerCase()] ?? "other";
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null;

const methodOf = (m: unknown): string | null =>
  typeof m === "object" &&
  m !== null &&
  typeof (m as { method?: unknown }).method === "string"
    ? (m as { method: string }).method
    : null;

export function rpcMethod(body: unknown): string {
  if (Array.isArray(body)) return "batch";
  const method = methodOf(body);
  if (method === null) return "none";
  switch (method) {
    case "server/discover":
    case "initialize":
    case "tools/list":
    case "tools/call":
    case "ping":
      return method;
    default:
      return method.startsWith("notifications/") ? "notification" : "other";
  }
}

const CLIENT_INFO_META = "io.modelcontextprotocol/clientInfo";
const PROTOCOL_VERSION_META = "io.modelcontextprotocol/protocolVersion";
const PROTOCOLS = new Set([
  "2024-11-05",
  "2025-03-26",
  "2025-06-18",
  "2025-11-25",
  "2026-07-28",
]);

const protocolBucket = (value: unknown): string => {
  if (typeof value !== "string" || !value) return NONE;
  return PROTOCOLS.has(value) ? value : "other";
};

const initClientName = (m: Record<string, unknown>): unknown =>
  (m as { params?: { clientInfo?: { name?: unknown } } }).params?.clientInfo
    ?.name;

const metaClientInfo = (
  m: Record<string, unknown>,
): { name?: unknown } | undefined =>
  (
    m as {
      params?: { _meta?: Record<string, { name?: unknown } | undefined> };
    }
  ).params?._meta?.[CLIENT_INFO_META];

const metaProtocol = (m: Record<string, unknown>): unknown =>
  (m as { params?: { _meta?: Record<string, unknown> } }).params?._meta?.[
    PROTOCOL_VERSION_META
  ];

const initProtocol = (m: Record<string, unknown>): unknown =>
  (m as { params?: { protocolVersion?: unknown } }).params?.protocolVersion;

function requestClient(body: unknown): string {
  const msgs = (Array.isArray(body) ? body : [body]).filter(isObject);
  for (const m of msgs) {
    if (methodOf(m) === "initialize")
      return clientBucket(initClientName(m));
    const modern = metaClientInfo(m);
    if (modern) return clientBucket(modern.name);
  }
  return NONE;
}

function requestProtocol(request: Request, body: unknown): string {
  const msgs = (Array.isArray(body) ? body : [body]).filter(isObject);
  for (const m of msgs) {
    const modern = metaProtocol(m);
    if (modern !== undefined) return protocolBucket(modern);
    if (methodOf(m) === "initialize")
      return protocolBucket(initProtocol(m));
  }
  return protocolBucket(request.headers.get("mcp-protocol-version"));
}

const trafficBucket = (request: Request): string =>
  request.headers.has("x-cardex-probe") ? "self" : "external";

export async function parseMcpBody(request: Request): Promise<McpBody> {
  try {
    // The SDK and generated Worker types use different workers-types Cf
    // generics; the runtime value is the same standard Request.
    const clone = request.clone() as unknown as Parameters<
      typeof readRequestBody
    >[0];
    const body = await readRequestBody(clone, DEFAULT_MAX_REQUEST_BODY_SIZE);
    if (body.tooLarge) return { parsed: false, value: undefined };
    return { parsed: true, value: JSON.parse(body.text) };
  } catch {
    return { parsed: false, value: undefined };
  }
}

const ARG_KEYS = new Set([
  "alias",
  "amount",
  "amount_hkd",
  "as_of",
  "assumptions",
  "card_id",
  "card_ids",
  "claimed_value",
  "currency",
  "detail",
  "evidence_url",
  "excerpt",
  "field",
  "id",
  "issuer",
  "limit",
  "merchant",
  "min_similarity",
  "note",
  "patches",
  "proposed_by",
  "query",
  "rate_id",
  "slug",
  "summary",
  "tag_id",
  "tag_ids",
  "term_id",
]);

export function argKeys(args: unknown): string {
  if (typeof args !== "object" || args === null) return NONE;
  const keys = Object.keys(args)
    .filter(
      (k) =>
        ARG_KEYS.has(k) &&
        (args as Record<string, unknown>)[k] !== undefined,
    )
    .sort();
  return keys.length ? keys.join("+") : NONE;
}

const RESULT_LISTS: Record<string, string> = {
  lookup_rates: "records",
  list_tags: "records",
  resolve_alias: "matches",
  score_candidates: "candidates",
};
const SINGLETON_RESULTS = new Set([
  "get_card",
  "get_guide",
  "get_term",
  "report_issue",
  "propose_change",
]);
const DOMAIN_ERRORS = new Set([
  "not_found",
  "invalid_limit",
  "invalid_amount",
  "invalid_currency",
  "invalid_date",
  "invalid_report",
  "missing_filter",
  "missing_spend",
  "unmapped_merchant",
  "missing_fx_rate",
  "invalid_query",
  "search_unavailable",
]);

function structuredContent(result: unknown): Record<string, unknown> | null {
  const content =
    typeof result === "object" && result !== null
      ? (result as { structuredContent?: unknown }).structuredContent
      : undefined;
  return typeof content === "object" && content !== null
    ? (content as Record<string, unknown>)
    : null;
}

function resultListKey(
  name: string,
  content: Record<string, unknown>,
): string | undefined {
  if (name === "search_terms") {
    return content.detail === "candidates" ? "candidates" : "records";
  }
  if (name === "get_guide" && Array.isArray(content.guides)) {
    return "guides";
  }
  return RESULT_LISTS[name];
}

function resultCount(name: string, result: unknown): number {
  const content = structuredContent(result);
  if (content?.ok !== true) return 0;
  const key = resultListKey(name, content);
  if (key) {
    const records = content[key];
    return Array.isArray(records) ? records.length : 0;
  }
  return SINGLETON_RESULTS.has(name) ? 1 : 0;
}

function toolError(result: unknown, outcome: string): string {
  if (outcome === "thrown") return "thrown";
  if (outcome === "ok") return NONE;
  const error = structuredContent(result)?.error;
  return typeof error === "string" && DOMAIN_ERRORS.has(error)
    ? error
    : "tool_error";
}

function outcomeFromStatus(status: number): string {
  if (status === 429) return "rate_limited";
  if (status === 401 || status === 403) return "unauthorized";
  if (status === 404) return "not_found";
  if (status >= 400) return "error";
  return "ok";
}

const JSON_RPC_ERRORS: Record<number, string> = {
  [-32700]: "parse_error",
  [-32600]: "invalid_request",
  [-32601]: "method_not_found",
  [-32602]: "invalid_params",
  [-32603]: "internal",
  [-32002]: "not_found",
  [-32020]: "header_mismatch",
  [-32021]: "missing_capability",
  [-32022]: "unsupported_protocol",
};

function jsonRpcErrorCode(body: unknown): number | null {
  const msgs = (Array.isArray(body) ? body : [body]).filter(isObject);
  for (const m of msgs) {
    const error = isObject(m.error) ? m.error : null;
    const code = error === null ? undefined : error.code;
    if (typeof code === "number") return code;
  }
  return null;
}

const STATUS_ERRORS: Record<number, string> = {
  400: "invalid_request",
  401: "unauthorized",
  403: "unauthorized",
  404: "not_found",
  405: "method_not_allowed",
  406: "not_acceptable",
  413: "payload_too_large",
  415: "unsupported_media_type",
  429: "rate_limited",
};

function statusError(status: number): string {
  return STATUS_ERRORS[status] ?? (status >= 500 ? "internal" : NONE);
}

const validationPrefix = (text: unknown): boolean =>
  typeof text === "string" && text.startsWith("Input validation error:");

function firstContentText(view: Record<string, unknown>): unknown {
  const first = Array.isArray(view.content) ? view.content[0] : undefined;
  return isObject(first) ? first.text : undefined;
}

function errorView(body: unknown): Record<string, unknown> | null {
  if (!isObject(body)) return null;
  return isObject(body.result) ? body.result : null;
}

function validationError(body: unknown): string | null {
  const view = errorView(body);
  if (view === null) return null;
  if (view.isError !== true || view.structuredContent !== undefined) {
    return null;
  }
  return validationPrefix(firstContentText(view)) ? "invalid_params" : null;
}

function classifyRpcBody(body: unknown, status: number): string {
  const code = jsonRpcErrorCode(body);
  if (code !== null) {
    const mapped = JSON_RPC_ERRORS[code];
    if (mapped) return mapped;
    const fromStatus = statusError(status);
    return fromStatus === NONE ? "rpc_error" : fromStatus;
  }
  return validationError(body) ?? statusError(status);
}

const SSE_READ_FAILED = Symbol("sse-read-failed");

async function readSseBuffer(
  reader: ReadableStreamDefaultReader<Uint8Array>,
): Promise<string | null> {
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (buffer.length <= 64 * 1024) {
      const { done, value: chunk } = await reader.read();
      if (done) break;
      buffer += decoder.decode(chunk, { stream: true });
      const end = buffer.search(/\r?\n\r?\n/);
      if (end >= 0) {
        buffer = buffer.slice(0, Math.min(end, 64 * 1024));
        break;
      }
      if (buffer.length > 64 * 1024) {
        buffer = buffer.slice(0, 64 * 1024);
        break;
      }
    }
  } catch {
    return null;
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return buffer;
}

async function firstSseMessage(response: Response): Promise<unknown> {
  const body = response.clone().body;
  if (!body) return SSE_READ_FAILED;
  const buffer = await readSseBuffer(body.getReader());
  if (buffer === null) return SSE_READ_FAILED;
  const data = buffer
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trimStart())
    .join("\n");
  try {
    return JSON.parse(data);
  } catch {
    return undefined;
  }
}

async function rpcError(response: Response): Promise<string> {
  const contentType = response.headers.get("content-type") ?? "";
  if (contentType.includes("text/event-stream")) {
    const first = await firstSseMessage(response);
    if (first === SSE_READ_FAILED) return "stream_error";
    return classifyRpcBody(first, response.status);
  }
  if (contentType.includes("application/json")) {
    const body = await response.clone().json().catch(() => undefined);
    return classifyRpcBody(body, response.status);
  }
  return statusError(response.status);
}

// One "request" row per public MCP request plus the shared context the
// "tool_call" rows need. req_id is a per-request sampling key and cannot
// link two requests by one caller; privileged surfaces stay unrecorded.
export function beginUsage(
  request: Request,
  sink: UsageSink | undefined,
  surface: Surface,
): RequestUsage {
  const reqId = crypto.randomUUID();
  const ua = uaBucket(request);
  const country =
    request.cf && typeof request.cf.country === "string"
      ? request.cf.country === "HK"
        ? "hk"
        : "other"
      : NONE;
  const activeSink = surface === "mcp" ? sink : undefined;
  const tool: ToolUsage = {
    sink: activeSink,
    surface,
    reqId,
    ua,
    country,
    traffic: trafficBucket(request),
    protocol: requestProtocol(request, undefined),
    client: NONE,
  };
  return {
    tool,
    observe(body) {
      tool.protocol = requestProtocol(request, body);
      tool.client = requestClient(body);
    },
    async finish(response, latencyMs, body) {
      if (!activeSink) return;
      const error = await rpcError(response);
      activeSink.writeDataPoint({
        blobs: [
          "request",
          surface,
          rpcMethod(body),
          outcomeFromStatus(response.status),
          ua,
          country,
          tool.client,
          tool.traffic,
          tool.protocol,
          error,
        ],
        doubles: [latencyMs],
        indexes: [reqId],
      });
    },
  };
}

const errorResult = (res: unknown): boolean =>
  isObject(res) && res.isError === true;

function writeToolCall(
  usage: ToolUsage,
  sink: UsageSink,
  name: string,
  args: unknown,
  outcome: string,
  error: string,
  count: number,
  t0: number,
): void {
  sink.writeDataPoint({
    blobs: [
      "tool_call",
      usage.surface,
      name,
      outcome,
      usage.ua,
      usage.country,
      argKeys(args),
      usage.traffic,
      usage.protocol,
      error,
      usage.client,
    ],
    doubles: [Date.now() - t0, count],
    indexes: [usage.reqId],
  });
}

export async function trackTool<T>(
  usage: ToolUsage | undefined,
  name: string,
  args: unknown,
  run: () => T | Promise<T>,
): Promise<T> {
  if (usage === undefined || usage.sink === undefined) return run();
  const sink = usage.sink;
  const t0 = Date.now();
  try {
    const res = await run();
    const outcome = errorResult(res) ? "error" : "ok";
    writeToolCall(
      usage,
      sink,
      name,
      args,
      outcome,
      toolError(res, outcome),
      resultCount(name, res),
      t0,
    );
    return res;
  } catch (err) {
    writeToolCall(usage, sink, name, args, "thrown", "thrown", 0, t0);
    throw err;
  }
}
