import { repeatedMariQuestion } from "../../../shared/helpers/professor-mari.js";
import type { RoomLine } from "../../../shared/contracts/village.js";
import { splitVillagesParagraphs } from "../../../shared/helpers/scene-paragraphs.js";
import { groupSceneMoments, speechDelivery } from "../../../shared/helpers/scene-speech.js";
import { lineStagingCues } from "../../../shared/helpers/scene-staging.js";
import {
  parseVillagesInlineMarkdown,
  parseVillagesSceneSpeech,
  type VillagesMarkdownNode,
} from "../../shared/villages-inline-markdown.js";
import { readingText, sliceReadingNodes } from "../../shared/villages-reading-pages.js";

const quotePairs = new Map([
  ['"', '"'],
  ["“", "”"],
  ["«", "»"],
  ["「", "」"],
  ["『", "』"],
]);

export function isAttributedSceneDialogue(line?: Pick<RoomLine, "role" | "kind" | "speakerId">) {
  return (
    line?.role === "assistant" &&
    line.speakerId !== "__venue_scene__" &&
    (line.kind === "dialogue" || line.kind === "side" || line.kind === "whisper")
  );
}

function narrationEmphasis(nodes: VillagesMarkdownNode[]): VillagesMarkdownNode[] {
  const visible = nodes.filter((node) => node.kind !== "text" || node.text.trim());
  const outer = visible[0];
  if (visible.length !== 1 || outer.kind !== "styled" || (outer.style !== "italic" && outer.style !== "bold-italic"))
    return nodes;
  const body = outer.style === "italic" ? outer.children : [{ ...outer, style: "bold" as const }];
  return nodes.flatMap((node) => (node === outer ? body : [node]));
}

export function sceneNarrationNodes(text: string) {
  return text.split(/(\r?\n[ \t]*\r?\n)/u).flatMap((part) => narrationEmphasis(parseVillagesInlineMarkdown(part)));
}

export function sceneLineParser(line?: Pick<RoomLine, "role" | "kind" | "speakerId" | "readingBeat">) {
  if (isAttributedSceneDialogue(line)) return line?.readingBeat ? parseVillagesSceneSpeech : sceneDialogueNodes;
  if (line?.role === "assistant" && (line.kind === "narration" || line.speakerId === "__venue_scene__"))
    return sceneNarrationNodes;
  return parseVillagesInlineMarkdown;
}

type ReadingStep = RoomLine & {
  text: string;
  key: string;
  paragraph: number;
  run: number;
  asides: RoomLine[];
  actionId?: string;
  // Starting node of each source line within a combined reading step.
  sources?: { id?: string; first: number; end?: number }[];
  parse?: () => VillagesMarkdownNode[];
};

type ReadingPart = RoomLine & { sourceQuoted?: boolean };

function quotedSpeech(words: string) {
  const close = quotePairs.get(words[0]) ?? (words[0] === "'" ? "'" : words[0] === "‘" ? "’" : undefined);
  return !!close && close === words.at(-1);
}

function orderedReadingSteps(group: RoomLine[], replyKey: string, playsStaging: boolean): ReadingStep[] {
  const anchors = new Set(group.map((part) => part.id));
  const asides = group.filter((part) => part.asideFor && anchors.has(part.asideFor));
  const steps: ReadingStep[] = [];
  let parts: ReadingPart[] = [];
  let paragraph = 0;
  for (const part of group) {
    if (asides.includes(part)) continue;
    if (playsStaging && parts.length && lineStagingCues(part).length) {
      steps.push(orderedReadingStep(parts, replyKey, paragraph, []));
      parts = [];
      paragraph++;
    }
    const passages = splitVillagesParagraphs(part.content);
    const sourceQuoted =
      passages.length > 1 &&
      isAttributedSceneDialogue(part) &&
      quotedSpeech(readingText(sceneLineParser(part)(part.content)).trim());
    for (const [index, content] of passages.entries()) {
      const last = index === passages.length - 1;
      parts.push(
        passages.length === 1
          ? part
          : { ...part, content, sourceQuoted, correction: last ? part.correction : undefined },
      );
      if (!last) {
        steps.push(orderedReadingStep(parts, replyKey, paragraph, []));
        parts = [];
        paragraph++;
      }
    }
  }
  if (parts.length) steps.push(orderedReadingStep(parts, replyKey, paragraph, asides));
  return steps;
}

function orderedReadingStep(
  parts: ReadingPart[],
  replyKey: string,
  paragraph: number,
  asides: RoomLine[],
): ReadingStep {
  const speech = parts.filter(isAttributedSceneDialogue);
  const speaker = speech[0];
  const directWhisper = speech.every((row) => row.presentation === "main" && speechDelivery(row) === "whisper");
  const labelEach = speech.some(
    (part) =>
      part.speakerId !== speaker?.speakerId ||
      part.viaDoorway !== speaker?.viaDoorway ||
      (!directWhisper && speechDelivery(part) !== "ordinary") ||
      part.presentation === "aside" ||
      part.kind === "side",
  );
  const head = (!labelEach && speaker) || parts[0];
  const oneVoice = !labelEach && speech.length === parts.length;
  const nodes: VillagesMarkdownNode[] = [];
  const sources: NonNullable<ReadingStep["sources"]> = [];
  for (const [index, part] of parts.entries()) {
    const spoken = isAttributedSceneDialogue(part);
    if (index)
      nodes.push({
        kind: "text",
        text: oneVoice || labelEach || (!spoken && !isAttributedSceneDialogue(parts[index - 1])) ? "\n\n" : " ",
      });
    if (spoken && labelEach) {
      const delivery = speechDelivery(part);
      const detail = [
        ...(part.viaDoorway ? ["nearby"] : []),
        ...(delivery === "whisper"
          ? [part.targetId === "player" ? "whispering to you" : "whispering"]
          : delivery === "shout"
            ? ["shouting"]
            : []),
        ...(part.presentation === "aside" || part.kind === "side" ? ["aside"] : []),
      ];
      nodes.push(
        {
          kind: "styled",
          style: "bold",
          children: [{ kind: "text", text: part.name + (detail.length ? " (" + detail.join(", ") + ")" : "") }],
        },
        { kind: "text", text: " " },
      );
    }
    const first = nodes.length;
    const content = sceneLineParser(part)(part.content);
    if (spoken && !oneVoice && parts.length > 1 && !part.sourceQuoted) {
      const words = readingText(content).trim();
      if (!quotedSpeech(words)) {
        content.unshift({ kind: "text", text: "“" });
        content.push({ kind: "text", text: "”" });
      }
    }
    if (!spoken && speaker) nodes.push({ kind: "styled", style: "scene-direction", children: content });
    else nodes.push(...content);
    sources.push({ id: part.id, first, end: nodes.length });
    if ((parts.length > 1 || labelEach) && part.correction)
      nodes.push({ kind: "text", text: "\nCorrection — " + part.correction });
  }
  return {
    ...head,
    ...(labelEach ? { kind: "narration", speakerId: "__venue_scene__", name: "Narration", viaDoorway: undefined } : {}),
    ...(parts.length > 1 || labelEach ? { correction: undefined } : {}),
    id: parts[0].id,
    sources,
    key: JSON.stringify([replyKey, parts.map((part) => part.id), paragraph]),
    text: readingText(nodes),
    paragraph,
    run: 0,
    asides,
    parse: () => nodes,
  };
}

// Freeze the reader's position when Transcript opens. The history endpoint still
// owns which rows exist. Only the unread live reply needs a local display limit.
export function transcriptLimit(
  lines: RoomLine[],
  steps: ReadingStep[],
  at: number,
  visibleEnd: number,
  visibleAsides: RoomLine[],
) {
  const limit = new Map<string, VillagesMarkdownNode[]>();
  for (const line of lines) if (line.id) limit.set(line.id, []);
  for (const [i, step] of steps.entries()) {
    const nodes = step.parse?.() ?? sceneLineParser(step)(step.text);
    const sources = step.sources ?? [{ id: step.id, first: 0 }];
    const reached = i === at ? sliceReadingNodes(nodes, 0, visibleEnd) : nodes;
    for (const { id, first, end } of sources) {
      if (!id) continue;
      const shown = reached.slice(first, end);
      if (!shown.length) continue;
      const prior = limit.get(id)!;
      if (prior.length && !step.run) prior.push({ kind: "text", text: "\n\n" });
      prior.push(...shown);
    }
    for (const aside of i === at ? visibleAsides : step.asides) if (aside.id) limit.delete(aside.id);
    if (i === at) break;
  }
  return limit;
}

// Older saved introductions can already contain both copies. Keep their original records intact.
export function withoutMariEcho(lines: RoomLine[]) {
  return lines.filter((line, index) => !repeatedMariQuestion(lines[index - 1], line));
}

/** Assemble player-visible reading steps after routing. Each source line keeps its own Episode and witnesses. */
export function sceneReadingSteps(lines: RoomLine[], replyKey: string, playsStaging = false): ReadingStep[] {
  if (playsStaging) lines = withoutMariEcho(lines);
  const steps: ReadingStep[] = [];
  for (let start = 0; start < lines.length;) {
    const group = lines[start].readingBeat;
    let end = start + 1;
    while (end < lines.length && lines[end].readingBeat === group) end++;
    const slice = lines.slice(start, end);
    if (group) steps.push(...orderedReadingSteps(slice, replyKey, playsStaging));
    else steps.push(...legacyReadingSteps(slice, replyKey));
    start = end;
  }
  return steps;
}

function legacyReadingSteps(lines: RoomLine[], replyKey: string): ReadingStep[] {
  const steps: ReadingStep[] = [];
  for (const { line, asides } of groupSceneMoments(lines)) {
    const paragraphs = splitVillagesParagraphs(line.content);
    const previous = steps.at(-1);
    if (
      line.continuesSpeechId &&
      previous?.id === line.continuesSpeechId &&
      !previous.asides.length &&
      !asides.length &&
      !previous.correction &&
      !line.correction &&
      !previous.actionId &&
      previous.kind === "dialogue" &&
      paragraphs.length === 1 &&
      previous.paragraph === 0 &&
      !previous.parse
    ) {
      const spoken = sceneDialogueNodes(previous.text);
      const words = readingText(spoken).trim();
      if (quotePairs.get(words[0]) !== words.at(-1)) {
        spoken.unshift({ kind: "text", text: "“" });
        spoken.push({ kind: "text", text: "”" });
      }
      const nodes: VillagesMarkdownNode[] = [
        ...spoken,
        { kind: "text", text: " " },
        { kind: "styled", style: "scene-direction", children: sceneNarrationNodes(line.content) },
      ];
      previous.text = readingText(nodes);
      previous.parse = () => nodes;
      previous.actionId = line.id;
      previous.sources = [
        { id: previous.id, first: 0, end: spoken.length },
        { id: line.id, first: spoken.length + 1 },
      ];
      previous.key = JSON.stringify([replyKey, previous.id, line.id, 0]);
      continue;
    }
    for (const [paragraph, text] of paragraphs.entries()) {
      const nodes =
        isAttributedSceneDialogue(line) && !asides.length && !line.correction ? sceneDialogueNodes(text) : [];
      const runs: VillagesMarkdownNode[][] = [];
      let start = 0;
      for (const [index, node] of nodes.entries()) {
        if (node.kind === "styled" && node.style === "scene-direction" && index < nodes.length - 1) {
          runs.push(nodes.slice(start, index + 1));
          start = index + 1;
        }
      }
      // An already-authored mixed line can have multiple reading steps. Its saved attribution stays intact.
      if (runs.length) runs.push(nodes.slice(start));
      for (const [runIndex, run] of (runs.length ? runs : [undefined]).entries()) {
        steps.push({
          ...line,
          text: run ? readingText(run) : text,
          key: JSON.stringify(runIndex ? [replyKey, line.id, paragraph, runIndex] : [replyKey, line.id, paragraph]),
          paragraph,
          run: runIndex,
          asides: [],
          ...(run ? { parse: () => run } : {}),
        });
      }
    }
    if (paragraphs.length) steps[steps.length - 1].asides = asides;
  }
  return steps;
}

/** Style directions inside the already-visible line without creating another Scene line or audience. */
export function sceneDialogueNodes(source: string): VillagesMarkdownNode[] {
  const paragraphs = splitVillagesParagraphs(source);
  if (paragraphs.length < 2) return dialogueParagraphNodes(source);

  const original = parseVillagesSceneSpeech(source);
  const normalized = source.replace(/\r\n?/gu, "\n");
  const formatted: VillagesMarkdownNode[] = [];
  let offset = 0;
  for (const paragraph of paragraphs) {
    const start = normalized.indexOf(paragraph, offset);
    if (start < 0) return original;
    formatted.push(...parseVillagesSceneSpeech(normalized.slice(offset, start)), ...dialogueParagraphNodes(paragraph));
    offset = start + paragraph.length;
  }
  formatted.push(...parseVillagesSceneSpeech(normalized.slice(offset)));
  return formatted.some((node) => node.kind === "styled" && node.style === "scene-direction") &&
    readingText(formatted) === readingText(original).replace(/\r\n?/gu, "\n")
    ? formatted
    : original;
}

function dialogueParagraphNodes(source: string): VillagesMarkdownNode[] {
  const nodes = parseVillagesSceneSpeech(source);
  const text = readingText(nodes);
  const first = text.length - text.trimStart().length;
  const last = text.trimEnd().length - 1;
  const open = text[first];
  const close = quotePairs.get(open);
  if (!close || text[last] !== close || source.includes("\\" + close)) return nodes;
  if (!source.trimStart().startsWith(open) || !source.trimEnd().endsWith(close)) return nodes;

  const quotesInLiteral = (items: readonly VillagesMarkdownNode[]): boolean =>
    items.some((node) =>
      node.kind === "styled"
        ? quotesInLiteral(node.children)
        : node.kind !== "text" && (node.text.includes(open) || node.text.includes(close)),
    );
  if (quotesInLiteral(nodes)) return nodes;

  const directions: { start: number; end: number }[] = [];
  for (let start = first; start < last;) {
    const end = text.indexOf(close, start + 1);
    if (end <= start + 1 || !text.slice(start + 1, end).trim()) return nodes;
    if (open !== close && text.slice(start + 1, end).includes(open)) return nodes;
    if (end === last) break;

    const next = text.indexOf(open, end + 1);
    if (next < 0 || next === last) return nodes;
    const gap = text.slice(end + 1, next);
    if (gap.includes(close)) return nodes;
    const direction = gap.trim();
    if (direction) {
      if (!/[.!?…。！？]$/u.test(direction)) return nodes;
      if (open === '"' && (!/^\s/u.test(gap) || !/\s$/u.test(gap))) return nodes;
      directions.push({ start: end + 1, end: next });
    }
    start = next;
  }
  if (!directions.length) return nodes;

  const styled: VillagesMarkdownNode[] = [];
  let offset = 0;
  for (const { start, end } of directions) {
    styled.push(...sliceReadingNodes(nodes, offset, start), {
      kind: "styled",
      style: "scene-direction",
      children: narrationEmphasis(sliceReadingNodes(nodes, start, end)),
    });
    offset = end;
  }
  return [...styled, ...sliceReadingNodes(nodes, offset, text.length)];
}
