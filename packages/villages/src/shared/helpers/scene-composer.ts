export function validSceneSayLength(message: string, length: unknown): length is number {
  return (
    typeof length === "number" &&
    Number.isSafeInteger(length) &&
    length >= 0 &&
    length <= message.length &&
    (length === 0 || length === message.length || message.startsWith("\n\n", length))
  );
}

export function sceneComposerParts(message: string, sayLength = message.length) {
  return {
    say: message.slice(0, sayLength),
    action: sayLength === 0 ? message : message.slice(sayLength + 2),
  };
}

export function sceneComposerMessage(say: string, action: string) {
  return { message: say && action ? say + "\n\n" + action : say || action, sayLength: say.length };
}

/** A quoted passage at the start of a line is an explicit speech declaration. */
export function sceneSpokenSpans(say: string) {
  return [...say.matchAll(/^[ \t]*(?:"([^"\r\n]+)"|“([^”\r\n]+)”)/gmu)].flatMap((match) => {
    const passage = (match[1] ?? match[2])!;
    const text = passage.trim();
    if (!text) return [];
    const start = match.index + match[0].search(/["“]/u) + 1 + passage.length - passage.trimStart().length;
    return [{ text, start, end: start + text.length }];
  });
}

export function sceneIsOnlySpeech(say: string) {
  return /^[ \t]*(?:"[^"\r\n]+"|“[^”\r\n]+”)[ \t]*$/u.test(say) && sceneSpokenSpans(say).length === 1;
}
