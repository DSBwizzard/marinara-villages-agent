const quotedWords = /^(?:"(?:\\.|[^"\\])*"|“[^”]*”)/u;

export const firstSceneQuote = (text: string) => quotedWords.exec(text)?.[0];

/** Read explicit speech spans and separate their intervening prose. */
export function sceneQuotedPassage(
  text: string,
  local = true,
): { parts: { kind: "speech" | "visible"; text: string }[]; remainder: string } | undefined {
  const first = firstSceneQuote(text);
  if (!first || first.length === text.length) return;
  const parts: NonNullable<ReturnType<typeof sceneQuotedPassage>>["parts"] = [{ kind: "speech", text: first }];
  let remaining = text.slice(first.length).trim();
  while (remaining) {
    const edge = remaining.search(/["“\[\]{}\x60]/u);
    const prose = (edge < 0 ? remaining : remaining.slice(0, edge)).trimEnd();
    // A labeled line does not license a second speaker or a change of delivery.
    const pause = /^A (?:(?:brief|long) )?pause\.$/iu.test(prose);
    const localPause =
      local &&
      /^(?:He waits|She waits|They wait)(?:, (?:breathing|watching|looking) [^\p{Lu},.!?;:]+)*\.$/u.test(prose);
    if (prose && !pause && !localPause) break;
    if (prose) parts.push({ kind: "visible", text: prose });
    if (edge < 0) return { parts, remainder: "" };
    remaining = remaining.slice(edge);
    const next = firstSceneQuote(remaining);
    if (!next) break;
    parts.push({ kind: "speech", text: next });
    remaining = remaining.slice(next.length).trim();
  }
  return { parts, remainder: remaining };
}
