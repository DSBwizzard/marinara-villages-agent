const stop = new Set(
  "a an and are as at be been but by can could did do does for from had has have he her him his how i if in is it its me my of on or our she so some that the their them then there they this to us was we were what when where which who will with would you your about again remember happened tell said today now please yesterday".split(
    " ",
  ),
);
export const recallTerms = (text: string): string[] =>
  (
    text
      .normalize("NFKC")
      .toLocaleLowerCase("en-US")
      .match(/[\p{L}\p{N}]+/gu) ?? []
  ).filter((term) => !stop.has(term));
export const estimatedTextTokens = (text: string) => Math.ceil(Buffer.byteLength(text, "utf8") / 4);
export function recallOverlap(terms: ReadonlySet<string>, text: string): number {
  return [...new Set(recallTerms(text))].filter((term) => terms.has(term)).length;
}

export type RecallRanking = {
  semantic?: (texts: readonly string[]) => ReadonlyMap<number, number>;
};
export function rankRecallText<T>(
  rows: T[],
  query: string,
  prose: (row: T) => string,
  { semantic }: RecallRanking = {},
) {
  const terms = new Set(recallTerms(query)),
    frequencies = new Map<string, number>();
  const texts = rows.map(prose);
  const hits = semantic?.(texts);
  const documents = rows.map((row, index) => {
    const tokens = recallTerms(texts[index]),
      counts = new Map<string, number>();
    for (const term of tokens) counts.set(term, (counts.get(term) ?? 0) + 1);
    for (const term of counts.keys()) frequencies.set(term, (frequencies.get(term) ?? 0) + 1);
    return { row, index, counts, length: tokens.length, score: 0 };
  });
  const average = documents.reduce((sum, row) => sum + row.length, 0) / Math.max(1, rows.length);
  for (const row of documents) {
    const similarity = hits?.get(row.index) ?? 0;
    if (similarity >= 0.48) row.score += 2 * (similarity - 0.38);
    for (const term of terms) {
      const frequency = row.counts.get(term) ?? 0,
        count = frequencies.get(term) ?? 0;
      if (frequency)
        row.score +=
          (Math.log(1 + (rows.length - count + 0.5) / (count + 0.5)) * frequency * 2.2) /
          (frequency + 1.2 * (0.25 + (0.75 * row.length) / Math.max(1, average)));
    }
  }
  return documents.sort((a, b) => b.score - a.score || b.index - a.index);
}
