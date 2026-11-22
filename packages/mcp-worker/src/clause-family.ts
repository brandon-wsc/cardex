export function clauseSignature(text: string, cardName: string): string {
  const named = text.toLowerCase().split(cardName.toLowerCase()).join(" ");
  return named
    .replace(/[^\p{L}\s]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}
