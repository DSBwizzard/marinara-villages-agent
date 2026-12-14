import type { NarrationReadset } from "../models/narration-model.js";
import { MAX_NARRATION_SEGMENTS, NARRATION_SEGMENT_CHARACTERS, isSceneDecisionKeep } from "./narration-contract.js";
import { flatSceneBeats } from "./flat-scene-reply.js";
import { parseSceneObject } from "./scene-json-syntax.js";
import { readOrdinaryScene, sceneDoorwayActors } from "./ordinary-scene-reply.js";
import type { SceneReplyIssue } from "../../../shared/contracts/scene-failure-diagnostic.js";
import { publicWorkRoute } from "../../../shared/helpers/venue-work.js";
import { PROFESSOR_MARI_ID } from "../../../shared/helpers/professor-mari.js";
import { modelJsonWithinBounds, readModelJsonObject } from "./json-reply.js";

type Fields = Record<string, unknown>;

export const INVITATION_OUTCOMES = {
  move: ["move together", "stay here"],
  access: ["grant access", "keep closed"],
  plan: ["offer time", "leave open"],
} as const;

export function singleSpeakerWords(raw: string, allowParagraphs = false) {
  const words = raw.replace(/^(?:"([^"]+)"|“([^“”]+)”|‘([^‘]+)’)$/u, "$1$2$3");
  const normalized = words.normalize("NFKC");
  // Preserve times like 4:30, but never credit another speaker's label to this resident.
  if (
    /(?<!\d):|:(?!\d)/u.test(normalized) ||
    /[\r\n\u2028\u2029"“”‘{}\[\]<>*\x60]/u.test(allowParagraphs ? normalized.replace(/[\n\r]/gu, " ") : normalized)
  )
    return;
  return words;
}

// Bind the captured speaker and choice before handing the single line to the same
// authority, witness and settlement checks used by already admitted invitations.
function invitationReply(content: string, decision: NonNullable<NarrationReadset["focusedDecision"]>) {
  const match = /^\[([^\[\]\r\n]+)\](?=\s)/u.exec(content);
  if (!match) return null;
  const [yes, no] = INVITATION_OUTCOMES[decision.kind];
  const choice = match[1] === yes ? "agree" : match[1] === no ? "no agreement" : undefined;
  const body = content.slice(match[0].length).trim();
  const [answer, ...reaction] = decision.reply === "offer" ? body.split(/\r?\n/u) : [body];
  const text = singleSpeakerWords(answer.trim(), true);
  const prose = reaction.join("\n").trim();
  if (/[\[\]{}<>`]/u.test(prose.normalize("NFKC"))) return null;
  if (!choice || !text) return null;
  return {
    scene: [
      { choice, kind: "speech", who: decision.actorId, text },
      ...(prose ? [{ kind: "visible", text: prose }] : []),
    ],
  };
}

function residentCrossingText(
  readset: NarrationReadset,
  route: NonNullable<NarrationReadset["sceneCrossings"]>[number],
) {
  const known = !route.actorId.startsWith("npc:") || readset.metNpcIds?.includes(route.actorId);
  const name = known
    ? readset.source.scene.participants.find((person) => person.characterId === route.actorId)?.name
    : undefined;
  if (route.from !== readset.source.scene.zoneId && route.to === null) return "The doorway falls quiet.";
  const destination = readset.source.venue.zones?.find((zone) => zone.id === route.to)?.name;
  return (
    (name ?? "Someone") +
    (route.to === null ? " leaves." : destination ? " steps into " + destination + "." : " steps away.")
  );
}
const object = (value: unknown): value is Fields => !!value && typeof value === "object" && !Array.isArray(value);
const only = (value: Fields, keys: string[]) => Object.keys(value).every((key) => keys.includes(key));
const identifier = (value: unknown): value is string =>
  typeof value === "string" && !!value.trim() && value.length <= 200 && !/[\[\]{}!\r\n\u2028\u2029]/u.test(value);

// A detached Memory has no public evidence anchor. Only a personal annotation can stand alone.
export function personalMemories(
  value: unknown,
  who?: unknown,
  signalEntries?: unknown[],
  detachedOptional = false,
): Fields[] | null {
  if (value === undefined) return [];
  const notes = Array.isArray(value) ? value : [value];
  const result: Fields[] = [];
  for (const note of notes) {
    if (
      signalEntries &&
      object(note) &&
      (Object.hasOwn(note, "warmth") || Object.hasOwn(note, "romance")) &&
      only(note, ["owner", "about", "warmth", "romance", "source", "text"])
    ) {
      const { owner, about, warmth, romance, source } = note;
      const valid =
        identifier(owner) &&
        owner !== "player" &&
        identifier(about) &&
        owner !== about &&
        (warmth === undefined || warmth === "warmer" || warmth === "cooler") &&
        (romance === undefined || ["grows", "fades", "unwelcome", "eases"].includes(String(romance)));
      result.push({
        class: "perspective",
        owner,
        for: [owner],
        about: [about],
        current: true,
        independent: true,
        source:
          valid && Array.isArray(source)
            ? source.map((ref) => {
                const entry =
                  object(ref) && only(ref, ["segment"]) && typeof ref.segment === "number"
                    ? signalEntries[ref.segment - 1]
                    : undefined;
                return object(entry) && entry.kind === "visible"
                  ? { ...ref, perceive: { kind: "seen", by: [owner] } }
                  : ref;
              })
            : [],
        relationship: {
          ...(warmth && { impact: warmth === "warmer" ? "small-positive" : "small-negative" }),
          ...(romance && { romance }),
        },
      });
      continue;
    }
    if (
      detachedOptional &&
      object(note) &&
      typeof note.class === "string" &&
      !["perspective", "desire", "motivation", "viewpoint"].includes(note.class) &&
      !isSceneDecisionKeep(note) &&
      identifier(note.owner) &&
      note.owner !== "player" &&
      note.for === undefined &&
      only(note, ["class", "owner", "text", "source"])
    ) {
      result.push({ class: "perspective", owner: note.owner, for: [note.owner], source: [] });
      continue;
    }
    if (
      !object(note) ||
      !["perspective", "desire", "motivation", "viewpoint"].includes(String(note.class)) ||
      isSceneDecisionKeep(note) ||
      note.for === "room" ||
      note.text === null ||
      ["type", "kind", "choice", "terms", "command", "commands", "replace", "retire", "inscription"].some((key) =>
        Object.hasOwn(note, key),
      )
    )
      return null;
    // Hand malformed annotations to normal optional-effect validation without binding them to a nearby line.
    if (!only(note, ["class", "owner", "for", "about", "source", "text", "relationship", "current", "independent"])) {
      result.push({ class: note.class, source: [] });
      continue;
    }
    const holder = Array.isArray(note.for) && note.for.length === 1 ? note.for[0] : note.for;
    const owner = note.owner ?? who ?? holder;
    const validOwner = identifier(owner) && owner !== "player" && (holder === undefined || holder === owner);
    result.push({ ...note, owner, for: [owner], source: validOwner && Array.isArray(note.source) ? note.source : [] });
  }
  return result;
}

// A complete Scene can be followed by a private Memory frame. Consume both in full before settlement.
function readWriterFrames(content: string): Fields | null {
  if (!modelJsonWithinBounds(content)) return null;
  const whole = parseSceneObject(content);
  if (whole) return whole;
  let depth = 0;
  for (const match of content.matchAll(/"(?:[^"\\]|\\.)*"|[{}\[\]]/gu)) {
    if (match[0] === "{" || match[0] === "[") depth++;
    else if (match[0] === "}" || match[0] === "]") depth--;
    else continue;
    if (depth !== 0) continue;
    const end = match.index + 1;
    const scene = parseSceneObject(content.slice(0, end));
    if (!scene || !only(scene, ["beats"]) || !Array.isArray(scene.beats)) return null;
    const tail = content.slice(end).trim();
    // A writer can close the parent before the final member. Only restore its envelope.
    const frame = tail.replace(/^\]?\s*,\s*(?="memories"\s*:)/u, "{");
    if (!frame.startsWith("{") || !frame.endsWith("}")) return null;
    const notes = readModelJsonObject({ content: frame, finishReason: "stop" }).value;
    if (!notes || !only(notes, ["memories"]) || !Array.isArray(notes.memories)) return null;
    return { ...scene, memories: notes.memories };
  }
  return null;
}

/** The only extra frame an ordinary writer may emit is a separate optional Memory list. */
function readOrdinaryFrames(content: string): Fields | null {
  let depth = 0;
  for (const token of content.matchAll(/"(?:[^"\\]|\\.)*"|[{}\[\]]/gu)) {
    if (token[0] === "{" || token[0] === "[") depth++;
    else if (token[0] === "}" || token[0] === "]") depth--;
    else continue;
    if (depth !== 0) continue;
    const end = token.index + 1;
    const scene = parseSceneObject(content.slice(0, end));
    const notes = parseSceneObject(content.slice(end));
    return scene &&
      only(scene, ["scene"]) &&
      Array.isArray(scene.scene) &&
      notes &&
      only(notes, ["memories"]) &&
      Array.isArray(notes.memories)
      ? { ...scene, memories: notes.memories }
      : null;
  }
  return null;
}

export const sceneWriterRules =
  "Return one JSON object with scene, one ordered list. Each entry has kind and text. Use speech for words, visible for action or surroundings, and impression for private narration. " +
  "Name speakers and performers with who. Leave who out for surroundings. Use only what can be seen or heard from the current side. Write naturally in any length or order. Player Do is an attempt. " +
  "Attach an offered choice to the entry where it happens. A numbered choice can identify the speaker or crossing actor. Name who makes a deciding gesture. Supply terms only for new terms the choice requests.";

export const SCENE_PERSONAL_NOTE =
  'For a new personal perspective, optional "memories":[{"class":"desire","owner":"<actor ID>","text":"<motive>","source":["self"]}] goes alongside scene.';

export const SCENE_WRITER_FORMAT =
  'Scene format:\n{"scene":[{"kind":"visible","text":"The rain lets up."}]}\n' +
  'With a present speaker: {"scene":[{"kind":"speech","who":"<speaker ID>","text":"Tea?"},{"kind":"visible","text":"A cup rattles on its saucer."}]}\n' +
  'For directed speech use to:"listener ID" or whisper:"recipient ID".';

export function writerObjectText(content: string): string {
  return content.trim().replace(/^\x60{3}(?:json)?[ \t]*\r?\n([^]*?)\r?\n\x60{3}$/iu, "$1");
}

export function quietSceneOpening(content: string, writer: NarrationReadset["writerBeats"]): boolean {
  const text = writerObjectText(content);
  const reply = modelJsonWithinBounds(text) && parseSceneObject(text);
  const key = writer === 5 ? "scene" : "beats";
  return !!reply && only(reply, [key]) && Array.isArray(reply[key]) && reply[key].length === 0;
}

/** Translate ordered parts to the existing per-part validators. No prose selects an action. */
export function* sceneWriterParts(
  content: string,
  readset: NarrationReadset,
  identify: (name: string) => string | undefined,
  shortCaption: (name: string) => string | undefined,
  onParagraphs: (text: string, starts: number[]) => void,
  positionAtBeat: (id: string) => string,
  recordScenery: (explicitView: boolean) => void,
  joinAtPart: (id: string, profile: Fields | undefined, channel: string) => boolean,
  onlyAudibleSpeaker: () => string | undefined,
  skipWitnessEcho: () => void,
  omit: (issue: SceneReplyIssue) => void,
): Generator<string[], boolean | SceneReplyIssue> {
  const flatReply = readset.writerBeats === 5;
  const splitView = !!readset.finalResidentCrossings && sceneDoorwayActors(readset).size > 0;
  const ordered = flatReply || readset.writerBeats === 4;
  const ordinaryProse = readset.proseSceneReply && !content.trimStart().startsWith("{");
  let reply: Fields | null =
    flatReply &&
    (readset.focusedDecision?.reply === "outcome" ||
      (readset.focusedDecision?.kind === "plan" && readset.focusedDecision.reply === "offer"))
      ? invitationReply(content, readset.focusedDecision)
      : ordinaryProse
        ? readOrdinaryScene(
            content,
            readset,
            identify,
            (route) => residentCrossingText(readset, route),
            omit,
            shortCaption,
          )
        : ordered
          ? modelJsonWithinBounds(content)
            ? (parseSceneObject(content) ?? (readset.readableOrdinaryReply ? readOrdinaryFrames(content) : null))
            : null
          : readWriterFrames(content);
  if (!reply) return false;
  // Mari is the only speaker. The field names fix the order around the tutorial.
  // Saved requests with a scene array still use their original explicit boundary.
  if (
    flatReply &&
    readset.visitorIntroductionFarewell === 2 &&
    readset.source.scene.visitorIntroduction &&
    only(reply, ["arrival", "greeting", "farewell"])
  ) {
    const { arrival, greeting, farewell } = reply;
    if (typeof greeting !== "string" || !greeting.trim()) return false;
    const speech = { kind: "speech", who: PROFESSOR_MARI_ID };
    reply = {
      scene: [
        ...(typeof arrival === "string" && arrival.trim() && arrival.length <= NARRATION_SEGMENT_CHARACTERS
          ? [{ kind: "visible", text: arrival }]
          : []),
        { ...speech, text: greeting },
        ...(typeof farewell === "string" && farewell.trim() && farewell.length <= NARRATION_SEGMENT_CHARACTERS
          ? [{ ...speech, text: farewell, choice: "farewell" }]
          : []),
      ],
    };
  }
  // Spontaneous openings have no effects or inter-entry dependencies. Keep only
  // independently public entries. Never convert private or unlisted speech to scenery.
  if (flatReply && readset.villagerOpening && only(reply, ["scene"]) && Array.isArray(reply.scene)) {
    if (reply.scene.length > MAX_NARRATION_SEGMENTS) return false;
    const present = (id: unknown) => identifier(id) && readset.source.scene.activeIds.includes(identify(id) ?? "");
    const scene = reply.scene.filter(
      (row) =>
        object(row) &&
        only(row, ["kind", "text", "who", "actors"]) &&
        typeof row.text === "string" &&
        row.text.trim() &&
        row.text.length <= NARRATION_SEGMENT_CHARACTERS &&
        ((row.kind === "speech" && present(row.who) && row.actors === undefined) ||
          (row.kind === "visible" &&
            (row.who === undefined || present(row.who)) &&
            (row.actors === undefined ||
              (row.who === undefined &&
                Array.isArray(row.actors) &&
                row.actors.length > 0 &&
                row.actors.length <= 32 &&
                row.actors.every(present))))),
    );
    if (scene.length !== reply.scene.length) omit("invalid_action_option");
    reply = { scene };
  }
  const wireBeats = flatReply
    ? flatSceneBeats(reply, readset)
    : only(reply, ["beats", "memories"]) && Array.isArray(reply.beats)
      ? reply.beats
      : null;
  if (!wireBeats?.length) return false;
  // Older structured forms can still express a final route. Give them the same audience and authority.
  if (readset.finalResidentCrossings && !ordinaryProse) {
    const lastProse = wireBeats.findLastIndex((beat) => !object(beat) || !Object.hasOwn(beat, "cross"));
    const routes = new Map<number, NonNullable<NarrationReadset["sceneCrossings"]>[number]>();
    const offset = readset.sceneSpeechActions?.length ?? 0;
    for (const [index, beat] of wireBeats.entries()) {
      if (!object(beat) || !Number.isSafeInteger(beat.cross)) continue;
      const route = readset.sceneCrossings?.[Number(beat.cross) - offset - 1];
      if (route && !route.after) routes.set(index, route);
    }
    for (let index = wireBeats.length - 1; index >= 0; index--) {
      const beat = wireBeats[index];
      if (!object(beat) || !Object.hasOwn(beat, "cross")) continue;
      const route = routes.get(index);
      if (
        index > lastProse &&
        route &&
        Array.isArray(beat.parts) &&
        beat.parts.length === 1 &&
        [...routes.values()].filter((entry) => entry.actorId === route.actorId).length === 1
      )
        beat.parts = [{ visible: residentCrossingText(readset, route) }];
      else {
        wireBeats[index] = { ignoredWitnessEcho: true, parts: [] };
        omit("invalid_action_option");
      }
    }
  }
  const memoryEntries =
    ordinaryProse && readset.personalSceneNotes === "protected"
      ? undefined
      : ordinaryProse && Array.isArray(reply.memories)
        ? reply.memories.flatMap((note) => {
            if (
              object(note) &&
              personalMemories(note, undefined, reply.scene as unknown[], readset.personalSceneNotes === "optional")
            )
              return [note];
            omit("invalid_private_record");
            return [];
          })
        : reply.memories;
  const memories = personalMemories(
    memoryEntries,
    undefined,
    readset.personalSceneNotes && Array.isArray(reply.scene) ? reply.scene : undefined,
    !!readset.sceneReplyContract && readset.personalSceneNotes === "optional",
  );
  if (!memories || memories.length > 32) return false;
  let count = 0;
  const roomReplacements = new Map<string, string>();
  const actorId = (name: unknown) => {
    if (!identifier(name)) return undefined;
    return (
      identify(name) ??
      (/^new:[A-Za-z0-9_.:-]+$/u.test(name) || readset.npcCandidates.some(({ npc }) => npc.id === name)
        ? name
        : undefined)
    );
  };
  if (wireBeats.length > MAX_NARRATION_SEGMENTS) return false;
  // Admitted replies use the shape they were originally asked to write. Normalize only their structure here.
  const flat = readset.writerBeats === 2;
  const beats = flat
    ? wireBeats.map((row: unknown) => {
        if (!object(row)) return null;
        const { who, ...part } = row;
        return { who, parts: [part] };
      })
    : wireBeats;
  const enforcement = readset.automaticTrespass === 2 ? encounterEnforcement(beats, readset, actorId) : undefined;
  for (let beat of beats) {
    if (flatReply && object(beat) && beat.ignoredWitnessEcho === true) {
      skipWitnessEcho();
      continue;
    }
    if (
      !ordered &&
      readset.localNpcBeats &&
      object(beat) &&
      beat.choice === "npc.admit" &&
      only(beat, ["who", "parts", "choice", "terms"]) &&
      object(beat.terms)
    ) {
      const { choice: _choice, terms, ...rest } = beat;
      beat = { ...rest, arrival: terms };
    }
    if (
      !object(beat) ||
      !only(beat, [
        "who",
        "parts",
        "to",
        ...(ordered
          ? ["cross", ...(flatReply && readset.readableOrdinaryReply ? ["inferSpeaker"] : [])]
          : ["keep", ...(readset.localNpcBeats ? ["arrival"] : [])]),
      ]) ||
      !Array.isArray(beat.parts) ||
      !beat.parts.length
    )
      return false;
    const route =
      ordered && typeof beat.cross === "number" && Number.isSafeInteger(beat.cross) && beat.cross > 0
        ? readset.sceneCrossings?.[beat.cross - (readset.sceneSpeechActions?.length ?? 0) - 1]
        : undefined;
    if (
      beat.cross !== undefined &&
      (!route || object(beat.who) || !object(beat.parts[0]) || !Object.hasOwn(beat.parts[0], "visible"))
    )
      return false;
    if (beat.arrival !== undefined && !object(beat.arrival)) return false;
    const profile = ordered
      ? object(beat.who)
        ? beat.who
        : undefined
      : object(beat.arrival)
        ? beat.arrival
        : undefined;
    if (
      profile &&
      (!readset.localNpcBeats ||
        !identifier(profile.name) ||
        !only(profile, ["name", "label", "characterization", "appearance", "firstContact"]))
    )
      return false;
    const matched = ordered && profile ? readset.npcCandidates.filter(({ npc }) => npc.name === profile.name) : [];
    if (matched.length > 1 || (matched.length && matched[0]!.npc.label !== profile!.label)) return false;
    const captured = ordered && profile ? identify(profile.name as string) : undefined;
    if (captured && !(captured.startsWith("npc:") || captured.startsWith("new:"))) return false;
    if (captured && matched.length && captured !== matched[0]!.npc.id) return false;
    if (profile?.firstContact !== undefined && (matched.length || captured)) return false;
    let name: unknown =
      profile && ordered
        ? (matched[0]?.npc.id ?? captured ?? "new:appearance-" + (count + 1))
        : (beat.who ?? (profile === undefined ? undefined : "new:appearance-" + (count + 1)));
    if (ordered) {
      // A selected route or numbered decision already names its actor. Scope that identity to this beat.
      const owners = new Set<string>(route ? [route.actorId] : []);
      for (const part of beat.parts) {
        if (!object(part)) continue;
        const choice = part.choice;
        const number =
          typeof choice === "number"
            ? choice
            : typeof choice === "string"
              ? /^(?:trip )?([1-9]\d*)$/u.exec(choice)?.[1]
              : undefined;
        const option = number === undefined ? undefined : readset.sceneSpeechActions?.[Number(number) - 1]?.actorId;
        const proposal = typeof choice === "string" && /^proposal ([1-9]\d*) /u.exec(choice);
        const slot =
          choice === "agenda" && object(part.terms) && typeof part.terms.slot === "number"
            ? readset.agendaOptions?.[part.terms.slot - 1]
            : undefined;
        let owner =
          option ??
          slot?.actorId ??
          (proposal ? readset.pendingProposals?.[Number(proposal[1]) - 1]?.actor : undefined);
        if (choice === "remember") owner = readset.requestedMemory?.recipientId;
        if (choice === "farewell" && readset.visitorIntroductionFarewell === 2) owner = PROFESSOR_MARI_ID;
        if (choice === "bedroom" && readset.bedroomChoices?.length === 1) owner = readset.bedroomChoices[0]!.actor;
        if (
          choice === "agenda" &&
          name === undefined &&
          object(part.terms) &&
          part.terms.available &&
          readset.agendaAvailability
        ) {
          const owners = Object.keys(readset.agendaAvailability);
          if (owners.length === 1) owner = owners[0];
        }
        if (owner) owners.add(owner);
      }
      if (owners.size > 1) return false;
      const [owner] = owners;
      if (owner && name !== undefined && actorId(name) !== owner) return false;
      name ??= owner;
    }
    if (
      beat.arrival !== undefined &&
      (!identifier(name) ||
        !name.startsWith("new:") ||
        !object(beat.arrival) ||
        !only(beat.arrival, ["name", "label", "characterization", "appearance", "firstContact"]) ||
        !identifier(beat.arrival.name))
    )
      return false;
    if (beat.to !== undefined && (!actorId(beat.to) || !beat.parts.some((p) => object(p) && Object.hasOwn(p, "words"))))
      return false;
    let firstPart = true;
    const roomResults: string[] = [];
    const personal = personalMemories(beat.keep, actorId(name));
    if (!personal || memories.length + personal.length > 32) return false;
    memories.push(...personal);
    if (!count || !beat.parts.every((part) => object(part) && part.aside === true)) yield ["[beat]"];
    // When both channels are explicitly supplied, preserve their written order and scope delivery to speech.
    const orderedParts = beat.parts.flatMap((part: unknown): unknown[] => {
      if (
        !object(part) ||
        !Object.hasOwn(part, "visible") ||
        !Object.hasOwn(part, "words") ||
        !only(part, ["visible", "words", "to", "whisper", "shout", "aside"])
      )
        return [part];
      const { visible, words, ...delivery } = part;
      return Object.keys(part)
        .filter((k) => k === "visible" || k === "words")
        .map((k) => (k === "visible" ? { visible } : { words, ...delivery }));
    });
    for (let part of orderedParts) {
      const encounterResponse = part === enforcement;
      if (object(part) && Object.hasOwn(part, "words") && beat.to !== undefined) {
        if (part.whisper !== undefined || (part.to !== undefined && actorId(part.to) !== actorId(beat.to)))
          return false;
        part = { ...part, to: beat.to };
      }
      if (
        !ordered &&
        object(part) &&
        Object.hasOwn(part, "keep") &&
        (Object.hasOwn(part, "private") || only(part, ["keep"]))
      ) {
        const personal = personalMemories(part.keep, actorId(name));
        if (!personal || memories.length + personal.length > 32) return false;
        memories.push(...personal);
        const { keep: _keep, ...prose } = part;
        if (!Object.keys(prose).length) continue;
        part = prose;
      }
      const crossingIndex =
        !ordered &&
        readset.sceneCrossings &&
        object(part) &&
        typeof part.choice === "string" &&
        /^cross ([1-9]\d*)$/u.exec(part.choice);
      const crossing =
        firstPart && route ? route : crossingIndex ? readset.sceneCrossings?.[Number(crossingIndex[1]) - 1] : undefined;
      const inferred = beat.inferSpeaker === true ? onlyAudibleSpeaker() : undefined;
      if (beat.inferSpeaker === true && !inferred) {
        if (!ordinaryProse) return "unknown_speaker";
        omit("unknown_speaker");
        return count > 0;
      }
      const who = actorId(name === undefined ? (crossing?.actorId ?? inferred) : name);
      if (name !== undefined && (!who || !identifier(who))) return "unknown_speaker";
      if (++count > MAX_NARRATION_SEGMENTS || !object(part)) return false;
      if (ordered && part.choice === "npc.admit") return false;
      if (crossing && ordered) {
        if (part.choice !== undefined || part.terms !== undefined) return false;
        part = { ...part, choice: "cross " + beat.cross };
      }
      if (!object(part)) return false;
      if (crossing && (who !== crossing.actorId || positionAtBeat(who) !== crossing.from)) {
        if (!ordinaryProse && !readset.finalResidentCrossings) return false;
        omit("invalid_action_option");
        if (readset.finalResidentCrossings) continue;
        return count > 1;
      }
      const authoredPart = part;
      const channels = ["words", "visible", "private", ...(readset.lastingRoomBeats ? ["room"] : [])].filter((key) =>
        Object.hasOwn(authoredPart, key),
      );
      if (channels.length !== 1) return false;
      const channel = channels[0]!;
      if (splitView && channel === "visible" && !crossing && !who && !authoredPart.actors) {
        omit("missing_entrance_viewpoint");
        skipWitnessEcho();
        continue;
      }
      if (ordinaryProse && who && !crossing && !positionAtBeat(who)) {
        omit("unknown_speaker");
        return count > 1;
      }
      if (
        (ordinaryProse || splitView) &&
        who &&
        !crossing &&
        channel === "visible" &&
        positionAtBeat(who) !== positionAtBeat("player")
      ) {
        if (part.choice !== undefined) return "invalid_dialogue_tag";
        // Unseen gestures cannot become player playback or evidence. Keep later audible speech.
        if (readset.finalResidentCrossings) omit("missing_entrance_viewpoint");
        skipWitnessEcho();
        continue;
      }
      if (
        ordinaryProse &&
        part.whisper !== undefined &&
        who &&
        ((positionAtBeat(who) !== positionAtBeat("player") && part.whisper === "player") ||
          positionAtBeat(who) !== positionAtBeat(String(part.whisper)))
      ) {
        omit("invalid_dialogue_tag");
        if (readset.finalResidentCrossings) {
          skipWitnessEcho();
          continue;
        }
        return count > 1;
      }
      if (
        flatReply &&
        channel === "visible" &&
        !who &&
        authoredPart.actors === undefined &&
        authoredPart.choice === undefined
      )
        recordScenery(authoredPart.view === "scene");
      const roomId = ordered && channel === "room" ? "room-result-" + count : undefined;
      if (roomId) {
        roomResults.push(roomId);
        if (typeof part.replace === "string") roomReplacements.set(roomId, part.replace);
      }
      let linkedRooms: string[] = [];
      if (ordered && part.choice === "circumstance" && object(part.terms) && Array.isArray(part.terms.conditions)) {
        const conditions = part.terms.conditions;
        if (conditions.some((condition) => !object(condition) || Object.hasOwn(condition, "roomKeeps"))) return false;
        if (!part.terms.situation && conditions.length === 1 && conditions[0].clear === true) {
          const repair = readset.repairs.find((row) => row.id === conditions[0].id);
          linkedRooms = [...roomReplacements]
            .filter(([, replace]) => repair?.entries.includes(replace))
            .map(([id]) => id);
        } else if (part.terms.situation && roomResults.length) {
          const restricted = conditions.filter(
            (condition) => !condition.id && condition.restriction === "ordinary-use",
          );
          // One physical incident can damage several entries. The enclosing beat supplies the link.
          if (restricted.length > 1) return false;
          if (restricted.length) {
            linkedRooms = [...roomResults];
            const terms = {
              ...part.terms,
              conditions: conditions.map((condition) =>
                condition === restricted[0] ? { ...condition, roomKeeps: linkedRooms } : condition,
              ),
            };
            part = { ...part, terms };
          }
        }
      }
      if (!object(part)) return false;
      if (firstPart && readset.localNpcBeats && name !== undefined && part.choice !== "npc.admit") {
        const newProfile = ordered && (matched.length || captured) ? undefined : profile;
        if (!who || !joinAtPart(who, newProfile, channel)) return false;
      } else if (firstPart && beat.arrival !== undefined) return false;
      firstPart = false;
      // An unseen gesture cannot display a sprite. A self-sourced motive has its own evidence either way.
      if (
        channel === "visible" &&
        who &&
        positionAtBeat(who) !== positionAtBeat("player") &&
        only(part, ["visible", "cue", "keep"])
      ) {
        const notes = part.keep === undefined ? [] : Array.isArray(part.keep) ? part.keep : [part.keep];
        const personal = notes.every(
          (note) => object(note) && Array.isArray(note.source) && note.source.length === 1 && note.source[0] === "self",
        )
          ? personalMemories(notes, who)
          : null;
        if (personal) {
          if (memories.length + personal.length > 32) return false;
          memories.push(...personal);
          part = { visible: part.visible };
        }
      }
      if (!object(part)) return false;
      const raw = part[channel];
      if (typeof raw !== "string" || !raw.trim() || raw.length > NARRATION_SEGMENT_CHARACTERS) return false;
      const multiline = raw.replace(/\r\n|[\r\u2028\u2029]/gu, "\n");
      const starts: number[] = [];
      if (/^\s*\n[ \t]*\n/u.test(multiline)) starts.push(0);
      let prose = "";
      for (const paragraph of multiline.trim().split(/\n(?:[ \t]*\n)+/u)) {
        if (prose) {
          prose += " ";
          starts.push(prose.length);
        }
        prose += paragraph.trim().replace(/[ \t]*\n[ \t]*/gu, " ");
      }
      if (/\n[ \t]*\n\s*$/u.test(multiline)) starts.push(prose.length);
      if (starts.length) onParagraphs(prose, starts);
      const actors =
        part.actors === undefined ? undefined : Array.isArray(part.actors) ? part.actors.map(actorId) : null;
      if (
        actors === null ||
        actors?.some((id) => !id || !identifier(id)) ||
        (actors &&
          (who ||
            !actors.length ||
            actors.length > 32 ||
            !Object.hasOwn(part, "visible") ||
            part.choice !== undefined ||
            part.view !== undefined))
      )
        return false;
      const recipientField = Object.hasOwn(part, "whisper") ? "whisper" : Object.hasOwn(part, "to") ? "to" : undefined;
      const recipient = recipientField && actorId(part[recipientField]);
      if (recipientField && !recipient) return "unknown_speaker";
      const result = writerPart(
        recipientField ? { ...part, [recipientField]: recipient } : part,
        who,
        readset,
        channel === "room" ? "visible" : channel,
        prose,
        actors as string[] | undefined,
        encounterResponse,
        crossing,
        roomId,
        linkedRooms,
      );
      if (!result) return false;
      yield result;
    }
    if (firstPart && beat.arrival !== undefined) return false;
  }
  if (!count) return false;
  if (memories.length && readset.personalSceneNotes !== "protected")
    yield memories.map(
      (note) => "[keep]: " + JSON.stringify(readset.personalSceneNotes ? { ...note, independent: true } : note),
    );
  return true;
}

function encounterEnforcement(
  beats: unknown[],
  readset: NarrationReadset,
  actorId: (name: unknown) => string | undefined,
) {
  const scene = readset.source.scene;
  const encounter = scene.trespassReaction;
  if (!encounter) return;
  let first: Fields | undefined;
  for (const beat of beats) {
    if (!object(beat) || !Array.isArray(beat.parts)) continue;
    const who = actorId(beat.who);
    for (const part of beat.parts) {
      if (!object(part)) continue;
      if (part.choice === "encounter response") return;
      if (
        first ||
        !who ||
        !encounter.witnesses.includes(who) ||
        part.choice !== "access.decide" ||
        !Object.hasOwn(part, "words") ||
        (part.whisper !== undefined && part.whisper !== "player")
      )
        continue;
      const terms = part.terms;
      if (
        !object(terms) ||
        terms.venue !== scene.placeId ||
        !object(terms.decision) ||
        terms.decision.visitor !== "player"
      )
        continue;
      const outcome = terms.decision.outcome;
      if (
        outcome === "ban-venue" ||
        ((outcome === "dismiss" || outcome === "ban-zone") && terms.zone === encounter.zoneId)
      )
        first = part;
    }
  }
  return first;
}

function writerPart(
  part: Fields,
  who: string | undefined,
  readset: NarrationReadset,
  kind: string,
  prose: string,
  actors?: string[],
  encounterResponse = false,
  crossing?: NonNullable<NarrationReadset["sceneCrossings"]>[number],
  roomId?: string,
  linkedRooms: string[] = [],
): string[] | null {
  // The Room result supplies both the visible line and the essential physical write.
  const lastingResult = readset.lastingRoomBeats && Object.hasOwn(part, "room");
  if (lastingResult) {
    if (
      !only(part, [
        "room",
        "inscription",
        "replace",
        "remove",
        "hidden",
        "expiresInMinutes",
        "view",
        "choice",
        "terms",
      ]) ||
      (part.remove !== undefined && (part.remove !== true || !identifier(part.replace))) ||
      (part.replace !== undefined && !identifier(part.replace)) ||
      (part.hidden !== undefined && part.hidden !== true) ||
      (part.inscription === null && (!part.replace || part.remove)) ||
      (part.inscription != null && typeof part.inscription !== "string")
    )
      return null;
    const { room, inscription, replace, remove, hidden, expiresInMinutes, ...rest } = part;
    part = {
      ...rest,
      visible: room,
      keep: {
        ...(roomId && { id: roomId }),
        for: "room",
        roomResult: true,
        ...(expiresInMinutes !== undefined && { expiresInMinutes }),
        ...(replace ? { replace } : {}),
        ...(remove ? { retire: "ended" } : {}),
        ...(hidden ? { visibility: "concealed" } : {}),
        ...(inscription !== undefined ? { inscription } : {}),
      },
    };
  }
  if (Object.hasOwn(part, "read")) {
    if (!readset.lastingRoomBeats || !who || !only(part, ["visible", "read"]) || !identifier(part.read)) return null;
    part = { visible: part.visible, choice: "room.read", terms: { entry: part.read } };
  } else if (part.choice === "room.read") return null;
  if (
    !only(part, [
      "words",
      "visible",
      "private",
      "actors",
      "view",
      "to",
      "whisper",
      "shout",
      "aside",
      "choice",
      "terms",
      "keep",
      "cue",
    ])
  )
    return null;
  if (
    (kind === "words" && (!who || who === "player")) ||
    (kind === "private" &&
      (part.choice !== undefined || part.view !== undefined || part.cue !== undefined || part.keep !== undefined))
  )
    return null;
  if (part.view !== undefined && (kind !== "visible" || who || part.view !== "scene")) return null;
  if (part.to !== undefined && (!identifier(part.to) || kind !== "words" || part.whisper)) return null;
  if (part.whisper !== undefined && (!identifier(part.whisper) || kind !== "words" || part.shout)) return null;
  if (
    (part.shout !== undefined && (part.shout !== true || kind !== "words")) ||
    (part.aside !== undefined && (part.aside !== true || kind !== "words"))
  )
    return null;
  const notes = part.keep === undefined ? [] : Array.isArray(part.keep) ? part.keep : [part.keep];
  if (
    notes.length > 16 ||
    !notes.every(object) ||
    (!lastingResult && notes.some((note) => Object.hasOwn(note, "roomResult") || Object.hasOwn(note, "inscription")))
  )
    return null;
  const terms = object(part.terms) ? part.terms : undefined;
  if (part.terms !== undefined && !terms) return null;
  if (
    terms &&
    [
      "line",
      "at",
      "by",
      "who",
      "type",
      "source",
      "operationId",
      "expectedRevision",
      "sceneId",
      ...(readset.writerBeats === 4 || readset.writerBeats === 5 ? ["requires", "independent", "id"] : []),
    ].some((key) => Object.hasOwn(terms, key))
  )
    return null;
  const contact = readset.source.scene.contactGeneration;
  const visitor =
    part.choice === "access.decide" && object(terms?.decision)
      ? terms.decision.visitor
      : part.choice === "permission.revoke"
        ? terms?.visitor
        : undefined;
  const addressee =
    part.to ??
    (kind === "words" &&
    who &&
    who === contact?.leadSpeakerId &&
    contact.contactKind &&
    contact.doorwayVoiceIds?.includes(who) &&
    !part.whisper &&
    !part.aside &&
    (part.choice === undefined || visitor === "player")
      ? "player"
      : undefined);
  if (who && who !== "player" && !actors && !addressee && only(part, [kind]) && readset.actorBeatParts)
    return ["[" + who + "]: " + JSON.stringify({ parts: [{ [kind]: prose }] })];
  const choice = typeof part.choice === "string" && /^[1-9]\d*$/u.test(part.choice) ? Number(part.choice) : part.choice;
  let qualifier = "";
  let command: Fields | undefined;
  let body = kind === "words" ? JSON.stringify({ words: prose }) : prose;
  if (typeof choice === "number") {
    const option = readset.sceneSpeechActions?.[choice - 1];
    if (
      !Number.isSafeInteger(choice) ||
      choice < 1 ||
      !option ||
      !who ||
      !["words", "visible"].includes(kind) ||
      (terms &&
        !(!readset.localCompanyOnly && option.kind === "visit" && only(terms, ["escort"]) && terms.escort === true) &&
        !(
          option.kind === "follow" &&
          option.agrees &&
          (option.outingVenue || option.helpTrespass || option.trespass) &&
          !option.residentsOnly &&
          kind === "words" &&
          only(terms, ["trespass"]) &&
          terms.trespass === true
        )) ||
      option.actorId !== who
    )
      return null;
    qualifier =
      (option.kind === "visit" ? "grant-entry " : "follow ") +
      choice +
      (terms?.escort ? " escort" : terms?.trespass ? " trespass" : "") +
      (kind === "visible" ? " gesture" : "");
  } else if (typeof choice === "string") {
    const counter = /^proposal ([1-9]\d*) counter$/u.exec(choice);
    if (counter) {
      const number = Number(counter[1]);
      const p = readset.pendingProposals?.[number - 1];
      if (
        kind !== "words" ||
        !p ||
        p.kind !== "appointment" ||
        !p.meeting ||
        p.actor !== who ||
        !terms ||
        !only(terms, ["activity", "date", "startMinute", "endMinute", "destination"]) ||
        !Object.keys(terms).length
      )
        return null;
      const current = p.meeting.time;
      const locations = readset.agendaVenues?.flatMap((v) => v.zones.map((z) => [v.id, z]));
      const destination =
        terms.destination ??
        (locations?.findIndex(([v, z]) => v === current.venueId && z === (current.zoneId ?? "exterior")) ?? -1) + 1;
      const start = terms.startMinute ?? current.startMinute;
      if (typeof start !== "number") return null;
      qualifier = "appointment";
      body = JSON.stringify({
        line: prose,
        counter: number,
        activity: terms.activity ?? p.meeting.activity,
        time: {
          date: terms.date ?? current.date,
          startMinute: start,
          endMinute: terms.endMinute ?? start + current.endMinute - current.startMinute,
          destination,
        },
      });
    } else if (crossing) {
      if (kind !== "visible" || !who || terms || part.view !== undefined) return null;
      command =
        crossing.to === null
          ? { type: "depart", who }
          : { type: "move", who, to: crossing.to, ...(crossing.trespass ? { trespass: true } : {}) };
    } else if (
      (readset.writerBeats === 2 ||
        readset.writerBeats === 3 ||
        readset.writerBeats === 4 ||
        readset.writerBeats === 5) &&
      (choice === "move" || choice === "depart" || choice.startsWith("enter "))
    ) {
      return null;
    } else if (["agenda", "appointment", "work"].includes(choice)) {
      if (kind !== "words" || !terms || Object.hasOwn(terms, "counter")) return null;
      qualifier = choice;
      if (choice === "work" && !Object.hasOwn(terms, "accessZoneIds")) {
        if (typeof terms.zoneId !== "string") return null;
        const route = publicWorkRoute(readset.source.venue, terms.zoneId, readset.visibleAccessZones);
        if (!route) return null;
        body = JSON.stringify({ ...terms, accessZoneIds: route, line: prose });
      } else body = JSON.stringify({ ...terms, line: prose });
    } else if (
      /^(?:enter [1-9]\d*|trip [1-9]\d*|proposal [1-9]\d* (?:agree|decline|question|defer|present|withdraw)|decline plan|bedroom|farewell|introduce|remember|encounter (?:quiet|response))$/u.test(
        choice,
      )
    ) {
      if (
        terms ||
        (choice.startsWith("enter ")
          ? kind !== "visible" || !who
          : choice === "encounter quiet"
            ? kind !== "visible" || !!who
            : choice === "encounter response"
              ? !who || kind === "private"
              : kind !== "words")
      )
        return null;
      qualifier = choice;
    } else if (choice === "room.read") {
      if (
        !readset.lastingRoomBeats ||
        !who ||
        kind !== "visible" ||
        !terms ||
        !only(terms, ["entry"]) ||
        !identifier(terms.entry)
      )
        return null;
      command = { type: choice, who, entry: terms.entry };
    } else if (choice === "end-work") {
      if (
        kind !== "words" ||
        !who ||
        !terms ||
        !only(terms, ["venue", "characterId"]) ||
        !identifier(terms.characterId)
      )
        return null;
      command = {
        type: "access.decide",
        by: who,
        venue: terms.venue,
        zone: null,
        decision: {
          outcome: "access-management",
          management: { action: "work-propose", characterId: terms.characterId, terms: null },
        },
      };
    } else if (choice === "handover") {
      if (
        kind !== "words" ||
        !who ||
        !terms ||
        !only(terms, ["venue", "managerIds"]) ||
        !Array.isArray(terms.managerIds) ||
        !terms.managerIds.length
      )
        return null;
      command = {
        type: "access.decide",
        by: who,
        venue: terms.venue,
        zone: null,
        decision: {
          outcome: "access-management",
          management: { action: "venue-policy", managerIds: terms.managerIds },
        },
      };
    } else if (choice === "zone-policy") {
      if (
        kind !== "words" ||
        !who ||
        !terms ||
        !only(terms, ["venue", "zone", "changes"]) ||
        !object(terms.changes) ||
        !Object.keys(terms.changes).length
      )
        return null;
      const authority = readset.access
        .find((scope) => scope.venueId === terms.venue)
        ?.authorities.find((row) => row.actorId === who);
      const zone = authority?.zones.find((row) => row.id === terms.zone && row.manages);
      if (!zone?.policy || !only(terms.changes, Object.keys(zone.policy))) return null;
      command = {
        type: "access.decide",
        by: who,
        venue: terms.venue,
        zone: terms.zone,
        decision: {
          outcome: "access-management",
          management: { action: "zone-policy", policy: { ...zone.policy, ...terms.changes } },
        },
      };
    } else if (choice === "residence.request") {
      if (kind !== "words" || !who || !terms || !only(terms, ["person", "venue", "zone", "spoken"])) return null;
      const { spoken, ...home } = terms;
      if (spoken !== undefined && (typeof spoken !== "number" || !Number.isSafeInteger(spoken) || spoken < 1))
        return null;
      command = { type: choice, by: who, ...home, ...(spoken === undefined ? {} : { source: [{ spoken }] }) };
    } else {
      const by = ["access.decide", "permission.revoke"];
      const mover = ["move", "depart", "move.decide"];
      if ((readset.writerBeats === 4 || readset.writerBeats === 5) && choice === "move.decide") return null;
      if (
        choice === "access.decide" &&
        object(terms?.decision) &&
        object(terms.decision.management) &&
        ["venue-policy", "zone-policy", "recover-managers", "work-propose", "work-decide"].includes(
          String(terms.decision.management.action),
        )
      )
        return null;
      if (
        choice === "contact.end" &&
        kind === "words" &&
        who &&
        !terms &&
        readset.source.scene.doorwayContacts?.some((row) => row.characterId === who)
      )
        command = { type: choice, who };
      else if (by.includes(choice) && kind === "words" && who) command = { ...terms, type: choice, by: who };
      else if (mover.includes(choice) && who && (choice === "move.decide" ? kind === "words" : kind === "visible"))
        command = { ...terms, type: choice, who };
      else if (choice === "npc.admit" && kind === "visible") {
        const arrival = { ...terms };
        if (Object.hasOwn(arrival, "returning")) return null;
        if (who) {
          const key = who.startsWith("new:") ? "localKey" : "existingId";
          if (
            (arrival[key] !== undefined && arrival[key] !== who) ||
            Object.hasOwn(arrival, key === "localKey" ? "existingId" : "localKey")
          )
            return null;
          arrival[key] = who;
        }
        const candidate = readset.npcCandidates.find((entry) => entry.npc.id === arrival.existingId);
        if (arrival.existingId && !candidate) return null;
        command = { ...arrival, type: choice, ...(candidate?.met ? { returning: true } : {}) };
      } else if (
        ["circumstance", "place.discover"].includes(choice) &&
        kind === "visible" &&
        (choice !== "place.discover" ||
          (readset.writerBeats !== 4 && readset.writerBeats !== 5) ||
          readset.scenePlaceDiscovery) &&
        (!who || readset.writerBeats === 4 || readset.writerBeats === 5)
      )
        command = { ...terms, type: choice };
      else return null;
    }
  } else if (choice !== undefined || terms) return null;
  if (encounterResponse) qualifier = "encounter response";
  const marked = !!command || notes.some((note) => isSceneDecisionKeep(note));
  const delivery =
    (addressee ? " [to " + addressee + "]" : "") +
    (part.whisper ? " [whisper " + part.whisper + "]" : part.shout ? " [shout]" : "");
  let header = "Narration" + (marked ? "!" : "");
  if (kind === "words" || (who && qualifier && qualifier !== "encounter response"))
    header = "[" + (marked ? "!" : "") + who + "]";
  else if (kind === "private") header += " [impression]";
  else if (
    actors ||
    (who &&
      (!command ||
        command.type === "room.read" ||
        ((readset.writerBeats === 4 || readset.writerBeats === 5) &&
          ["circumstance", "place.discover"].includes(String(command.type)))))
  )
    header += " [actors " + (actors?.join(" ") ?? who) + "]";
  else if (
    part.view ||
    ((readset.writerBeats === 3 || readset.writerBeats === 4 || readset.writerBeats === 5) &&
      kind === "visible" &&
      (!marked || lastingResult) &&
      !qualifier)
  )
    header += " [scene]";
  const records = [
    header + (qualifier ? " [" + qualifier + "]" : "") + delivery + (part.aside ? " [aside]" : "") + ": " + body,
  ];
  if (part.cue !== undefined) records.push("[cue]: " + JSON.stringify(part.cue));
  for (const proposal of notes) {
    const note = { ...proposal };
    if (who && ["desire", "perspective", "motive"].includes(String(note.class))) {
      note.owner ??= who;
      note.for ??= [note.owner];
    }
    records.push("[keep]: " + JSON.stringify(note));
  }
  if (command)
    records.push("[command]: " + JSON.stringify(linkedRooms.length ? { ...command, requires: linkedRooms } : command));
  return records;
}
