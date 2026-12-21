import { z } from "zod";
import type { VenueScene } from "../models/scene-model.js";
import { MAX_NARRATION_SEGMENTS, MAX_PASSAGE_SEGMENTS, NARRATION_SEGMENT_CHARACTERS } from "./narration-contract.js";
import { NPC_PREFIX } from "./places.js";
import { personalMemories, singleSpeakerWords } from "./scene-writer-beats.js";
import { parseSceneObject } from "./scene-json-syntax.js";
import { contactPosition } from "./venue-contact.js";
import { MODEL_JSON_MAX_CHARACTERS, readModelJsonObject } from "./json-reply.js";

export type ScenePassage = {
  kind: "room" | "doorway" | "voice";
  actors: string[];
  privateGuidance?: true;
  /** Only new requests reserve a complete caption line for public words. */
  publicLines?: true;
  /** A named resident may invite planning. This never establishes terms or consent. */
  planners?: string[];
  /** A complete single-line record delimits private assessments on new public turns. */
  boundedNotes?: true;
  meetLocal?: true;
  privateReply?: true;
  contributions?: { words: number; attempt: boolean; linked?: true; exchange?: true };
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
  const privateGuidance = actors.length
    ? submission.length > 0 && submission.every((part) => part.kind === "private")
    : submission.some((part) => part.kind === "private");
  return {
    kind: "room",
    actors,
    ...(privateGuidance && { privateGuidance: true }),
    ...(!privateGuidance && submission.some((row) => row.kind === "attempt") && { meetLocal: true as const }),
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
  return text.safeParse(singleSpeakerWords(raw)).data;
}

export const passageSpeakerLabel = (name: string) => /^[\p{L}\p{M}\p{N} .,’'-]+$/u.test(name);

const reaction = z
  .object({
    owner: z.string().min(1).max(200),
    warmth: z.enum(["warmer", "cooler"]).optional(),
    romance: z.enum(["grows", "fades", "eases", "unwelcome"]).optional(),
    about: z.string().min(1).max(200).optional(),
    seen: z.number().int().positive().optional(),
    spoken: z.number().int().positive().optional(),
  })
  .strict();

// A field name or value can identify broken formatting. Only a validated
// directed action below can turn that formatting into a saved change.
const relationshipLabels = new Set<string>([
  "warmth",
  "romance",
  ...reaction.shape.warmth.unwrap().options,
  ...reaction.shape.romance.unwrap().options,
]);

export function readScenePassage(
  content: string,
  scope: ScenePassage,
  resolveSpeaker?: (name: string, exact?: boolean) => string | undefined,
  allowReaction = false,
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
  // Markdown can wrap a complete private line. Keep it private, and give
  // displaced or decorated records no more authority than malformed records.
  const notes = scope.boundedNotes
    ? /\n[^\S\r\n]*\*{0,2}\[[^\S\r\n]*memories\b|[ \t]+\[memories\][ \t]*:/iu.exec(raw)
    : /\n[^\S\r\n]*\[[^\S\r\n]*memories\b|[ \t]+\[memories\][ \t]*:/iu.exec(raw);
  let prose = notes ? raw.slice(0, notes.index).trimEnd() : raw;
  let trailer = notes ? raw.slice(notes.index) : "";
  // The shape of a final assessment can identify private data even when
  // its label is wrong. Only the exact requested label can authorize a score.
  function splitAssessment(value: string) {
    const footer = /\n[ \t]*\[[a-z]+\]:[ \t]*(\[.*\])$/iu.exec(value);
    const data = footer && parseSceneObject('{"rows":' + footer[1] + "}");
    const rows = data && Object.keys(data).length === 1 && z.array(reaction).max(8).safeParse(data.rows).data;
    if (
      footer &&
      rows &&
      rows.every(
        (row) =>
          (row.warmth || row.romance) &&
          scope.actors.includes(row.owner) &&
          (!row.about || row.about === "player" || scope.actors.includes(row.about)),
      )
    )
      return value.slice(0, footer.index).trimEnd();
  }
  if (!notes && scope.boundedNotes && allowReaction && scope.contributions?.exchange)
    prose = splitAssessment(raw) ?? raw;
  // Old requests reserved the entire tail. A new single-line assessment can
  // end before the story does. Resume only at unambiguous public boundaries.
  if (scope.boundedNotes && trailer) {
    const lines = trailer.trim().split(/\r?\n/u);
    const decorated = /^(\*{1,2})(\[memories\]:[ \t]*\[.*\])\1$/u.exec(lines[0]);
    if (decorated) lines[0] = decorated[2];
    const onlyRecords = lines.every((line) => {
      const entry = /^\[memories\]:[ \t]*(\{.*\}|\[.*\])$/u.exec(line.trim());
      const wrapper = entry && parseSceneObject('{"entry":' + entry[1] + "}");
      return wrapper && Object.keys(wrapper).length === 1;
    });
    if (onlyRecords && allowReaction && scope.contributions?.exchange) {
      // Two adjacent assessments have no scoring authority. A private object must be keyed by this cast.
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
      } else if (
        scope.kind === "room" &&
        scope.publicLines &&
        !scope.privateGuidance &&
        !scope.privateReply &&
        lines.length === 1
      ) {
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
        // A caption can mask another private list in the middle of the story.
        if (!trailer && /\[\s*"/u.test(prose.normalize("NFKC"))) return invalid;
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
        !z.array(reaction).max(8).safeParse(data.rows).success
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
  // A separate trailing bracketed aside has no public or mechanical authority.
  // Never strip a speaker label, quoted line, or a block between paragraphs.
  const movement = /\n[ \t]*\[move\b[^\r\n\[\]]*\]$/iu.exec(prose);
  const aside = scope.kind === "room" && /\n[ \t]*\r?\n[ \t]*\[([^\r\n\u2028\u2029\[\]{}<>"“”‘']+)\]$/u.exec(prose);
  if (!movement && aside && aside[1].includes(":")) {
    const label = aside[1].split(":", 1)[0].trim();
    // A shared first name can be a caption even when the directory cannot resolve it.
    if (!label.includes(" ") || !resolveSpeaker || resolveSpeaker(label)) return invalid;
  }
  const suffix = movement || aside;
  const body = suffix ? prose.slice(0, suffix.index).trimEnd() : prose;
  const captions =
    !scope.privateGuidance &&
    (scope.publicLines || scope.kind === "doorway" || scope.actors.some((id) => id.startsWith(NPC_PREFIX)));
  const linked =
    allowReaction && scope.kind === "room" && scope.contributions?.linked && !scope.privateGuidance && body === prose;
  const inline: z.infer<typeof reaction>[] = [];
  const paragraphs = body.split(/\r?\n\s*\r?\n|\r?\n(?=\[(?:impression\]:|[ \t]*action\b[^\]\r\n]*\](?::|(?=\s))))/u);
  const segments: {
    kind: "dialogue" | "narration";
    text: string;
    speakerId?: string;
    contributorId?: string;
    suggestsPlan?: true;
    narratorOnly?: boolean;
    actors?: string[];
    id?: string;
  }[] = [];
  for (const [index, paragraph] of paragraphs.entries()) {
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
    // The performer caused the reaction. The listener owns it. Bind the two at
    // this public paragraph only, before any wrapping or later dialogue.
    // An incomplete direction can be removed as formatting, but it cannot
    // identify the performer or authorize a relationship change.
    const direction = /^\[(action[ \t]+)?([^\]\s]+)[ \t]+->[ \t]+([^\]\s]+)[ \t]+([a-z]+)\](?::|(?=\s))/u.exec(
      paragraph,
    );
    if (scope.boundedNotes && direction) return invalid;
    if (direction && !direction[1]) {
      const known = (id: string) => scope.actors.includes(id) || scope.actors.includes(resolveSpeaker?.(id) ?? "");
      if (!linked || !known(direction[2]) || !known(direction[3]) || !relationshipLabels.has(direction[4]))
        return invalid;
    }
    const attribution = direction?.[1] ? direction : undefined;
    const actor = action?.[1] ?? (linked ? attribution?.[2] : undefined);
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
      .slice(
        action?.[0].length ?? direction?.[0].length ?? heading?.length ?? (impression ? "[impression]:".length : 0),
      )
      .trim();
    if (
      /\[(?:[^\]\r\n]*->|\s*(?:action|whisper|private|impression|memories|move)\b)/iu.test(remaining.normalize("NFKC"))
    )
      return invalid;
    if (/^\s*(?:\{|\[|\x60\x60\x60|<\/?(?:think|analysis)>)/imu.test(remaining)) return invalid;
    if (!remaining) return invalid;
    if (
      attribution &&
      linked &&
      performer &&
      remaining.length <= NARRATION_SEGMENT_CHARACTERS &&
      !remaining.includes("\n")
    ) {
      const [, , , owner, change] = attribution;
      const signal = reaction.safeParse({
        owner,
        about: performer,
        seen: segments.length + 1,
        ...(change === "warmer" || change === "cooler" ? { warmth: change } : { romance: change }),
      });
      if (
        signal.success &&
        owner !== performer &&
        scope.actors.includes(owner) &&
        !owner.startsWith(NPC_PREFIX) &&
        !performer.startsWith(NPC_PREFIX)
      )
        inline.push(signal.data);
      else performer = undefined;
    } else if (attribution) performer = undefined;
    const canSpeak = captions && !impression && remaining === paragraph.trim();
    // Identify the speaker only at original boundaries, never after wrapping.
    const lines = canSpeak && scope.publicLines ? remaining.split(/\r?\n/u) : [remaining];
    // Keep wrapped narration together. A newline alone must not use another saved line.
    let local: string[] = [];
    let contributorId: string | undefined;
    let localPlan = false;
    for (const rawLine of lines) {
      // Strip the UI cue only at a real caption. The invitation can accompany a gesture.
      const invitation = canSpeak && scope.planners && /^([^:\r\n]+):[ \t]*\[plan\][ \t]+(\S.*)$/u.exec(rawLine.trim());
      const inviter = invitation && passageSpeakerLabel(invitation[1]) && resolveSpeaker?.(invitation[1]);
      const line = invitation ? invitation[1] + ": " + invitation[2] : rawLine;
      const suggestsPlan = !!inviter && scope.planners?.includes(inviter);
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
        /[\[\]{}<>\x60]/u.test(words.normalize("NFKC")) ||
        words.replace(/(\*{1,2})[\p{L}\p{M}\p{N}’'-]+\1/gu, "").includes("*")
      ) {
        // A heading identifies a contribution, never the speaker of every quotation in it.
        const heading =
          scope.kind === "room" && canSpeak && scope.publicLines && /^([^:\r\n]+):[ \t]+\S/u.exec(line.trim());
        const author = heading && passageSpeakerLabel(heading[1]) && resolveSpeaker?.(heading[1]);
        if (heading && !flushLocal()) return limits;
        if (author && scope.actors.includes(author)) {
          contributorId = author;
          localPlan = suggestsPlan;
        } else if (!heading && scope.privateReply && !performer && !impression && /^["“]/u.test(line.trim()))
          contributorId = scope.actors[0];
        local.push(
          heading && author && scope.actors.includes(author)
            ? line
                .trim()
                .slice(heading[1].length + 1)
                .trimStart()
            : line,
        );
        continue;
      }
      if (!flushLocal() || segments.length >= MAX_PASSAGE_SEGMENTS) return limits;
      segments.push({ kind: "dialogue", speakerId, text: words, ...(suggestsPlan && { suggestsPlan: true as const }) });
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
  const header = /^\s+\[memories\][ \t]*:/iu.exec(trailer);
  if ((header || inline.length) && allowReaction && scope.kind === "room" && !scope.privateGuidance && body === prose) {
    const content = header ? trailer.slice(header[0].length).trim() : "";
    const wrapper =
      content.startsWith("[") && content.endsWith("]") ? parseSceneObject('{"rows":' + content + "}") : undefined;
    const notes =
      wrapper && Object.keys(wrapper).length === 1 ? wrapper.rows : content ? [parseSceneObject(content)] : [];
    const batch = Array.isArray(notes) ? [...inline, ...notes] : inline;
    if (
      scope.contributions?.exchange &&
      Array.isArray(wrapper?.rows) &&
      wrapper.rows.length === 0 &&
      Object.keys(wrapper).length === 1 &&
      !inline.length
    )
      return { value: { segments } };
    if (Array.isArray(batch) && batch.length <= (scope.contributions ? 8 : 1)) {
      const pairs = new Set<string>();
      const keep = batch.flatMap((raw) => {
        const data = reaction.safeParse(raw).data;
        if (!data || (!data.warmth && !data.romance)) return [];
        const { owner, about = "player", seen, spoken, warmth, romance } = data;
        const resident = (id: string) => !id.startsWith(NPC_PREFIX) && scope.actors.includes(id);
        const key = JSON.stringify([owner, about]);
        if (!resident(owner) || owner === about || (about !== "player" && !resident(about)) || pairs.has(key))
          return [];
        if (
          !scope.contributions &&
          (seen || spoken || about !== "player" || romance === "unwelcome" || romance === "eases")
        )
          return [];
        const words = scope.contributions?.words ?? 1;
        const line = seen ? segments[seen - 1] : undefined;
        let evidence = line ? [line] : [];
        if (scope.boundedNotes) {
          if (seen || spoken || !scope.contributions) return [];
          if (data.about !== undefined) {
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
        return personalMemories({ owner, about, warmth, romance, source }, undefined, []) ?? [];
      });
      if (keep.length) return { value: { segments, keep } };
    }
  }
  return {
    value: { segments },
    ...(body !== raw && {
      repaired: true as const,
      issue: movement && !notes ? ("invalid_action_option" as const) : ("invalid_private_record" as const),
    }),
  };
}
