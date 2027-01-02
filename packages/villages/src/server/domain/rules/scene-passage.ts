import { expandSharedHours } from "./flat-scene-reply.js";
import { z } from "zod";
import type { VenueScene } from "../models/scene-model.js";
import { MAX_NARRATION_SEGMENTS, MAX_PASSAGE_SEGMENTS, NARRATION_SEGMENT_CHARACTERS } from "./narration-contract.js";
import { npcNameKey } from "./npc-index.js";
import { NPC_PREFIX } from "./places.js";
import { personalMemories, singleSpeakerWords } from "./scene-writer-beats.js";
import { parseSceneObject } from "./scene-json-syntax.js";
import { firstSceneQuote, splitParagraphBeat } from "./scene-quoted-passage.js";
import { contactPosition } from "./venue-contact.js";
import { MODEL_JSON_MAX_CHARACTERS, readModelJsonObject } from "./json-reply.js";
import { CONTINUITY_TEXT_BYTES } from "./continuity.js";
import { memoryHash } from "./memory-integrity.js";

export type SceneRoomTargets = Record<string, { entries: string[]; repair?: string; prior: string[] }>;

export type ScenePassage = {
  kind: "room" | "doorway" | "voice";
  actors: string[];
  privateGuidance?: true;
  /** Only new requests reserve a complete caption line for public words. */
  publicLines?: true;
  /** A named resident may invite planning. This never establishes terms or consent. */
  planners?: string[];
  /** Named villagers offered a witnessed Wish disclosure in this request. */
  wishSpeakers?: string[];
  /** v2 used a separate heading, v3 capped speech as a heading, v4 keeps the whole storable line. */
  inlineWishes?: true | 2 | 3 | 4;
  /** A complete single-line record delimits private assessments on new public turns. */
  boundedNotes?: true;
  meetLocal?: true;
  /** Only locally witnessed Do can change the fitted, numbered details. */
  room?: SceneRoomTargets;
  privateReply?: true;
  contributions?: { words: number; attempt: boolean; linked?: true; exchange?: true | "named" };
};

export function captureScenePassage(
  scene: VenueScene,
  cast: string[],
  submission: readonly { kind: "speech" | "private" | "attempt" }[],
): ScenePassage {
  const voice = scene.contactGeneration?.leadSpeakerId;
  const spoken = submission.length > 0 && submission.every((part) => part.kind === "speech");
  if (spoken && voice && cast.includes(voice) && scene.contactGeneration?.doorwayVoiceIds?.includes(voice))
    return { kind: "voice", actors: [voice] };
  const actors = cast.filter((id) => contactPosition(scene, id) === scene.zoneId);
  // This flag restricts the whole reply to playback. A private aside in a public turn does not.
  const attempted = submission.some((part) => part.kind === "attempt");
  const privateGuidance =
    actors.length || attempted
      ? submission.length > 0 && submission.every((part) => part.kind === "private")
      : submission.some((part) => part.kind === "private");
  return {
    kind: "room",
    actors,
    ...(privateGuidance && { privateGuidance: true }),
    ...(!privateGuidance && attempted && { meetLocal: true as const }),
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
function spokenAnswer(
  raw: string,
  speaker: string,
  resolveSpeaker?: (name: string) => string | undefined,
  allowAnswer = false,
) {
  let fulfilled: unknown;
  const explicit = raw.startsWith("{") || raw.startsWith("\x60\x60\x60");
  if (explicit) {
    const value = readModelJsonObject({ content: raw, finishReason: "stop" }).value;
    const answer = z
      .object({ words: text, ...(allowAnswer && { fulfilled: z.unknown().optional() }) })
      .strict()
      .safeParse(value);
    if (!answer.success) return;
    raw = answer.data.words;
    fulfilled = answer.data.fulfilled;
  }
  const label = /^([^:\r\n\[\]{}"“”]+):[ \t]+/u.exec(raw);
  if (label && resolveSpeaker?.(label[1]) === speaker) raw = raw.slice(label[0].length);
  // Only the explicit words field distinguishes emphasis from a quote
  // inside narration. Validate the entire line and keep its punctuation.
  if (explicit) {
    const check = raw.replace(/(?<=\p{L} )(?:"([\p{L}\p{M}]+)"|“([\p{L}\p{M}]+)”)(?= \p{L})/u, "$1$2");
    if (check !== raw && !/["“”‘]/u.test(check) && singleSpeakerWords(check))
      return { words: text.safeParse(raw).data, fulfilled };
  }
  return { words: text.safeParse(singleSpeakerWords(raw)).data, fulfilled };
}

export const passageSpeakerLabel = (name: string) => /^[\p{L}\p{M}\p{N} .,’'-]+$/u.test(name);

// Accept a cue before the last quotation of one named contribution.
// Leave quoted text, ambiguous punctuation and additional captions alone.
function continuedInvitation(text: string) {
  if (!text.includes("[plan]")) return;
  const [before, after, extra] = text.split(/[ \t]+\[plan\][ \t]+/u);
  if (extra !== undefined || !after || !/^["“].*["”]$/u.test(before)) return;
  if (!/^(?:"[^"“”\\]+"|“[^"“”\\]+”)$/u.test(after)) return;
  const bridge = before.replace(/"[^"“”\\]+"|“[^"“”\\]+”/gu, "");
  if (!/[:\[\]"“”\\]/u.test(bridge)) return before + " " + after;
}

// Emphasis on a word can be part of a spoken sentence. Never strip it from playback.
const emphasizedWord = /(\*{1,2})([\p{L}\p{M}\p{N}’'-]+)\1/gu;
const privateHeading = /^[\t *_#>–—-]*private[ \t]+line[*_ \t]*(?:[:—–-]|$)/imu;
const reservedControl = /\[(?:[^\]\r\n]*->|\s*(?:action|whisper|private|impression|memories|move)\b)/iu;

const reaction = z
  .object({
    owner: z.string().min(1).max(200),
    perspective: z.string().trim().min(1),
    about: z.string().min(1).max(200).optional(),
    seen: z.number().int().positive().optional(),
    spoken: z.number().int().positive().optional(),
  })
  .strict();

// A lone delivery cue or a copied template cannot describe an outcome.
// Count words without relying on spaces or English sentence structure.
function journalHeading(goal?: string, wholeLine = false) {
  if (!goal || goal.toLowerCase() === "public goal") return false;
  if (wholeLine ? Buffer.byteLength(goal) > CONTINUITY_TEXT_BYTES : goal.length > 300) return false;
  let words = 0;
  for (const part of new Intl.Segmenter("en", { granularity: "word" }).segment(goal))
    if (part.isWordLike && ++words === 2) return true;
  return false;
}

const disclosure = z
  .object({
    owner: z.string().min(1),
    shared: z.union([z.literal("new"), z.string().regex(/^h:\d+$/)]),
    quote: z.string().trim().optional(),
  })
  .strict();

const contribution = z.object({ by: z.string().min(1), via: z.enum(["deed", "words"]) }).strict();
const fulfillment = contribution.extend({
  owner: z.string().min(1),
  fulfilled: z.string().regex(/^h:\d+$/),
  also: contribution.optional(),
});

export function readScenePassage(
  content: string,
  scope: ScenePassage,
  resolveSpeaker?: (name: string, exact?: boolean) => string | undefined,
  allowReaction = false,
  player?: { name: string; unique: boolean },
  everyoneAware = true,
  wishOutcomes?: Record<string, string>,
  agendaOptions?: import("../models/narration-model.js").NarrationReadset["agendaOptions"],
) {
  const invalid = { value: null, issue: "structured_reply" as const };
  const limits = { value: null, issue: "reply_limits" as const };
  const raw = content.trim();
  if (!raw) return invalid;
  if (raw.length > MODEL_JSON_MAX_CHARACTERS) return limits;
  if (scope.kind === "voice") {
    if (scope.actors.length !== 1) return invalid;
    const owner = scope.actors[0];
    const parsed = spokenAnswer(raw, owner, resolveSpeaker, !!wishOutcomes);
    const ref = parsed?.fulfilled;
    const answered = typeof ref === "string" && wishOutcomes?.[ref] === owner;
    return parsed?.words
      ? {
          value: {
            segments: [
              {
                kind: "dialogue",
                speakerId: scope.actors[0],
                targetId: "player",
                text: parsed.words,
              },
            ],
            ...(answered && {
              keep: [
                {
                  class: "desire",
                  owner,
                  for: [owner],
                  replace: ref,
                  retire: "fulfilled",
                  independent: true,
                  source: [{ spoken: 1 }],
                },
              ],
            }),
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
  // Detect private material before interpreting any public captions.
  const notes = scope.boundedNotes
    ? /\n[^\S\r\n]*\*{0,2}\[[^\S\r\n]*memories\b|[ \t]+\[memories\][ \t]*:/iu.exec(raw)
    : /\n[^\S\r\n]*\[[^\S\r\n]*memories\b|[ \t]+\[memories\][ \t]*:/iu.exec(raw);
  let prose = notes ? raw.slice(0, notes.index).trimEnd() : raw;
  let trailer = notes ? raw.slice(notes.index) : "";
  // The shape of a final assessment can identify private data even when
  // its label is wrong. Only the exact requested label can authorize a Perspective.
  const publicRoom = scope.kind === "room" && scope.publicLines && !scope.privateReply && !scope.privateGuidance;
  function assessmentActor(label: string) {
    if (scope.actors.includes(label)) return true;
    const actor = publicRoom && passageSpeakerLabel(label) && resolveSpeaker?.(label, true);
    return !!actor && scope.actors.includes(actor);
  }
  const assessments = z
    .array(scope.wishSpeakers ? z.union([reaction, fulfillment, disclosure]) : z.union([reaction, fulfillment]))
    .max(8);
  function splitAssessment(value: string) {
    const footer = /\n[ \t]*\[[a-z]+(?:[ \t]+memories)?\]:[ \t]*(\[.*\])$/iu.exec(value);
    const data = footer && parseSceneObject('{"rows":' + footer[1] + "}");
    const rows = data && Object.keys(data).length === 1 && assessments.safeParse(data.rows).data;
    if (
      footer &&
      rows &&
      rows.every(
        (row) =>
          assessmentActor(row.owner) &&
          (!("about" in row) ||
            !row.about ||
            row.about === "player" ||
            (publicRoom && row.about === player?.name) ||
            assessmentActor(row.about)),
      )
    )
      return value.slice(0, footer.index).trimEnd();
  }
  if (!notes && scope.boundedNotes && allowReaction && scope.contributions?.exchange)
    prose = splitAssessment(raw) ?? raw;
  // Old requests reserved the entire tail. A new single-line assessment can
  // end before the story does. Resume only at unambiguous public boundaries.
  if (scope.boundedNotes && trailer) {
    // Bold on just the final label leaves the array intact. A wrapped
    // record, inline note or displaced line still cannot authorize a change.
    if (publicRoom && everyoneAware && allowReaction && scope.contributions?.exchange)
      trailer = trailer.replace(/^\n[ \t]*\*\*\[memories\]\*\*:(?=[ \t]*\[.*\]$)/u, "\n[memories]:");
    const lines = trailer.trim().split(/\r?\n/u);
    const decorated = /^(\*{1,2})(\[memories\]:[ \t]*\[.*\])\1$/u.exec(lines[0]);
    if (decorated) lines[0] = decorated[2];
    const onlyRecords = lines.every((line) => {
      const entry = /^\[memories\]:[ \t]*(\{.*\}|\[.*\])$/u.exec(line.trim());
      const wrapper = entry && parseSceneObject('{"entry":' + entry[1] + "}");
      return wrapper && Object.keys(wrapper).length === 1;
    });
    if (onlyRecords && allowReaction && scope.contributions?.exchange) {
      // Two adjacent assessments cannot update a Perspective. A private object must be keyed by this cast.
      const withoutAssessment = splitAssessment(prose);
      const extra = /\n[ \t]*\[[a-z]+\]:[ \t]*(\{[^\r\n]+\})$/iu.exec(prose);
      const record = extra && parseSceneObject(extra[1]);
      if (withoutAssessment !== undefined) {
        prose = withoutAssessment;
        trailer = "";
      } else if (
        extra &&
        record &&
        Object.keys(record).length &&
        Object.entries(record).every(([id, value]) => scope.actors.includes(id) && typeof value === "string")
      ) {
        prose = prose.slice(0, extra.index).trimEnd();
        trailer = "";
      } else if (publicRoom && lines.length === 1) {
        // A writer can echo its private input format immediately before the assessment.
        // Drop both together. Never resume public text after an unlabelled note.
        for (let i = 0; i < scope.actors.length; i++) {
          const note = /\r?\n[ \t]*\r?\n[ \t]*(\["[^\r\n]*"\])$/u.exec(prose);
          if (!note) break;
          const item = parseSceneObject('{"note":' + note[1] + "}");
          if (!item || Object.keys(item).length !== 1 || !z.tuple([text]).safeParse(item.note).success) break;
          prose = prose.slice(0, note.index).trimEnd();
          trailer = "";
        }
      }
    }
    if (!onlyRecords && lines.length === 1 && /[}\]"“”]/u.test(lines[0].slice(lines[0].indexOf("]") + 1))) {
      // A complete flat list of private fields can have invalid JSON syntax.
      // Isolate that line without repairing it. Any prose outside it still fails.
      const shape = lines[0].replace(/"(?:[^"\\]|\\.)*"/gu, '""').replace(/[ \t]/gu, "");
      if (!scope.contributions?.exchange || !/^\[memories\]:\[\{(?:""|[:,])+\}(?:,\{(?:""|[:,])+\})*\]$/u.test(shape))
        return invalid;
      trailer = "";
    }
    if (lines.length > 1 && !onlyRecords) {
      const record = /^\[memories\]:[ \t]*(\[.*\])[ \t]*$/u.exec(lines[0]);
      const data = record && parseSceneObject('{"rows":' + record[1] + "}");
      if (
        !allowReaction ||
        !scope.publicLines ||
        scope.privateGuidance ||
        scope.privateReply ||
        !trailer.startsWith("\n") ||
        !data ||
        Object.keys(data).length !== 1 ||
        !assessments.safeParse(data.rows).success
      )
        return invalid;
      // A bracketed stage direction after private data stays private.
      // Never hide a possible speaker or quoted continuation.
      const tail = lines.slice(1).join("\n").trim();
      const aside =
        /^\[Scene: (?:[^\[\]{}:\r\n\u2028\u2029<>\p{Quotation_Mark}\x60]|(?<=\p{L})['’](?=\p{L}))+\]$/u.test(
          tail.normalize("NFKC"),
        ) &&
        resolveSpeaker &&
        !resolveSpeaker("Scene");
      if (!aside) {
        for (const line of lines.slice(1)) {
          if (!line.trim()) continue;
          const name = /^([^:\r\n]+):[ \t]+\S/u.exec(line.trim())?.[1];
          const id = name && passageSpeakerLabel(name) && resolveSpeaker?.(name, true);
          if (!id || !scope.actors.includes(id) || /[\[\]{}<>\x60]/u.test(line.normalize("NFKC"))) return invalid;
        }
        prose += "\n\n" + tail;
      }
      trailer = "";
    }
  }
  // A speaker caption can hide a private list, even without an assessment.
  if (scope.kind === "room" && scope.boundedNotes && /\[\s*"/u.test(prose.normalize("NFKC"))) return invalid;
  const removedNotes = prose !== raw;
  if (scope.room && /\bNo room lines\b/iu.test(prose) && /\[(?:room|remove|repair)\b/iu.test(prose)) return invalid;
  // Drop only the writer's opening no-change label. Retain the observation after it.
  if (scope.room && !scope.privateGuidance && !scope.privateReply) {
    prose = prose.replace(/^No room lines\.?[ \t]*\r?\n(?:[ \t]*\r?\n)?(?=\S)/u, "");
    if (!scope.actors.length)
      prose = prose.replace(/^No room lines—(\p{Ll})/u, (_, first: string) => first.toUpperCase());
  }
  // A single removal marker can sit beside the opening observation in either order.
  // Never attach it to a caption, speech, another result or a later paragraph.
  if (scope.room && everyoneAware) {
    const onlyAction = scope.contributions
      ? scope.contributions.attempt && scope.contributions.words === 0
      : !scope.actors.length;
    const leading =
      scope.meetLocal && onlyAction
        ? /^(\[remove [1-9]\d*\])\r?\n(?:[ \t]*\r?\n)?([^\r\n]+)(?=\r?\n|$)/u.exec(prose)
        : null;
    const removal = leading
      ? [leading[0], leading[2], leading[1]]
      : /^([^\r\n]+)\r?\n(?:[ \t]*\r?\n)?(\[remove [1-9]\d*\])(?=\r?\n|$)/u.exec(prose);
    if (removal && !/[:\[\]{}<>\p{Quotation_Mark}\x60\\\u2028\u2029]/u.test(removal[1].normalize("NFKC"))) {
      const rest = prose.slice(removal[0].length);
      if (/\[(?:room|remove|repair)\b/iu.test(rest)) return invalid;
      prose = removal[2] + " " + removal[1] + rest;
    } else if (leading) return invalid;
  }
  // A separate trailing bracketed aside has no public or mechanical authority.
  // Never strip a speaker label, quoted line, or a block between paragraphs.
  const movement = /\n[ \t]*\[move\b[^\r\n\[\]]*\]$/iu.exec(prose);
  const aside =
    scope.kind === "room" &&
    /\n[ \t]*\r?\n[ \t]*\[((?:[^\r\n\u2028\u2029\[\]{}<>\p{Quotation_Mark}]|(?<=\p{L})['’](?=\p{L}))+)\]$/u.exec(prose);
  if (!movement && aside && aside[1].includes(":")) {
    const label = aside[1].split(":", 1)[0].trim();
    // A shared first name can be a caption even when the directory cannot resolve it.
    if (!label.includes(" ") || !resolveSpeaker || resolveSpeaker(label)) return invalid;
  }
  const suffix = movement || aside;
  const passageBody = suffix ? prose.slice(0, suffix.index).trimEnd() : prose;
  // Markdown emphasis around the complete control token only. No prose,
  // dialogue or player-authored text is searched for action words.
  let body = passageBody;
  if (
    scope.kind === "room" &&
    scope.room &&
    !scope.actors.length &&
    !scope.privateReply &&
    !scope.privateGuidance &&
    body.startsWith("**[room ")
  ) {
    const rows = body.split(/\r?\n/u);
    for (const [i, line] of rows.entries()) {
      const plain = line.replace(/^\*\*(\[room (?:new|[1-9]\d*)\])\*\*(?=[ \t]+\S)/u, "$1");
      if (plain === line) break;
      rows[i] = plain;
    }
    body = rows.join("\n");
  }
  const captions =
    !scope.privateGuidance &&
    (scope.publicLines || scope.kind === "doorway" || scope.actors.some((id) => id.startsWith(NPC_PREFIX)));
  const paragraphs = body.split(
    /\r?\n\s*\r?\n|\r?\n(?=\[(?:impression\]:|(?:room|remove|repair)\b|[ \t]*action\b[^\]\r\n]*\](?::|(?=\s))))/u,
  );
  const segments: {
    kind: "dialogue" | "narration";
    text: string;
    speakerId?: string;
    contributorId?: string;
    readingBeat?: string;
    suggestsPlan?: true;
    shareAgenda?: true;
    narratorOnly?: boolean;
    actors?: string[];
    id?: string;
    requires?: string[];
  }[] = [];
  const results: { line: (typeof segments)[number]; entries: string[]; remove: boolean; repair?: string }[] = [];
  const sharedHours = new Map<(typeof segments)[number], NonNullable<typeof agendaOptions>[number]>();
  const markedWishes = new Map<string, { line: (typeof segments)[number]; ref: string; goal?: string } | null>();
  const openings: number[] = [];
  for (const [index, original] of paragraphs.entries()) {
    const result = /^\[(room|remove|repair) (new|[1-9]\d*)\]:?[ \t]+([^\r\n]+)(?:\r?\n([\s\S]*))?$/u.exec(original);
    if (result) {
      const [, kind, number, fact, rest] = result;
      // The writer may copy the enclosing quotes from a supplied Room line.
      const words = /^(?:"[^"\\]+"|“[^“”]+”)$/u.test(fact.trim()) ? fact.trim().slice(1, -1) : fact;
      const target = scope.room?.[number];
      if (
        !scope.room ||
        scope.kind !== "room" ||
        scope.privateGuidance ||
        scope.privateReply ||
        (number === "new" ? kind !== "room" : !target || !!target.repair !== (kind === "repair")) ||
        !words.trim() ||
        /[\[\]{}<>"“”\x60\u2028\u2029]/u.test(words.normalize("NFKC")) ||
        words.length > NARRATION_SEGMENT_CHARACTERS ||
        segments.length >= MAX_PASSAGE_SEGMENTS
      )
        return invalid;
      const entries = target ? target.entries : [];
      if (results.some((other) => other.entries.some((id) => entries.includes(id)))) return invalid;
      const parts = words.split("|").map((part) => part.trim());
      if (
        parts.length !== (kind === "repair" ? entries.length : 1) ||
        parts.some((part) => !part || (kind === "repair" && target?.prior.includes(memoryHash(part)))) ||
        new Set(parts).size !== parts.length
      )
        return invalid;
      const state = parts.join(" ");
      if (target?.repair && results.some((other) => other.repair === target.repair && other.line.text === state))
        return invalid;
      const changed = !target?.prior.includes(memoryHash(state));
      // A changed room describes a result. Only an actual action line can
      // identify who performed it (including when the player only looked).
      const line = { kind: "narration" as const, text: state };
      segments.push(line);
      // An exact restatement is scenery. It cannot evidence a deed or create a version.
      if (changed)
        results.push({
          line,
          entries,
          remove: kind === "remove",
          ...(target && target.repair && { repair: target.repair }),
        });
      if (rest) paragraphs.splice(index + 1, 0, rest);
      continue;
    }
    // A mark can sit on either side of the speaker's name before the colon.
    // Require an explicit, eligible speaker and apply the normal quotation checks below.
    const prefix =
      publicRoom &&
      scope.boundedNotes &&
      (/^(\[plan\])[ \t]+([^:\r\n]+):[ \t]+(.+)$/u.exec(original) ||
        /^([^:\r\n]+)[ \t]+(\[plan\]|\[wish(?: h:\d+)?\]):[ \t]+(.+)$/u.exec(original));
    let paragraph = original;
    if (prefix) {
      const [, a, b, words] = prefix;
      const [name, mark] = a === "[plan]" ? [b, a] : [a, b];
      const speaker = passageSpeakerLabel(name) && resolveSpeaker?.(name, true);
      const eligible =
        mark === "[plan]"
          ? scope.planners
          : (scope.inlineWishes === 3 || scope.inlineWishes === 4) && everyoneAware && scope.wishSpeakers;
      if (!speaker || !eligible || !eligible.includes(speaker) || !scope.actors.includes(speaker)) return invalid;
      paragraph = name + ": " + mark + " " + words;
    }
    // Earlier writers appended a separate player report after the character's answer.
    // It has no place in a private response. Never infer a recap from the prose itself.
    if (
      scope.privateReply &&
      index === paragraphs.length - 1 &&
      segments.some((s) => s.speakerId || s.contributorId) &&
      /^\[action[ \t]+player\]:/u.test(paragraph)
    )
      continue;
    const impression = paragraph.startsWith("[impression]:");
    const action = /^\[[ \t]*action(?:[ \t]+([^\]\s]+))?[ \t]*\]:/u.exec(paragraph);
    const actor = action?.[1];
    let performer =
      actor && scope.contributions && (actor === "player" ? scope.contributions.attempt : scope.actors.includes(actor))
        ? actor
        : undefined;
    // The writer sometimes echoes a paragraph number or the Do field as a heading.
    // A layout heading cannot establish a performer, speech, or a private reaction.
    const heading =
      scope.kind === "room" && scope.contributions && !scope.privateGuidance
        ? ["[" + (index + 1) + "] ", ...(scope.contributions.attempt ? ["[player]: "] : [])].find((label) =>
            paragraph.startsWith(label),
          )
        : undefined;
    let remaining = paragraph
      .slice(action?.[0].length ?? heading?.length ?? (impression ? "[impression]:".length : 0))
      .trim();
    if (
      reservedControl.test(remaining.normalize("NFKC")) ||
      (scope.boundedNotes && /\[[^\[\]\r\n]+\]\s*:/u.test(remaining.normalize("NFKC")))
    )
      return invalid;
    if (/^\s*(?:\{|\[|\x60\x60\x60|<\/?(?:think|analysis)>)/imu.test(remaining)) {
      // Keep an audible delivery caption as unattributed prose. Unknown
      // bracket labels may introduce private material or control records.
      if (
        scope.kind !== "room" ||
        !scope.publicLines ||
        !scope.boundedNotes ||
        scope.privateReply ||
        scope.privateGuidance ||
        remaining !== paragraph.trim() ||
        !segments.length ||
        !/^\[murmuring\][ \t]+(?:"[^"“”]+?"|“[^"“”]+?”)/u.test(remaining) ||
        /[\r\n\u2028\u2029\[\]{}<>\x60]/u.test(remaining.slice("[murmuring]".length).normalize("NFKC"))
      )
        return invalid;
    }
    if (!remaining) return invalid;
    // A repeated label must not turn the same witnessed outcome into two actions.
    if (performer === "player" && results.some((r) => r.line.text === remaining)) continue;
    let canSpeak = captions && !impression && remaining === paragraph.trim();
    // A complete, plain deed may be followed immediately by a named reply.
    // A quotation inside a deed or a wrapped description stays with its author.
    const deed =
      performer &&
      publicRoom &&
      everyoneAware &&
      scope.boundedNotes &&
      scope.contributions?.exchange &&
      /^(?:[^:\p{Quotation_Mark}\x60\r\n\u2028\u2029]|(?<=\p{L})['’](?=\p{L}))+[.!?…][ \t]*\r?\n/u.test(
        remaining.normalize("NFKC"),
      );
    // Identify the speaker only at original boundaries, never after wrapping.
    const lines = (canSpeak && scope.publicLines) || deed ? remaining.split(/\r?\n/u) : [remaining];
    // In a public exchange a caption can occupy a line of its own. Only
    // join a whole paragraph consisting of one speaker and one quotation.
    const wrapped =
      publicRoom &&
      everyoneAware &&
      scope.boundedNotes &&
      scope.contributions?.exchange &&
      canSpeak &&
      /^([^:\r\n\u2028\u2029]+):[ \t]*\r?\n[ \t]*(.+)$/u.exec(remaining);
    if (wrapped) {
      const [, name, quote] = wrapped;
      const id = passageSpeakerLabel(name) && resolveSpeaker?.(name, true);
      if (
        id &&
        scope.actors.includes(id) &&
        (!player || npcNameKey(name) !== npcNameKey(player.name)) &&
        firstSceneQuote(quote) === quote &&
        /[\p{L}\p{N}]/u.test(quote.replace(emphasizedWord, "")) &&
        singleSpeakerWords(quote.replace(emphasizedWord, "$2"))?.trim()
      )
        lines.splice(0, 2, name + ": " + quote);
    }
    // Keep wrapped narration together. A newline alone must not use another saved line.
    let local: string[] = [];
    let contributorId: string | undefined;
    let localPlan = false;
    for (const originalLine of lines) {
      let rawLine = originalLine;
      // A copied history caption is never a new action or a speaker label.
      const echo = /^([^:\r\n]+) \(witnessed action\):[ \t]*(.*)$/mu.exec(rawLine.trim());
      if (echo && (action || passageSpeakerLabel(echo[1]) || echo[1].endsWith(" (player)"))) {
        const id = resolveSpeaker?.(echo[1], true);
        if (
          echo[0] !== rawLine.trim() ||
          !publicRoom ||
          !scope.boundedNotes ||
          !everyoneAware ||
          !canSpeak ||
          !id ||
          !scope.actors.includes(id) ||
          !echo[2].startsWith(echo[1] + " ") ||
          /[<>\x60\[\]{}]|\(witnessed action\):/u.test(echo[2].normalize("NFKC"))
        )
          return invalid;
        if (!flushLocal()) return limits;
        local.push(echo[2]);
        if (!flushLocal()) return limits;
        continue;
      }
      const maySpeak = canSpeak || (deed && local.length === 1);
      // The named quotation is the evidence. Never infer a speaker from surrounding prose.
      const wish =
        maySpeak &&
        publicRoom &&
        scope.inlineWishes &&
        /^([^:\r\n]+):[ \t]*\[wish(?:[ \t]+(h:\d+))?(?:[ \t]*\|[ \t]*([^\]\r\n]*))?\][ \t]+(.+)$/u.exec(rawLine.trim());
      const goal =
        wish &&
        wish[3]
          ?.trim()
          .replace(/^(?:"([^"“”]+)"|“([^"“”]+)”)$/u, "$1$2")
          .trim();
      if (wish) {
        // The label is a public disclosure, never a lookup of the owner's private description.
        if (
          (scope.inlineWishes === true && wish[3] !== undefined) ||
          /[\[\]{}<>\x60]/u.test(wish[4].normalize("NFKC")) ||
          (goal && /[\p{Cc}\u2028\u2029\[\]{}<>\x60|]/u.test(goal.normalize("NFKC")))
        )
          return invalid;
        let speech = wish[4];
        if (!firstSceneQuote(speech)) {
          // A named disclosure explicitly marks the whole line as speech. Accept
          // only a single plain utterance, never an aside, summary or second label.
          const owner = passageSpeakerLabel(wish[1]) && resolveSpeaker?.(wish[1], true);
          if (
            scope.inlineWishes !== 4 ||
            !scope.boundedNotes ||
            !everyoneAware ||
            !allowReaction ||
            !owner ||
            !scope.wishSpeakers?.includes(owner) ||
            !scope.actors.includes(owner) ||
            wish[3] !== undefined ||
            privateHeading.test(speech.normalize("NFKC")) ||
            singleSpeakerWords(speech) !== speech ||
            /[|\\\p{Cc}\p{Quotation_Mark}]/u.test(speech.normalize("NFKC").replace(/(?<=\p{L})['’](?=\p{L})/gu, ""))
          )
            return invalid;
          speech = "“" + speech + "”";
        }
        rawLine = wish[1] + ": " + speech;
      }
      if (scope.inlineWishes && /\[\s*wish\b/iu.test(rawLine.normalize("NFKC"))) return invalid;
      const share = maySpeak && publicRoom && /^([^:\r\n]+):[ \t]*\[share (\d+)\][ \t]+(.+)$/u.exec(rawLine.trim());
      if (share) rawLine = share[1] + ": " + share[3];
      const markedLine = maySpeak && scope.planners && /^([^:\r\n]+):[ \t]*\[plan\][ \t]+(\S.*)$/u.exec(rawLine.trim());
      const invitation = markedLine && passageSpeakerLabel(markedLine[1]) && markedLine;
      const inviter = invitation && resolveSpeaker?.(invitation[1]);
      const line = invitation ? invitation[1] + ": " + invitation[2] : rawLine;
      const suggestsPlan = !!inviter && scope.planners?.includes(inviter);
      const caption =
        maySpeak &&
        /^([^:\r\n]+):[ \t]+(?:"([^"“”\r\n\u2028\u2029]+)"|“([^"“”\r\n\u2028\u2029]+)”)$/u.exec(line.trim());
      const speakerId = caption && passageSpeakerLabel(caption[1]) && resolveSpeaker?.(caption[1]);
      const mayShare =
        maySpeak &&
        publicRoom &&
        everyoneAware &&
        !wish &&
        !share &&
        caption &&
        speakerId &&
        scope.planners?.includes(speakerId) &&
        resolveSpeaker?.(caption[1], true) === speakerId;
      const shared =
        caption && expandSharedHours(caption[2] ?? caption[3], mayShare ? speakerId : undefined, agendaOptions);
      const quoted = shared ? shared.text : undefined;
      // Only the first token of a complete public quotation can be a misplaced cue.
      // Keep the normal speaker, eligibility and speech checks below.
      const inside =
        !invitation &&
        !prefix &&
        publicRoom &&
        everyoneAware &&
        scope.boundedNotes &&
        speakerId &&
        scope.planners?.includes(speakerId) &&
        quoted &&
        quoted.startsWith("[plan]") &&
        !/[:\[\]\\]/u.test(
          quoted
            .slice("[plan]".length)
            .normalize("NFKC")
            .replace(/(?<=\d):(?=\d)/gu, ""),
        ) &&
        /^\[plan\][ \t]+(.+)$/u.exec(quoted);
      const words = (inside ? inside[1] : quoted)?.trim();
      if (
        !caption ||
        !speakerId ||
        !scope.actors.includes(speakerId) ||
        !words ||
        caption[0].length > NARRATION_SEGMENT_CHARACTERS ||
        words.length > NARRATION_SEGMENT_CHARACTERS ||
        /[\[\]{}<>\x60]/u.test(words.normalize("NFKC")) ||
        words.replace(emphasizedWord, "").includes("*")
      ) {
        if (prefix) return invalid;
        if (!canSpeak && deed) {
          local.push(rawLine);
          continue;
        }
        // A compact Name:word may be a terse reply. Preserve the word as
        // part of a contribution, without inferring speech or an action.
        const heading =
          scope.kind === "room" &&
          canSpeak &&
          scope.publicLines &&
          (/^([^:\r\n]+):[ \t]+\S/u.exec(line.trim()) ||
            (scope.boundedNotes && !scope.privateReply && /^([^:\r\n]+):[\p{L}\p{M}]+$/u.exec(line.trim())));
        const author = heading && passageSpeakerLabel(heading[1]) && resolveSpeaker?.(heading[1]);
        if (heading && !flushLocal()) return limits;
        if (heading && author && scope.actors.includes(author)) {
          contributorId = author;
          const content = line
            .trim()
            .slice(heading[1].length + 1)
            .trimStart();
          const continued = !suggestsPlan && scope.planners?.includes(author) && continuedInvitation(content);
          localPlan = suggestsPlan || !!continued;
          local.push(continued || content);
        } else {
          if (!heading && scope.privateReply && !performer && !impression && /^["“]/u.test(line.trim()))
            contributorId = scope.actors[0];
          local.push(line);
        }
        continue;
      }
      if (!flushLocal() || segments.length >= MAX_PASSAGE_SEGMENTS) return limits;
      performer = undefined;
      canSpeak = true;
      segments.push({
        kind: "dialogue",
        speakerId,
        text: words,
        ...((suggestsPlan || inside) && { suggestsPlan: true as const }),
      });
      if (shared && shared.option) sharedHours.set(segments.at(-1)!, shared.option);
      if (
        wish &&
        /[\p{L}\p{N}]/u.test(words) &&
        everyoneAware &&
        allowReaction &&
        scope.wishSpeakers?.includes(speakerId) &&
        resolveSpeaker?.(wish[1], true) === speakerId
      )
        // Conflicting lines from one resident leave that resident’s notebook unchanged.
        markedWishes.set(
          speakerId,
          markedWishes.has(speakerId) ||
            (scope.inlineWishes === 2 && !journalHeading(goal)) ||
            ((scope.inlineWishes === 3 || scope.inlineWishes === 4) &&
              (!journalHeading(words, scope.inlineWishes === 4) || (wish[3] !== undefined && goal !== words)))
            ? null
            : {
                line: segments[segments.length - 1],
                ref: wish[2] ?? "new",
                goal: scope.inlineWishes === 2 ? goal : undefined,
              },
        );
    }
    if (!flushLocal()) return limits;

    function flushLocal() {
      remaining = local.join("\n").trim();
      // An interrupted or ambiguous quote cannot carry a choice into narration.
      if (publicRoom && remaining.includes("[share ")) {
        remaining = expandSharedHours(remaining, undefined, undefined).text;
        if (!/[\p{L}\p{N}]/u.test(remaining)) return false;
      }
      local = [];
      if (contributorId && !localPlan && remaining.length <= NARRATION_SEGMENT_CHARACTERS)
        openings.push(segments.length);
      while (remaining) {
        // Keep long prose readable using the saved line limit. Never cut a word or drop the tail.
        const end =
          remaining.length <= NARRATION_SEGMENT_CHARACTERS
            ? remaining.length
            : remaining.slice(0, NARRATION_SEGMENT_CHARACTERS + 1).search(/\s\S*$/u);
        if (end <= 0 || segments.length >= MAX_PASSAGE_SEGMENTS) return false;
        const words = remaining.slice(0, end);
        segments.push({
          kind: "narration",
          text: words,
          ...(contributorId && { contributorId }),
          ...(localPlan && { suggestsPlan: true as const }),
          ...(performer && !scope.privateGuidance && { actors: [performer] }),
          ...((impression || scope.privateGuidance) && { narratorOnly: true }),
        });
        remaining = remaining.slice(end).trimStart();
      }
      contributorId = undefined;
      localPlan = false;
      return true;
    }
  }
  // A named opening quotation can end in an interruption. Keep the words
  // exactly as spoken and leave the following prose unattributed.
  // Split after wrapping so a full passage never loses a line to this recovery.
  if (everyoneAware && publicRoom && scope.boundedNotes && scope.contributions?.exchange) {
    for (const i of openings.reverse()) {
      if (segments.length >= MAX_PASSAGE_SEGMENTS) break;
      const part = segments[i];
      const speakerId = part.contributorId;
      if (
        !speakerId ||
        /[\r\n\u2028\u2029\\:\[\]{}<>\x60]/u.test(part.text.normalize("NFKC").replace(/(?<=\d):(?=\d)/gu, ""))
      )
        continue;
      const quote = firstSceneQuote(part.text);
      if (!quote || !/[.!?…—]["”]$/u.test(quote)) continue;
      if (/—["”]$/u.test(quote) && !/[\p{L}\p{N}]/u.test(quote.replace(emphasizedWord, ""))) continue;
      const rest = part.text.slice(quote.length);
      // Only the first complete quotation is evidence. An italicized stage
      // direction can separate it from prose just as a plain sentence can.
      if (!singleSpeakerWords(quote.replace(emphasizedWord, "$2"))) continue;
      if (!/^[ \t]+(?:\p{Lu}|\*\p{Lu}[^*"“”]*\*(?:[ \t]|$))/u.test(rest)) continue;
      const words = quote.slice(1, -1).trim();
      const readingBeat = splitParagraphBeat(i);
      segments.splice(
        i,
        1,
        { kind: "dialogue", speakerId, text: words, readingBeat },
        { kind: "narration", text: rest.trimStart(), readingBeat },
      );
    }
  }
  if (scope.kind === "room" && scope.boundedNotes) {
    // Layout and speaker prefixes can hide a private heading. A bare
    // heading has no safe end. Never infer an assessment from its prose.
    for (const part of segments) {
      if (part.kind !== "narration") continue;
      if (privateHeading.test(part.text.normalize("NFKC"))) return invalid;
      // A stray cue introducing a sentence or quote is layout only. Do
      // this after attribution so it cannot create speech or an invitation.
      // Inside an ordinary sentence the same text can be a literal sign.
      if (!publicRoom || !scope.planners?.length || part.actors || part.narratorOnly || !part.text.includes("[plan]"))
        continue;
      // A resident may restart mid-sentence in a later quote. Strip a
      // misplaced control only inside complete quotes in their contribution.
      const opening = part.contributorId && scope.planners.includes(part.contributorId) && firstSceneQuote(part.text);
      if (opening)
        part.text =
          opening +
          part.text
            .slice(opening.length)
            .replace(
              /^([ \t]+\p{Lu}[^"“”\\:\[\]\r\n\u2028\u2029]*[.!?…][ \t]+)("[^"“”\\\r\n]+"|“[^"“”\\\r\n]+”)/u,
              (_, lead: string, quote: string) =>
                lead + quote.replace(/([,:—–][ \t]*)\[plan\][ \t]+(?=[^"”\s])/gu, "$1"),
            );
      part.text = part.text
        .replace(/(["“]|[.!?…][ \t]+)\[plan\][ \t]+(?=\S)/gu, "$1")
        // Only remove a cue between complete quotes separated by stage directions.
        .replace(
          /^((?:(?:"[^"“”\\\r\n]+"|“[^"“”\\\r\n]+”)[ \t]+\*[^*"“”\r\n]+\*[ \t]+)+)\[plan\][ \t]+("[^"“”\\\r\n]+"|“[^"“”\\\r\n]+”)$/u,
          "$1$2",
        );
    }
  }
  // New requests offer a line per part. Older grouped results stay atomic.
  function passage(keep: unknown[]) {
    const commands: unknown[] = [];
    for (const [line, option] of sharedHours) {
      const at = (line.id ??= "hours-" + segments.indexOf(line));
      const id = "decision-" + at;
      line.shareAgenda = true;
      line.requires = [id];
      keep.push({
        id,
        for: ["player"],
        about: [option.actorId],
        class: "information",
        agenda: {
          actorId: option.actorId,
          kind: "told",
          time: option.time,
          ...(option.available && { available: true }),
        },
        source: [{ segment: at }],
      });
    }
    for (const { line, entries, remove, repair } of results) {
      const at = (line.id ??= "result-" + segments.indexOf(line));
      const source = [{ segment: at, perceive: { kind: "seen", by: ["player"] } }];
      const requires = (entries.length ? entries : [undefined]).map((replace, index) => {
        const id = "room-" + at + "-" + index;
        keep.push({
          id,
          for: "room",
          roomResult: true,
          source,
          ...(replace && { replace }),
          ...((remove || index > 0) && { retire: "ended" }),
        });
        return id;
      });
      if (repair) {
        const id = "repair-" + at;
        commands.push({
          id,
          type: "circumstance",
          at,
          source,
          requires,
          conditions: [{ id: repair, clear: entries.length > 1 }],
        });
        line.requires = [id];
      } else line.requires = requires;
    }
    return { segments, ...(keep.length && { keep }), ...(commands.length && { commands }) };
  }
  // Build notes after caption recovery so citations address the final Episode order.
  function disclosures(batch: unknown[]) {
    const notes: unknown[] = [];
    for (const [owner, marked] of markedWishes) {
      if (!marked) continue;
      const { line, ref } = marked;
      if (
        ref !== "new" &&
        (wishOutcomes?.[ref] !== owner || batch.some((item) => fulfillment.safeParse(item).data?.fulfilled === ref))
      )
        continue;
      notes.push(sharedWish(line, owner, ref, marked.goal));
    }
    return notes;
  }
  function sharedWish(line: (typeof segments)[number], owner: string, ref: string, text = line.text) {
    line.id = "reaction-" + (segments.indexOf(line) + 1);
    return {
      class: "desire",
      owner,
      for: ref === "new" ? [owner, "player"] : ["player"],
      ...(ref !== "new" && { replace: ref }),
      about: [],
      current: true,
      text,
      source: [{ segment: line.id }],
      independent: true,
    };
  }
  const header = /^\s+\[memories\][ \t]*:/iu.exec(trailer);
  // An isolated stage direction isn't evidence. It needn't invalidate an
  // independent assessment grounded in the preceding public exchange.
  const detachedAside =
    aside &&
    !movement &&
    !reservedControl.test(aside[0].normalize("NFKC")) &&
    !/[:\[\]{}<>]|^(?:plan|meet)\b/iu.test(aside[1].normalize("NFKC").trim()) &&
    publicRoom &&
    everyoneAware &&
    scope.boundedNotes &&
    scope.contributions?.exchange;
  if (header && allowReaction && scope.kind === "room" && !scope.privateGuidance && (body === prose || detachedAside)) {
    const content = header ? trailer.slice(header[0].length).trim() : "";
    const wrapper =
      content.startsWith("[") && content.endsWith("]") ? parseSceneObject('{"rows":' + content + "}") : undefined;
    const notes =
      wrapper && Object.keys(wrapper).length === 1 ? wrapper.rows : content ? [parseSceneObject(content)] : [];
    const batch = notes;
    if (
      scope.contributions?.exchange &&
      Array.isArray(wrapper?.rows) &&
      wrapper.rows.length === 0 &&
      Object.keys(wrapper).length === 1
    )
      return { value: passage(disclosures([])) };
    if (Array.isArray(batch) && batch.length <= (scope.contributions ? 8 : 1)) {
      // Only a single public utterance can use the player's name in place of the ID.
      const speechName =
        publicRoom &&
        everyoneAware &&
        player?.unique &&
        scope.boundedNotes &&
        scope.contributions?.exchange &&
        scope.contributions.words === 1 &&
        !scope.contributions.attempt
          ? player.name
          : undefined;
      const pairs = new Set<string>();
      const keep = batch.flatMap<unknown>((raw) => {
        const share = !scope.inlineWishes && scope.wishSpeakers && disclosure.safeParse(raw).data;
        if (share && publicRoom && everyoneAware && scope.wishSpeakers?.includes(share.owner)) {
          const { owner, shared } = share;
          const existing = shared !== "new";
          if (existing && wishOutcomes?.[shared] !== owner) return [];
          const lines = segments.filter((s) => s.kind === "dialogue" && s.speakerId === owner && !s.narratorOnly);
          // Never guess which words to save, or treat the same line as two separate goals.
          if (
            lines.length !== 1 ||
            segments.some((s) => s.contributorId === owner) ||
            batch.some((item) => item !== raw && disclosure.safeParse(item).data?.owner === owner)
          )
            return [];
          if (existing && batch.some((item) => fulfillment.safeParse(item).data?.fulfilled === shared)) return [];
          const line = lines[0];
          // Another paragraph can contain the goal while this speaker only has a labelled invitation.
          if (share.quote !== undefined && (!share.quote || !line.text.includes(share.quote))) return [];
          return [sharedWish(line, owner, shared, share.quote)];
        }
        const result = wishOutcomes && fulfillment.safeParse(raw).data;
        if (result && wishOutcomes) {
          const { owner, fulfilled, also } = result;
          if (
            !everyoneAware ||
            !scope.actors.includes(owner) ||
            wishOutcomes[fulfilled] !== owner ||
            !scope.contributions ||
            pairs.has(fulfilled)
          )
            return [];
          const refs: unknown[] = [];
          for (const { by, via } of also ? [result, also] : [result]) {
            if (by === "player" && via === "words") {
              if (scope.contributions.words !== 1) return [];
              refs.push({ spoken: 1 });
            } else {
              const candidates = segments.filter(
                (s) =>
                  !s.narratorOnly &&
                  (via === "words"
                    ? s.kind === "dialogue" && s.speakerId === by
                    : s.kind === "narration" && s.actors?.length === 1 && s.actors[0] === by),
              );
              if (candidates.length !== 1) return [];
              const line = candidates[0];
              line.id = "reaction-" + (segments.indexOf(line) + 1);
              refs.push({ segment: line.id, ...(via === "deed" && { perceive: { kind: "seen", by: [owner] } }) });
            }
          }
          pairs.add(fulfilled);
          return [
            {
              class: "desire",
              for: [owner],
              owner,
              replace: fulfilled,
              retire: "fulfilled",
              independent: true,
              source: refs,
            },
          ];
        }
        const data = reaction.safeParse(raw).data;
        // Older exchanges and mixed speech/Do distinguish a player's words by
        // omission. A new group speech turn must identify the subject explicitly.
        if (!data || (scope.contributions?.exchange === "named" && !data.about)) return [];
        const { owner, about: subject = "player", seen, spoken, perspective } = data;
        const about = subject.toLowerCase() === speechName?.toLowerCase() ? "player" : subject;
        const resident = (id: string) => !id.startsWith(NPC_PREFIX) && scope.actors.includes(id);
        const key = JSON.stringify([owner, about]);
        if (!resident(owner) || owner === about || (about !== "player" && !resident(about)) || pairs.has(key))
          return [];
        if (!scope.contributions && (seen || spoken || about !== "player")) return [];
        const words = scope.contributions?.words ?? 1;
        const line = seen ? segments[seen - 1] : undefined;
        let evidence = line ? [line] : [];
        if (scope.boundedNotes) {
          if (seen || spoken || !scope.contributions) return [];
          // With speech alone, naming the player and omitting the subject
          // identify the same utterance. On a mixed turn the ID means a deed.
          if (data.about !== undefined && (about !== "player" || scope.contributions.attempt)) {
            // A mixed caption identifies the storyteller's focus, not the
            // performer of every gesture or the speaker of every quotation.
            evidence = segments.filter(
              (s) => !s.narratorOnly && (s.kind === "dialogue" ? s.speakerId === about : s.actors?.[0] === about),
            );
            // One private judgment can be about a whole exchange. Bind all of
            // the subject's explicit contributions, never a guessed best one.
            const limit = scope.contributions.exchange && about !== "player" ? 8 : 1;
            if (!evidence.length || evidence.length > limit) return [];
          } else if (words !== 1) return [];
        } else if (seen) {
          if (spoken || !line || line.narratorOnly || (about === "player" && !scope.contributions?.attempt)) return [];
          if (line.kind === "dialogue" ? line.speakerId !== about : line.actors?.[0] !== about) return [];
        } else if (about !== "player" || (spoken ? spoken > words : words !== 1)) return [];
        pairs.add(key);
        const source = evidence.length
          ? evidence.map((part) => {
              part.id = "reaction-" + (segments.indexOf(part) + 1);
              return {
                segment: part.id,
                ...(part.kind === "narration" && { perceive: { kind: "seen", by: [owner] } }),
              };
            })
          : [{ spoken: spoken ?? 1 }];
        return personalMemories({ owner, about, perspective, source }, undefined, []) ?? [];
      });
      keep.push(...disclosures(batch));
      if (keep.length) return { value: passage(keep) };
    }
  }
  const shared = !trailer && !suffix ? disclosures([]) : [];
  return {
    value: passage(shared),
    ...((removedNotes || suffix) && {
      repaired: true as const,
      issue: movement && !notes ? ("invalid_action_option" as const) : ("invalid_private_record" as const),
    }),
  };
}
