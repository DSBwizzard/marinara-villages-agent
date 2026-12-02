import { contactNeighborIds } from "../../../shared/helpers/zone-contact.js";
import { contactPosition } from "./venue-contact.js";
import type { VenueLine, VenueScene } from "../models/scene-model.js";

export function sceneFingerprint(session: VenueScene) {
  const neighbors = contactNeighborIds(session.sceneAttendance?.layout ?? [], session.zoneId ?? "");
  const audience = (session.sceneAttendance?.occupants ?? [])
    .flatMap((actor) => {
      const zone = contactPosition(session, actor.characterId);
      if (
        !zone ||
        (zone !== session.zoneId &&
          !(
            neighbors.includes(zone) &&
            session.doorwayContacts?.some(
              (row) =>
                row.characterId === actor.characterId &&
                row.playerZoneId === session.zoneId &&
                row.characterZoneId === zone,
            )
          ))
      )
        return [];
      const incarnation = session.continuity?.facts.villagers.find(
        (person) => person.characterId === actor.characterId,
      )?.incarnation;
      return [[actor.characterId, zone, incarnation]];
    })
    .sort(([a], [b]) => a!.localeCompare(b!));
  return [
    JSON.stringify([
      session.status,
      session.zoneId,
      session.area,
      session.privateOwnerId,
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
