import type { VenueScene } from "../models/scene-model.js";
import type { VillageState } from "../models/world.js";
import { sceneAppointmentChoices, sceneBookedDiscussions } from "./agenda-overview.js";
import { continuityActor } from "./continuity-actors.js";
import { conflict } from "./errors.js";
import { findLocation } from "./places.js";
import { sceneMoveWithPlan } from "./resident-movement.js";
import { accessOfferToken, sceneAccessDestinations } from "./scene-visit-speech.js";
import { applyAccessCommand, readAccessCommand } from "./venue-access.js";
import { ZonedDate } from "../../../shared/helpers/zoned-date.js";
import { memoryHash } from "./memory-integrity.js";
import { retainNativeFact } from "./native-continuity.js";
import { contactPosition } from "./venue-contact.js";

export function sceneAppointmentReference(
  world: VillageState,
  scene: VenueScene,
  at: string,
  token: string,
  actorId: string,
) {
  const idleScene = { ...scene, operation: undefined };
  const booked = sceneBookedDiscussions(world, idleScene, new Date(at)).find(
    (row) => row.token === token && row.actorId === actorId,
  );
  if (booked) return { kind: "booking" as const, id: booked.id };
  const pending = sceneAppointmentChoices(world, idleScene, new Date(at)).find(
    (row) => row.token === token && row.actorId === actorId,
  );
  if (pending) return { kind: "appointment" as const, id: pending.id };
}

// A later conversation does not cancel an invitation. Movement or other
// changes to the captured Scene invalidate it even if the party returns.
function lastInvitation(world: VillageState, scene: VenueScene, kind: "move" | "access") {
  const i = scene.submissions.findLastIndex((row) => (kind === "move" ? !!row.moveWithZoneId : !!row.accessRequest));
  const turn = scene.submissions[i];
  if (
    !turn?.invitation ||
    turn.acceptance.status !== "applied" ||
    !turn.episodeId ||
    scene.status !== "active" ||
    scene.villageSeed !== world.seed ||
    scene.continuity?.setupAt !== world.setupAt ||
    turn.invitation.revision + scene.submissions.length - i - 1 !== scene.sceneRevision ||
    scene.submissions
      .slice(i + 1)
      .some((row) => row.acceptance.status !== "applied" || row.zoneIdAtTurn !== scene.zoneId) ||
    !scene.activeIds.includes(turn.targetId) ||
    turn.zoneIdAtTurn !== scene.zoneId ||
    contactPosition(scene, turn.targetId) !== scene.zoneId ||
    continuityActor(world, turn.targetId)?.incarnation !== turn.invitation.incarnation
  )
    return;
  return turn;
}

export function offeredSceneMove(world: VillageState, scene: VenueScene, at: string) {
  const turn = lastInvitation(world, scene, "move");
  const venue = turn?.moveWithZoneId && findLocation(world, scene.placeId);
  if (!venue || !turn?.moveWithZoneId) return;
  const move = { actorId: turn.targetId, zoneId: turn.moveWithZoneId };
  const plan = sceneMoveWithPlan(world, venue, scene, move, new ZonedDate(at, world.timeZone));
  const person = scene.participants.find((p) => p.characterId === move.actorId);
  if (plan && person)
    return {
      move,
      token: memoryHash([world.seed, scene.id, turn.episodeId, move]),
      terms: "Go to " + (plan.zone.kind === "exterior" ? venue.name : plan.zone.name) + " with " + person.name,
    };
}

function offeredAccess(world: VillageState, scene: VenueScene, at: string) {
  const turn = lastInvitation(world, scene, "access");
  const request = turn?.accessRequest;
  if (!turn || !request || request.actorId !== turn.targetId) return;
  const venue = findLocation(world, request.venueId);
  if (!venue?.access || turn.invitation?.accessRevision !== venue.access.revision) return;
  const destination = sceneAccessDestinations(world, scene, request.actorId, new Date(at)).find(
    (d) => d.venueId === request.venueId && d.zoneId === request.zoneId && d.durations.includes(request.duration),
  );
  if (!destination) return;
  const token = accessOfferToken(scene, turn);
  const terms =
    destination.label +
    (request.duration === "standing"
      ? " — standing permission during visitor hours"
      : request.venueId === scene.placeId
        ? " — this visit during visitor hours"
        : " — one visit during visitor hours");
  return {
    request,
    venue,
    lines: turn.replyLineIds,
    choice: { token, terms, permission: true as const },
  };
}

export function sceneOfferChoices(world: VillageState, scene: VenueScene, at: string) {
  const idle = !scene.operation || scene.operation.status === "complete";
  const access = idle && offeredAccess(world, scene, at);
  const move = idle && offeredSceneMove(world, scene, at);
  return [
    ...(access ? [access.choice] : []),
    ...(move ? [move] : []),
    ...sceneBookedDiscussions(world, scene, new Date(at)).map(({ token, terms, actorId }) => ({
      token,
      terms,
      actorIds: [actorId],
    })),
  ];
}

export function acceptSceneAccess(world: VillageState, scene: VenueScene, token: string, at: string) {
  const id = "player-offer-accept-" + token;
  if (
    world.episodes.records.some(
      (episode) =>
        episode.submissionId === id &&
        episode.commandReceipts.some((receipt) => receipt.kind === "access" && receipt.id === id),
    )
  )
    return;
  if (!scene.operation || scene.operation.status === "complete") {
    const offer = offeredAccess(world, scene, at);
    if (offer?.choice.token === token) {
      const { request, venue, lines } = offer;
      const command = readAccessCommand({
        action: "invite",
        operationId: id,
        expectedRevision: venue.access!.revision,
        visitorId: "player",
        zoneId: request.zoneId,
        duration: request.duration,
        accompanied: false,
        outsideHours: false,
        ...(venue.id === scene.placeId && { sceneId: scene.id }),
      });
      applyAccessCommand(venue, command, request.actorId, at, ["player", request.actorId], lines);
      retainNativeFact(
        world,
        {
          id,
          kind: "access",
          targetId: venue.id,
          revision: venue.access!.revision,
          text: "Player accepted access to " + offer.choice.terms + ".",
          witnesses: ["player", request.actorId],
        },
        at,
      );
      return;
    }
  }
  throw conflict("That permission changed. Ask for access again.", "OFFER_CHANGED");
}
