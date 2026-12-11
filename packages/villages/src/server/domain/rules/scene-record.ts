import { contactNeighborIds } from "../../../shared/helpers/zone-contact.js";
import { contactPosition } from "./venue-contact.js";
import { findCardCharacter } from "./visitors.js";
import type { VenueLine, VenueScene } from "../models/scene-model.js";

// A recorded move can place an admitted actor. It cannot admit another witness.
export function scenePresentIds(session: VenueScene) {
  const ids = new Set([
    ...(session.sceneAttendance?.occupants ?? []).map(({ characterId }) => characterId),
    ...session.activeIds,
  ]);
  return [...ids].filter((id) => id !== "player" && !session.departedIds?.includes(id));
}

export function sceneActorPositions(session: VenueScene) {
  const positions = new Map([["player", session.zoneId ?? "exterior"]]);
  for (const id of scenePresentIds(session)) {
    const zone = contactPosition(session, id);
    if (zone) positions.set(id, zone);
  }
  return positions;
}

export function hearingAudienceAt(
  positions: ReadonlyMap<string, string>,
  layout: NonNullable<VenueScene["sceneAttendance"]>["layout"],
) {
  const playerZone = positions.get("player");
  if (!playerZone) return [];
  const zones = new Set([playerZone, ...contactNeighborIds(layout, playerZone)]);
  return [...positions].filter(([id, zone]) => id !== "player" && zones.has(zone));
}

export function sceneHearingAudience(session: VenueScene) {
  return hearingAudienceAt(sceneActorPositions(session), session.sceneAttendance?.layout ?? [])
    .map(([id, zone]) => {
      const incarnation = session.continuity && findCardCharacter(session.continuity.facts, id)?.incarnation;
      return [id, zone, incarnation] as const;
    })
    .sort(([a], [b]) => a.localeCompare(b));
}

export function lastAppliedEpisode(session: VenueScene) {
  return session.submissions.findLast((turn) => turn.acceptance.status === "applied" && turn.episodeId)?.episodeId;
}

export function sceneFingerprint(session: VenueScene, audience = sceneHearingAudience(session)) {
  return [
    JSON.stringify([
      session.status,
      session.zoneId,
      session.area,
      session.privateOwnerId,
      session.conversationThrough,
      session.activeIds,
      audience,
      session.participants,
      session.recap,
      session.continuity?.facts.venues
        .find((venue) => venue.id === session.placeId)
        ?.zones?.filter((zone) => zone.id === session.zoneId || zone.seen)
        .map((zone) => [
          zone.id,
          zone.name,
          zone.kind,
          zone.connectedTo,
          zone.id === session.zoneId ? zone.description : undefined,
        ]),
    ]),
    session.lines.filter((line) => line.kind !== "input").map((line) => line.id),
  ] as const;
}
export function pendingProgressTurns(session: VenueScene, foundedAt: string) {
  return session.submissions.filter(
    (turn) =>
      (turn.acceptance.status === "pending" || turn.acceptance.status === "held") &&
      (!foundedAt || Date.parse(turn.at) >= Date.parse(foundedAt)),
  );
}
export function appendLine(session: VenueScene, line: VenueLine): void {
  session.lines.push({ ...line, zoneId: line.zoneId ?? session.zoneId });
}
