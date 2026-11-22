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
