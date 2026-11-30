// ADR 0015: the cardex-terms index is kept fresh by a scheduled reconcile,
// not by request-path writes. decideProposal lands one search_index_dirty row
// per touched doc id in the same atomic batch as the facts; the cron
// handler drains them and then sweeps every live doc's stored embed_hash
// against the document D1 would produce, so a missed mark can never leave a
// stale vector behind. The index still only ever holds pointers — doc text
// is embedded, never stored.
//
// ADR 0024: the same machinery serves card summary docs — doc_kind is part
// of every dirty mark and every stored vector's metadata, and the sweep
// treats a vector missing doc_kind as stale so pre-0024 term vectors
// migrate on the first reconcile. Cold start needs no backfill: a missing
// vector is just a hash mismatch, so the sweep builds every card doc.
//
// The term document shape and embed_hash are byte-identical with
// scripts/term_search_index.py; the card document shape matches
// scripts/card_search_eval.py's card_doc. The implementations share the
// index, so a drifted format would re-embed every doc on every reconcile.

export const TERMS_DOC_SQL =
  "SELECT t.id, t.card_id, c.name AS card_name, t.kind, t.text, " +
  "t.effective_from, t.effective_to FROM terms t " +
  "JOIN cards c ON c.id = t.card_id ORDER BY t.id";

// Matches EMBED_BATCH in term_search_eval.py — one AI call per 16 texts.
const EMBED_BATCH = 16;
// Cloudflare Vectorize getByIds caps at 20 IDs per call; upsert/deleteByIds
// cap at 1000 per call. D1 caps bound parameters at 100 per statement —
// draining binds 3 columns per mark, so 33 marks stays under it.
const VECTORIZE_GET_BATCH = 20;
const VECTORIZE_MUTATE_BATCH = 1000;
const D1_DELETE_BATCH = 33;

export interface DocTerm {
  id: string;
  card_id: string;
  card_name: string;
  kind: string;
  text: string;
  effective_from: string | null;
  effective_to: string | null;
}

export interface DocCard {
  id: string;
  name: string;
  issuer: string;
  network: string;
  fee_hkd: number | null;
  waiver_policy: string | null;
  rates: { value: number; unit: string; tag_labels: string[] }[];
  aliases: string[];
}

export interface TermIndexDeps {
  embed(texts: string[]): Promise<number[][]>;
  getByIds(
    ids: string[],
  ): Promise<
    { id: string; metadata?: { embed_hash?: string; doc_kind?: string } | null }[]
  >;
  upsert(
    vectors: {
      id: string;
      values: number[];
      metadata: Record<string, string>;
    }[],
  ): Promise<unknown>;
  deleteByIds(ids: string[]): Promise<unknown>;
}

export function termDocument(term: {
  card_name: string;
  kind: string;
  text: string;
}): string {
  return `${term.card_name} ${term.kind} ${term.text}`;
}

// The rate/fee phrasing mirrors scripts/card_search_eval.py's card_doc —
// the recall numbers in ADR 0024 were measured against this text.
const UNIT_TEXT: Record<string, string> = {
  percent: "cash back",
  points_per_hkd: "points per HK$",
};

const WAIVER_TEXT: Record<string, string> = {
  not_applicable: "no annual fee",
  first_year: "first year annual fee waived",
  spend_threshold: "annual fee waived with enough spending",
  conditional: "conditional annual fee waiver",
  none_known: "no known annual fee waiver",
  unknown: "annual fee waiver not researched",
  on_request: "annual fee waived on request",
};

function feePhrases(card: DocCard): string[] {
  if (card.fee_hkd === null && card.waiver_policy === null) return [];
  if (card.fee_hkd === 0 || card.waiver_policy === "not_applicable") {
    return ["no annual fee"];
  }
  return [
    card.fee_hkd === null
      ? "annual fee amount not researched"
      : `annual fee HK$${card.fee_hkd}`,
    ...waiverPhrases(card.waiver_policy),
  ];
}

function waiverPhrases(policy: string | null): string[] {
  if (policy === null) return [];
  return [WAIVER_TEXT[policy] ?? `annual fee waiver ${policy}`];
}

function ratePhrase(rate: DocCard["rates"][number]): string | null {
  if (rate.tag_labels.length === 0) return null;
  // eslint-disable-next-line cardex/money-math -- rate value is a reward figure rendered into doc text, not money math
  return `${rate.value}% ${UNIT_TEXT[rate.unit] ?? rate.unit} on ` +
    rate.tag_labels.join(" and ");
}

// Everything the card doc embeds comes from D1 rows — a card whose fee row
// is absent just says nothing about fees ("not researched" is a D1 fact,
// not an invented claim).
export function cardDocument(card: DocCard): string {
  const parts = [
    `${card.name} ${card.issuer} ${card.network} credit card`,
    ...feePhrases(card),
    ...card.rates
      .map(ratePhrase)
      .filter((p): p is string => p !== null),
  ];
  if (card.aliases.length > 0) {
    parts.push(`also known as ${[...card.aliases].sort().join(", ")}`);
  }
  return parts.join("; ");
}

export function groupBy<K, V, R>(
  rows: V[],
  key: (row: V) => K,
  value: (row: V) => R,
): Map<K, R[]> {
  const map = new Map<K, R[]>();
  for (const row of rows) {
    const k = key(row);
    const list = map.get(k) ?? [];
    list.push(value(row));
    map.set(k, list);
  }
  return map;
}

type CardRow = Omit<DocCard, "fee_hkd" | "waiver_policy" | "rates" | "aliases">;
type FeeRow = Pick<DocCard, "fee_hkd" | "waiver_policy"> & { card_id: string };

function feeFields(
  fee: FeeRow | undefined,
): Pick<DocCard, "fee_hkd" | "waiver_policy"> {
  return {
    fee_hkd: fee?.fee_hkd ?? null,
    waiver_policy: fee?.waiver_policy ?? null,
  };
}

function toDocCard(
  card: CardRow,
  fee: FeeRow | undefined,
  rates: DocCard["rates"] | undefined,
  aliases: string[] | undefined,
): DocCard {
  return {
    ...card,
    ...feeFields(fee),
    rates: rates ?? [],
    aliases: aliases ?? [],
  };
}

// The D1 side of the card doc: one fee row per card (last wins, same as
// the eval spike), rate tag labels ordered by tag id, alias surfaces
// sorted at document time.
export async function loadCardDocs(db: D1Database): Promise<DocCard[]> {
  const [cards, fees, rates, rateTags, aliases] = await db.batch([
    db.prepare("SELECT id, name, issuer, network FROM cards ORDER BY id"),
    db.prepare("SELECT card_id, fee_hkd, waiver_policy FROM card_fees"),
    db.prepare("SELECT id, card_id, value, unit FROM rates ORDER BY id"),
    db.prepare(
      "SELECT rt.rate_id, t.label FROM rate_tags rt " +
        "JOIN tags t ON t.id = rt.tag_id ORDER BY rt.rate_id, rt.tag_id",
    ),
    db.prepare("SELECT card_id, alias_text FROM alias_cards"),
  ]);
  const feeByCard = new Map(
    (fees.results as FeeRow[]).map((r) => [r.card_id, r]),
  );
  const labelsByRate = groupBy(
    rateTags.results as { rate_id: string; label: string }[],
    (r) => r.rate_id,
    (r) => r.label,
  );
  const ratesByCard = groupBy(
    rates.results as {
      id: string;
      card_id: string;
      value: number;
      unit: string;
    }[],
    (r) => r.card_id,
    (r) => ({
      value: r.value,
      unit: r.unit,
      tag_labels: labelsByRate.get(r.id) ?? [],
    }),
  );
  const aliasesByCard = groupBy(
    aliases.results as { card_id: string; alias_text: string }[],
    (r) => r.card_id,
    (r) => r.alias_text,
  );
  return (cards.results as CardRow[]).map((card) =>
    toDocCard(
      card,
      feeByCard.get(card.id),
      ratesByCard.get(card.id),
      aliasesByCard.get(card.id),
    ),
  );
}

export async function embedHash(document: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(document),
  );
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

function termMetadata(term: DocTerm, hash: string) {
  const metadata: Record<string, string> = {
    doc_kind: "term",
    card_id: term.card_id,
    kind: term.kind,
    embed_hash: hash,
  };
  if (term.effective_from !== null) metadata.effective_from = term.effective_from;
  if (term.effective_to !== null) metadata.effective_to = term.effective_to;
  return metadata;
}

// Same guards as term_search_index.py: a short embed response or mixed
// dimensions must fail the run — the dirty marks stay for the next tick —
// never zip a missing slot into an upsert as `values: undefined`.
async function embedBatched(
  deps: TermIndexDeps,
  texts: string[],
): Promise<number[][]> {
  const vectors: number[][] = [];
  for (let start = 0; start < texts.length; start += EMBED_BATCH) {
    const batch = texts.slice(start, start + EMBED_BATCH);
    const out = await deps.embed(batch);
    if (out.length !== batch.length) {
      throw new Error(
        `embed returned ${out.length} vectors for ${batch.length} texts`,
      );
    }
    vectors.push(...out);
  }
  if (new Set(vectors.map((v) => v.length)).size > 1) {
    throw new Error("inconsistent embedding dimensions");
  }
  return vectors;
}

// One reconcile run: dirty deletes first, then the hash sweep. A throw
// anywhere leaves every dirty row in place — upserts and deletes are
// idempotent, so the next cron tick simply redoes the work.
export async function reconcileSearchIndex(
  db: D1Database,
  deps: TermIndexDeps,
): Promise<{
  drained: number;
  deleted: string[];
  upserted: string[];
  unchanged: number;
}> {
  const { results: dirtyRows } = await db
    .prepare("SELECT doc_kind, doc_id, queued_at FROM search_index_dirty")
    .all<{ doc_kind: string; doc_id: string; queued_at: string }>();

  const [{ results: terms }, cards] = await Promise.all([
    db.prepare(TERMS_DOC_SQL).all<DocTerm>(),
    loadCardDocs(db),
  ]);
  const live: Record<string, Set<string>> = {
    term: new Set(terms.map((t) => t.id)),
    card: new Set(cards.map((c) => c.id)),
  };

  // The binding cannot list index ids, so deletes are only ever known via
  // the apply-time mark: a dirty id absent from D1 is a deleted doc.
  const gone = dirtyRows.filter(
    (r) => !(live[r.doc_kind]?.has(r.doc_id) ?? false),
  );
  for (const batch of chunk(
    gone.map((r) => r.doc_id),
    VECTORIZE_MUTATE_BATCH,
  )) {
    await deps.deleteByIds(batch);
  }

  interface DocEntry {
    id: string;
    kind: "term" | "card";
    doc: string;
    metadata: (hash: string) => Record<string, string>;
  }
  const entries: DocEntry[] = [
    ...terms.map((t) => ({
      id: t.id,
      kind: "term" as const,
      doc: termDocument(t),
      metadata: (hash: string) => termMetadata(t, hash),
    })),
    ...cards.map((c) => ({
      id: c.id,
      kind: "card" as const,
      doc: cardDocument(c),
      metadata: (hash: string) => ({
        doc_kind: "card",
        card_id: c.id,
        embed_hash: hash,
      }),
    })),
  ];
  const hashes = new Map(
    await Promise.all(
      entries.map(async (e) => [e.id, await embedHash(e.doc)] as const),
    ),
  );

  const stored: {
    id: string;
    metadata?: { embed_hash?: string; doc_kind?: string } | null;
  }[] = [];
  for (const batch of chunk(
    entries.map((e) => e.id),
    VECTORIZE_GET_BATCH,
  )) {
    stored.push(...(await deps.getByIds(batch)));
  }
  const storedMeta = new Map(stored.map((v) => [v.id, v.metadata]));

  // Stale means the stored doc is missing, hash-drifted, or carries the
  // wrong doc_kind — the last one is what migrates pre-0024 term vectors.
  const stale = entries.filter(
    (e) =>
      storedMeta.get(e.id)?.embed_hash !== hashes.get(e.id) ||
      storedMeta.get(e.id)?.doc_kind !== e.kind,
  );
  if (stale.length) {
    const vectors = await embedBatched(
      deps,
      stale.map((e) => e.doc),
    );
    const records = stale.map((e, i) => ({
      id: e.id,
      values: vectors[i],
      metadata: e.metadata(hashes.get(e.id) ?? ""),
    }));
    for (const batch of chunk(records, VECTORIZE_MUTATE_BATCH)) {
      await deps.upsert(batch);
    }
  }

  // Drain only the exact (doc_kind, doc_id, queued_at) marks we
  // snapshotted, chunked under D1's 100-parameter limit. Every mark is
  // stamped unique (iso#uuid), so an in-flight update/delete mark is never
  // wiped — not even a re-mark sharing the same millisecond timestamp.
  // model-checked: .agents/skills/verify-index-sync
  for (const batch of chunk(dirtyRows, D1_DELETE_BATCH)) {
    await db.batch(
      batch.map((r) =>
        db
          .prepare(
            "DELETE FROM search_index_dirty " +
              "WHERE doc_kind = ? AND doc_id = ? AND queued_at = ?",
          )
          .bind(r.doc_kind, r.doc_id, r.queued_at),
      ),
    );
  }

  return {
    drained: dirtyRows.length,
    deleted: gone.map((r) => r.doc_id),
    upserted: stale.map((e) => e.id),
    unchanged: entries.length - stale.length,
  };
}
