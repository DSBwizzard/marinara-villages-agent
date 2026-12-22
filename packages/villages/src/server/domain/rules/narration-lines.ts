import { sceneSpeakerDirectory } from "./tagged-scene-reply.js";
import { sceneHearingAudience } from "./scene-record.js";
import { firstSceneQuote, inlineSceneCaption } from "./scene-quoted-passage.js";
import { addressedOccupant, unawareAtStart } from "./scene-trespass.js";
import type { VenueReplyLine, VenueScene } from "../models/scene-model.js";
import type { NpcIdentity } from "../models/places.js";
import type { NarrationReadset } from "../models/narration-model.js";
import { coerceSession } from "../decoding/scene-codec.js";
import type { readNarrationReply } from "./narration-contract.js";
import { agendaEvidence } from "../decoding/agenda-codec.js";
import { asRecord } from "./coerce.js";
import { workTime } from "../../../shared/helpers/venue-work.js";
import { memoryHash, memoryRequire } from "./memory-integrity.js";
import type { ContactMove } from "./venue-contact.js";
import { routeZoneEvents } from "./zone-events.js";
import {
  unfamiliarNpcLabel,
  fenceIntroductionWitnesses,
  npcNameInText,
  playerHeardNpcSpeech,
  revealsNpcName,
} from "./npc-participation.js";
import { settleSceneSpriteCues, type SpriteSelectionContext } from "./sprite-expressions.js";

export const narrationLineId = (episodeId: string, beatId: string) =>
  "line-" + memoryHash([episodeId, beatId]).slice(0, 32);
const disclosedAgenda = agendaEvidence.partial({ activity: true });

/** Bind labels, routing and presentation once, before any source fingerprint or saved episode is authored. */
export function narrationLines(
  reply: ReturnType<typeof readNarrationReply>,
  scene: VenueScene,
  episodeId: string,
  at: string,
  moves: Pick<ContactMove, "characterId" | "zoneId" | "segment">[],
  playerMoves: { zoneId: string; segment: number }[] = [],
  presentation?: SpriteSelectionContext,
  npcIdentity?: (id: string) => Pick<NpcIdentity, "name" | "label"> | undefined,
  nameFormat: Pick<
    NarrationReadset,
    | "orderedSceneBeats"
    | "writerBeats"
    | "plainWhisper"
    | "focusedDecision"
    | "scenePassage"
    | "proseSceneReply"
    | "taggedSceneReply"
    | "metNpcIds"
    | "npcSpeakerNames"
    | "explicitNpcIntroduction"
    | "explicitSceneEvidence"
    | "agendaOptions"
    | "agendaVenues"
  > = {},
  onExpressionRejected?: () => void,
) {
  memoryRequire(scene.contactGeneration?.venue, "narration needs its captured routing scope");
  const ids = reply.segments.map((row) => narrationLineId(episodeId, row.id));
  const lines: VenueReplyLine[] = reply.segments.map((row) =>
    row.kind === "narration"
      ? {
          kind: "narration",
          speakerId: "__venue_scene__",
          content: row.text,
          ...(row.contributorId && { contributorId: row.contributorId }),
          heardBy: [],
          staging: row.staging,
          ...(row.narratorOnly ? { narratorOnly: true as const } : {}),
        }
      : {
          kind: row.delivery === "whisper" ? "whisper" : row.presentation === "aside" ? "side" : "dialogue",
          speakerId: row.speakerId,
          content: row.text,
          heardBy: [],
          staging: row.staging,
          ...(row.delivery ? { delivery: row.delivery } : {}),
          ...(row.presentation ? { presentation: row.presentation } : {}),
          ...(row.targetId ? { targetId: row.targetId } : {}),
        },
  );
  const withheldAdjacentPassage = routeZoneEvents(
    reply.segments,
    scene,
    lines,
    moves,
    playerMoves,
    nameFormat.explicitSceneEvidence,
    nameFormat.orderedSceneBeats,
    !!nameFormat.writerBeats,
    nameFormat.proseSceneReply,
  );
  for (const { npc, segment } of scene.pendingNpcAdmissions ?? []) {
    const first = lines[segment];
    if (first?.kind === "narration" && !first.narratorOnly && !first.performedBy && !first.contributorId)
      first.contributorId = npc.id;
  }
  if (nameFormat.plainWhisper) {
    const action = scene.contactGeneration.sceneAction;
    memoryRequire(action?.kind === "whisper", "Whisper needs its captured recipient");
    for (const line of lines) {
      // Audience belongs to the submitted turn. A model-authored action label cannot widen it.
      memoryRequire(
        (line.kind === "narration" || line.speakerId === action.actorId) &&
          line.heardBy.includes(action.actorId) &&
          line.heardBy.includes("player"),
        "Whisper participants must share the same Zone",
      );
      line.heardBy = [action.actorId, "player"];
      line.delivery = "whisper";
      if (line.kind !== "narration") {
        line.kind = "whisper";
        line.presentation = "main";
      }
      line.targetId = line.kind === "narration" ? action.actorId : "player";
      delete line.soundOnly;
    }
  }
  // A quiet entry grants no sight. Only an attributed reaction or direct speech establishes contact going forward.
  const waiting = unawareAtStart(scene);
  if (waiting.size) {
    for (const line of lines) {
      if (line.kind !== "narration") {
        waiting.delete(line.speakerId);
        if (line.delivery === "whisper" && line.targetId) waiting.delete(line.targetId);
      }
      if (line.performedBy) waiting.delete(line.performedBy);
      line.heardBy = line.heardBy.filter((id) => !waiting.has(id));
    }
  }
  if (scene.pendingNpcAdmissions?.length) fenceIntroductionWitnesses(lines, scene.pendingNpcAdmissions);
  if (settleSceneSpriteCues(lines, presentation, episodeId)) onExpressionRejected?.();
  const cast = [
    ...new Map(
      [...scene.participants, ...(scene.sceneAttendance?.occupants ?? [])].map((person) => [
        person.characterId,
        person,
      ]),
    ).values(),
  ];
  const met = nameFormat.metNpcIds && new Set(nameFormat.metNpcIds);
  const publicNames = new Map<string, string>();
  const nameReveals = new Map<number, string>();
  const newlyHeard = new Set(scene.pendingNpcAdmissions?.map(({ npc }) => npc.id));
  const nameFromHeader = nameFormat.npcSpeakerNames !== undefined;
  // The recipient owns a response even when it mixes gestures and quoted material.
  // Set the portrait only after routing. In particular it cannot wake an occupant or introduce a local.
  const passage = nameFormat.scenePassage;
  const selected =
    nameFormat.focusedDecision?.actorId ?? (nameFormat.plainWhisper ? addressedOccupant(scene) : undefined);
  const room = passage?.kind === "room" && !passage.privateGuidance && !scene.pendingNpcAdmissions?.length;
  const participants = selected || room ? sceneHearingAudience(scene).map(([id]) => id) : [];
  const directory = participants.length
    ? sceneSpeakerDirectory(
        { ...scene, contactGeneration: undefined, activeIds: participants },
        nameFormat.npcSpeakerNames,
        [],
      )
    : undefined;
  const single =
    room &&
    !passage.meetLocal &&
    !scene.unawareOccupants?.length &&
    participants.length === 1 &&
    passage.actors.includes(participants[0])
      ? participants[0]
      : undefined;

  // An opening name can frame the subject of a mixed paragraph for the reader.
  // It has no force as a speaker label, including in a group or a quoted story.
  function portraitOf(line: VenueReplyLine) {
    if (
      !directory ||
      line.kind !== "narration" ||
      line.contributorId ||
      line.performedBy ||
      line.narratorOnly ||
      line.contactHidden ||
      !line.heardBy.includes("player")
    )
      return;
    const text = line.content;
    const caption = /^([^:\n]{1,100}):[ \t]+\S/u.exec(text);
    const first = /^([\p{L}\p{M}’-]+?)(?:['’]s)?(?=\s)/u.exec(text)?.[1];
    const subject = first && /["“][^"”]+["”]/u.test(text) ? directory.shortCaption(first) : undefined;
    const resident =
      room && subject && passage.publicLines && passage.boundedNotes && passage.actors.includes(subject)
        ? cast.find((p) => p.characterId === subject && !npcIdentity?.(p.characterId))
        : undefined;
    const repeated =
      resident &&
      directory.resolveAlias(resident.name)?.id === subject &&
      inlineSceneCaption(text, resident.name, "display");
    // A delivery aside can be part of the caption. Keep it in the text.
    // This can select a portrait only, never a speaker for saved evidence.
    const quotation = caption && text.slice(caption[1].length + 1).trim();
    const delivery =
      room &&
      passage.publicLines &&
      passage.boundedNotes &&
      caption &&
      quotation &&
      firstSceneQuote(quotation) === quotation &&
      /^([^,:]+), ([\p{Ll}\p{Lo}\p{M}, ’'-]+)$/u.exec(caption[1]);
    const unambiguous =
      delivery && !cast.some((person) => npcNameInText(delivery[2], person.name.trim().split(/\s+/u)[0].toLowerCase()));
    const named = repeated
      ? subject
      : caption
        ? (directory.resolveAlias(caption[1])?.id ??
          directory.shortCaption(caption[1]) ??
          (unambiguous ? directory.resolveAlias(delivery[1])?.id : undefined))
        : subject;
    const id =
      named ??
      (caption
        ? undefined
        : firstSceneQuote(text)
          ? (selected ?? single)
          : participants.length === 1 || nameFormat.plainWhisper || lines.length === 1
            ? selected
            : undefined);
    if (
      !id ||
      !line.heardBy.includes(id) ||
      (npcIdentity?.(id) && !met?.has(id)) ||
      (nameFormat.plainWhisper && id !== selected)
    )
      return;
    return id;
  }
  const canonical = coerceSession({
    version: 5,
    participants: cast,
    lines: lines.map((line, index) => {
      const row = reply.segments[index];
      // A split paragraph already has its speaker. A name in the prose
      // that follows does not introduce another line of dialogue.
      const portrait = passage && row.readingBeat ? undefined : portraitOf(line);
      const person = cast.find((person) => person.characterId === (line.contributorId ?? portrait ?? line.speakerId));
      memoryRequire(line.kind === "narration" || person, "narration speaker has no captured identity");
      const paragraphStarts = row.paragraphStarts?.filter((start) => start > 0 && start < line.content.length);
      const readingBeat = line.readingBeat ?? row.readingBeat;
      let agendaDetail: string | undefined;
      if (row.kind === "dialogue" && (row.shareAgenda || row.compactAppointment)) {
        const keep = reply.keep
          .map(asRecord)
          .find((entry) => entry.id === "decision-" + row.id && row.requires?.includes(entry.id as string));
        const result = disclosedAgenda.safeParse(keep?.agenda);
        if (result.success && result.data.actorId === row.speakerId) {
          const { time, available, activity } = result.data;
          const selected = nameFormat.agendaOptions?.find(
            (option) => option.actorId === row.speakerId && memoryHash(option.time) === memoryHash(time),
          );
          const label = available ? "Free time" : activity || selected?.activity;
          const place = nameFormat.agendaVenues?.find((venue) => venue.id === time.venueId);
          const zone = time.zoneId && place?.zoneNames?.[place.zones.indexOf(time.zoneId)];
          if (label)
            agendaDetail = [
              label,
              time.date,
              workTime(time.startMinute) + "–" + workTime(time.endMinute),
              place?.name,
              zone,
            ]
              .filter(Boolean)
              .join(", ");
        }
      }
      const npc = row.kind === "dialogue" ? npcIdentity?.(line.speakerId) : undefined;
      const firstAtAdmission =
        npc && !line.contactHidden && line.heardBy.includes("player") && newlyHeard.delete(line.speakerId);
      if (met) {
        for (const arrival of scene.pendingNpcAdmissions ?? [])
          if (arrival.segment === index && !line.contactHidden && line.heardBy.includes("player"))
            met.add(arrival.npc.id);
        if (line.kind === "narration" && !line.contactHidden && line.heardBy.includes("player"))
          for (const move of moves)
            if (move.segment === index && line.physicalIdsAfter?.includes(move.characterId)) met.add(move.characterId);
        if (npc && !line.viaDoorway && playerHeardNpcSpeech(line)) met.add(line.speakerId);
      }
      if (!met && nameFormat.explicitNpcIntroduction && row.kind === "dialogue" && row.introduceName)
        memoryRequire(npc && playerHeardNpcSpeech(line), "the player did not hear the NPC introduction");
      if (
        !met &&
        npc &&
        row.kind === "dialogue" &&
        npc.label !== npc.name &&
        !publicNames.has(line.speakerId) &&
        (nameFormat.explicitNpcIntroduction
          ? row.introduceName === true && playerHeardNpcSpeech(line)
          : revealsNpcName(
              line,
              npc.name,
              !!firstAtAdmission,
              row.speakerLabel,
              !nameFromHeader && nameFormat.taggedSceneReply === true,
            ) &&
            (!nameFromHeader || npcNameInText(line.content, npc.name)))
      ) {
        publicNames.set(line.speakerId, npc.name);
        nameReveals.set(index, npc.name);
      }
      return {
        ...line,
        ...(portrait && person && { respondentId: portrait }),
        ...(agendaDetail ? { agendaDetail } : {}),
        ...(row.suggestsPlan &&
          person &&
          passage?.planners?.includes(person.characterId) &&
          (line.contributorId ?? line.speakerId) === person.characterId && { suggestsPlan: true as const }),
        id: ids[index],
        ...(paragraphStarts?.length && row.text === line.content ? { paragraphStarts } : {}),
        ...(readingBeat && nameFormat.orderedSceneBeats
          ? { readingBeat: memoryHash([episodeId, "reading", readingBeat]).slice(0, 32) }
          : {}),
        role: "assistant",
        name:
          (met && npc ? (met.has(line.speakerId) ? npc.name : unfamiliarNpcLabel(npc)) : undefined) ??
          publicNames.get(line.speakerId) ??
          (npc && npc.label === npc.name ? npc.label : undefined) ??
          (line.contributorId && met?.has(line.contributorId) ? npcIdentity?.(line.contributorId)?.name : undefined) ??
          (portrait ? npcIdentity?.(portrait)?.name : undefined) ??
          person?.name ??
          "Narration",
        at,
        ...(line.anchorIndex !== undefined ? { asideFor: ids[line.anchorIndex] } : {}),
      };
    }),
  }).lines;
  memoryRequire(canonical.length === reply.segments.length, "canonical narration lost a generated segment");
  return {
    lines: canonical,
    withheldAdjacentPassage,
    labels: Object.fromEntries(reply.segments.map((row, index) => [row.id, ids[index]])),
    nameReveals,
  };
}
