import json
import unittest

import card_search_eval as evaluation


class CardSearchEvalTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.cards, cls.terms, cls.corpus_hash = evaluation.load_corpus(
            evaluation.ROOT / "seed/seed.sql"
        )

    def test_loads_cards_terms_and_pinned_hash(self):
        self.assertGreaterEqual(len(self.cards), 10)
        self.assertIn("card_hsbc_red", {card["id"] for card in self.cards})
        self.assertGreaterEqual(len(self.terms), 40)
        self.assertEqual(len(self.corpus_hash), 64)

    def test_card_doc_carries_fee_rates_and_aliases(self):
        card = next(c for c in self.cards if c["id"] == "card_hsbc_red")
        self.assertIn("HSBC Red", card["doc"])
        self.assertIn("no annual fee", card["doc"])
        self.assertIn("Online", card["doc"])
        self.assertIn("Red卡", card["doc"])
        card = next(c for c in self.cards if c["id"] == "card_dbs")
        self.assertIn("first year annual fee waived", card["doc"])

    def test_lexical_ranking_uses_card_doc_tokens(self):
        docs = {card["id"]: card["doc"] for card in self.cards}
        result = evaluation.lexical_search("supermarket", docs, 5)
        self.assertIn("card_mox", result)
        self.assertEqual(evaluation.lexical_search("xyzzynonsense", docs), [])

    def test_term_rollup_scores_cards_by_term_rank(self):
        terms = [{"id": "t1", "card_id": "card_a", "card_name": "A",
                  "kind": "cap", "text": "x"}]
        vectors = {"t1": [1.0, 0.0], "t2": [0.9, 0.1]}
        terms.append({"id": "t2", "card_id": "card_b", "card_name": "B",
                      "kind": "cap", "text": "y"})
        result = evaluation.term_rollup([1.0, 0.0], vectors, terms, 5)
        self.assertEqual(result[0], "card_a")

    def test_rrf_fuses_rankings(self):
        fused = evaluation.rrf_fuse(
            [["a", "b"], ["b", "c"], ["c", "a"]], 3)
        self.assertEqual(len(fused), 3)
        self.assertIn("a", fused)
        self.assertIn("b", fused)

    def test_case_labels_match_pinned_corpus(self):
        cases = evaluation.load_cases(
            evaluation.CASES_PATH, {card["id"] for card in self.cards})
        self.assertEqual(
            json.loads(evaluation.CASES_PATH.read_text())["corpus_sha256"],
            self.corpus_hash,
        )
        self.assertGreaterEqual(len(cases), 15)
        self.assertTrue(any(not case["relevant_ids"] for case in cases))
        self.assertTrue(any(
            case["language"] == "yue" and case["relevant_ids"]
            for case in cases))


if __name__ == "__main__":
    unittest.main()
