import type { NarrationReadset } from "../models/narration-model.js";
import { MAX_NARRATION_SEGMENTS, NARRATION_SEGMENT_CHARACTERS, isSceneDecisionKeep } from "./narration-contract.js";
import { parseSceneObject } from "./scene-json-syntax.js";
import { publicWorkRoute } from "../../../shared/helpers/venue-work.js";
import { modelJsonWithinBounds } from "./json-reply.js";

type Fields = Record<string, unknown>;
const object = (value: unknown): value is Fields => !!value && typeof value === "object" && !Array.isArray(value);
const only = (value: Fields, keys: string[]) => Object.keys(value).every((key) => keys.includes(key));
const identifier = (value: unknown): value is string =>
  typeof value === "string" && !!value.trim() && value.length <= 200 && !/[\[\]{}!\r\n\u2028\u2029]/u.test(value);

export const SCENE_WRITER_FORMAT =
  'Write one JSON object {"beats":[{"who":"speaker name or ID","parts":[{"words":"what they say"}]}]}. ' +
  "Each beat is a reading step. Each part has words, visible, or private, in any order and quantity. " +
  "Omit who for surroundings. Give a person’s visible action their who. Private impressions are for the player alone. " +
  'Use view:"scene" for the player’s side of an entrance, whisper:"recipient ID" for a whisper, or to:"listener ID" to address someone aloud. ' +
  "Write the prose once. On the part that makes a listed decision, add choice and any new terms. " +
  'Use private for a player-facing impression. To give a character their own unspoken motive, put keep:{class:"desire",text:"their motive",source:["self"]} on their spoken or visible part. Ordinary prose needs no keep.';

export function writerObjectText(content: string): string {
  return content.trim().replace(/^\x60{3}(?:json)?[ \t]*\r?\n([^]*?)\r?\n\x60{3}$/iu, "$1");
}

export function quietSceneOpening(content: string): boolean {
  const text = writerObjectText(content);
  const reply = modelJsonWithinBounds(text) && parseSceneObject(text);
  return !!reply && only(reply, ["beats"]) && Array.isArray(reply.beats) && reply.beats.length === 0;
}

/** Translate ordered parts to the existing per-part validators. No prose selects an action. */
export function* sceneWriterParts(
  content: string,
  readset: NarrationReadset,
  identify: (name: string) => string | undefined,
): Generator<string[], boolean | "unknown_speaker"> {
  if (!modelJsonWithinBounds(content)) return false;
  const reply = parseSceneObject(content);
  if (!reply || !only(reply, ["beats"]) || !Array.isArray(reply.beats) || !reply.beats.length) return false;
  let count = 0;
  const actorId = (name: unknown) => {
    if (!identifier(name)) return undefined;
    return (
      identify(name) ??
      (/^new:[A-Za-z0-9_.:-]+$/u.test(name) || readset.npcCandidates.some(({ npc }) => npc.id === name)
        ? name
        : undefined)
    );
  };
  const enforcement = readset.automaticTrespass === 2 ? encounterEnforcement(reply.beats, readset, actorId) : undefined;
  for (const beat of reply.beats) {
    if (!object(beat) || !only(beat, ["who", "parts"]) || !Array.isArray(beat.parts) || !beat.parts.length)
      return false;
    const name = beat.who;
    // A trailing aside shares the preceding reading step even when the speaker changes.
    if (!count || !beat.parts.every((part) => object(part) && part.aside === true)) yield ["[beat]"];
    for (const part of beat.parts) {
      const who = actorId(name);
      if (name !== undefined && (!who || !identifier(who))) return "unknown_speaker";
      if (++count > MAX_NARRATION_SEGMENTS || !object(part)) return false;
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
        actors as string[] | undefined,
        part === enforcement,
      );
      if (!result) return false;
      yield result;
    }
  }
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
  actors?: string[],
  encounterResponse = false,
): string[] | null {
  // The Room result supplies both the visible line and the essential physical write.
  const lastingResult = readset.lastingRoomBeats && Object.hasOwn(part, "room");
  if (lastingResult) {
    if (
      !only(part, ["room", "inscription", "replace", "remove", "hidden", "view", "choice", "terms"]) ||
      (part.remove !== undefined && (part.remove !== true || !identifier(part.replace))) ||
      (part.replace !== undefined && !identifier(part.replace)) ||
      (part.hidden !== undefined && part.hidden !== true) ||
      (part.inscription === null && (!part.replace || part.remove)) ||
      (part.inscription != null && typeof part.inscription !== "string")
    )
      return null;
    const { room, inscription, replace, remove, hidden, ...rest } = part;
    part = {
      ...rest,
      visible: room,
      keep: {
        for: "room",
        roomResult: true,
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
  const channels = ["words", "visible", "private"].filter((key) => Object.hasOwn(part, key));
  if (channels.length !== 1) return null;
  const kind = channels[0]!;
  const raw = part[kind];
  if (typeof raw !== "string" || !raw.trim() || raw.length > NARRATION_SEGMENT_CHARACTERS) return null;
  // One authored part remains one source even if the writer wraps its text.
  const prose = raw.replace(/[ \t]*(?:[\r\n\u2028\u2029]+[ \t]*)+/gu, " ");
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
    ["line", "at", "by", "who", "type", "source", "operationId", "expectedRevision", "sceneId"].some((key) =>
      Object.hasOwn(terms, key),
    )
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
  const choice = part.choice;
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
      (terms && (!only(terms, ["escort"]) || terms.escort !== true)) ||
      (terms && option.kind !== "visit") ||
      option.actorId !== who
    )
      return null;
    qualifier =
      (option.kind === "visit" ? "grant-entry " : "follow ") +
      choice +
      (terms ? " escort" : "") +
      (kind === "visible" ? " gesture" : "");
  } else if (typeof choice === "string") {
    if (["agenda", "appointment", "work"].includes(choice)) {
      if (kind !== "words" || !terms) return null;
      qualifier = choice;
      if (choice === "work" && !Object.hasOwn(terms, "accessZoneIds")) {
        if (typeof terms.zoneId !== "string") return null;
        const route = publicWorkRoute(readset.source.venue, terms.zoneId, readset.visibleAccessZones);
        if (!route) return null;
        body = JSON.stringify({ ...terms, accessZoneIds: route, line: prose });
      } else body = JSON.stringify({ ...terms, line: prose });
    } else if (
      /^(?:enter [1-9]\d*|trip [1-9]\d*|proposal [1-9]\d* (?:agree|decline|question|defer|present)|bedroom|farewell|introduce|remember|encounter (?:quiet|response))$/u.test(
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
      else if (choice === "npc.admit" && kind === "visible" && !who && terms) {
        if (Object.hasOwn(terms, "returning")) return null;
        const candidate = readset.npcCandidates.find((entry) => entry.npc.id === terms.existingId);
        if (terms.existingId && !candidate) return null;
        command = { ...terms, type: choice, ...(candidate?.met ? { returning: true } : {}) };
      } else if (["circumstance", "place.discover"].includes(choice) && kind === "visible" && !who)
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
  else if (actors || (who && (!command || command.type === "room.read")))
    header += " [actors " + (actors?.join(" ") ?? who) + "]";
  else if (part.view) header += " [scene]";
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
  if (command) records.push("[command]: " + JSON.stringify(command));
  return records;
}
