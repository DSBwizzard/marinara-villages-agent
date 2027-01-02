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

/** An unlabelled sentence may change speaker, delivery or witnesses.
 * A repeated speaker label is handled by the ordinary line parser. */
export function sceneQuotedPassage(text: string) {
  const first = firstSceneQuote(text);
  if (!first || first.length === text.length) return;
  const quotes = [first];
  let remainder = text.slice(first.length).trim();
  while (remainder) {
    const next = firstSceneQuote(remainder);
    if (!next) break;
    quotes.push(next);
    remainder = remainder.slice(next.length).trim();
  }
  return { quotes, remainder };
}
