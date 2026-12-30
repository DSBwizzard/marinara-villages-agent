import type { VillageState } from "../models/world.js";
import { residentTrip } from "./resident-trip.js";
import type { NarrationReadset } from "../models/narration-model.js";
import {
  sceneApproachRanges,
  sceneDraftSpeech,
  sceneInputComposition,
  speechAfterApproach,
} from "../../../shared/helpers/scene-composer.js";
import { exactInputSpan } from "./source-span.js";
import { memoryHash, memoryRequire } from "./memory-integrity.js";
import { npcIndex, npcNameKey, npcNameKeys } from "./npc-index.js";
import { cardCharacters } from "./visitors.js";
import { readPlayerIdentity } from "./player-identity.js";
import { readNarrationEffectHeader } from "./narration-contract.js";
import {
  bindNarrationSource,
  bindSceneSourcePositions,
  assertNarrationSourceOrder,
  readSceneNarrationReply,
  type NarrationSourceContext,
} from "./narration-sources.js";
import { narrationLines } from "./narration-lines.js";
import {
  acceptedNarrationEpisode,
  narrationIsAbandoned,
  acceptNarrationContinuity,
  type NarrationPublication,
} from "./narration-acceptance.js";
import { applyNarrationScene } from "./narration-scene.js";
import { narrationAppointment } from "./narration-appointment.js";
import { applyNarrationResidence } from "./narration-residence.js";
import { applyNarrationPlace } from "./narration-place.js";
import {
  applyNarrationMove,
  applyNarrationMoveRequest,
  applyNarrationDeparture,
  applyNarrationMovementDecision,
} from "./narration-movement.js";
import { assertSceneMovementCapacity } from "./resident-movement.js";
import { selectSceneEffects, resolveNarrationEffects } from "./scene-acceptance.js";
import {
  usefulNpcRole,
  prepareNpcAdmission,
  bindNpcReferences,
  admitNpcParticipants,
  firstSpeechArrivalWitnesses,
  witnessedNpcName,
  type NpcAdmission,
} from "./npc-participation.js";
import { narrationWitnesses, narrationPositions, narrationCommunication } from "./narration-sources.js";
import { captureSceneLayout } from "./scene-layout.js";
import { findLocation, findNpc } from "./places.js";
import { applyNarrationCircumstance, applyNarrationRepair } from "./narration-circumstance.js";
import { nativeCommand, readNarrationNativeCommand } from "./narration-command-contract.js";
import { applyNarrationAccess, assertNarrationDecision, narrationAccessScopes } from "./narration-access.js";
import { asRecord } from "./coerce.js";
import { sceneCompany } from "./scene-delta.js";
import { roomReadingReceipt } from "./continuity-retrieval.js";
import { canEscortFromScene, isPlayerVisitInvitation, sceneAccessDestinations } from "./scene-visit-speech.js";
import { MARI_FAREWELL_BEAT, PROFESSOR_MARI_ID } from "./visitor-introduction.js";

class TaggedNpcAdmissionFailure extends Error {
  constructor(
    readonly effectId: string,
    cause: unknown,
  ) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
  }
}

// A shortened [meet] can look like a new person. The whole Village can rule
// out an ambiguous return, but only a fitted local can actually come back.
function resolveShortMeeting(state: VillageState, readset: NarrationReadset, value: unknown) {
  const row = asRecord(value);
  if (row.type !== "npc.admit") return value;
  const exact = readset.npcCandidates.find(({ npc }) => npc.id === row.existingId);
  const key = npcNameKey(exact?.npc.name ?? (typeof row.name === "string" ? row.name : ""));
  if (!key || key.includes(" ")) return value;
  const ids = npcIndex(state.worldPlaces).names.get(key);
  if (
    (ids && ids.size > 1) ||
    npcNameKeys(readPlayerIdentity(state).name).includes(key) ||
    cardCharacters(state).some((person) => npcNameKeys(person.cardSnapshot.name).includes(key))
  )
    throw new TaggedNpcAdmissionFailure(String(row.id), "Ambiguous local introduction");
  if (exact || !ids?.size) return value;

  const match = readset.npcCandidates.find(({ npc }) => ids.has(npc.id));
  const scene = readset.source.scene;
  // Ignore a comma-separated address on either side of the role, e.g.
  // "12B, dock fabricator" at Habitat 12B. An address alone is no role.
  const address = (part: string) => (" " + npcNameKey(scene.placeName)).endsWith(" " + part);
  const roleHere = (label: string) => {
    const parts = label.split(",").map(npcNameKey);
    if (parts.length === 2 && address(parts[0])) return parts[1];
    if (parts.length === 2 && address(parts[1])) return parts[0];
    return npcNameKey(label);
  };
  const role = typeof row.label === "string" ? roleHere(row.label) : "";
  if (
    !match?.met ||
    !match.npc.associations.some((a) => a.placeId === scene.placeId) ||
    !usefulNpcRole(match.npc.name, role) ||
    role === key ||
    address(role) ||
    role !== roleHere(match.npc.label)
  )
    throw new TaggedNpcAdmissionFailure(String(row.id), "Unresolved local introduction");

  // First contact applies only to a new person. Preserve the purchased reply
  // and use the same admission command as a full-name return for settlement.
  const { name: _name, label: _label, firstContact: _contact, ...arrival } = row;
  return { ...arrival, existingId: match.npc.id, returning: true };
}

/** Fixed native validators prepare a detached candidate inside the existing Village CAS. */
export function prepareNarrationNative(
  state: VillageState,
  readset: NarrationReadset,
  raw: Record<string, unknown>,
  submissionId: string,
  at: string,
  excluded = new Map<string, string>(),
) {
  if (readset.positionedSceneSources)
    raw = bindSceneSourcePositions(raw, readset.quotedSceneSources === true, readset.recognizeDirectOfferSpeech);
  for (const row of readset.npcCandidates)
    memoryRequire(
      memoryHash(findNpc(state, row.npc.id)) === memoryHash(row.npc),
      "fitted NPC identity changed while narration was being prepared",
    );
  const scene = structuredClone(readset.source.scene),
    actors = [...readset.source.actors],
    admissions: NpcAdmission[] = [];
  const rawSegments = Array.isArray(raw.segments) ? raw.segments : [];
  let newNpcCount = 0;
  let admitting: unknown;
  try {
    for (const value of Array.isArray(raw.commands) ? raw.commands : []) {
      if (!value || typeof value !== "object" || (value as Record<string, unknown>).type !== "npc.admit") continue;
      admitting = asRecord(value).id;
      const command = readNarrationNativeCommand(value);
      memoryRequire(command.type === "npc.admit", "invalid NPC command");
      if (!command.existingId) {
        memoryRequire(++newNpcCount <= 1, "a reply may introduce at most one new NPC");
        if (readset.explicitNpcIntroduction && !readset.metNpcIds && command.label && command.name)
          memoryRequire(
            npcNameKey(command.label) !== npcNameKey(command.name),
            "an NPC's public role must differ from their private name",
          );
      }
      const segment = rawSegments.findIndex(
          (value, index) =>
            value &&
            typeof value === "object" &&
            ((value as Record<string, unknown>).id ?? "segment-" + index) === command.at,
        ),
        intro = rawSegments[segment] as Record<string, unknown> | undefined;
      memoryRequire(
        (intro?.kind === "narration" ||
          (readset.localNpcBeats &&
            intro?.kind === "dialogue" &&
            (intro.speakerId === command.localKey || intro.speakerId === command.existingId))) &&
          !intro.narratorOnly &&
          typeof intro.text === "string" &&
          admissions.length < 4 &&
          !admissions.some((row) => row.localKey === command.localKey),
        "NPC admission needs one unique current introduction",
      );
      const crossings = (readset.playerNavigation || !Array.isArray(raw.commands) ? [] : raw.commands)
        .flatMap((value, commandIndex) => {
          const parsed = nativeCommand.safeParse(value);
          if (!parsed.success || parsed.data.type !== "move" || parsed.data.who !== "player") return [];
          const command = parsed.data;
          if (
            excluded.has(readNarrationEffectHeader(value, "command-" + commandIndex).id) ||
            !scene.sceneAttendance?.layout?.some((zone) => zone.id === command.to)
          )
            return [];
          const index = rawSegments.findIndex(
            (value, index) =>
              value &&
              typeof value === "object" &&
              ((value as Record<string, unknown>).id ?? "segment-" + index) === command.at,
          );
          return index >= 0 && index <= segment ? [{ segment: index, zoneId: command.to }] : [];
        })
        .sort((a, b) => a.segment - b.segment);
      const fitted = readset.npcCandidates.find(({ npc }) => npc.id === command.existingId);
      memoryRequire(!command.returning || command.existingId, "a returning encounter needs a supplied NPC identity");
      if (fitted?.met !== undefined)
        memoryRequire(
          fitted.met === (command.returning === true),
          fitted.met ? "a familiar NPC needs an explicit returning encounter" : "that NPC has not met the Player",
        );
      const arrival = prepareNpcAdmission(
        {
          ...state,
          worldPlaces: {
            ...state.worldPlaces,
            npcs: {
              ...state.worldPlaces.npcs,
              ...Object.fromEntries(admissions.map((row) => [row.npc.id, row.npc])),
            },
          },
        },
        scene,
        command,
        readset.source.operationId,
        segment,
        crossings.at(-1)?.zoneId ?? scene.zoneId!,
        intro.text,
        fitted?.npc,
      );
      if (command.firstContact) {
        const composition = readset.source.composition;
        memoryRequire(
          readset.npcFirstContact &&
            !command.existingId &&
            composition &&
            !crossings.length &&
            arrival.zoneId === readset.source.scene.zoneId,
          "first contact needs a new local NPC during ordinary speech",
        );
        if (!Array.isArray(command.firstContact)) {
          memoryRequire(readset.npcFirstContact === "approach", "player approach was not offered");
          const { start, end } = exactInputSpan(
            { text: command.firstContact.input, occurrence: command.firstContact.occurrence },
            readset.source.input,
            sceneApproachRanges(readset.source.input, composition),
          );
          const heard = speechAfterApproach(readset.source.input, composition, { start, end });
          memoryRequire(heard.length, "first contact needs the person in a player action before spoken words");
          arrival.firstContact = {
            operationId: readset.source.operationId,
            composition,
            spoken: heard,
            approach: { start, end },
          };
        } else {
          const spoken = sceneDraftSpeech(readset.source.input, composition);
          memoryRequire(
            readset.npcFirstContact !== "approach" &&
              command.firstContact.every((n) => spoken[n - 1]) &&
              new Set(command.firstContact).size === command.firstContact.length,
            "first contact must cite distinct submitted speech",
          );
          const heard =
            readset.npcFirstContact === 2
              ? spoken.map((_, index) => index + 1).slice(Math.min(...command.firstContact) - 1)
              : command.firstContact;
          arrival.firstContact = { operationId: readset.source.operationId, composition, spoken: heard };
        }
      }
      memoryRequire(!actors.some((actor) => actor.id === arrival.npc.id), "NPC identity is already in this reply");
      memoryRequire(
        !rawSegments.slice(0, segment).some((value) => {
          const row = asRecord(value);
          return Array.isArray(row.actors) && row.actors.some((id) => id === command.localKey || id === arrival.npc.id);
        }),
        "a person cannot act before their admitted arrival",
      );
      admissions.push(arrival);
      actors.push({
        kind: "actor",
        id: arrival.npc.id,
        incarnation: memoryHash([state.seed, state.setupAt, arrival.npc.id]),
      });
      admitNpcParticipants(scene, [arrival]);
    }
  } catch (error) {
    if (readset.taggedSceneReply && typeof admitting === "string")
      throw new TaggedNpcAdmissionFailure(admitting, error);
    throw error;
  }
  scene.pendingNpcAdmissions = admissions;
  if (scene.contactGeneration)
    scene.contactGeneration.actorIds = [
      ...new Set([...(scene.contactGeneration.actorIds ?? scene.activeIds), ...admissions.map((row) => row.npc.id)]),
    ];
  const source = { ...readset.source, scene, actors };
  const reply = readSceneNarrationReply(
    bindNpcReferences(raw, admissions),
    scene.contactGeneration?.actorIds ?? scene.activeIds,
    readset,
    state.continuity,
  );
  const accessBefore = new Map(
    narrationAccessScopes(
      state,
      [
        "player",
        ...(readset.focusedDecision?.kind === "access"
          ? [readset.focusedDecision.actorId]
          : (readset.source.scene.contactGeneration?.actorIds ?? readset.source.scene.activeIds)),
      ],
      scene.placeId,
    ).map((scope) => [scope.venueId, scope]),
  );
  const native: NarrationPublication["native"] = {
    effects: [],
    receipts: {},
    sources: {},
    moves: [],
    playerMoves: [],
    admissions: [],
    sceneEffects: [],
    damage: {},
  };
  const commands = reply.commands
    .map((raw, index) => {
      const header = readNarrationEffectHeader(raw, "command-" + index);
      const effect = { ...header, failure: excluded.get(header.id) };
      const proposed = asRecord(raw);
      if (
        readset.writerBeats ||
        proposed.type === "venue.trip" ||
        (proposed.type === "move.decide" && proposed.outingVenue)
      )
        delete effect.independent;
      if (
        proposed.type === "circumstance" &&
        effect.independent &&
        (!proposed.situation ||
          (Array.isArray(proposed.conditions) &&
            proposed.conditions.some((row) => Object.hasOwn(asRecord(row), "roomKeeps"))))
      ) {
        delete effect.independent;
        effect.failure = "The observed Room work and its native condition are one outcome.";
      }
      native.effects.push(effect);
      try {
        const command = readNarrationNativeCommand(raw);
        if (
          (readset.playerNavigation && command.type === "move" && command.who === "player") ||
          (readset.playerNavigation === "explicit" && command.type === "scene.end")
        ) {
          delete effect.independent;
          effect.failure = "Use Move or Visit to change location, or Conclude to end the Scene.";
          return undefined;
        }
        // The explicit Leave action owns the closure position. The command still needs its admitted player source.
        const segment =
          command.type === "scene.end" && readset.playerNavigation === "conclude"
            ? reply.segments.length - 1
            : reply.segments.findIndex((line) => line.id === command.at);
        const at = reply.segments[segment];
        memoryRequire(
          at && !(at.kind === "narration" && at.narratorOnly),
          "native command needs its actual supplied segment",
        );
        if (command.type === "circumstance" && command.situation) {
          const damage = new Set(command.conditions?.flatMap((row) => row.roomKeeps ?? []));
          const required = [...new Set([...effect.requires, ...damage])];
          memoryRequire(damage.size <= 4 && required.length <= 8, "too many Room damage dependencies");
          effect.requires = required;
        }
        return { command, effect, segment, index };
      } catch (error) {
        effect.failure = String(error).slice(0, 2000);
        return undefined;
      }
    })
    .filter((row) => row !== undefined)
    .toSorted(
      (a, b) =>
        (readset.playerNavigation === "conclude"
          ? Number(a.command.type === "scene.end") - Number(b.command.type === "scene.end")
          : 0) ||
        a.segment - b.segment ||
        a.index - b.index,
    );
  // Tentative positions grant nothing: every crossing is an essential validated dependency before publication.
  const planned = commands.flatMap(({ command, effect, segment }) => {
    if (
      effect.failure ||
      (command.type !== "move" && command.type !== "depart") ||
      !actors.some((actor) => actor.id === command.who) ||
      reply.segments[segment].kind !== "narration"
    )
      return [];
    const zoneId = command.type === "depart" ? "" : command.to;
    if (command.type === "move" && !readset.source.scene.sceneAttendance?.layout?.some((zone) => zone.id === zoneId))
      return [];
    return [{ characterId: command.who, zoneId, segment, effectId: effect.id }];
  });
  native.movementDependencies = [
    ...planned.map((move) => move.effectId),
    ...commands.filter((row) => row.command.type === "npc.admit").map((row) => row.effect.id),
  ];
  let context: NarrationSourceContext;
  try {
    context = {
      ...source,
      ...narrationLines(
        reply,
        scene,
        readset.source.episodeId,
        readset.capturedAt,
        planned.filter((move) => move.characterId !== "player"),
        planned.filter((move) => move.characterId === "player"),
        readset.presentation,
        (id) => findNpc(state, id) ?? admissions.find(({ npc }) => npc.id === id)?.npc,
        readset,
      ),
      native: {},
      moves: planned,
    };
  } catch (error) {
    const crossing =
      planned.find((move) => native.effects.find((effect) => effect.id === move.effectId)?.independent) ?? planned[0];
    if (!crossing) throw error;
    native.effects.find((effect) => effect.id === crossing.effectId)!.failure =
      "Tentative movement routing failed: " + String(error).slice(0, 1900);
    return { native, candidate: structuredClone(state), routingFailure: true as const };
  }
  function apply(candidate: VillageState, row: (typeof commands)[number]) {
    const { command, effect } = row;
    if (readset.decisionBeats || sceneInputComposition(readset.source) !== undefined)
      memoryRequire(command.type !== "permission.grant", "Use the current access decision");
    if (readset.decisionBeats)
      memoryRequire(command.type !== "appointment" && command.type !== "scene.end", "Use the current Scene action");
    const beat = reply.segments[row.segment];
    const remoteDeparture =
      readset.proseSceneReply && command.type === "depart" && context.lines[row.segment].narratorOnly;
    const sources = remoteDeparture ? [] : command.source.map((ref) => bindNarrationSource(ref, context));
    if (effect.id === reply.visitCommandId)
      memoryRequire(narrationWitnesses(sources).includes("player"), "the Player must hear the visit invitation");
    if (
      readset.authoritativeSceneBeats &&
      command.type === "access.decide" &&
      isPlayerVisitInvitation(command.decision)
    )
      memoryRequire(
        sources.some(
          (source) =>
            source.unitId === context.lines[row.segment].id &&
            source.actorId === command.by &&
            ((source.kind === "speech" &&
              source.perceptions.some((person) => person.actorId === "player" && person.channel === "words")) ||
              (readset.writerBeats &&
                source.kind === "observation" &&
                context.lines[row.segment].performedBy === command.by &&
                source.perceptions.some((person) => person.actorId === "player" && person.channel === "sight"))),
        ),
        "the Player must hear the visit invitation from its actual speaker",
      );
    memoryRequire(
      sources.every(
        (source) =>
          source.moment && source.episodeId === readset.source.episodeId && source.moment.index <= row.segment,
      ) &&
        (remoteDeparture ||
          command.type === "scene.end" ||
          command.type === "move.request" ||
          (command.type === "move" && command.who === "player") ||
          (command.type === "contact.end" && command.who === "player") ||
          Math.max(...sources.map((source) => source.moment!.index)) === row.segment),
      "native decision must match its actual current utterance",
    );
    assertNarrationSourceOrder(sources);
    if (command.type === "residence.request" || command.type === "residence.decide" || command.type === "appointment")
      memoryRequire(!readset.visitorIds?.includes(command.by), "the deciding character was a Visitor in this exchange");
    const receiptId = "native-" + memoryHash([readset.source.episodeId, effect.id]).slice(0, 40);
    if (command.type === "room.read") {
      const room = readset.admission.room;
      memoryRequire(readset.lastingRoomBeats && room, "reading needs an admitted Room");
      return {
        receipt: roomReadingReceipt(candidate, room, readset.admission.supplied, {
          id: receiptId,
          reader: command.who,
          entry: command.entry,
          line: context.lines[row.segment],
          sources,
          at,
        }),
        sources,
      };
    }
    if (command.type === "circumstance") {
      if (!command.situation) {
        return {
          receipt: applyNarrationRepair(
            candidate,
            command,
            readset,
            context,
            sources,
            receiptId,
            row.segment,
            reply.keep,
            row.effect.requires,
            Object.values(native.receipts),
          ),
          sources,
        };
      }
      memoryRequire(
        !Object.values(native.receipts).some((receipt) => receipt.kind === "circumstance"),
        "one Scene reply has at most one finite circumstance",
      );
      const result = applyNarrationCircumstance(
        candidate,
        command,
        readset,
        context,
        sources,
        receiptId,
        row.segment,
        at,
        reply.keep,
      );
      return {
        ...result,
        sources,
      };
    }
    if (command.type === "npc.admit") {
      const arrival = admissions.find(
          (arrival) => arrival.localKey === command.localKey && arrival.segment === row.segment,
        ),
        line = context.lines[row.segment];
      const venue = findLocation(candidate, context.scene.placeId);
      memoryRequire(
        venue &&
          memoryHash(captureSceneLayout(venue)) === memoryHash(context.scene.sceneAttendance?.layout) &&
          arrival?.zoneId === narrationPositions(context, { index: row.segment, side: "after" }).player,
        "NPC admission needs its current local introduction Zone",
      );
      memoryRequire(
        arrival &&
          sources.length > 0 &&
          sources.every((proof) => {
            const speech =
              readset.localNpcBeats &&
              proof.kind === "speech" &&
              proof.actorId === arrival.npc.id &&
              line.speakerId === arrival.npc.id;
            return (
              proof.unitId === line.id &&
              (proof.kind === "observation" || speech) &&
              proof.perceptions.some((p) => p.actorId === "player" && p.channel === (speech ? "words" : "sight"))
            );
          }),
        "NPC admission needs the introduction the player witnessed",
      );
      const witnesses =
        sources[0].kind === "speech"
          ? firstSpeechArrivalWitnesses(sources[0], arrival.npc.id, arrival.zoneId, row.segment)
          : narrationWitnesses(sources);
      memoryRequire(
        witnesses.includes("player") && (sources[0].kind !== "speech" || sources.length === 1),
        "NPC arrival needs one local moment",
      );
      if (!command.existingId) {
        candidate.worldPlaces.npcs[arrival.npc.id] = structuredClone(arrival.npc);
        candidate.worldPlaces.revision++;
      }
      return {
        receipt: {
          id: receiptId,
          kind: "npc" as const,
          targetId: arrival.npc.id,
          revision: readset.sceneRevision,
          text: arrival.source,
          witnesses,
          observedBy: narrationWitnesses(sources, ["sight"]),
          admission: {
            npc: arrival.npc,
            zoneId: arrival.zoneId,
            segment: arrival.segment,
            ...(arrival.firstContact ? { firstContact: arrival.firstContact } : {}),
          },
        },
        sources,
        admission: arrival,
      };
    }
    if (command.type === "npc.introduce") {
      memoryRequire(!readset.explicitNpcIntroduction, "use the explicit name introduction beat");
      const npc = findNpc(candidate, command.who);
      memoryRequire(
        npc &&
          command.name === npc.name &&
          context.actors.some((actor) => actor.id === npc.id) &&
          sources.length === 1 &&
          sources[0].unitId === context.lines[row.segment]?.id &&
          witnessedNpcName(sources[0], npc.id, command.name) &&
          !Object.values(native.receipts).some(
            (receipt) => receipt.kind === "npc-introduction" && receipt.targetId === npc.id,
          ),
        "NPC name needs their current self-introduction heard by the Player",
      );
      return {
        receipt: {
          id: receiptId,
          kind: "npc-introduction" as const,
          targetId: npc.id,
          revision: readset.sceneRevision,
          text: command.name,
          witnesses: narrationWitnesses(sources, ["words"]),
        },
        sources,
        sceneEffect: { contactEndedIds: [] },
      };
    }
    if (command.type === "venue.trip") {
      memoryRequire(
        command.actors.every((actorId) =>
          readset.sceneSpeechActions?.some(
            (choice) =>
              choice.kind === "follow" &&
              !choice.companyOnly &&
              choice.actorId === actorId &&
              choice.outingVenue === command.venue,
          ),
        ),
        "each traveler must have been offered the destination",
      );
      const positions = narrationPositions(context, { index: row.segment, side: "after" });
      const end = narrationPositions(context, { index: context.lines.length - 1, side: "after" });
      memoryRequire(
        reply.segments.slice(row.segment + 1).every((line) => line.kind === "narration") &&
          command.actors.every((id) => positions[id] === positions.player && end[id] === positions.player),
        "the group leaves at the end of its shared exchange",
      );
      return {
        receipt: residentTrip(
          candidate,
          command,
          scene.placeId,
          positions.player,
          readset.outingVenues,
          narrationCommunication(context),
          sources,
          receiptId,
          readset.sceneRevision,
          at,
          scene,
        ),
        sources,
        sceneEffect: { contactEndedIds: [] },
      };
    }
    if (command.type === "move.decide" && command.outingVenue && beat.kind === "narration")
      memoryRequire(
        beat.actors?.length === 1 && beat.actors[0] === command.who,
        "the deciding Villager must perform the visible gesture",
      );
    if (command.type === "move.decide")
      return {
        receipt: applyNarrationMovementDecision(
          candidate,
          command,
          readset,
          context,
          sources,
          receiptId,
          row.segment,
          Object.values(native.receipts),
        ),
        sources,
        sceneEffect: { contactEndedIds: [] },
      };
    if (command.type === "move.request")
      return {
        receipt: applyNarrationMoveRequest(candidate, command, readset, context, sources, receiptId),
        sources,
      };
    if (command.type === "move" || command.type === "depart") {
      memoryRequire(
        planned.some((move) => move.effectId === effect.id),
        "movement needs its admitted actor, known destination and crossing narration",
      );
      memoryRequire(
        planned.filter((move) => move.characterId === command.who && move.segment === row.segment).length === 1,
        "an actor has conflicting movements at one moment",
      );
      return command.type === "depart"
        ? applyNarrationDeparture(candidate, command.who, readset, context, sources, receiptId, row.segment)
        : applyNarrationMove(candidate, command, readset, context, sources, receiptId, row.segment);
    }
    if (command.type === "scene.end" || command.type === "contact.end")
      return applyNarrationScene(candidate, command, readset, context, sources, receiptId, row.segment);
    if (command.type === "place.discover") {
      const kind = "discovery",
        limit = kind === "discovery" ? 2 : 8;
      memoryRequire(
        Object.values(native.receipts).filter((receipt) => receipt.kind === kind).length < limit,
        "too many native Place outcomes in one reply",
      );
      return { receipt: applyNarrationPlace(candidate, command, readset, context, sources, receiptId, at), sources };
    }
    if (command.type === "residence.request" || command.type === "residence.decide" || command.type === "appointment") {
      const playerOffer =
        command.type === "residence.request" && command.by !== "player" && readset.explicitSceneEvidence
          ? sources.findIndex((proof) => proof.actorId === "player" && proof.unitId === "input")
          : -1;
      if (playerOffer >= 0) {
        memoryRequire(
          typeof command.source[playerOffer] === "object" && "spoken" in (command.source[playerOffer] as object),
          "the player's room offer must cite their submitted spoken line",
        );
        assertNarrationDecision(candidate, "player", narrationCommunication(context), [sources[playerOffer]]);
        memoryRequire(
          sources[playerOffer].perceptions.some((p) => p.actorId === command.by && p.channel === "words"),
          "the resident must have heard the player's room offer",
        );
      }
      assertNarrationDecision(
        candidate,
        command.by,
        narrationCommunication(context),
        sources.filter((_, i) => i !== playerOffer),
      );
    }
    if (command.type === "residence.request" || command.type === "residence.decide")
      return {
        receipt: applyNarrationResidence(
          candidate,
          state,
          command,
          readset,
          sources,
          receiptId,
          at,
          (command.requires ?? []).flatMap((id) => (native.receipts[id] ? [native.receipts[id]] : [])),
        ),
        sources,
      };
    if (command.type === "appointment") {
      memoryRequire(command.when, "appointment needs its stated day");
      return {
        receipt: narrationAppointment(candidate, { ...command, when: command.when }, readset, sources, receiptId),
        sources,
      };
    }
    const focusedAccess =
      readset.focusedDecision?.kind === "access" && readset.source.scene.contactGeneration?.accessRequest;
    if (focusedAccess) {
      memoryRequire(
        sceneAccessDestinations(candidate, context.scene, focusedAccess.actorId, new Date(at)).some(
          ({ venueId, zoneId, durations }) =>
            venueId === focusedAccess.venueId &&
            zoneId === focusedAccess.zoneId &&
            durations.includes(focusedAccess.duration),
        ),
        "the requested permission changed before settlement",
      );
    }
    const before = accessBefore.get(command.venue);
    memoryRequire(before, "native access scope is missing");
    const decision =
      command.type === "access.decide"
        ? { type: command.type, by: command.by, venue: command.venue, zone: command.zone, ...command.decision }
        : command;
    const receipt = applyNarrationAccess(
      candidate,
      decision,
      readset,
      narrationCommunication(context),
      sources,
      before,
      receiptId,
      at,
    );
    if (command.type === "access.decide" && isPlayerVisitInvitation(command.decision) && command.zone) {
      const venue = findLocation(candidate, command.venue)!;
      const room = venue.zones?.find((zone) => zone.id === command.zone);
      if (("accompanies" in command.decision && command.decision.accompanies) || room?.access?.accompanied) {
        const positions = narrationPositions(context, { index: row.segment, side: "after" });
        const local = {
          ...context.scene,
          zoneId: positions.player,
          accompanying: Object.entries(positions)
            .filter(([id]) => id !== "player")
            .map(([characterId, zoneId]) => ({ characterId, zoneId })),
        };
        const scene = { ...local, ...sceneCompany(local, Object.values(native.receipts)) };
        memoryRequire(
          canEscortFromScene(
            candidate,
            scene,
            command.by,
            venue.id,
            command.zone,
            new Date(readset.calendar.instant),
            false,
          ),
          "the escort must be able to reach the invitation without crossing a declined Room",
        );
      }
    }
    return { receipt, sources };
  }
  let candidate = structuredClone(state);
  for (const row of commands) {
    if (row.effect.failure) continue;
    try {
      const next = structuredClone(candidate),
        result = apply(next, row);
      if (readset.finalResidentCrossings && "move" in result && result.move.characterId !== "player")
        assertSceneMovementCapacity(context.scene, [...native.moves, result.move]);
      candidate = next;
      native.receipts[row.effect.id] = result.receipt;
      native.sources[row.effect.id] = result.sources;
      if ("damage" in result && result.damage.length) native.damage![row.effect.id] = result.damage;
      if ("admission" in result) {
        native.admissions.push(result.admission);
        native.sceneEffects!.push({ effectId: row.effect.id, contactEndedIds: [] });
      }
      if ("sceneEffect" in result) native.sceneEffects!.push({ effectId: row.effect.id, ...result.sceneEffect });
      if ("move" in result) {
        if (result.move.characterId === "player")
          native.playerMoves.push({
            effectId: row.effect.id,
            zoneId: result.move.zoneId,
            segment: result.move.segment,
          });
        else native.moves.push({ ...result.move, effectId: row.effect.id });
        native.sceneEffects!.push({ effectId: row.effect.id, contactEndedIds: [] });
      }
    } catch (error) {
      row.effect.failure = String(error).slice(0, 2000);
    }
  }
  try {
    assertSceneMovementCapacity(context.scene, native.moves);
  } catch (error) {
    for (const move of planned)
      native.effects.find((effect) => effect.id === move.effectId)!.failure = String(error).slice(0, 2000);
  }
  native.npcCandidateHashes = Object.fromEntries(
    readset.npcCandidates.map((row) => [row.npc.id, memoryHash(findNpc(candidate, row.npc.id))]),
  );
  return {
    native,
    candidate,
    routingFailure:
      planned.some((move) => native.effects.find((effect) => effect.id === move.effectId)?.failure) ||
      admissions.some((arrival) => !native.admissions.includes(arrival)),
  };
}

/** Exact committed replay precedes every fresh native authority check. */
export function acceptNarration(
  state: VillageState,
  publication: Omit<NarrationPublication, "native">,
  submissionId: string,
  at: string,
) {
  if (acceptedNarrationEpisode(state, publication, submissionId))
    return acceptNarrationContinuity(
      state,
      {
        ...publication,
        native: { effects: [], receipts: {}, sources: {}, moves: [], playerMoves: [], admissions: [] },
      },
      submissionId,
      at,
    );
  memoryRequire(!narrationIsAbandoned(state, publication, submissionId), "this narration was explicitly abandoned");
  if (publication.readset.source.scene.visitorIntroduction) {
    const raw = publication.raw;
    memoryRequire(
      Object.keys(raw).every((key) => ["segments", "keep", "commands"].includes(key)) &&
        Array.isArray(raw.segments) &&
        raw.segments.every(
          (row) =>
            ["dialogue", "narration"].includes(asRecord(row).kind as string) && !Object.hasOwn(asRecord(row), "follow"),
        ) &&
        (raw.commands === undefined || (Array.isArray(raw.commands) && raw.commands.length === 0)) &&
        (raw.keep === undefined || (Array.isArray(raw.keep) && raw.keep.length === 0)),
      "Mari's introduction can only contain her opening greeting; no commands or lasting changes.",
    );
    if (publication.readset.visitorIntroductionFarewell) {
      const segments = (raw.segments as unknown[]).map(asRecord);
      const farewell =
        publication.readset.visitorIntroductionFarewell === 2
          ? segments.findIndex(({ id }) => id === MARI_FAREWELL_BEAT)
          : segments.length - 1;
      const spoken = ({ kind, speakerId, presentation, delivery }: Record<string, unknown>) =>
        kind === "dialogue" &&
        speakerId === PROFESSOR_MARI_ID &&
        presentation !== "aside" &&
        (delivery === undefined || delivery === "ordinary");
      // Never guess that the last sentence of an unmarked greeting is a goodbye.
      const before = farewell < 0 ? segments : segments.slice(0, farewell);
      memoryRequire(
        before.some(spoken) &&
          before.every((row) => row.kind === "narration" || spoken(row)) &&
          (farewell < 0 || segments.slice(farewell).every(spoken)),
        "Mari's introduction needs a greeting and a final spoken farewell.",
      );
    }
  }
  let raw = publication.raw;
  const omittedCrossings = new Map<string, string>();
  const selectCandidate = () =>
    resolveNarrationEffects((excluded) => {
      const prepared = prepareNarrationNative(state, publication.readset, raw, submissionId, at, excluded);

      const result = prepared.routingFailure
        ? {
            ...selectSceneEffects(prepared.native.effects, prepared.native.movementDependencies ?? []),
            held: true as const,
            usableIds: [],
            episode: undefined,
          }
        : acceptNarrationContinuity(
            prepared.candidate,
            { ...publication, native: prepared.native },
            submissionId,
            at,
            state,
            raw,
            [...omittedCrossings].map(([id, reason]) => ({ id, reason })),
          );
      return {
        ...prepared,
        result,
        provisional: prepared.native.effects
          .filter(
            (effect) =>
              prepared.native.receipts[effect.id] || prepared.native.movementDependencies?.includes(effect.id),
          )
          .map((effect) => ({ effect, sources: prepared.native.sources[effect.id] ?? [] })),
      };
    });
  let selected: ReturnType<typeof selectCandidate>;
  try {
    if (publication.readset.scenePassage?.meetLocal && Array.isArray(raw.commands))
      raw = { ...raw, commands: raw.commands.map((row) => resolveShortMeeting(state, publication.readset, row)) };
    for (;;) {
      selected = selectCandidate();
      if (!publication.readset.finalResidentCrossings || !selected.routingFailure || !Array.isArray(raw.commands))
        break;
      // A final crossing owns its narration. Recheck the surviving reply before committing any evidence.
      const failed = new Map(selected.result.rejected.map(({ id, reason }) => [id, reason]));
      const rejected = raw.commands
        .map(asRecord)
        .filter(
          ({ id, type, who }) =>
            typeof id === "string" && failed.has(id) && (type === "move" || type === "depart") && who !== "player",
        );
      if (!rejected.length || !Array.isArray(raw.segments)) break;
      const anchors = new Set(rejected.map(({ at }) => at));
      const segments = raw.segments.filter((row) => !anchors.has(asRecord(row).id));
      if (!segments.length) break;
      const ids = new Set(rejected.map(({ id }) => id));
      for (const id of ids) omittedCrossings.set(String(id), failed.get(String(id))!);
      raw = { ...raw, segments, commands: raw.commands.filter((row) => !ids.has(asRecord(row).id)) };
    }
  } catch (error) {
    if (!(error instanceof TaggedNpcAdmissionFailure)) throw error;
    return {
      held: true as const,
      rejected: [{ id: error.effectId, reason: "The NPC arrival did not pass Scene validation." }],
      acceptedIds: [],
      usableIds: [],
      episode: undefined,
    };
  }
  if (!selected.result.held) {
    for (const receipt of selected.result.episode?.commandReceipts ?? []) {
      if (receipt.kind !== "npc-introduction") continue;
      const npc = findNpc(selected.candidate, receipt.targetId);
      memoryRequire(npc, "accepted supporting character changed");
      if (npc.label === receipt.text) continue;
      npc.label = receipt.text;
      npc.revision++;
      npc.updatedAt = at;
      selected.candidate.worldPlaces.revision++;
    }
    Object.assign(state, selected.candidate);
  }
  return selected.result;
}
