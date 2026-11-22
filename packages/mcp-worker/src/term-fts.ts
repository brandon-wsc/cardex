// ADR 0018: the lexical arm of search_terms — a D1-local FTS5 index over
// the term document plus curated aliases, fused with the dense vector arm
// by reciprocal rank. The table is derived state: rebuilt wholesale after
// every proposal apply and inside the scheduled term-index reconcile, and
// never exported to the seed or served as facts.
//
// FTS5's built-in tokenizers cannot index this corpus: trigram silently
// drops two-character CJK tokens (網購, 食飯 — the vocabulary this arm
// exists to catch) and unicode61 does not segment CJK text. So the doc
// column stores an application-side tokenization — english words, digit
// runs, CJK bigrams, space-joined — and queries are tokenized the same
// way and OR'd into a MATCH expression.

import type { DocTerm } from "./term-index-sync.js";
import { TERMS_DOC_SQL } from "./term-index-sync.js";

const STOPWORDS = new Set([
  "a", "an", "and", "are", "at", "be", "by", "card", "for", "from",
  "in", "is", "of", "on", "or", "the", "to", "with",
]);

const CJK_RUN = /^[\u3400-\u9fff]/;

// Mirrors the offline eval tokenizer (bm25_tokens in
// scripts/out/hybrid_eval.py): thousand-separated digit groups join first,
// then english words >1 char minus stopwords, digit runs, and CJK bigrams.
export function ftsTokens(text: string): string[] {
  const joined = text.toLowerCase().replace(/(\d),(\d)/g, "$1$2");
  const tokens = new Set<string>();
  for (const match of joined.matchAll(/[a-z]+|[0-9]+|[\u3400-\u9fff]+/g)) {
    const part = match[0];
    if (CJK_RUN.test(part)) {
      for (let i = 0; i + 1 < part.length; i++) {
        tokens.add(part.slice(i, i + 2));
      }
    } else if (/^[0-9]+$/.test(part) ||
        (part.length > 1 && !STOPWORDS.has(part))) {
      tokens.add(part);
    }
  }
  return [...tokens];
}

// "{card_name} {kind} {text}" plus aliases — the vector arm's document is
// deliberately NOT changed (ADR 0014 §2: no gloss in the embedded text).
export function ftsDocument(
  term: DocTerm,
  cardAliases: string[],
  tagAliases: string[],
): string {
  const raw = `${term.card_name} ${term.kind} ${term.text} ` +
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

// Whole-table rebuild: every FTS row is re-derived from the facts tables
// in one batch, so the index can never drift the way a per-patch
// projection can. Cheap at corpus size (~60 rows).
export async function rebuildTermsFts(db: D1Database): Promise<number> {
  const { results: terms } = await db.prepare(TERMS_DOC_SQL).all<DocTerm>();
  const { results: cardRows } = await db
    .prepare("SELECT card_id, alias_text FROM alias_cards")
    .all<{ card_id: string; alias_text: string }>();
  // Tag aliases reach a term through the rates that cite it: a dining-tagged
  // rate's aliases (食飯, 茶餐廳) are evidence for every term that rate cites.
  const { results: tagRows } = await db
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
    tagRows.map((r) => ({ key: r.term_id, value: r.alias })),
  );
  const statements = [db.prepare("DELETE FROM terms_fts")];
  for (const term of terms) {
    statements.push(
      db
        .prepare("INSERT INTO terms_fts (term_id, doc) VALUES (?, ?)")
        .bind(
          term.id,
          ftsDocument(
            term,
            cardAliases.get(term.card_id) ?? [],
            tagAliases.get(term.id) ?? [],
          ),
        ),
    );
  }
  await db.batch(statements);
  return terms.length;
}

// Best-match first. A query that tokenizes to nothing simply has no
// lexical arm — the caller falls back to the dense ranking unchanged.
export async function ftsRank(
  db: D1Database,
  query: string,
  limit: number,
): Promise<string[]> {
  const tokens = ftsTokens(query);
  if (!tokens.length) return [];
  const match = tokens
    .map((token) => `"${token.replaceAll('"', '""')}"`)
    .join(" OR ");
  const { results } = await db
    .prepare(
      "SELECT term_id FROM terms_fts WHERE terms_fts MATCH ? " +
        "ORDER BY bm25(terms_fts) LIMIT ?",
    )
    .bind(match, limit)
    .all<{ term_id: string }>();
  return results.map((row) => row.term_id);
}

// Reciprocal rank fusion, k=60 (ADR 0018): rankings[0] is the dense arm
// and wins deterministic ties — an fts-only hit and a dense hit with equal
// fused score keep vector precedence.
export function fuseRankings(rankings: string[][], k = 60): string[] {
  const score = new Map<string, number>();
  const denseRank = new Map<string, number>();
  rankings.forEach((list, arm) =>
    list.forEach((id, i) => {
      score.set(id, (score.get(id) ?? 0) + 1 / (k + i + 1));
      if (arm === 0 && !denseRank.has(id)) denseRank.set(id, i + 1);
    }),
  );
  return [...score.keys()].sort((a, b) => {
    const byScore = (score.get(b) ?? 0) - (score.get(a) ?? 0);
    if (byScore) return byScore;
    const byDense =
      (denseRank.get(a) ?? Infinity) - (denseRank.get(b) ?? Infinity);
    return byDense || (a < b ? -1 : a > b ? 1 : 0);
  });
}
