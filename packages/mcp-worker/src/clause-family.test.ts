import { describe, expect, it } from "vitest";
import {
  clauseFamilies,
  clauseSignature,
  GATE_FIELDS,
} from "./clause-family";
import type { FamilyTerm } from "./clause-family";
import type { TermRow } from "./query";

type NonFactColumn =
  | "id"
  | "card_id"
  | "text"
  | "source_url"
  | "last_verified_at"
  | "effective_from"
  | "effective_to";

type Assert<T extends true> = T;
type _GateCoversFactColumns = Assert<
  Exclude<keyof TermRow, NonFactColumn> extends
    (typeof GATE_FIELDS)[number]
    ? true
    : false
>;

const CARD = "HSBC Red Credit Card";

const famTerm = (
  id: string,
  cardId: string,
  cardName: string,
  text: string,
  fields: Partial<FamilyTerm> = {},
): FamilyTerm => ({
  id,
  card_id: cardId,
  card_name: cardName,
  text,
  kind: "fx_fee",
  cap_hkd: null,
  threshold_hkd: null,
  quota_n: null,
  register_by: null,
  post_within_days: null,
  anchor: null,
  anchor_days: null,
  period: null,
  exclusion_key: null,
  ccy_scope: null,
  ...fields,
});

const memberIds = (
  index: ReturnType<typeof clauseFamilies>,
  id: string,
) => index.membersOf(index.rootOf(id));

describe("clauseSignature", () => {
  it("ignores case, digits, and punctuation", () => {
    const a = clauseSignature("Fee of 1% on HKD spend.", CARD);
    const b = clauseSignature("fee of 2% on hkd spend", CARD);
    expect(a).toBe(b);
  });

  it("ignores the owning card's name", () => {
    const a = clauseSignature(
      "HSBC Red Credit Card holders pay a 1% fee.",
      CARD,
    );
    const b = clauseSignature("holders pay a 2% fee", CARD);
    expect(a).toBe(b);
  });

  it("strips the card name only as whole tokens", () => {
    expect(clauseSignature("credit card fee", "Red")).toBe(
      "credit card fee",
    );
  });

  it("keeps discriminative wording", () => {
    const a = clauseSignature("Cap of HK$300 per statement month.", CARD);
    const b = clauseSignature("Cap of HK$300 per calendar month.", CARD);
    expect(a).not.toBe(b);
  });
});

describe("clauseFamilies", () => {
  const ALPHA =
    "Cross-border fee of 1% on HKD spend outside Hong Kong.";
  const BETA =
    "A 1% cross-border fee applies to HKD spend outside Hong Kong.";
  const GAMMA =
    "HKD spend outside Hong Kong attracts a 1% cross-border fee.";

  it("groups paraphrase clauses on different cards with identical fields", () => {
    const index = clauseFamilies([
      famTerm("a", "card_x", "Card X", ALPHA),
      famTerm("b", "card_y", "Card Y", BETA),
      famTerm("c", "card_z", "Card Z", GAMMA),
      famTerm("d", "card_w", "Card W", "Unrelated exclusion text."),
    ]);
    expect(memberIds(index, "a")).toEqual(["a", "b", "c"]);
    expect(memberIds(index, "d")).toEqual(["d"]);
  });

  it("keeps clauses with different text numbers in separate families", () => {
    const index = clauseFamilies([
      famTerm("a", "card_x", "Card X", ALPHA),
      famTerm("b", "card_y", "Card Y",
        "Cross-border fee of 2% on HKD spend outside Hong Kong."),
    ]);
    expect(memberIds(index, "a")).toEqual(["a"]);
    expect(memberIds(index, "b")).toEqual(["b"]);
  });

  it("keeps clauses with different fact fields in separate families", () => {
    const index = clauseFamilies([
      famTerm("a", "card_x", "Card X", ALPHA,
        { period: "statement_month" }),
      famTerm("b", "card_y", "Card Y", ALPHA,
        { period: "calendar_month" }),
    ]);
    expect(memberIds(index, "a")).toEqual(["a"]);
    expect(memberIds(index, "b")).toEqual(["b"]);
  });

  it("never merges terms on the same card", () => {
    const index = clauseFamilies([
      famTerm("a", "card_x", "Card X", ALPHA),
      famTerm("b", "card_x", "Card X", BETA),
    ]);
    expect(memberIds(index, "a")).toEqual(["a"]);
    expect(memberIds(index, "b")).toEqual(["b"]);
  });

  it("never merges same-card terms through a transitive bridge", () => {
    const index = clauseFamilies([
      famTerm("a", "card_x", "Card X", ALPHA),
      famTerm("b", "card_y", "Card Y", BETA),
      famTerm("c", "card_x", "Card X", GAMMA),
    ]);
    expect(memberIds(index, "a")).toEqual(["a", "b"]);
    expect(memberIds(index, "c")).toEqual(["c"]);
  });

  it("keeps dissimilar clauses separate even when fields agree", () => {
    const index = clauseFamilies([
      famTerm("a", "card_x", "Card X",
        "Cross-border fee of 1% on HKD spend outside Hong Kong."),
      famTerm("b", "card_y", "Card Y",
        "Annual fee waiver requires twelve eligible transactions."),
    ]);
    expect(memberIds(index, "a")).toEqual(["a"]);
    expect(memberIds(index, "b")).toEqual(["b"]);
  });
});
