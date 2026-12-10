const quotedWords = /^(?:"(?:\\.|[^"\\])*"|“[^”]*”)/u;

export const firstSceneQuote = (text: string) => quotedWords.exec(text)?.[0];

/** Read explicit speech spans and separate their intervening prose. */
export function sceneQuotedPassage(
  text: string,
  local = true,
): { kind: "speech" | "visible"; text: string }[] | undefined {
  const first = firstSceneQuote(text);
  if (!first || first.length === text.length) return;
  const parts: NonNullable<ReturnType<typeof sceneQuotedPassage>> = [{ kind: "speech", text: first }];
  let remaining = text.slice(first.length).trim();
  while (remaining) {
    const edge = remaining.search(/["“\[\]{}\x60]/u);
    const prose = (edge < 0 ? remaining : remaining.slice(0, edge)).trimEnd();
    // A labeled line does not license a second speaker or a change of delivery.
    const pause = /^A (?:(?:brief|long) )?pause\.$/iu.test(prose);
    const localGesture =
      local &&
      /^(?:He|She|They) [^\p{Lu}]+[.!?]$/u.test(prose) &&
      !/\b(?:whisper\w*|murmur\w*|mouth\w*|think\w*|under (?:his|her|their) breath)\b/iu.test(prose);
    if (prose && !pause && !localGesture) break;
    if (prose) parts.push({ kind: "visible", text: prose });
    if (edge < 0) break;
    remaining = remaining.slice(edge);
    const next = firstSceneQuote(remaining);
    if (!next) break;
    parts.push({ kind: "speech", text: next });
    remaining = remaining.slice(next.length).trim();
  }
  return parts;
}
