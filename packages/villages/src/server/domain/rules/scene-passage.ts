import { z } from "zod";
import type { VenueScene } from "../models/scene-model.js";
import { MAX_NARRATION_SEGMENTS, NARRATION_SEGMENT_CHARACTERS } from "./narration-contract.js";
import { sceneHearingAudience } from "./scene-record.js";
import { MODEL_JSON_MAX_CHARACTERS, readModelJsonObject } from "./json-reply.js";

export type ScenePassage = {
  kind: "room" | "doorway" | "voice";
  actors: string[];
  privateGuidance?: true;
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
const doorway = z
  .object({
    scene: z
      .array(
        z.discriminatedUnion("kind", [
          z.object({ kind: z.literal("visible"), text }).strict(),
          z.object({ kind: z.enum(["speech", "quiet"]), who: z.string(), text }).strict(),
          z.object({ kind: z.literal("sound"), who: z.string(), text: text.max(300) }).strict(),
        ]),
      )
      .min(1)
      .max(MAX_NARRATION_SEGMENTS),
  })
  .strict();

export function readScenePassage(content: string, scope: ScenePassage) {
  const invalid = { value: null, issue: "structured_reply" as const };
  const limits = { value: null, issue: "reply_limits" as const };
  const raw = content.trim();
  if (!raw) return invalid;
  if (raw.length > MODEL_JSON_MAX_CHARACTERS) return limits;
  if (scope.kind === "voice") {
    const value = readModelJsonObject({ content: raw, finishReason: "stop" }).value;
    const voice = z.object({ words: text }).strict().safeParse(value);
    return voice.success
      ? {
          value: {
            segments: [
              {
                kind: "dialogue",
                speakerId: scope.actors[0],
                targetId: "player",
                text: voice.data.words,
              },
            ],
          },
        }
      : invalid;
  }
  if (scope.kind === "doorway") {
    const value = readModelJsonObject({ content: raw, finishReason: "stop" }).value;
    const rows = doorway.safeParse(value);
    if (!rows.success) return invalid;
    const segments = [];
    for (const row of rows.data.scene) {
      if ("who" in row && !scope.actors.includes(row.who)) return { value: null, issue: "unknown_speaker" as const };
      if (row.kind === "speech" || row.kind === "quiet")
        segments.push({
          kind: "dialogue",
          speakerId: row.who,
          text: row.text,
          ...(row.kind === "quiet" && { delivery: "whisper", targetId: "player" }),
        });
      else if (row.kind === "sound")
        segments.push({ kind: "narration", text: row.text, sound: { sourceId: row.who, text: row.text } });
      else segments.push({ kind: "narration", text: row.text });
    }
    return { value: { segments } };
  }
  // A declared private impression from a retained writer is playback only. Never infer
  // who said an inline quotation or turn a narrated decision into a world operation.
  const paragraphs = raw.split(/\r?\n\s*\r?\n|\r?\n(?=\[(?:impression|action)\]:)/u);
  const segments = [];
  for (const paragraph of paragraphs) {
    const impression = paragraph.startsWith("[impression]:");
    // The former public action label carries no authority or performer identity.
    let remaining = paragraph.replace(/^\[(?:action|impression)\]:/u, "").trim();
    if (/^\s*(?:\{|\[|\x60\x60\x60|<\/?(?:think|analysis)>)/imu.test(remaining)) return invalid;
    if (!remaining) return invalid;
    while (remaining) {
      // Keep long prose readable using the saved line limit. Never cut a word or drop the tail.
      const end =
        remaining.length <= NARRATION_SEGMENT_CHARACTERS
          ? remaining.length
          : remaining.slice(0, NARRATION_SEGMENT_CHARACTERS + 1).search(/\s\S*$/u);
      if (end <= 0 || segments.length >= MAX_NARRATION_SEGMENTS) return limits;
      const words = remaining.slice(0, end);
      segments.push({
        kind: "narration",
        text: words,
        ...((impression || scope.privateGuidance) && { narratorOnly: true }),
      });
      remaining = remaining.slice(end).trimStart();
    }
  }
  return { value: { segments } };
}
