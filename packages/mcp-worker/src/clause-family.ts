function toWords(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/[^\p{L}\s]+/gu, " ")
    .split(" ")
    .filter(Boolean);
}

export function clauseSignature(text: string, cardName: string): string {
  const nameWords = toWords(cardName);
  const words = toWords(text);
  const out: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const atName =
      nameWords.length > 0 &&
      words.slice(i, i + nameWords.length).join(" ") === nameWords.join(" ");
    if (atName) {
      i += nameWords.length - 1;
      continue;
    }
    out.push(words[i]);
  }
  return out.join(" ");
}

const FAMILY_JACCARD = 0.45;

export const GATE_FIELDS = [
  "kind",
  "cap_hkd",
  "threshold_hkd",
  "quota_n",
  "register_by",
  "post_within_days",
  "anchor",
  "anchor_days",
  "period",
  "exclusion_key",
  "ccy_scope",
] as const;

export type FamilyTerm = {
  id: string;
  card_id: string;
  card_name: string;
  text: string;
} & Record<(typeof GATE_FIELDS)[number], string | number | null>;

export interface ClauseFamilyIndex {
  rootOf(id: string): string;
  membersOf(root: string): string[];
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const t of a) if (b.has(t)) shared += 1;
  return shared / (a.size + b.size - shared);
}

function numberTokens(text: string): Set<string> {
  return new Set(
    text.replace(/(\d),(\d)/g, "$1$2").match(/\d+/g) ?? [],
  );
}

function gateKey(row: FamilyTerm): string {
  return JSON.stringify([
    ...GATE_FIELDS.map((f) => row[f]),
    [...numberTokens(row.text)].sort(),
  ]);
}

interface UnionFind {
  parent: Map<string, string>;
  find(x: string): string;
}

function unionFind(ids: string[]): UnionFind {
  const parent = new Map(ids.map((id) => [id, id]));
  const find = (x: string): string => {
    let root = x;
    while (parent.get(root) !== root) root = parent.get(root)!;
    let cur = x;
    while (parent.get(cur) !== root) {
      const next = parent.get(cur)!;
      parent.set(cur, root);
      cur = next;
    }
    return root;
  };
  return { parent, find };
}

function tryUnion(
  a: FamilyTerm,
  b: FamilyTerm,
  uf: UnionFind,
  tokens: Map<string, Set<string>>,
  componentCards: Map<string, Set<string>>,
): void {
  if (
    jaccard(tokens.get(a.id)!, tokens.get(b.id)!) < FAMILY_JACCARD ||
    a.card_id === b.card_id
  ) {
    return;
  }
  const ra = uf.find(a.id);
  const rb = uf.find(b.id);
  if (ra === rb) return;
  const cardsA = componentCards.get(ra)!;
  const cardsB = componentCards.get(rb)!;
  if ([...cardsA].some((c) => cardsB.has(c))) return;
  const [survivor, absorbed] = ra < rb ? [ra, rb] : [rb, ra];
  uf.parent.set(absorbed, survivor);
  componentCards.set(survivor, new Set([...cardsA, ...cardsB]));
  componentCards.delete(absorbed);
}

function membersByRoot(
  rows: FamilyTerm[],
  find: (x: string) => string,
): Map<string, string[]> {
  const members = new Map<string, string[]>();
  for (const r of rows) {
    const root = find(r.id);
    const list = members.get(root);
    if (list) list.push(r.id);
    else members.set(root, [r.id]);
  }
  for (const list of members.values()) list.sort();
  return members;
}

export function clauseFamilies(rows: FamilyTerm[]): ClauseFamilyIndex {
  const uf = unionFind(rows.map((r) => r.id));
  const tokens = new Map(
    rows.map((r) => [r.id, new Set(clauseSignature(r.text, r.card_name).split(" ").filter(Boolean))]),
  );
  const componentCards = new Map(
    rows.map((r) => [r.id, new Set([r.card_id])]),
  );
  const buckets = new Map<string, FamilyTerm[]>();
  for (const row of rows) {
    const key = gateKey(row);
    const bucket = buckets.get(key);
    if (bucket) bucket.push(row);
    else buckets.set(key, [row]);
  }
  for (const bucket of buckets.values()) {
    for (let i = 0; i < bucket.length; i++) {
      for (let j = i + 1; j < bucket.length; j++) {
        tryUnion(bucket[i], bucket[j], uf, tokens, componentCards);
      }
    }
  }
  const members = membersByRoot(rows, uf.find);
  return {
    rootOf: (id) => (uf.parent.has(id) ? uf.find(id) : id),
    membersOf: (root) => members.get(root) ?? [],
  };
}

// ADR 0026: the partition is materialized in clause_family instead of
// being recomputed per request. decideProposal runs this after each
// apply batch and the scheduled reconcile runs it every tick — the
// second caller is what catches passive expiry, since a date rolling
// past effective_to produces no write event. The corpus is the terms
// active at `asOf` — the same set a default search_terms request would
// have clustered under the runtime version.
export async function rebuildClauseFamilies(
  db: D1Database,
  asOf: string,
): Promise<number> {
  const { results: rows } = await db
    .prepare(
      `SELECT t.id, t.card_id, t.text, ` +
        `t.${GATE_FIELDS.join(", t.")}, ` +
        `c.name AS card_name FROM terms t ` +
        `JOIN cards c ON c.id = t.card_id ` +
        `WHERE (t.effective_from IS NULL OR t.effective_from <= ?) AND ` +
        `(t.effective_to IS NULL OR t.effective_to >= ?) ORDER BY t.id`,
    )
    .bind(asOf, asOf)
    .all<FamilyTerm>();
  const index = clauseFamilies(rows);
  const statements = [db.prepare("DELETE FROM clause_family")];
  for (const row of rows) {
    statements.push(
      db
        .prepare(
          "INSERT INTO clause_family (term_id, family_id) VALUES (?, ?)",
        )
        .bind(row.id, index.rootOf(row.id)),
    );
  }
  await db.batch(statements);
  return rows.length;
}
