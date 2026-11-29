// FTS5's built-in tokenizers cannot index this corpus: trigram silently
// drops two-character CJK tokens (網購, 食飯 — the vocabulary this arm
// exists to catch) and unicode61 does not segment CJK text. So the doc
// column stores an application-side tokenization — english words, digit
// runs, CJK bigrams, space-joined — and queries are tokenized the same
// way and OR'd into a MATCH expression.

import type { DocTerm } from "./term-index-sync.js";
import { TERMS_DOC_SQL, embedHash, termDocument } from "./term-index-sync.js";

const STOPWORDS = new Set([
  "a", "an", "and", "are", "at", "be", "by", "card", "for", "from",
  "in", "is", "of", "on", "or", "the", "to", "with",
]);

const CJK_RUN = /^[\u3400-\u9fff]/;

const keepWord = (part: string): boolean =>
  /^[0-9]+$/.test(part) || (part.length > 1 && !STOPWORDS.has(part));

function addPart(part: string, tokens: Set<string>): void {
  if (CJK_RUN.test(part)) {
    for (let i = 0; i + 1 < part.length; i++) {
      tokens.add(part.slice(i, i + 2));
    }
    return;
  }
  if (keepWord(part)) tokens.add(part);
}

export function ftsTokens(text: string): string[] {
  const joined = text.toLowerCase().replace(/(\d),(\d)/g, "$1$2");
  const tokens = new Set<string>();
  for (const match of joined.matchAll(/[a-z]+|[0-9]+|[\u3400-\u9fff]+/g)) {
    addPart(match[0], tokens);
  }
  return [...tokens];
}

function ftsDocument(
  term: DocTerm,
  cardAliases: string[],
  tagAliases: string[],
): string {
  const raw = `${termDocument(term)} ` +
    `${cardAliases.join(" ")} ${tagAliases.join(" ")}`;
  return ftsTokens(raw).join(" ");
}

function groupBy<K, V>(
  rows: { key: K; value: V }[],
): Map<K, V[]> {
  const out = new Map<K, V[]>();
  for (const { key, value } of rows) {
    const list = out.get(key);
    if (list) list.push(value);
    else out.set(key, [value]);
  }
  return out;
}

// ADR 0027: a fingerprint of the generated docs gates the rewrite — a
// zero-change tick or apply writes nothing. The stored hash is trusted
// only together with the live row count, so a drifted or truncated
// terms_fts can never skip. FTS_FORMAT folds a doc-shape version into the
// hash: bumping it after a tokenizer change forces one rebuild.
const FTS_FORMAT = "ftsdoc-v1";

export interface FtsRebuildResult {
  rows: number;
  skipped: boolean;
}

export async function rebuildTermsFts(
  db: D1Database,
): Promise<FtsRebuildResult> {
  const { results: terms } = await db.prepare(TERMS_DOC_SQL).all<DocTerm>();
  const { results: cardRows } = await db
    .prepare("SELECT card_id, alias_text FROM alias_cards")
    .all<{ card_id: string; alias_text: string }>();
  const { results: termTagAliasRows } = await db
    .prepare(
      "SELECT DISTINCT rt.term_id, a.text AS alias FROM rate_terms rt " +
        "JOIN rate_tags rg ON rg.rate_id = rt.rate_id " +
        "JOIN alias_tags at ON at.tag_id = rg.tag_id " +
        "JOIN aliases a ON a.text = at.alias_text",
    )
    .all<{ term_id: string; alias: string }>();
  const cardAliases = groupBy(
    cardRows.map((r) => ({ key: r.card_id, value: r.alias_text })),
  );
  const tagAliases = groupBy(
    termTagAliasRows.map((r) => ({ key: r.term_id, value: r.alias })),
  );

  const docs = terms
    .map(
      (term) =>
        [
          term.id,
          ftsDocument(
            term,
            cardAliases.get(term.card_id) ?? [],
            tagAliases.get(term.id) ?? [],
          ),
        ] as const,
    )
    .sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const fingerprint = await embedHash(
    `${FTS_FORMAT}|${JSON.stringify(docs)}`,
  );

  const [stored, counted] = await Promise.all([
    db
      .prepare("SELECT value FROM derived_state WHERE key = 'terms_fts'")
      .first<{ value: string }>(),
    db
      .prepare("SELECT COUNT(*) AS n FROM terms_fts")
      .first<{ n: number }>(),
  ]);
  if (stored?.value === fingerprint && counted?.n === docs.length) {
    return { rows: docs.length, skipped: true };
  }

  const statements = [
    db.prepare("DELETE FROM terms_fts"),
    ...docs.map(([id, doc]) =>
      db
        .prepare("INSERT INTO terms_fts (term_id, doc) VALUES (?, ?)")
        .bind(id, doc),
    ),
    db
      .prepare(
        "INSERT OR REPLACE INTO derived_state (key, value) " +
          "VALUES ('terms_fts', ?)",
      )
      .bind(fingerprint),
  ];
  await db.batch(statements);
  return { rows: docs.length, skipped: false };
}

export async function ftsRank(
  db: D1Database,
  query: string,
  limit: number,
): Promise<string[]> {
  const tokens = ftsTokens(query);
  if (!tokens.length) return [];
  const match = tokens.map((token) => `"${token}"`).join(" OR ");
  const { results } = await db
    .prepare(
      "SELECT term_id FROM terms_fts WHERE terms_fts MATCH ? " +
        "ORDER BY bm25(terms_fts) LIMIT ?",
    )
    .bind(match, limit)
    .all<{ term_id: string }>();
  return results.map((row) => row.term_id);
}

// The lexical arm is optional by contract: its failure or absence must
// never break the dense arm it augments (ADR 0018).
export async function ftsRankOrEmpty(
  db: D1Database,
  query: string,
  limit: number,
): Promise<string[]> {
  try {
    return await ftsRank(db, query, limit);
  } catch (e) {
    console.error("search_terms: terms_fts arm failed", e);
    // audit-allow(ERR-01): dense-only degradation is the documented
    // contract — the lexical arm is optional augmentation (ADR 0018).
    return [];
  }
}

// The dense arm wins deterministic ties: an fts-only hit and a dense hit
// with equal fused score keep vector precedence.
export function fuseRankings(
  denseOrder: string[],
  lexicalOrder: string[],
  k = 60,
): string[] {
  const score = new Map<string, number>();
  const denseRank = new Map<string, number>();
  [denseOrder, lexicalOrder].forEach((list, arm) =>
    list.forEach((id, i) => {
      score.set(id, (score.get(id) ?? 0) + 1 / (k + i + 1));
      if (arm === 0 && !denseRank.has(id)) denseRank.set(id, i + 1);
    }),
  );
  const scoreOf = (id: string) => score.get(id) ?? 0;
  const denseOf = (id: string) => denseRank.get(id) ?? Infinity;
  return [...score.keys()].sort(
    (a, b) =>
      scoreOf(b) - scoreOf(a) ||
      denseOf(a) - denseOf(b) ||
      (a < b ? -1 : a > b ? 1 : 0),
  );
}
