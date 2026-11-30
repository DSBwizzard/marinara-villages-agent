import type { ContinuityEvidence } from "../models/continuity-model.js";

const sentences = new Intl.Segmenter("en", { granularity: "sentence" });

/** Report an intact statement. A citation alone cannot authorize a freely rewritten claim. */
export function matchesSceneMemoryNote(text: string, proof: ContinuityEvidence) {
  if (text.length > 320) return false;
  const sentence = proof.excerpt.trim();
  if (
    !/\p{L}.*[.!]$/u.test(sentence) ||
    /\.{2}|…|["“”«»]|\b(?:you|yours?|we|ours?|us)\b|\b(?:I|me|my|mine)\b.*\b(?:I|me|my|mine)\b/iu.test(sentence) ||
    [...sentences.segment(sentence)].length !== 1
  )
    return false;
  const introduction = proof.kind === "written" ? "Read that" : "Player said";
  const firstPerson = /^I ([a-z]+)(?=\s|[.!])/u.exec(sentence);
  if (firstPerson) {
    const verb = firstPerson[1] === "am" ? "are" : firstPerson[1] === "was" ? "were" : firstPerson[1];
    return text === `${introduction} they ${verb}${sentence.slice(firstPerson[0].length)}`;
  }
  return (
    /^(?:The|A|An|There) /u.test(sentence) &&
    text === introduction + " " + sentence.charAt(0).toLowerCase() + sentence.slice(1)
  );
}
