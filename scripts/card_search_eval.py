import argparse
import hashlib
import json
import math
import os
import re
import sqlite3
import sys
import time
import urllib.error
import urllib.request
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path


ROOT = Path(__file__).resolve().parent.parent
CASES_PATH = ROOT / "scripts/card-search-eval-cases.json"
OLLAMA_MODEL = "bge-m3:567m-fp16"
OLLAMA_TRANSLATE_MODEL = "qwen3.5:9b"
EMBED_BATCH = 16
TOP_K = 5
RRF_K = 60
STOPWORDS = {
    "a", "an", "and", "are", "at", "be", "by", "card", "for", "from",
    "in", "is", "of", "on", "or", "the", "to", "with",
}
UNIT_TEXT = {
    "percent": "cash back",
    "points_per_hkd": "points per HK$",
}
WAIVER_TEXT = {
    "not_applicable": "no annual fee",
    "first_year": "first year annual fee waived",
    "spend_threshold": "annual fee waived with enough spending",
    "conditional": "conditional annual fee waiver",
    "none_known": "no known annual fee waiver",
    "unknown": "annual fee waiver not researched",
    "on_request": "annual fee waived on request",
}
TRANSLATE_PROMPT = (
    "Translate the following Hong Kong credit-card query into English. "
    "The query may be written Cantonese. Output only the English "
    "translation, no explanation.\n\n{query}"
)


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def load_corpus(seed_path):
    connection = sqlite3.connect(":memory:")
    for migration in sorted(
        (ROOT / "packages/mcp-worker/migrations").glob("*.sql")
    ):
        connection.executescript(migration.read_text())
    connection.executescript(seed_path.read_text())
    connection.row_factory = sqlite3.Row
    cards = [dict(row) for row in connection.execute(
        "SELECT id, name, issuer, network FROM cards ORDER BY id"
    )]
    fees = {row["card_id"]: dict(row) for row in connection.execute(
        "SELECT card_id, fee_hkd, waiver_policy FROM card_fees"
    )}
    tags = {row["id"]: row["label"] for row in connection.execute(
        "SELECT id, label FROM tags"
    )}
    rates = [dict(row) for row in connection.execute(
        "SELECT id, card_id, value, unit FROM rates ORDER BY id"
    )]
    rate_tags = {}
    for row in connection.execute(
        "SELECT rate_id, tag_id FROM rate_tags"
    ):
        rate_tags.setdefault(row["rate_id"], []).append(row["tag_id"])
    card_aliases = {}
    for row in connection.execute(
        "SELECT card_id, alias_text FROM alias_cards"
    ):
        card_aliases.setdefault(row["card_id"], []).append(row["alias_text"])
    tag_aliases = {}
    for row in connection.execute(
        "SELECT tag_id, alias_text FROM alias_tags"
    ):
        tag_aliases.setdefault(row["tag_id"], []).append(row["alias_text"])
    terms = [dict(row) for row in connection.execute(
        "SELECT t.id, t.card_id, c.name AS card_name, t.kind, t.text "
        "FROM terms t JOIN cards c ON c.id = t.card_id ORDER BY t.id"
    )]
    connection.close()
    for card in cards:
        card["doc"] = card_doc(
            card,
            fees.get(card["id"]),
            [rate for rate in rates if rate["card_id"] == card["id"]],
            rate_tags, tags, tag_aliases,
            card_aliases.get(card["id"], []),
        )
    return cards, terms, digest(seed_path)


def card_doc(card, fee, rates, rate_tags, tags, tag_aliases, aliases):
    parts = [f'{card["name"]} {card["issuer"]} {card["network"]} credit card']
    if fee is not None and not (
        fee["fee_hkd"] is None and fee["waiver_policy"] is None
    ):
        if fee["fee_hkd"] == 0 or fee["waiver_policy"] == "not_applicable":
            parts.append("no annual fee")
        else:
            parts.append(
                "annual fee amount not researched"
                if fee["fee_hkd"] is None
                else f'annual fee HK${fee["fee_hkd"]:g}'
            )
            if fee["waiver_policy"] is not None:
                parts.append(
                    WAIVER_TEXT.get(
                        fee["waiver_policy"],
                        f'annual fee waiver {fee["waiver_policy"]}',
                    )
                )
    for rate in rates:
        label_list = [
            tags[tag_id] for tag_id in sorted(rate_tags.get(rate["id"], []))
        ]
        if not label_list:
            continue
        parts.append(
            f'{rate["value"]:g}% {UNIT_TEXT.get(rate["unit"], rate["unit"])} on '
            + " and ".join(label_list)
        )
    if aliases:
        parts.append("also known as " + ", ".join(sorted(aliases)))
    return "; ".join(parts)


def load_cases(path, card_ids):
    return validate_cases(json.loads(path.read_text())["cases"], card_ids)


def validate_cases(cases, card_ids):
    if not isinstance(cases, list) or not cases:
        raise ValueError("cases must be a nonempty array")
    seen = set()
    for case in cases:
        case_id = case["id"]
        if not isinstance(case_id, str) or not case_id or case_id in seen:
            raise ValueError(f"duplicate or invalid case id: {case_id}")
        seen.add(case_id)
        if not isinstance(case["query"], str) or not case["query"].strip():
            raise ValueError(f"empty query: {case_id}")
        if case["language"] not in ("en", "zh", "yue"):
            raise ValueError(f"unknown language: {case_id}")
        labels = case["relevant_ids"]
        if not isinstance(labels, list) or len(labels) != len(set(labels)):
            raise ValueError(f"invalid labels: {case_id}")
        if set(labels) - card_ids:
            raise ValueError(f"unknown card label: {case_id}")
    return cases


def tokens(text):
    result = set()
    for part in re.findall(r"[a-z0-9]+|[\u3400-\u9fff]+", text.lower()):
        if "\u3400" <= part[0] <= "\u9fff":
            result.update(part[i:i + 2] for i in range(len(part) - 1))
        elif len(part) > 1 and part not in STOPWORDS:
            result.add(part)
    return result


def lexical_search(query, docs, top_k=TOP_K):
    query_tokens = tokens(query)
    if not query_tokens:
        return []
    documents = {doc_id: tokens(text) for doc_id, text in docs.items()}
    frequencies = Counter(
        token for words in documents.values() for token in words
    )
    ranks = []
    for doc_id, doc_tokens in documents.items():
        matches = query_tokens & doc_tokens
        if matches:
            score = sum(
                math.log1p((len(docs) + 1) / (frequencies[token] + 1))
                for token in matches
            )
            ranks.append((score, doc_id))
    ranks.sort(key=lambda row: (-row[0], row[1]))
    return [doc_id for _, doc_id in ranks[:top_k]]


def cosine(left, right):
    if len(left) != len(right) or not left:
        raise ValueError("embedding dimensions differ")
    norm = math.sqrt(sum(value * value for value in left))
    other_norm = math.sqrt(sum(value * value for value in right))
    if norm == 0 or other_norm == 0:
        raise ValueError("embedding must be nonzero")
    return sum(a * b for a, b in zip(left, right)) / (norm * other_norm)


def semantic_search(query_vector, vectors, top_k=TOP_K):
    ranks = [
        (cosine(query_vector, vector), doc_id)
        for doc_id, vector in vectors.items()
    ]
    ranks.sort(key=lambda row: (-row[0], row[1]))
    return [doc_id for _, doc_id in ranks[:top_k]]


def term_rollup(query_vector, term_vectors, terms, top_k=TOP_K):
    ranks = sorted(
        (
            (cosine(query_vector, term_vectors[term["id"]]), term["card_id"])
            for term in terms
        ),
        key=lambda row: -row[0],
    )
    scores = Counter()
    for rank, (_, card_id) in enumerate(ranks[:10]):
        scores[card_id] += 1.0 / (RRF_K + rank)
    ordered = sorted(scores, key=lambda card: (-scores[card], card))
    return ordered[:top_k]


def rrf_fuse(rankings, top_k=TOP_K):
    scores = Counter()
    for ranking in rankings:
        for rank, doc_id in enumerate(ranking):
            scores[doc_id] += 1.0 / (RRF_K + rank)
    ordered = sorted(scores, key=lambda doc: (-scores[doc], doc))
    return ordered[:top_k]


def check_vectors(vectors, count):
    if not isinstance(vectors, list) or len(vectors) != count:
        raise ValueError("embedding count differs from input count")
    for vector in vectors:
        if (not isinstance(vector, list) or not vector
                or any(isinstance(value, bool)
                       or not isinstance(value, (int, float))
                       or not math.isfinite(value) for value in vector)):
            raise ValueError("invalid embedding response")
    if len({len(vector) for vector in vectors}) != 1:
        raise ValueError("embedding dimensions differ")
    return vectors


def parse_ollama_embeddings(body, count):
    payload = json.loads(body)
    if not isinstance(payload, dict):
        raise ValueError("invalid embedding response")
    if payload.get("error"):
        raise ValueError(f"ollama error: {payload['error']}")
    return check_vectors(payload.get("embeddings"), count)


def embed_ollama(texts):
    endpoint = "http://127.0.0.1:11434/api/embed"
    vectors = []
    for start in range(0, len(texts), EMBED_BATCH):
        batch = texts[start:start + EMBED_BATCH]
        request = urllib.request.Request(
            endpoint,
            data=json.dumps({"model": OLLAMA_MODEL, "input": batch}).encode(),
            method="POST",
        )
        try:
            with urllib.request.urlopen(request, timeout=300) as response:
                vectors.extend(
                    parse_ollama_embeddings(response.read(), len(batch))
                )
        except urllib.error.HTTPError as error:
            detail = error.read().decode("utf-8", "replace")[:200]
            raise RuntimeError(
                f"Ollama request failed with HTTP {error.code}: {detail}"
            ) from error
        except urllib.error.URLError as error:
            raise RuntimeError(
                f"Ollama not reachable at {endpoint} ({error.reason}); "
                f"run `ollama serve` and `ollama pull {OLLAMA_MODEL}` first"
            ) from error
    if len({len(vector) for vector in vectors}) != 1:
        raise ValueError("inconsistent embedding dimensions")
    return vectors


def translate_ollama(query):
    endpoint = "http://127.0.0.1:11434/api/generate"
    request = urllib.request.Request(
        endpoint,
        data=json.dumps({
            "model": OLLAMA_TRANSLATE_MODEL,
            "prompt": TRANSLATE_PROMPT.format(query=query),
            "stream": False,
            "think": False,
            "options": {"temperature": 0},
        }).encode(),
        method="POST",
    )
    with urllib.request.urlopen(request, timeout=300) as response:
        payload = json.loads(response.read())
    if not isinstance(payload, dict) or payload.get("error"):
        raise RuntimeError(f"ollama error: {payload.get('error')}")
    text = payload.get("response", "")
    if not isinstance(text, str) or not text.strip():
        raise RuntimeError("empty translation")
    return text.strip()


def score_results(cases, predictions, top_k=TOP_K):
    positive = [case for case in cases if case["relevant_ids"]]
    negative = [case for case in cases if not case["relevant_ids"]]
    missed = {}
    recalls = []
    hits = 0
    for case in positive:
        expected = set(case["relevant_ids"])
        hit_ids = set(predictions[case["id"]][:top_k])
        missing = sorted(expected - hit_ids)
        if missing:
            missed[case["id"]] = missing
        recalls.append(len(expected & hit_ids) / len(expected))
        hits += bool(expected & hit_ids)
    return {
        "positive_cases": len(positive),
        "negative_cases": len(negative),
        "recall_at_5": sum(recalls) / len(recalls) if recalls else None,
        "hit_at_5": hits / len(positive) if positive else None,
        "negative_false_hits": sum(
            bool(predictions[case["id"]]) for case in negative
        ),
        "missed_ids": missed,
    }


def score_by_language(cases, predictions):
    return {
        language: score_results(
            [case for case in cases if case["language"] == language],
            predictions,
        )
        for language in ("yue", "zh", "en")
    }


def run_arm(cases, predict):
    predictions = {}
    durations = []
    for case in cases:
        start = time.perf_counter()
        predictions[case["id"]] = predict(case)
        durations.append((time.perf_counter() - start) * 1000)
    return predictions, sum(durations) / len(durations)


def main():
    parser = argparse.ArgumentParser(
        description="Manual card-discovery eval over card summary docs; "
        "dense arms embed via a local Ollama server (free), the translate "
        "arm rewrites zh queries through a local chat model"
    )
    parser.add_argument("--semantic", action="store_true",
                        help="run the dense card-doc arm via Ollama")
    parser.add_argument("--rollup", action="store_true",
                        help="run the term-rollup arm via Ollama")
    parser.add_argument("--translate", action="store_true",
                        help="rerun dense arms with zh queries translated "
                        "to English via a local chat model")
    parser.add_argument("--seed", type=Path, default=ROOT / "seed/seed.sql")
    parser.add_argument("--cases", type=Path, default=CASES_PATH)
    args = parser.parse_args()

    cards, terms, corpus_hash = load_corpus(args.seed)
    if json.loads(args.cases.read_text())["corpus_sha256"] != corpus_hash:
        parser.error("seed changed since labels were pinned; review and "
                     "relabel before rerunning")
    card_ids = {card["id"] for card in cards}
    cases = load_cases(args.cases, card_ids)
    card_docs = {card["id"]: card["doc"] for card in cards}
    term_docs = {
        term["id"]: f'{term["card_name"]} {term["kind"]} {term["text"]}'
        for term in terms
    }
    report = {
        "run_at": datetime.now(timezone.utc).isoformat(),
        "corpus_sha256": corpus_hash,
        "cases_sha256": digest(args.cases),
        "cards": len(cards),
        "terms": len(terms),
        "cases": len(cases),
        "top_k": TOP_K,
        "card_docs": card_docs,
        "arms": {},
    }

    lexical, ms = run_arm(
        cases, lambda case: lexical_search(case["query"], card_docs))
    report["arms"]["lexical"] = {
        **score_results(cases, lexical),
        "by_language": score_by_language(cases, lexical),
        "mean_query_ms": ms,
        "predictions": lexical,
    }

    if args.semantic or args.rollup or args.translate:
        zh_cases = [c for c in cases if c["language"] in ("zh", "yue")]
        translations = {}
        if args.translate:
            for case in zh_cases:
                try:
                    translations[case["id"]] = translate_ollama(case["query"])
                except (RuntimeError, OSError, urllib.error.URLError) as error:
                    translations[case["id"]] = None
                    print(f"translate failed {case['id']}: {error}",
                          file=sys.stderr)
            report["translations"] = translations

        def expanded(case):
            text = translations.get(case["id"])
            return f'{case["query"]} {text}' if text else case["query"]

        if args.semantic or args.translate:
            card_vectors = dict(zip(
                card_docs, embed_ollama(list(card_docs.values()))))
            raw_qv = dict(zip(
                [c["id"] for c in cases],
                embed_ollama([c["query"] for c in cases])))
            dense, ms = run_arm(
                cases, lambda case: semantic_search(raw_qv[case["id"]],
                                                    card_vectors))
            report["arms"]["dense"] = {
                **score_results(cases, dense),
                "by_language": score_by_language(cases, dense),
                "mean_query_ms": ms,
                "predictions": dense,
            }
            fused, _ = run_arm(
                cases, lambda case: rrf_fuse(
                    [lexical[case["id"]], dense[case["id"]]]))
            report["arms"]["rrf_lex_dense"] = {
                **score_results(cases, fused),
                "by_language": score_by_language(cases, fused),
                "predictions": fused,
            }
            if args.translate:
                exp_qv = dict(zip(
                    [c["id"] for c in cases],
                    embed_ollama([expanded(c) for c in cases])))
                dense_t, _ = run_arm(
                    cases, lambda case: semantic_search(exp_qv[case["id"]],
                                                        card_vectors))
                report["arms"]["dense_translate"] = {
                    **score_results(cases, dense_t),
                    "by_language": score_by_language(cases, dense_t),
                    "predictions": dense_t,
                }

        if args.rollup:
            term_vectors = dict(zip(
                term_docs, embed_ollama(list(term_docs.values()))))
            raw_qv = dict(zip(
                [c["id"] for c in cases],
                embed_ollama([c["query"] for c in cases])))
            rollup, ms = run_arm(
                cases, lambda case: term_rollup(raw_qv[case["id"]],
                                                term_vectors, terms))
            report["arms"]["term_rollup"] = {
                **score_results(cases, rollup),
                "by_language": score_by_language(cases, rollup),
                "mean_query_ms": ms,
                "predictions": rollup,
            }
            if "dense" in report["arms"]:
                fused, _ = run_arm(
                    cases, lambda case: rrf_fuse([
                        lexical[case["id"]],
                        report["arms"]["dense"]["predictions"][case["id"]],
                        rollup[case["id"]],
                    ]))
                report["arms"]["rrf_all"] = {
                    **score_results(cases, fused),
                    "by_language": score_by_language(cases, fused),
                    "predictions": fused,
                }
            if args.translate:
                exp_qv = dict(zip(
                    [c["id"] for c in cases],
                    embed_ollama([expanded(c) for c in cases])))
                rollup_t, _ = run_arm(
                    cases, lambda case: term_rollup(exp_qv[case["id"]],
                                                    term_vectors, terms))
                report["arms"]["rollup_translate"] = {
                    **score_results(cases, rollup_t),
                    "by_language": score_by_language(cases, rollup_t),
                    "predictions": rollup_t,
                }

    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
