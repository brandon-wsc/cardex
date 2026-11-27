"""Manual eval for the shipped search_terms pipeline (ADR 0018 + 0020).

Mirrors the worker path on a pinned D1 snapshot, fully local:
  dense (ollama bge-m3, exact cosine = ANN proxy) + lexical BM25 over
  alias-enriched docs (FTS5 proxy) -> RRF k=60 over the unscoped corpus,
  fused top-32 -> as_of/card scope filter at "hydration" (ineligible
  crowd-out is part of the behavior being measured) -> gated clause
  families: signature-token Jaccard >= 0.45 proposes a merge; the gate
  requires a different card (checked at the component level so
  transitivity cannot smuggle a same-card pair through) plus identical
  GATE_FIELDS values and identical text number tokens.

Arms:
  rrf       — fused rows, top-5 (pre-grouping view)
  grouped   — fused-best representative per gated family, top-5
  reachable — representative OR any of its sibling members, top-5 reps

Cases in term-search-grouping-eval-cases.json carry "enum_ids": the
hand-labelled set of term copies a caller must enumerate to answer
"which cards carry this clause". Enum metrics report coverage of that
set via returned reps + family members, the slots the concept consumed,
and distinct concepts in the window.

Usage: python3 scripts/term_search_grouping_eval.py (ollama serve required)
"""
import json
import math
import re
import sqlite3
import sys
import unicodedata
from collections import Counter

from term_search_eval import (
    ROOT, STOPWORDS, cosine, digest, eligible_terms, embed_ollama,
    load_cases, score_by_language, score_results, term_text,
)

SEED = ROOT / "seed/seed.sql"
CASES = ROOT / "scripts/term-search-eval-cases.json"
GROUPING_CASES = ROOT / "scripts/term-search-grouping-eval-cases.json"
RESULT = ROOT / "scripts/out/grouping-eval-result.json"
TOP_K = 5
POOL = 32
RRF_K = 60
GATE_THRESHOLD = 0.45
GATE_FIELDS = ("kind", "cap_hkd", "threshold_hkd", "quota_n",
               "register_by", "post_within_days", "anchor", "anchor_days",
               "period", "exclusion_key", "ccy_scope")


def load_terms_and_aliases(seed_path):
    conn = sqlite3.connect(":memory:")
    for m in sorted((ROOT / "packages/mcp-worker/migrations").glob("*.sql")):
        conn.executescript(m.read_text())
    conn.executescript(seed_path.read_text())
    conn.row_factory = sqlite3.Row
    fields = ", ".join(f"t.{f}" for f in GATE_FIELDS)
    terms = [dict(r) for r in conn.execute(
        "SELECT t.id, t.card_id, c.name AS card_name, t.text, "
        "t.effective_from, t.effective_to, "
        f"{fields} FROM terms t "
        "JOIN cards c ON c.id = t.card_id ORDER BY t.id")]
    card_aliases = {}
    for r in conn.execute("SELECT card_id, alias_text FROM alias_cards"):
        card_aliases.setdefault(r["card_id"], []).append(r["alias_text"])
    tag_aliases = {}
    for r in conn.execute(
            "SELECT DISTINCT rt.term_id, a.text AS alias FROM rate_terms rt "
            "JOIN rate_tags rg ON rg.rate_id = rt.rate_id "
            "JOIN alias_tags at ON at.tag_id = rg.tag_id "
            "JOIN aliases a ON a.text = at.alias_text"):
        tag_aliases.setdefault(r["term_id"], []).append(r["alias"])
    conn.close()
    return terms, card_aliases, tag_aliases


def lexical_doc(term, card_aliases, tag_aliases):
    extra = " ".join(card_aliases.get(term["card_id"], [])
                     + tag_aliases.get(term["id"], []))
    return f"{term_text(term)} {extra}".strip()


def bm25_tokens(text):
    # join digit groups split by thousand separators: "6,000" -> "6000"
    text = re.sub(r"(?<=\d),(?=\d)", "", text.lower())
    counts = Counter()
    for part in re.findall(r"[a-z]+|[0-9]+|[㐀-鿿]+", text):
        if "㐀" <= part[0] <= "鿿":
            counts.update(part[i:i + 2] for i in range(len(part) - 1))
        elif len(part) > 1 and part not in STOPWORDS:
            counts[part] += 1
        elif part.isdigit():
            counts[part] += 1
    return counts


class BM25:
    def __init__(self, docs, k1=1.2, b=0.75):
        self.k1, self.b = k1, b
        self.tfs = {i: bm25_tokens(d) for i, d in docs.items()}
        self.dl = {i: sum(t.values()) for i, t in self.tfs.items()}
        self.avgdl = sum(self.dl.values()) / max(len(self.dl), 1)
        df = Counter()
        for t in self.tfs.values():
            df.update(t.keys())
        self.idf = {t: math.log((len(docs) - n + 0.5) / (n + 0.5) + 1)
                    for t, n in df.items()}

    def rank(self, query):
        scored = []
        for i, tf in self.tfs.items():
            score = 0.0
            for tok in bm25_tokens(query):
                f = tf.get(tok, 0)
                if not f:
                    continue
                denom = f + self.k1 * (
                    1 - self.b + self.b * self.dl[i] / self.avgdl)
                score += self.idf.get(tok, 0.0) * f * (self.k1 + 1) / denom
            if score > 0:
                scored.append((score, i))
        scored.sort(key=lambda r: (-r[0], r[1]))
        return [i for _, i in scored]


def rrf(dense_order, lexical_order, k=RRF_K):
    # Mirrors fuseRankings: score desc, then dense rank asc, then id asc.
    score = Counter()
    dense_rank = {}
    for arm, ranking in enumerate((dense_order, lexical_order)):
        for rank, tid in enumerate(ranking, 1):
            score[tid] += 1.0 / (k + rank)
            if arm == 0 and tid not in dense_rank:
                dense_rank[tid] = rank
    return sorted(score, key=lambda t: (
        -score[t], dense_rank.get(t, math.inf), t))


def _words(s):
    # clauseSignature parity: keep Unicode letters only (TS \p{L}).
    return "".join(
        ch if unicodedata.category(ch).startswith("L") else " "
        for ch in s.lower()).split()


def clause_signature(text, card_name):
    name = _words(card_name)
    toks, out, i = _words(text), [], 0
    while i < len(toks):
        if name and toks[i:i + len(name)] == name:
            i += len(name)
            continue
        out.append(toks[i])
        i += 1
    return " ".join(out)


def number_tokens(text):
    return frozenset(
        re.findall(r"\d+", re.sub(r"(\d),(\d)", r"\1\2", text)))


def fields_agree(a, b, by_id):
    ta, tb = by_id[a], by_id[b]
    if ta["card_id"] == tb["card_id"]:
        return False
    if any(ta.get(f) != tb.get(f) for f in GATE_FIELDS):
        return False
    return number_tokens(ta["text"]) == number_tokens(tb["text"])


def cluster(term_ids, pair_sim, threshold, by_id):
    parent = {t: t for t in term_ids}
    cards = {t: {by_id[t]["card_id"]} for t in term_ids}

    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    for (a, b), s in pair_sim.items():
        if s < threshold or a not in parent or b not in parent:
            continue
        if not fields_agree(a, b, by_id):
            continue
        ra, rb = find(a), find(b)
        if ra == rb:
            continue
        survivor, absorbed = min(ra, rb), max(ra, rb)
        merged = cards[ra] | cards[rb]
        if len(merged) != len(cards[ra]) + len(cards[rb]):
            continue
        cards[survivor] = merged
        del cards[absorbed]
        parent[absorbed] = survivor
    fam = {}
    for t in term_ids:
        fam.setdefault(find(t), []).append(t)
    return fam


def family_mismatches(fam, by_id):
    out = []
    for ids in fam.values():
        if len(ids) < 2:
            continue
        fields = [f for f in GATE_FIELDS
                  if len({by_id[i].get(f) for i in ids}) > 1]
        if len({number_tokens(by_id[i]["text"]) for i in ids}) > 1:
            fields.append("number_tokens")
        if fields:
            out.append({"members": sorted(ids), "fields": sorted(fields)})
    return out


def reachable_scores(subset, reps_by_case, reach_by_case):
    return score_results(
        subset, reps_by_case,
        found=lambda cid: reach_by_case[cid])


def enum_scores(cases, reps_by_case, expand_by_case, concept_by_case):
    enum = [c for c in cases if c.get("enum_ids")]
    if not enum:
        return {"enum_cases": 0}
    per_case, covs, slots_list, concepts_list = {}, [], [], []
    for c in enum:
        expected = set(c["enum_ids"])
        reps = reps_by_case[c["id"]][:TOP_K]
        covered, contrib = set(), 0
        for rep in reps:
            carried = expand_by_case[c["id"]].get(rep, {rep})
            if carried & expected:
                contrib += 1
                covered |= carried & expected
        concepts = {concept_by_case[c["id"]].get(rep, rep) for rep in reps}
        per_case[c["id"]] = {
            "expected": len(expected), "covered": len(covered),
            "missing": sorted(expected - covered),
            "concept_slots": contrib,
            "distinct_concepts": len(concepts)}
        covs.append(len(covered) / len(expected))
        slots_list.append(contrib)
        concepts_list.append(len(concepts))
    return {
        "enum_cases": len(enum),
        "enum_coverage_at_5": sum(covs) / len(covs),
        "enum_slots_mean": sum(slots_list) / len(slots_list),
        "distinct_concepts_at_5": sum(concepts_list) / len(concepts_list),
        "enum_detail": per_case,
    }


def main():
    terms, card_aliases, tag_aliases = load_terms_and_aliases(SEED)
    corpus_hash = digest(SEED)
    for path in (CASES, GROUPING_CASES):
        if json.loads(path.read_text())["corpus_sha256"] != corpus_hash:
            sys.exit(f"seed hash mismatch vs pinned cases: {path.name}")
    cases = (load_cases(CASES, terms)
             + load_cases(GROUPING_CASES, terms))
    by_id = {t["id"]: t for t in terms}

    embed_docs = {t["id"]: term_text(t) for t in terms}
    lex_docs = {t["id"]: lexical_doc(t, card_aliases, tag_aliases)
                for t in terms}
    embed_inputs = [embed_docs[t["id"]] for t in terms] + [
        c["query"] for c in cases]
    vectors = embed_ollama(embed_inputs)
    vec = dict(zip([t["id"] for t in terms]
                   + [("Q", c["id"]) for c in cases], vectors))

    sig_tokens = {t["id"]: set(
        clause_signature(t["text"], t["card_name"]).split())
        for t in terms}
    pair_sim = {}
    for i, a in enumerate(terms):
        for b in terms[i + 1:]:
            sa, sb = sig_tokens[a["id"]], sig_tokens[b["id"]]
            pair_sim[(a["id"], b["id"])] = (
                len(sa & sb) / len(sa | sb)) if (sa or sb) else 0.0

    bm25 = BM25(lex_docs)
    rrf_preds, reps_by_case, reach_by_case = {}, {}, {}
    expand_by_case, concept_by_case = {}, {}
    family_sizes = []
    for c in cases:
        ids = {t["id"] for t in eligible_terms(
            terms, c["as_of"], c["card_id"])}
        dense_ids = [i for _, i in sorted(
            ((cosine(vec[("Q", c["id"])], vec[t["id"]]), t["id"])
             for t in terms), key=lambda r: (-r[0], r[1]))][:POOL]
        lex_ids = bm25.rank(c["query"])[:POOL]
        fused = [i for i in rrf(dense_ids, lex_ids)[:POOL] if i in ids]
        rrf_preds[c["id"]] = fused
        active = [t["id"] for t in eligible_terms(terms, c["as_of"])]
        fam = cluster(active, pair_sim, GATE_THRESHOLD, by_id)
        root_of = {i: r for r, members in fam.items() for i in members}
        seen, reps = set(), []
        for tid in fused:
            r = root_of.get(tid, tid)
            if r not in seen:
                seen.add(r)
                reps.append(tid)
        reps_by_case[c["id"]] = reps
        expand_by_case[c["id"]] = {
            r: set(fam.get(root_of.get(r, r), [r])) for r in reps}
        concept_by_case[c["id"]] = {r: root_of.get(r, r) for r in reps}
        reach = set()
        for rep in reps[:TOP_K]:
            reach.update(expand_by_case[c["id"]][rep])
        reach_by_case[c["id"]] = reach
        family_sizes.append(
            len({root_of.get(i, i) for i in fused}))

    corpus_fam = cluster([t["id"] for t in terms], pair_sim,
                         GATE_THRESHOLD, by_id)
    rrf_expand = {cid: {i: {i} for i in ids}
                  for cid, ids in rrf_preds.items()}
    rrf_concept = {
        cid: {i: clause_signature(by_id[i]["text"], by_id[i]["card_name"])
              or i for i in ids}
        for cid, ids in rrf_preds.items()}
    report = {
        "corpus_sha256": corpus_hash[:12], "cases": len(cases),
        "gate": {"similarity": "signature-jaccard",
                 "threshold": GATE_THRESHOLD, "fields": list(GATE_FIELDS)},
        "corpus_families": len(corpus_fam),
        "merged_families": sum(1 for ids in corpus_fam.values()
                               if len(ids) > 1),
        "mismatches": family_mismatches(corpus_fam, by_id),
        "mean_families_in_pool": (
            sum(family_sizes) / len(family_sizes)),
        "arms": {},
    }
    trimmed = {k: v[:TOP_K] for k, v in rrf_preds.items()}
    report["arms"]["rrf"] = {
        **score_results(cases, trimmed),
        **enum_scores(cases, rrf_preds, rrf_expand, rrf_concept),
        "by_language": {
            lang: {k: r[k] for k in ("recall_at_5", "negative_false_hits")}
            for lang, r in score_by_language(cases, trimmed).items()},
    }
    trimmed_reps = {k: v[:TOP_K] for k, v in reps_by_case.items()}
    grouped = {
        **score_results(cases, trimmed_reps),
        **enum_scores(cases, reps_by_case, expand_by_case, concept_by_case),
        "by_language": {
            lang: {k: r[k] for k in ("recall_at_5", "negative_false_hits")}
            for lang, r in score_by_language(cases, trimmed_reps).items()},
    }
    report["arms"]["grouped"] = grouped
    report["arms"]["reachable"] = {
        **reachable_scores(cases, reps_by_case, reach_by_case),
        **enum_scores(cases, reps_by_case, expand_by_case, concept_by_case),
        "by_language": {
            lang: {k: r[k] for k in ("recall_at_5", "negative_false_hits")}
            for lang, r in {
                l: reachable_scores(
                    [c for c in cases if c["language"] == l],
                    reps_by_case, reach_by_case)
                for l in ("yue", "zh", "en")}.items()},
    }
    RESULT.parent.mkdir(parents=True, exist_ok=True)
    RESULT.write_text(json.dumps(report, ensure_ascii=False, indent=1))
    print(f"corpus {corpus_hash[:12]} cases={len(cases)} "
          f"families={report['corpus_families']} "
          f"merged={report['merged_families']} "
          f"mismatches={len(report['mismatches'])} "
          f"pool={report['mean_families_in_pool']:.1f}")
    for arm, r in report["arms"].items():
        langs = " ".join(
            f"{l}={r['by_language'][l]['recall_at_5']}"
            for l in ("yue", "zh", "en"))
        print(f"  {arm:10s} recall@5={r['recall_at_5']:.3f} "
              f"hit@5={r['hit_at_5']:.3f} "
              f"neghits={r['negative_false_hits']}  "
              f"[{langs}]  missed={list(r['missed_ids'])}")
        if r.get("enum_cases"):
            print(f"    enum cov@5={r['enum_coverage_at_5']:.3f} "
                  f"concept_slots={r['enum_slots_mean']:.1f} "
                  f"concepts@5={r['distinct_concepts_at_5']:.1f}")
    for m in report["mismatches"]:
        print(f"  ! {','.join(m['fields'])}: {m['members']}")


if __name__ == "__main__":
    try:
        main()
    except (ValueError, RuntimeError, sqlite3.Error, OSError, KeyError) as e:
        print(f"term-search grouping eval: {e}", file=sys.stderr)
        sys.exit(1)
