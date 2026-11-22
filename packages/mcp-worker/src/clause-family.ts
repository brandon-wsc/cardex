// ADR 0019: a clause family is the set of terms instantiating the same
// issuer clause — identical text once the card name, digits, and
// punctuation are normalized away. The signature is deliberately
// conservative: only template clones group, because a false merge hides
// facts while a false split only costs a result slot.

export function clauseSignature(text: string, cardName: string): string {
  const named = text.toLowerCase().split(cardName.toLowerCase()).join(" ");
  return named
    .replace(/[^\p{L}\s]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}
