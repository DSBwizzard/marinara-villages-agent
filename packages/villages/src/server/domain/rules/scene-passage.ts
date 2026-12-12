import { z } from "zod";
import type { VenueScene } from "../models/scene-model.js";
import { MAX_NARRATION_SEGMENTS, NARRATION_SEGMENT_CHARACTERS } from "./narration-contract.js";
import { NPC_PREFIX } from "./places.js";
import { sceneHearingAudience } from "./scene-record.js";
import { MODEL_JSON_MAX_CHARACTERS, readModelJsonObject } from "./json-reply.js";

export type ScenePassage = {
  kind: "room" | "doorway" | "voice";
  actors: string[];
  privateGuidance?: true;
  /** Only new requests reserve a complete caption line for public words. */
  publicLines?: true;
};

/** Use the full acoustic roster, including bystanders outside the bounded writing cast. */
export function captureScenePassage(
  scene: VenueScene,
  cast: string[],
  spoken: boolean,
  privateGuidance: boolean,
): ScenePassage {
  const audience = sceneHearingAudience(scene);
  const near = cast.filter((id) => audience.some(([person, zone]) => person === id && zone === scene.zoneId));
  const distant = cast.filter((id) => audience.some(([person, zone]) => person === id && zone !== scene.zoneId));
  const addressed = scene.contactGeneration?.leadSpeakerId;
  const voice =
    addressed && distant.includes(addressed)
      ? addressed
      : !near.length && distant.length === 1
        ? distant[0]
        : undefined;
  if (spoken && voice) return { kind: "voice", actors: [voice] };
  return {
    kind: !privateGuidance && near.length && audience.some(([, zone]) => zone !== scene.zoneId) ? "doorway" : "room",
    actors: near,
    ...(privateGuidance && { privateGuidance: true }),
  };
}

const text = z.string().trim().min(1).max(NARRATION_SEGMENT_CHARACTERS);
const legacyDoorway = z
  .object({
    scene: z
      .array(
        z.discriminatedUnion("kind", [
          z.object({ kind: z.literal("visible"), text, who: z.string().trim().length(0).nullish() }).strict(),
          z.object({ kind: z.enum(["speech", "quiet"]), who: z.string(), text }).strict(),
          z.object({ kind: z.literal("sound"), who: z.string(), text: text.max(300) }).strict(),
        ]),
      )
      .min(1)
      .max(MAX_NARRATION_SEGMENTS),
  })
  .strict();

// The address fixes the speaker and audience. Never extract a quotation from mixed prose.
function spokenAnswer(raw: string, speaker: string, resolveSpeaker?: (name: string) => string | undefined) {
  if (raw.startsWith("{") || raw.startsWith("\x60\x60\x60")) {
    const value = readModelJsonObject({ content: raw, finishReason: "stop" }).value;
    const legacy = z.object({ words: text }).strict().safeParse(value);
    if (!legacy.success) return;
    raw = legacy.data.words;
  }
  const label = /^([^:\r\n\[\]{}"“”]+):[ \t]+/u.exec(raw);
  if (label && resolveSpeaker?.(label[1]) === speaker) raw = raw.slice(label[0].length);
  const words = raw.replace(/^(?:"([^"]+)"|“([^“”]+)”|‘([^‘]+)’)$/u, "$1$2$3");
  // Preserve times like 4:30, but never credit another speaker's label to this resident.
  if (/[\r\n\u2028\u2029"“”‘{}\[\]<>*\x60]|(?<!\d):|:(?!\d)/u.test(words.normalize("NFKC"))) return;
  return text.safeParse(words).data;
}

export const passageSpeakerLabel = (name: string) => /^[\p{L}\p{M}\p{N} .,’'-]+$/u.test(name);

export function readScenePassage(
  content: string,
  scope: ScenePassage,
  resolveSpeaker?: (name: string) => string | undefined,
) {
  const invalid = { value: null, issue: "structured_reply" as const };
  const limits = { value: null, issue: "reply_limits" as const };
  const raw = content.trim();
  if (!raw) return invalid;
  if (raw.length > MODEL_JSON_MAX_CHARACTERS) return limits;
  if (scope.kind === "voice") {
    if (scope.actors.length !== 1) return invalid;
    const words = spokenAnswer(raw, scope.actors[0], resolveSpeaker);
    return words
      ? {
          value: {
            segments: [
              {
                kind: "dialogue",
                speakerId: scope.actors[0],
                targetId: "player",
                text: words,
              },
            ],
          },
        }
      : invalid;
  }
  // Already purchased doorway replies can still contain the old structured rows.
  // A freeform sound description can include unseen actions. Keep it local.
  if (scope.kind === "doorway" && (raw.includes("{") || raw.startsWith("\x60\x60\x60"))) {
    const value = readModelJsonObject({ content: raw, finishReason: "stop" }).value;
    const rows = legacyDoorway.safeParse(value);
    if (!rows.success) return invalid;
    const segments = [];
    for (const row of rows.data.scene) {
      if (row.kind !== "visible" && !scope.actors.includes(row.who))
        return { value: null, issue: "unknown_speaker" as const };
      if (row.kind === "speech" || row.kind === "quiet")
        segments.push({
          kind: "dialogue",
          speakerId: row.who,
          text: row.text,
          ...(row.kind === "quiet" && { delivery: "whisper", targetId: "player" }),
        });
      else segments.push({ kind: "narration", text: row.text });
    }
    return { value: { segments } };
  }
  // Ordinary prose has no commands. Quarantine a separate old private trailer in
  // full, or a standalone final move directive. Never look for orders in dialogue.
  const notes = /\n[ \t]*\[memories\][ \t]*:/iu.exec(raw);
  const prose = notes ? raw.slice(0, notes.index).trimEnd() : raw;
  const body = prose.replace(/\n[ \t]*\[move\b[^\r\n\[\]]*\][ \t]*$/iu, "").trimEnd();
  const captions =
    !scope.privateGuidance && (scope.kind === "doorway" || scope.actors.some((id) => id.startsWith(NPC_PREFIX)));
  const paragraphs = body.split(/\r?\n\s*\r?\n|\r?\n(?=\[(?:impression|action)\]:)/u);
  const segments = [];
  for (const paragraph of paragraphs) {
    const impression = paragraph.startsWith("[impression]:");
    // The former public action label carries no authority or performer identity.
    let remaining = paragraph.replace(/^\[(?:action|impression)\]:/u, "").trim();
    if (/\[\s*(?:whisper|private|impression|memories|move)\b/iu.test(remaining.normalize("NFKC"))) return invalid;
    if (/^\s*(?:\{|\[|\x60\x60\x60|<\/?(?:think|analysis)>)/imu.test(remaining)) return invalid;
    if (!remaining) return invalid;
    const canSpeak = captions && !impression && remaining === paragraph.trim();
    // Identify the speaker only at original boundaries, never after wrapping.
    const lines = canSpeak && scope.publicLines ? remaining.split(/\r?\n/u) : [remaining];
    // Keep wrapped narration together. A newline alone must not use another saved line.
    let local: string[] = [];
    for (const line of lines) {
      const caption =
        canSpeak &&
        /^([^:\r\n]+):[ \t]+(?:"([^"“”\r\n\u2028\u2029]+)"|“([^"“”\r\n\u2028\u2029]+)”)$/u.exec(line.trim());
      const speakerId = caption && passageSpeakerLabel(caption[1]) && resolveSpeaker?.(caption[1]);
      const words = caption && (caption[2] ?? caption[3])?.trim();
      if (
        !caption ||
        !speakerId ||
        !scope.actors.includes(speakerId) ||
        !words ||
        caption[0].length > NARRATION_SEGMENT_CHARACTERS ||
        /[\[\]{}<>*\x60]/u.test(words.normalize("NFKC"))
      ) {
        local.push(line);
        continue;
      }
      if (!flushLocal() || segments.length >= MAX_NARRATION_SEGMENTS) return limits;
      segments.push({ kind: "dialogue", speakerId, text: words });
    }
    if (!flushLocal()) return limits;

    function flushLocal() {
      remaining = local.join("\n").trim();
      local = [];
      while (remaining) {
        // Keep long prose readable using the saved line limit. Never cut a word or drop the tail.
        const end =
          remaining.length <= NARRATION_SEGMENT_CHARACTERS
            ? remaining.length
            : remaining.slice(0, NARRATION_SEGMENT_CHARACTERS + 1).search(/\s\S*$/u);
        if (end <= 0 || segments.length >= MAX_NARRATION_SEGMENTS) return false;
        const words = remaining.slice(0, end);
        segments.push({
          kind: "narration",
          text: words,
          ...((impression || scope.privateGuidance) && { narratorOnly: true }),
        });
        remaining = remaining.slice(end).trimStart();
      }
      return true;
    }
  }
  return {
    value: { segments },
    ...(body !== raw && {
      repaired: true as const,
      issue: notes ? ("invalid_private_record" as const) : ("invalid_action_option" as const),
    }),
  };
}
