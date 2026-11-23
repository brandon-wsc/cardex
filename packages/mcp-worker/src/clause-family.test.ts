import { describe, expect, it } from "vitest";
import { clauseSignature } from "./clause-family";

const CARD = "HSBC Red Credit Card";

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
