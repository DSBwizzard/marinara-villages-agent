import type { AcceptedEpisode } from "../models/episode-model.js";
import type { VenueLine, VenueScene } from "../models/scene-model.js";
import { memoryRequire } from "./memory-integrity.js";
import { contactNeighbors, contactPosition, retainsCompanyRefusal } from "./venue-contact.js";
import { movedAttentionContacts } from "./scene-attention.js";
import { findLocation } from "./places.js";
import { admitNpcParticipants } from "./npc-participation.js";
import { settleTrespassReaction, trespassEncounter } from "./scene-trespass.js";
import { positionedEpisodeLines } from "./episode-sources.js";
import { hearingAudienceAt, lastAppliedEpisode, sceneActorPositions } from "./scene-record.js";

/** Applied with the saved turn's receipt; a lost acknowledgement reuses this canonical result. */
export function applyAcceptedSceneDelta(scene: VenueScene, episode: AcceptedEpisode) {
  const delta = episode.sceneDelta;
  if (!delta) {
    settleAwareness(scene, scene, episode);
    recordDoorwayAnswers(scene, episode);
    if (scene.trespassReaction) settleTrespassReaction(scene);
    return;
  }
  memoryRequire(
    scene.id === episode.sceneId &&
      scene.villageSeed === episode.seed &&
      scene.sceneRevision === delta.expectedRevision,
    "accepted Scene transition needs its admitted revision",
  );
  const before = structuredClone(scene),
    moves = episode.commandReceipts
      .flatMap((receipt) => (receipt.movement ? [{ ...receipt.movement, id: receipt.id }] : []))
      .toSorted((a, b) => a.segment - b.segment);
  if (episode.commandReceipts.some((r) => r.movement || r.admission || r.departure)) {
    const initial = sceneActorPositions(scene);
    const listeners = (positions: ReadonlyMap<string, string>) =>
      new Set(hearingAudienceAt(positions).map(([id]) => id));
    let previous = listeners(initial);
    let ended = false;
    for (const { positions } of positionedEpisodeLines(episode, initial)) {
      const current = listeners(positions);
      if (previous.size && ![...previous].some((id) => current.has(id))) ended = true;
      previous = current;
    }
    if (ended) {
      // On a same-reply return, the complete departure and return establish the new situation.
      const through = previous.size ? lastAppliedEpisode(scene) : episode.id;
      if (through) scene.conversationThrough = through;
    }
  }
  admitNpcParticipants(
    scene,
    episode.commandReceipts.flatMap((receipt) => (receipt.admission ? [receipt.admission] : [])),
  );
  for (const receipt of episode.commandReceipts) {
    if (receipt.kind !== "npc-introduction") continue;
    for (const person of [...scene.participants, ...(scene.sceneAttendance?.occupants ?? [])]) {
      if (person.characterId === receipt.targetId) person.name = receipt.text;
    }
  }
  for (const move of moves) {
    const from = move.actorId === "player" ? scene.zoneId : contactPosition(scene, move.actorId);
    memoryRequire(from === move.from, "accepted movement needs its admitted prior position");
    if (move.actorId === "player") {
      scene.enteredFromZoneId = move.from;
      scene.zoneId = move.zoneId;
      delete scene.trespass;
      scene.area = move.area;
      scene.privateOwnerId = move.privateOwnerId;
      scene.privateAccessOwnerId = "";
      scene.recap = "";
      const companions = moves
        .filter(
          (other) =>
            other.actorId !== "player" &&
            other.from === move.from &&
            other.zoneId === move.zoneId &&
            other.segment === move.segment,
        )
        .map(({ actorId }) => actorId);
      scene.navigationReceipts ??= [];
      scene.navigationReceipts.push({
        id: move.id,
        originZoneId: move.from,
        destinationZoneId: move.zoneId,
        at: episode.acceptedAt,
        ...(companions.length ? { companions } : {}),
      });
      const zone = findLocation(scene.continuity?.facts, scene.placeId)?.zones?.find((zone) => zone.id === move.zoneId);
      if (zone && !zone.seen) zone.seen = true;
    } else {
      scene.actorTrespasses = (scene.actorTrespasses ?? []).filter((row) => row.actorId !== move.actorId);
      if (move.trespass)
        scene.actorTrespasses.push({ actorId: move.actorId, zoneId: move.zoneId, reason: move.trespass });
      scene.accessPreviousZones ??= {};
      scene.accessPreviousZones[move.actorId] = move.from;
      scene.accompanying = [
        ...(scene.accompanying ?? []).filter((row) => row.characterId !== move.actorId),
        { characterId: move.actorId, zoneId: move.zoneId },
      ];
    }
  }
  Object.assign(scene, sceneCompany(scene, episode.commandReceipts));
  if (moves.length) {
    const venue = scene.contactGeneration?.venue ?? findLocation(scene.continuity?.facts, scene.placeId);
    memoryRequire(venue, "accepted movement lost its captured Place");
    scene.doorwayContacts = movedAttentionContacts(venue, before, scene);
    const ids = [
      ...new Set([...scene.activeIds, ...(scene.sceneAttendance?.occupants ?? []).map((row) => row.characterId)]),
    ];
    scene.activeIds = ids.filter((id) => contactPosition(scene, id) === scene.zoneId);
    for (const { characterId, name, doing } of scene.sceneAttendance?.occupants ?? []) {
      if (
        contactPosition(scene, characterId) === scene.zoneId &&
        !scene.participants.some((person) => person.characterId === characterId)
      )
        scene.participants.push({ characterId, name, doing });
    }
  }
  for (const receipt of episode.commandReceipts) {
    const departure = receipt.departure;
    if (!departure) continue;
    memoryRequire(
      contactPosition(scene, departure.actorId) === departure.from,
      "accepted departure needs its admitted prior position",
    );
    scene.departedIds = [...new Set([...(scene.departedIds ?? []), departure.actorId])];
    scene.activeIds = scene.activeIds.filter((id) => id !== departure.actorId);
    scene.accompanying = scene.accompanying?.filter((row) => row.characterId !== departure.actorId);
    scene.actorTrespasses = scene.actorTrespasses?.filter((row) => row.actorId !== departure.actorId);
    scene.companyRefusals = scene.companyRefusals?.filter((row) => row.actorId !== departure.actorId);
    scene.movementAgreements = scene.movementAgreements?.filter((row) => row.actorId !== departure.actorId);
    scene.doorwayContacts = scene.doorwayContacts?.filter((row) => row.characterId !== departure.actorId);
  }
  for (const { outing } of episode.commandReceipts) {
    if (!outing) continue;
    const leaving = new Set(outing.actors);
    scene.departedIds = [...new Set([...(scene.departedIds ?? []), ...leaving])];
    scene.activeIds = scene.activeIds.filter((id) => !leaving.has(id));
    scene.accompanying = scene.accompanying?.filter((row) => !leaving.has(row.characterId));
    scene.actorTrespasses = scene.actorTrespasses?.filter((row) => !leaving.has(row.actorId));
    scene.companyRefusals = scene.companyRefusals?.filter((row) => !leaving.has(row.actorId));
    scene.movementAgreements = scene.movementAgreements?.filter((row) => !leaving.has(row.actorId));
    scene.doorwayContacts = scene.doorwayContacts?.filter((row) => !leaving.has(row.characterId));
  }
  const ended = new Set(delta.contactEndedIds);
  recordDoorwayAnswers(scene, episode);
  scene.doorwayContacts = scene.doorwayContacts?.filter((row) => !ended.has(row.characterId));
  scene.activeIds = scene.activeIds.filter((id) => !ended.has(id) || contactPosition(scene, id) === scene.zoneId);
  if (delta.closed) {
    scene.status = "closed";
    scene.endedAt = episode.acceptedAt;
    scene.endReason = "scene";
  }
  settleAwareness(scene, before, episode);
  settleTrespassReaction(scene, delta.trespassReactionId);
}

function recordDoorwayAnswers(scene: VenueScene, episode: AcceptedEpisode) {
  if (scene.id !== episode.sceneId || scene.villageSeed !== episode.seed) return;
  const venue = scene.contactGeneration?.venue ?? findLocation(scene.continuity?.facts, scene.placeId);
  if (venue && scene.zoneId) {
    const neighbors = contactNeighbors(venue, scene.zoneId, scene);
    for (const line of episode.segments) {
      if (!isDoorwayAnswer(line)) continue;
      const zoneId = contactPosition(scene, line.speakerId);
      if (
        zoneId !== line.zoneId ||
        !neighbors.includes(zoneId) ||
        scene.doorwayContacts?.some((contact) => contact.characterId === line.speakerId)
      )
        continue;
      (scene.doorwayContacts ??= []).push({
        characterId: line.speakerId,
        playerZoneId: scene.zoneId,
        characterZoneId: zoneId,
        delivery: "voice",
      });
    }
  }
}

export function isDoorwayAnswer(line: VenueLine) {
  return (
    line.kind === "dialogue" &&
    line.viaDoorway &&
    line.targetId === "player" &&
    !line.contactHidden &&
    line.heardBy.includes("player")
  );
}

export function sceneCompany(scene: VenueScene, receipts: AcceptedEpisode["commandReceipts"]) {
  let agreements = (scene.movementAgreements ?? []).filter((row) =>
    row.outingVenue
      ? !!contactPosition(scene, row.actorId)
      : (row.following || row.from === scene.zoneId) && contactPosition(scene, row.actorId) === scene.zoneId,
  );
  let refusals = (scene.companyRefusals ?? []).filter((row) => retainsCompanyRefusal(scene, row));
  for (const decision of receipts
    .flatMap((row) => (row.movementAgreement ? [row.movementAgreement] : []))
    .sort((a, b) => a.segment - b.segment)) {
    if (!decision.agrees && !decision.following) {
      agreements = agreements.filter(
        (row) => row.actorId !== decision.actorId || row.following || row.zoneId !== decision.zoneId,
      );
      if (
        decision.from === scene.zoneId &&
        retainsCompanyRefusal({ ...scene, movementAgreements: agreements }, decision)
      ) {
        const prior = refusals.find(
          (row) => row.actorId === decision.actorId && row.incarnation === decision.incarnation,
        );
        refusals = [
          ...refusals.filter((row) => row.actorId !== decision.actorId),
          {
            actorId: decision.actorId,
            incarnation: decision.incarnation,
            refusedAt: {
              ...prior?.refusedAt,
              [decision.zoneId]: decision.refusedAtAccessRevision ?? Number.MAX_SAFE_INTEGER,
            },
          },
        ];
      }
      continue;
    }
    agreements = agreements.filter(
      (row) => row.actorId !== decision.actorId || (decision.agrees && !!row.following !== !!decision.following),
    );
    if (
      decision.agrees &&
      (decision.outingVenue
        ? !!contactPosition(scene, decision.actorId)
        : decision.from === scene.zoneId && contactPosition(scene, decision.actorId) === decision.from)
    ) {
      const { agrees: _agrees, segment: _segment, ...agreement } = decision;
      agreements.push(agreement);
    }
  }
  return { movementAgreements: agreements, companyRefusals: refusals.length ? refusals : undefined };
}

function settleAwareness(scene: VenueScene, before: VenueScene, episode: AcceptedEpisode) {
  if (scene.id !== episode.sceneId || scene.villageSeed !== episode.seed) return;
  const unaware = new Set([
    ...(before.unawareOccupants ?? []),
    ...(episode.sceneDelta?.trespassReactionId ? (before.trespassReaction?.witnesses ?? []) : []),
  ]);
  if (unaware.size) {
    const local = trespassEncounter(scene)?.witnesses ?? [];
    const turn = scene.submissions.find((t) => t.id === episode.submissionId);
    if (turn?.targetId && (turn.moveWithZoneId || turn.accessRequest || turn.plan || turn.sceneAction))
      unaware.delete(turn.targetId);
    for (const segment of episode.segments) {
      if (segment.performedBy) unaware.delete(segment.performedBy);
      if (segment.kind !== "narration") {
        unaware.delete(segment.speakerId);
        if (segment.targetId) unaware.delete(segment.targetId);
      }
    }
    const remaining = local.filter((id) => unaware.has(id));
    if (remaining.length) scene.unawareOccupants = remaining;
    else delete scene.unawareOccupants;
  }
}
