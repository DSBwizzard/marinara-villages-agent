import { memoryHash } from "./memory-integrity.js";

export const splitParagraphBeat = (index: number) => "paragraph-" + index;
export const sceneReadingId = (episode: string, beat: string) => memoryHash([episode, "reading", beat]).slice(0, 32);

const quotedWords = /^(?:"(?:\\.|[^"\\])*"|“[^”]*”)/u;

export const firstSceneQuote = (text: string) => quotedWords.exec(text)?.[0];

// An opening gesture and its repeated caption must name the same person.
// Keep the original span intact for witnesses, Repair and source verification.
export function inlineSceneCaption(text: string, name: string, view: "display" | "history") {
  const label = name + ": ";
  if (!text.includes(label) || /[\r\n\\\[\]{}<>]/u.test(text)) return;
  const first = name.split(/\s/u)[0];
  const parts = text.split(/("[^"“”]+"|“[^"“”]+”)/u);
  if (parts.length < 3 || /[:“”"]/u.test(parts.at(-1)!)) return;
  for (let i = 0; i + 1 < parts.length; i += 2) {
    if (!parts[i].endsWith(label)) return;
    const prose = parts[i].slice(0, -label.length);
    if (!/^[^.!?:“”"]+[.!?] $/u.test(prose)) return;
    if (/^\s*([\p{L}\p{M}’-]+?)(?:['’]s)?(?=[,\s])/u.exec(prose)?.[1] !== first) return;
    parts[i] = view === "display" ? prose : prose.trimEnd() + "\n" + label;
  }
  return parts.join("");
}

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
