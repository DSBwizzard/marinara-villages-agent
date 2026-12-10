import type { NarrationReadset } from "../models/narration-model.js";
import { modelJsonWithinBounds } from "./json-reply.js";
import { MAX_NARRATION_SEGMENTS, NARRATION_SEGMENT_CHARACTERS } from "./narration-contract.js";
import { parseSceneObject } from "./scene-json-syntax.js";

type Entry = Record<string, unknown>;
type Omission =
  "unknown_speaker" | "invalid_dialogue_tag" | "invalid_action_option" | "invalid_private_record" | "reply_limits";
function labeledLine(line: string) {
  return line
    .trim()
    .replace(/^[\s\u200b]+/u, "")
    .replace(/^\d+[.)][\s\u200b]*(?=\[)/u, "");
}
const moveLine = /^\[move ([1-9]\d*)\]$/u;
const dialogueLine = /^\[([^\[\]]+)\](?:\s*\[(to|whisper|choice) ([^\[\]]+)\])?\s*:\s*(.+)$/u;

function inlineSpeechLines(line: string, identify: (name: string) => string | undefined) {
  const parts: string[] = [];
  let start = 0;
  let cursor = 0;
  let quote: string | undefined;
  // Only an unquoted sentence boundary can introduce an inline public speaker label.
  for (const match of line.matchAll(/(?<=[.!?])[ \t]+(\[([^\[\]]{1,160})\][ \t]*:[ \t]*["“])/gu)) {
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
    const actor = identify(match[2]);
    if (!actor || actor === "player") {
      parts.push("[unknown inline speaker]");
      return parts;
    }
    start = match.index + match[0].length - match[1].length;
  }
  parts.push(line.slice(start));
  return parts;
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
  const endpoints = new Map<string, number>();
  for (const line of lines) {
    const label = labeledLine(line);
    if (label.startsWith("[memories]")) break;
    const move = routeFor(label);
    if (move) endpoints.set(move.route.actorId, (endpoints.get(move.route.actorId) ?? 0) + 1);
  }

  let paragraph: string[] = [];
  let continuation: Entry | undefined;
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
    const added = add({ kind: "visible", text: paragraph.join("\n") });
    paragraph = [];
    return added;
  }
  for (let index = 0; index < lines.length; index++) {
    let line = labeledLine(lines[index]);
    const resemblesControl = /^(?:\d+[.)])?[-+*>_#\x60\s\u200b]*\[/u.test(line);
    if (line && !resemblesControl && !/^[\]{}\x60]/u.test(line)) {
      if (!continuation && !paragraph.length) {
        const [narration, ...speeches] = inlineSpeechLines(line, identify);
        line = narration;
        if (speeches.length) lines.splice(index + 1, 0, ...speeches);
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
    if (/^\[move(?:\s|\])/u.test(line)) {
      const move = routeFor(line);
      if (!move || endpoints.get(move.route.actorId) !== 1) {
        omit("invalid_action_option");
        break;
      }
      if (!add({ kind: "visible", choice: move.number, text: crossingText(move.route) })) break;
      continue;
    }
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
      omit("invalid_dialogue_tag");
      break;
    }
    let text = body;
    if (label === "impression" && !channel) {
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
    if ((!who && !(performer && label === "action") && !inferSpeaker) || who === "player") {
      omit("unknown_speaker");
      break;
    }
    const recipient =
      channel === "whisper" || channel === "to"
        ? (identify(target) ?? (channel === "to" && readset.prosePlayerName === target.trim() ? "player" : undefined))
        : undefined;
    if (channel === "whisper" && !recipient) {
      omit("invalid_dialogue_tag");
      break;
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
      omit("invalid_action_option");
      break;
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
    continuation = scene.at(-1);
  }
  flush();
  return { scene, memories };
}
