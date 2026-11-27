import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/client";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const REPO_ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const MCP_URL =
  process.env.MCP_URL ?? "https://cardex.brandonhk.com/mcp";
const LIMIT = Number(process.env.LIMIT ?? 5);
const TOP_K = 5;
const CASE_FILES = [
  "scripts/term-search-eval-cases.json",
  "scripts/term-search-eval-stress-cases.json",
  "scripts/term-search-grouping-eval-cases.json",
];
const OUT_PATH = `${REPO_ROOT}scripts/out/term-search-prod-eval-result.json`;

interface EvalCase {
  id: string;
  language: "en" | "zh" | "yue";
  query: string;
  as_of: string;
  card_id: string | null;
  relevant_ids: string[];
  enum_ids?: string[];
}

interface Candidate {
  term_id: string;
  sibling_term_ids?: string[];
  similarity?: number | null;
}

interface CaseRow {
  id: string;
  lang: string;
  rel: string[];
  got_rep: string[];
  got_reach: string[];
  reps: string[];
  sibs: string[];
  sims: (number | null)[];
  dropped: unknown;
  total: unknown;
  error?: string;
}

function score(cases: EvalCase[], found: (c: EvalCase) => Set<string>) {
  const positive = cases.filter((c) => c.relevant_ids.length > 0);
  const negative = cases.filter((c) => c.relevant_ids.length === 0);
  const recalls: number[] = [];
  let hits = 0;
  const missed: Record<string, string[]> = {};
  for (const c of positive) {
    const got = found(c);
    const missing = c.relevant_ids.filter((id) => !got.has(id));
    if (missing.length) missed[c.id] = missing;
    recalls.push(
      c.relevant_ids.filter((id) => got.has(id)).length /
        c.relevant_ids.length,
    );
    if (c.relevant_ids.some((id) => got.has(id))) hits += 1;
  }
  return {
    positive_cases: positive.length,
    negative_cases: negative.length,
    recall_at_5: recalls.length
      ? recalls.reduce((a, b) => a + b, 0) / recalls.length
      : null,
    hit_at_5: positive.length ? hits / positive.length : null,
    negative_false_hits: negative.filter((c) => found(c).size > 0)
      .length,
    missed_ids: missed,
  };
}

function byLanguage(
  cases: EvalCase[],
  found: (c: EvalCase) => Set<string>,
) {
  const out: Record<string, ReturnType<typeof score>> = {};
  for (const lang of ["yue", "zh", "en"] as const) {
    out[lang] = score(
      cases.filter((c) => c.language === lang),
      found,
    );
  }
  return out;
}

function enumCaseScore(
  c: EvalCase,
  reps: string[],
  familyOf: (caseId: string, rep: string) => Set<string>,
) {
  const expected = new Set(c.enum_ids ?? []);
  const covered = new Set<string>();
  let contrib = 0;
  for (const rep of reps) {
    const hit = [...familyOf(c.id, rep)].filter((id) => expected.has(id));
    if (hit.length) {
      contrib += 1;
      hit.forEach((id) => covered.add(id));
    }
  }
  return {
    cov: covered.size / expected.size,
    contrib,
    detail: {
      expected: expected.size,
      covered: covered.size,
      missing: [...expected].filter((id) => !covered.has(id)).sort(),
      concept_slots: contrib,
      families_returned: reps.length,
    },
  };
}

function enumScores(
  cases: EvalCase[],
  repsByCase: Map<string, string[]>,
  familyOf: (caseId: string, rep: string) => Set<string>,
) {
  const enumCases = cases.filter((c) => c.enum_ids?.length);
  if (!enumCases.length) {
    return {
      enum_cases: 0,
      enum_coverage_at_5: null,
      enum_slots_mean: null,
      enum_detail: {},
    };
  }
  const perCase: Record<string, unknown> = {};
  const covs: number[] = [];
  const slots: number[] = [];
  for (const c of enumCases) {
    const s = enumCaseScore(
      c,
      (repsByCase.get(c.id) ?? []).slice(0, TOP_K),
      familyOf,
    );
    perCase[c.id] = s.detail;
    covs.push(s.cov);
    slots.push(s.contrib);
  }
  return {
    enum_cases: enumCases.length,
    enum_coverage_at_5: covs.reduce((a, b) => a + b, 0) / covs.length,
    enum_slots_mean: slots.reduce((a, b) => a + b, 0) / slots.length,
    enum_detail: perCase,
  };
}

const cases: EvalCase[] = CASE_FILES.flatMap(
  (f) =>
    (JSON.parse(readFileSync(`${REPO_ROOT}${f}`, "utf8")) as {
      cases: EvalCase[];
    }).cases,
);

const client = new Client({ name: "term-search-prod-eval", version: "0.1.0" });
await client.connect(
  new StreamableHTTPClientTransport(new URL(MCP_URL), {
    requestInit: { headers: { "x-cardex-probe": "1" } },
  }),
);

const rows: CaseRow[] = [];
const repsByCase = new Map<string, string[]>();
const repSibsByCase = new Map<string, Set<string>>();

for (const c of cases) {
  const args: Record<string, unknown> = {
    query: c.query,
    as_of: c.as_of,
    limit: LIMIT,
    detail: "candidates",
  };
  if (c.card_id) args.card_id = c.card_id;
  let candidates: Candidate[] = [];
  let dropped: unknown;
  let total: unknown;
  let error: string | undefined;
  try {
    const res = await client.callTool({
      name: "search_terms",
      arguments: args,
    });
    const payload = (res.structuredContent ??
      JSON.parse(
        (res.content as { type: string; text?: string }[])[0]
          .text as string,
      )) as {
      candidates?: Candidate[];
      dropped_ids?: unknown;
      total?: unknown;
    };
    candidates = payload.candidates ?? [];
    dropped = payload.dropped_ids;
    total = payload.total;
  } catch (e) {
    error = String(e);
  }

  const reps = candidates.map((x) => x.term_id);
  const reach = new Set<string>(reps);
  const allSibs = new Set<string>();
  for (const x of candidates) {
    const sibs = new Set(x.sibling_term_ids ?? []);
    repSibsByCase.set(`${c.id}:${x.term_id}`, sibs);
    for (const s of sibs) {
      reach.add(s);
      allSibs.add(s);
    }
  }
  repsByCase.set(c.id, reps);
  rows.push({
    id: c.id,
    lang: c.language,
    rel: c.relevant_ids,
    got_rep: c.relevant_ids.filter((id) => reps.includes(id)),
    got_reach: c.relevant_ids.filter((id) => reach.has(id)),
    reps,
    sibs: [...allSibs],
    sims: candidates.map((x) =>
      typeof x.similarity === "number" ? +x.similarity.toFixed(3) : null,
    ),
    dropped,
    total,
    ...(error ? { error } : {}),
  });
  await sleep(150);
}
await client.close();

const foundRep = (c: EvalCase) =>
  new Set((repsByCase.get(c.id) ?? []).slice(0, TOP_K));
const foundReach = (c: EvalCase) => {
  const reach = new Set<string>();
  for (const rep of (repsByCase.get(c.id) ?? []).slice(0, TOP_K)) {
    for (const id of repSibsByCase.get(`${c.id}:${rep}`) ?? []) {
      reach.add(id);
    }
    reach.add(rep);
  }
  return reach;
};

const report = {
  url: MCP_URL,
  run_at: new Date().toISOString(),
  cases: cases.length,
  limit_requested: LIMIT,
  top_k: TOP_K,
  rep: {
    ...score(cases, foundRep),
    by_language: byLanguage(cases, foundRep),
    ...enumScores(cases, repsByCase, (_cid, rep) => new Set([rep])),
  },
  reachable: {
    ...score(cases, foundReach),
    by_language: byLanguage(cases, foundReach),
    ...enumScores(cases, repsByCase, (cid, rep) => {
      const fam = repSibsByCase.get(`${cid}:${rep}`) ?? new Set<string>();
      return new Set([rep, ...fam]);
    }),
  },
  rows,
};

mkdirSync(`${REPO_ROOT}scripts/out`, { recursive: true });
writeFileSync(OUT_PATH, JSON.stringify(report, null, 1));

const fmt = (r: ReturnType<typeof score> & {
  by_language: Record<string, ReturnType<typeof score>>;
}) =>
  `recall@5=${r.recall_at_5?.toFixed(3)} hit@5=${r.hit_at_5?.toFixed(3)} ` +
  `neghits=${r.negative_false_hits} [yue=${r.by_language.yue.recall_at_5?.toFixed(3)} ` +
  `zh=${r.by_language.zh.recall_at_5?.toFixed(3)} ` +
  `en=${r.by_language.en.recall_at_5?.toFixed(3)}]`;
console.log(`prod ${MCP_URL} cases=${cases.length} -> ${OUT_PATH}`);
console.log(`  rep       ${fmt(report.rep)}`);
console.log(`  reach     ${fmt(report.reachable)}`);
console.log(
  `  enum cov@5=${report.reachable.enum_coverage_at_5?.toFixed(3)} ` +
    `slots=${report.reachable.enum_slots_mean?.toFixed(1)}`,
);
for (const row of rows) {
  const miss = row.rel.filter((id) => !row.got_reach.includes(id));
  if (miss.length)
    console.log(`  MISS ${row.id} (${row.lang}): ${miss.join(",")}`);
}
