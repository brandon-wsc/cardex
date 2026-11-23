import json
import unittest

import term_search_grouping_eval as grouping
from term_search_eval import ROOT, digest, load_cases


def make_term(tid, card_id, kind="fee", text="1% fee", **fields):
    base = {f: None for f in grouping.GATE_FIELDS}
    base.update(fields)
    base["kind"] = kind
    return {"id": tid, "card_id": card_id,
            "card_name": card_id.replace("card_", "").upper(),
            "text": text,
            "effective_from": None, "effective_to": None, **base}


class GroupingEvalTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.terms, cls.card_aliases, cls.tag_aliases = (
            grouping.load_terms_and_aliases(ROOT / "seed/seed.sql"))

    def test_loads_terms_with_gate_fields(self):
        self.assertGreater(len(self.terms), 50)
        term = self.terms[0]
        for field in grouping.GATE_FIELDS:
            self.assertIn(field, term)
        self.assertIn("term_hsbc_octopus",
                      {t["id"] for t in self.terms})

    def test_clause_signature_strips_card_name_digits_and_punctuation(self):
        sig = grouping.clause_signature(
            "Earn 2% on HSBC Red online spend (max. HK$300/month)!",
            "HSBC Red")
        self.assertNotIn("hsbc", sig)
        self.assertNotIn("red", sig)
        self.assertNotIn("2", sig)
        self.assertIn("earn", sig)
        self.assertIn("online", sig)

    def test_number_tokens_normalizes_thousand_separators(self):
        self.assertEqual(
            grouping.number_tokens("HK$3,000 per month"),
            grouping.number_tokens("HK$3000 per month"))
        self.assertNotEqual(
            grouping.number_tokens("1% fee"),
            grouping.number_tokens("1.95% fee"))

    def test_fields_agree_vetoes(self):
        by_id = {
            "a": make_term("a", "card_x"),
            "b": make_term("b", "card_y"),
            "c": make_term("c", "card_z", cap_hkd=300),
            "d": make_term("d", "card_x"),
            "e": make_term("e", "card_w", text="2% fee"),
        }
        self.assertTrue(grouping.fields_agree("a", "b", by_id))
        self.assertFalse(
            grouping.fields_agree("a", "c", by_id),
            "different cap_hkd must veto")
        self.assertFalse(
            grouping.fields_agree("a", "d", by_id),
            "same card must veto")
        self.assertFalse(
            grouping.fields_agree("a", "e", by_id),
            "different number tokens must veto")

    def test_cluster_merges_gated_paraphrases(self):
        terms = [
            make_term("a", "card_x", text="A fee of 1% applies to "
                      "cross-border retail transactions"),
            make_term("b", "card_y", text="Cross-border retail "
                      "transactions carry a 1% fee"),
        ]
        by_id = {t["id"]: t for t in terms}
        fam = grouping.cluster(
            ["a", "b"], {("a", "b"): 0.5}, 0.45, by_id)
        self.assertEqual(len(fam), 1)

    def test_cluster_keeps_low_similarity_pairs_apart(self):
        terms = [make_term("a", "card_x"), make_term("b", "card_y")]
        by_id = {t["id"]: t for t in terms}
        fam = grouping.cluster(
            ["a", "b"], {("a", "b"): 0.44}, 0.45, by_id)
        self.assertEqual(len(fam), 2)

    def test_cluster_blocks_transitive_same_card(self):
        # a(x)~b(y) and b(y)~c(x) each pass the edge-level card check,
        # but merging both would put two card_x rows in one component.
        by_id = {
            "a": make_term("a", "card_x"),
            "b": make_term("b", "card_y"),
            "c": make_term("c", "card_x"),
        }
        fam = grouping.cluster(
            ["a", "b", "c"],
            {("a", "b"): 0.9, ("b", "c"): 0.9},
            0.45, by_id)
        for ids in fam.values():
            self.assertLessEqual(
                len([i for i in ids if by_id[i]["card_id"] == "card_x"]),
                1, "component must not hold two terms from one card")

    def test_enum_scores_counts_coverage_slots_and_concepts(self):
        cases = [{"id": "c1", "enum_ids": ["a", "b", "c", "d"]}]
        reps_p = {"c1": ["r1", "r2", "r3"]}
        expand_p = {"c1": {"r1": {"a", "b", "x"},
                           "r2": {"c"}, "r3": {"z"}}}
        concept_p = {"c1": {"r1": "f1", "r2": "f2", "r3": "f3"}}
        out = grouping.enum_scores(cases, reps_p, expand_p, concept_p)
        self.assertEqual(out["enum_cases"], 1)
        self.assertAlmostEqual(out["enum_coverage_at_5"], 0.75)
        self.assertEqual(out["enum_slots_mean"], 2.0)
        self.assertEqual(out["distinct_concepts_at_5"], 3.0)
        self.assertEqual(out["enum_detail"]["c1"]["missing"], ["d"])

    def test_grouping_cases_pinned_and_all_carry_enum_ids(self):
        path = grouping.GROUPING_CASES
        self.assertEqual(
            json.loads(path.read_text())["corpus_sha256"],
            digest(ROOT / "seed/seed.sql"))
        cases = load_cases(path, self.terms)
        self.assertGreaterEqual(len(cases), 3)
        self.assertTrue(all(c.get("enum_ids") for c in cases))
        self.assertTrue(
            all(c["card_id"] is None for c in cases),
            "enumeration cases ask 'which cards' — must be unscoped")


if __name__ == "__main__":
    unittest.main()
