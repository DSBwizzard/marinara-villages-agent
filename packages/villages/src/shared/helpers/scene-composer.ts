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

export type SceneMode = "say" | "do";
export type ScenePart = { kind: SceneMode; text: string };
export type ScenePartEnd = { kind: SceneMode; end: number };
export type SceneComposition = number | ScenePartEnd[];
export const MAX_SCENE_PARTS = 64;

export function sceneInputComposition(input?: { composition?: ScenePartEnd[]; sayLength?: number }) {
  return input?.composition ?? input?.sayLength;
}

export function sceneCompositionFields(composition: SceneComposition | undefined) {
  if (typeof composition === "number") return { sayLength: composition };
  return composition ? { composition } : {};
}

export function sameSceneComposition(a: SceneComposition | undefined, b: SceneComposition | undefined) {
  return (
    a === b ||
    (Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((part, index) => part.kind === b[index].kind && part.end === b[index].end))
  );
}

export function validSceneComposition(message: string, parts: unknown): parts is ScenePartEnd[] {
  if (!Array.isArray(parts) || parts.length === 0 || parts.length > MAX_SCENE_PARTS) return false;
  let start = 0;
  let previous: SceneMode | undefined;
  return parts.every((part, index) => {
    const last = index === parts.length - 1;
    if (
      !part ||
      Object.keys(part).length !== 2 ||
      (part.kind !== "say" && part.kind !== "do") ||
      part.kind === previous ||
      !Number.isSafeInteger(part.end) ||
      part.end <= start ||
      part.end > message.length ||
      !message.slice(start, part.end).trim() ||
      (last ? part.end !== message.length : !message.startsWith("\n\n", part.end))
    )
      return false;
    previous = part.kind;
    start = part.end + 2;
    return true;
  });
}

export function sceneDraftParts(message: string, composition?: SceneComposition): (ScenePart & { start: number })[] {
  if (!Array.isArray(composition)) {
    const { say, action } = sceneComposerParts(message, composition);
    return [
      ...(say ? [{ kind: "say" as const, text: say, start: 0 }] : []),
      ...(action ? [{ kind: "do" as const, text: action, start: say ? say.length + 2 : 0 }] : []),
    ];
  }
  let start = 0;
  return composition.map(({ kind, end }) => {
    const part = { kind, text: message.slice(start, end), start };
    start = end + 2;
    return part;
  });
}

export function sceneDraftMessage(parts: ScenePart[]) {
  let message = "";
  const composition: ScenePartEnd[] = [];
  for (const { kind, text } of parts) {
    const previous = composition.at(-1);
    if (!text.trim()) {
      if (previous) {
        message += text;
        previous.end = message.length;
      }
      continue;
    }
    if (previous?.kind === kind) {
      message += text;
      previous.end = message.length;
    } else {
      if (previous) message += "\n\n";
      message += text;
      composition.push({ kind, end: message.length });
    }
  }
  return { message, composition };
}

/** A quoted passage at the start of a line is an explicit speech declaration. */
export function sceneSpokenSpans(say: string, inline = false) {
  const quoted = inline ? /"([^"\r\n]*)"|“([^“”\r\n]*)”/gu : /^[ \t]*(?:"([^"\r\n]+)"|“([^”\r\n]+)”)/gmu;
  return [...say.matchAll(quoted)].flatMap((match) => {
    const passage = (match[1] ?? match[2])!;
    const text = passage.trim();
    if (!text) return [];
    const start = match.index + match[0].search(/["“]/u) + 1 + passage.length - passage.trimStart().length;
    const open = match.index + match[0].search(/["“]/u);
    return [{ text, start, end: start + text.length, open, close: match.index + match[0].length }];
  });
}

export function sceneSayPieces(text: string, inline: boolean) {
  const pieces: { kind: "spoken" | "private"; text: string }[] = [];
  let start = 0;
  for (const span of sceneSpokenSpans(text, inline)) {
    if (span.open > start) pieces.push({ kind: "private", text: text.slice(start, span.open) });
    pieces.push({ kind: "spoken", text: text.slice(span.open, span.close) });
    start = span.close;
  }
  if (start < text.length) pieces.push({ kind: "private", text: text.slice(start) });
  return pieces;
}

export function sceneDraftSpeech(message: string, composition?: SceneComposition) {
  return sceneDraftParts(message, composition).flatMap(({ kind, text, start }) =>
    kind === "say"
      ? sceneSpokenSpans(text, Array.isArray(composition)).map((span) => ({
          ...span,
          start: start + span.start,
          end: start + span.end,
        }))
      : [],
  );
}

export function onlySpokenSceneDraft(message: string, composition?: SceneComposition) {
  const parts = sceneDraftParts(message, composition);
  return (
    !!sceneDraftSpeech(message, composition).length &&
    parts.every(
      (part) =>
        !part.text.trim() ||
        (part.kind === "say" &&
          sceneSayPieces(part.text, Array.isArray(composition)).every(
            (piece) => piece.kind === "spoken" || !piece.text.trim(),
          )),
    )
  );
}

export function sceneApproachRanges(message: string, parts: ScenePartEnd[]) {
  const lastSpeech = sceneDraftSpeech(message, parts).at(-1)?.start ?? -1;
  return sceneDraftParts(message, parts).flatMap(({ kind, text, start }) =>
    kind === "do" && start < lastSpeech ? [{ start, end: start + text.length }] : [],
  );
}

/** A player-authored introduction establishes earshot for subsequent declared speech only. */
export function speechAfterApproach(message: string, parts: ScenePartEnd[], range: { start: number; end: number }) {
  const approach = sceneApproachRanges(message, parts).find(
    (part) => range.start >= part.start && range.end > range.start && range.end <= part.end,
  );
  if (!approach) return [];
  return sceneDraftSpeech(message, parts).flatMap((speech, i) => (speech.start >= approach.end ? [i + 1] : []));
}
