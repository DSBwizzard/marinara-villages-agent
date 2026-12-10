import type { NarrationReadset } from "../models/narration-model.js";
import { modelJsonWithinBounds } from "./json-reply.js";
import { MAX_NARRATION_SEGMENTS, NARRATION_SEGMENT_CHARACTERS } from "./narration-contract.js";
import { parseSceneObject } from "./scene-json-syntax.js";
import { contactNeighbors, contactPosition } from "./venue-contact.js";
import { sceneDraftParts, sceneInputComposition } from "../../../shared/helpers/scene-composer.js";

type Entry = Record<string, unknown>;
type Omission =
  | "unknown_speaker"
  | "invalid_dialogue_tag"
  | "invalid_action_option"
  | "invalid_private_record"
  | "missing_entrance_viewpoint"
  | "reply_limits";
function labeledLine(line: string) {
  return line
    .trim()
    .replace(/^[\s\u200b]+/u, "")
    .replace(/^\d+[.)][\s\u200b]*(?=\[)/u, "");
}
const moveHeader = /^\[move(?:\s|\])/u;
const malformedMoveHeader = /^[-+*>_#\x60\s]*\[\s*move\b/iu;
const moveLine = /^\[move ([1-9]\d*)\]$/u;
const quotedSpeech = /^("(?:\\.|[^"\\])*"|“[^”]*”)/u;
function closingQuote(text: string) {
  let closing: string | undefined;
  for (const [mark] of text.matchAll(/\\.|["“”]/gu)) {
    if (closing === mark) closing = undefined;
    else if (!closing && (mark === '"' || mark === "“")) closing = mark === "“" ? "”" : '"';
  }
  if (closing) return closing === "”" ? /”/u : /(?<!\\)"/u;
}
const dialogueLine = /^\[([^\[\]]+)\](?:\s*\[(to|whisper|choice) ([^\[\]]+)\])?\s*:\s*(.+)$/u;

function inlineSpeechLines(line: string, identify: (name: string) => string | undefined, current = false) {
  const parts: string[] = [];
  let start = 0;
  let cursor = 0;
  let quote: string | undefined;
  // Only unquoted controls can split a line. Older admissions retain their original syntax.
  const labels = current
    ? /(?<=[.!?,"”])[ \t]+(\[([^\[\]]{1,160})\][ \t]*:[ \t]*["“])|[ \t]+(\[([^\[\]]{1,160})\][ \t]*\[(?:to|whisper|choice)\b[^\[\]]*\](?:[ \t]*:)?)|[ \t]*(\[(?:whisper|private|impression|memories)\b[^\[\]]*\])/giu
    : /(?<=[.!?])[ \t]+(\[([^\[\]]{1,160})\][ \t]*:[ \t]*["“])/gu;
  for (const match of line.matchAll(labels)) {
    for (; cursor < match.index; cursor++) {
      const character = line[cursor];
      if (character === "\\") cursor++;
      else if (quote) {
        if (character === quote && (!/['’]/u.test(quote) || !/[\p{L}\p{N}]/u.test(line[cursor + 1] ?? "")))
          quote = undefined;
      } else if (character === '"' || character === "“" || character === "«" || character === "‘") {
        quote = { '"': '"', "“": "”", "«": "»", "‘": "’" }[character];
      } else if (character === "'" && !/[\p{L}\p{N}]/u.test(line[cursor - 1] ?? "")) {
        quote = "'";
      }
    }
    if (quote) continue;
    parts.push(line.slice(start, match.index));
    const opening = match[1] ?? match[3] ?? match[5];
    const name = match[2] ?? match[4];
    const actor = name && identify(name);
    const startOfControl = match.index + match[0].length - opening.length;
    if (!actor || actor === "player") {
      parts.push("[unknown inline speaker]" + (current ? " " + line.slice(startOfControl) : ""));
      return parts;
    }
    start = startOfControl;
  }
  parts.push(line.slice(start));
  return parts;
}

export function sceneDoorwayActors(readset: NarrationReadset) {
  const scene = readset.source.scene;
  const neighbors = contactNeighbors(readset.source.venue, scene.zoneId ?? "exterior", scene);
  return new Set(
    readset.source.actors.filter(({ id }) => neighbors.includes(contactPosition(scene, id))).map(({ id }) => id),
  );
}

/** Routed speech and consequences use the ordered validator. */
export function readOrdinaryScene(
  content: string,
  readset: NarrationReadset,
  identify: (name: string) => string | undefined,
  crossingText: (route: NonNullable<NarrationReadset["sceneCrossings"]>[number]) => string,
  omit: (issue: Omission) => void,
) {
  const scene: Entry[] = [];
  let memories: unknown[] | undefined;
  const lines = content
    .trim()
    .replace(/^\x60{3}(?:text|plaintext|markdown)?\s*\n([^]*?)\n\x60{3}$/u, "$1")
    .split(/\r\n|[\r\n\u2028\u2029]/u);
  const offset = readset.sceneSpeechActions?.length ?? 0;
  const routeFor = (line: string) => {
    const number = Number(moveLine.exec(line.trim())?.[1]);
    const route = readset.sceneCrossings?.[number - offset - 1];
    return route && !route.after ? { number, route } : undefined;
  };
  const finalCrossings = readset.finalResidentCrossings;
  const acrossDoorway = finalCrossings ? sceneDoorwayActors(readset) : new Set<string>();
  const hasPlayerAttempt =
    finalCrossings &&
    sceneDraftParts(readset.source.input, sceneInputComposition(readset.source)).some((part) => part.kind === "do");
  const trailer = lines.findIndex((line) => labeledLine(line).startsWith("[memories]"));
  const replyLines = lines.slice(0, trailer < 0 ? lines.length : trailer);
  let lastProse = -1;
  const routes: (NonNullable<ReturnType<typeof routeFor>> & { index: number })[] = [];
  const endpoints = new Map<string, number>();
  const omitRoute = () => omit("invalid_action_option");
  if (!finalCrossings)
    for (const line of replyLines) {
      const move = routeFor(labeledLine(line));
      if (move) endpoints.set(move.route.actorId, (endpoints.get(move.route.actorId) ?? 0) + 1);
    }

  let paragraph: string[] = [];
  let continuation: Entry | undefined;
  let quarantined: false | "prose" | "private" = false;
  let unclosedSpeech: RegExp | undefined;
  let removedProse = false;
  function omitLine(issue: Omission, text = "") {
    omit(issue);
    removedProse = true;
    quarantined =
      quarantined === "private" || /\[(?:whisper|private|impression|memories)\b/iu.test(text) ? "private" : "prose";
    unclosedSpeech = closingQuote(text);
  }
  function add(entry: Entry) {
    if (scene.length >= MAX_NARRATION_SEGMENTS || String(entry.text).length > NARRATION_SEGMENT_CHARACTERS) {
      omit("reply_limits");
      return false;
    }
    scene.push(entry);
    return true;
  }
  function flush() {
    if (!paragraph.length) return true;
    const added = acrossDoorway.size || add({ kind: "visible", text: paragraph.join("\n") });
    if (acrossDoorway.size) {
      removedProse = true;
      omit("missing_entrance_viewpoint");
    }
    paragraph = [];
    return added;
  }
  for (let index = 0; index < lines.length; index++) {
    let line = labeledLine(lines[index]);
    if (unclosedSpeech) {
      lastProse = index;
      if (unclosedSpeech.test(line)) unclosedSpeech = undefined;
      continue;
    }
    const resemblesControl = /^(?:\d+[.)])?[-+*>_#\x60\s\u200b]*\[/u.test(line);
    if (line && !resemblesControl && !/^[\]{}\x60]/u.test(line)) {
      lastProse = index;
      if (!continuation && !paragraph.length && quarantined !== "private") {
        const [narration, ...speeches] = inlineSpeechLines(line, identify, finalCrossings);
        line = narration;
        if (speeches.length) {
          if (finalCrossings) removedProse = true;
          lines.splice(index + 1, 0, ...speeches);
        }
      }
      if (quarantined) {
        removedProse = true;
        continue;
      }
      if (continuation) {
        const text = continuation.text + "\n" + line;
        if (text.length > NARRATION_SEGMENT_CHARACTERS) {
          omit("reply_limits");
          break;
        }
        continuation.text = text;
      } else paragraph.push(line);
      continue;
    }
    continuation = undefined;
    if (!flush()) break;
    if (!line) continue;
    if (line.startsWith("[memories]")) {
      const json = line.slice("[memories]".length).trimStart().replace(/^:\s*/u, "");
      const packet = modelJsonWithinBounds(json) ? parseSceneObject(json) : null;
      if (packet && Object.keys(packet).length === 1 && Array.isArray(packet.memories) && packet.memories.length <= 32)
        memories = packet.memories;
      else omit("invalid_private_record");
      // Private record continuation is never playback.
      break;
    }
    if (finalCrossings ? malformedMoveHeader.test(line) : moveHeader.test(line)) {
      const move = routeFor(line);
      if (finalCrossings) {
        if (move) {
          routes.push({ ...move, index });
          endpoints.set(move.route.actorId, (endpoints.get(move.route.actorId) ?? 0) + 1);
        } else {
          removedProse = true;
          omitRoute();
        }
        if (quarantined !== "private") quarantined = "prose";
        continue;
      }
      if (!move || endpoints.get(move.route.actorId) !== 1) {
        omitRoute();
        break;
      }
      if (!add({ kind: "visible", choice: move.number, text: crossingText(move.route) })) break;
      continue;
    }
    lastProse = index;
    const match = dialogueLine.exec(line);
    const [, bareLabel, bareBody] = (match ? null : /^\[([^\[\]]+)\][ \t]+(.+)$/u.exec(line)) ?? [];
    const bareSafe =
      bareLabel &&
      bareBody &&
      (bareLabel === "action" || bareLabel === "impression"
        ? !/^[\[\]{}\x60]/u.test(bareBody.trimStart())
        : /^["“]/u.test(bareBody) && identify(bareLabel));
    const [, label, channel, target, body] =
      match ?? (bareSafe ? [line, bareLabel, undefined, undefined, bareBody] : []);
    if (!label || !body) {
      if (!finalCrossings) {
        omit("invalid_dialogue_tag");
        break;
      }
      omitLine("invalid_dialogue_tag", line);
      continue;
    }
    // Older prompts showed this marker by itself. Only accept it inside an attributed speech line.
    let text = finalCrossings && !channel && identify(label) ? body.replace(/^\[to player\][ \t]+/u, "") : body;
    if (finalCrossings && /^[ \t]*\[(?:whisper|private|impression|memories)\b/iu.test(text)) {
      omitLine("invalid_dialogue_tag", text);
      continue;
    }
    if (finalCrossings && channel === "whisper" && closingQuote(text)) {
      omitLine("invalid_dialogue_tag", text);
      continue;
    }
    if (finalCrossings && /^"(?:\\.|[^"\\])*$/u.test(text)) {
      removedProse = true;
      omit("invalid_dialogue_tag");
      unclosedSpeech = /(?<!\\)"/u;
      continue;
    }
    if (finalCrossings && /^“[^”]*$/u.test(text)) {
      removedProse = true;
      omit("invalid_dialogue_tag");
      unclosedSpeech = /”/u;
      continue;
    }
    if (label === "impression" && !channel) {
      quarantined = false;
      if (!add({ kind: "impression", text })) break;
      continuation = scene.at(-1);
      continue;
    }
    const literalSpeaker = label === "speaker" && !identify(label);
    const typed = /^(speaker|action)(?::[ \t]*|[ \t]+)(.+)$/u.exec(label);
    const performer = label === "action" || typed?.[1] === "action";
    if (performer && channel) {
      omit("invalid_dialogue_tag");
      break;
    }
    const explicitlyLabeled = !/^["“]/u.test(body) && body.includes(":");
    const prefixedName =
      !channel && (literalSpeaker || label === "action") && explicitlyLabeled
        ? /^(.{1,160}?):[ \t]+(.+)$/u.exec(body)
        : null;
    const embeddedActor = prefixedName ? identify(prefixedName[1]) : undefined;
    if (label === "action" && !embeddedActor && /^(?:player:|npc:|new:|[0-9a-f]{8}-[0-9a-f-]{27,}:)/iu.test(body)) {
      omit("unknown_speaker");
      break;
    }
    if (embeddedActor && prefixedName) text = prefixedName[2];
    const who = embeddedActor ?? (label === "action" ? undefined : identify(typed?.[2] ?? label));
    const inferSpeaker = literalSpeaker && !channel && !explicitlyLabeled;
    if (
      (!who && !(performer && label === "action") && !inferSpeaker) ||
      (who === "player" && !(performer && hasPlayerAttempt))
    ) {
      if (!finalCrossings) {
        omit("unknown_speaker");
        break;
      }
      omitLine("unknown_speaker");
      continue;
    }
    const recipient =
      channel === "whisper" || channel === "to"
        ? (identify(target) ?? (channel === "to" && readset.prosePlayerName === target.trim() ? "player" : undefined))
        : undefined;
    if (channel === "whisper" && !recipient) {
      if (!finalCrossings) {
        omit("invalid_dialogue_tag");
        break;
      }
      omitLine("invalid_dialogue_tag", line);
      continue;
    }
    if (channel === "to" && !recipient) omit("invalid_dialogue_tag");
    const visit = channel === "choice" && /^[1-9]\d*$/u.test(target) ? Number(target) : undefined;
    const choice =
      channel !== "choice"
        ? undefined
        : target === "contact.end" && readset.source.scene.doorwayContacts?.some((row) => row.characterId === who)
          ? target
          : target === "withdraw access" && readset.standingWithdrawal?.includes(who)
            ? target
            : visit && readset.sceneSpeechActions?.[visit - 1]?.actorId === who
              ? visit
              : undefined;
    if (channel === "choice" && choice === undefined) {
      if (!finalCrossings) {
        omit("invalid_action_option");
        break;
      }
      omitLine("invalid_action_option");
      continue;
    }
    if (performer && ((!who && acrossDoorway.size) || (!!who && acrossDoorway.has(who)))) {
      removedProse = true;
      omit("missing_entrance_viewpoint");
      if (quarantined !== "private") quarantined = "prose";
      continue;
    }
    quarantined = false;
    if (finalCrossings && !performer) {
      const [labeled, ...speeches] = inlineSpeechLines(text, identify, true);
      if (speeches.length) {
        removedProse = true;
        if (channel !== "whisper") lines.splice(index + 1, 0, ...speeches);
      }
      text = labeled.trimEnd();
      if (speeches.length && who && !acrossDoorway.has(who)) {
        const quoted = quotedSpeech.exec(text)?.[0];
        if (quoted && quoted.length < text.length) {
          removedProse = true;
          text = quoted;
        }
      }
    }
    if (who && acrossDoorway.has(who) && !performer) {
      const first = quotedSpeech.exec(text)?.[0];
      if (first && first.length < text.length) {
        const words = [first];
        let rest = text.slice(first.length);
        while (!channel) {
          // Only a pause can bridge explicit quotes without suggesting a new speaker or audience.
          const bridge = /^\s+(?:A (?:(?:brief|long) )?pause\.\s+)?(?=["“])/iu.exec(rest)?.[0];
          const next = bridge && quotedSpeech.exec(rest.slice(bridge.length))?.[0];
          if (!next) break;
          words.push(next);
          rest = rest.slice(bridge.length + next.length);
        }
        omit("missing_entrance_viewpoint");
        removedProse = true;
        text = words.map((word) => word.slice(1, -1)).join(" ");
      }
    }
    if (
      !add({
        kind: performer ? "visible" : "speech",
        ...(who ? (performer ? { performedBy: who } : { who }) : {}),
        text,
        ...(channel && recipient ? { [channel]: recipient } : {}),
        ...(choice !== undefined ? { choice } : {}),
      })
    )
      break;
    const remote = !!who && acrossDoorway.has(who);
    if (remote && channel) quarantined = channel === "whisper" ? "private" : "prose";
    continuation = remote ? undefined : scene.at(-1);
  }
  flush();
  if (finalCrossings) {
    for (const { index, number, route } of routes) {
      if (index <= lastProse || endpoints.get(route.actorId) !== 1) {
        removedProse = true;
        omitRoute();
      } else if (!add({ kind: "visible", choice: number, text: crossingText(route) })) break;
    }
    // Dropping an ambiguous beat changes numeric references. Input and self evidence keep their identity.
    if (removedProse && memories) {
      const retained = memories.filter((note) => {
        const source = (note as Entry | null)?.source;
        return !Array.isArray(source) || !source.some((ref) => ref && typeof ref === "object" && "segment" in ref);
      });
      if (retained.length !== memories.length) omit("invalid_private_record");
      memories = retained;
    }
  }
  return { scene, memories };
}
