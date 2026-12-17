import { ZonedDate } from "../../../shared/helpers/zoned-date.js";
import type { VillageState } from "../models/world.js";
import type { VenueScene } from "../models/scene-model.js";
import { contactCanEnter, contactPath, contactPosition } from "./venue-contact.js";
import { sameSceneRoutine } from "./scene-attendance.js";
import { MAX_ZONE_VILLAGERS } from "./venue-model.js";
import { villagePresence } from "./village-projections.js";
import { agendaAt } from "./agenda-plan.js";
import { resolveVenueZone, zoneClosed } from "./venue-zones.js";

export function outingRoute(
  state: VillageState,
  from: string,
  fromZone: string,
  to: string,
  actor: string,
  at: Date,
  scene?: VenueScene,
  withPlayer = false,
) {
  const origin = state.venues.find((venue) => venue.id === from);
  const target = state.venues.find((venue) => venue.id === to);
  const entrance = target && resolveVenueZone(target, "exterior");
  const sourceEntrance = origin && resolveVenueZone(origin, "exterior");
  if (
    !origin ||
    !target ||
    origin === target ||
    !entrance ||
    !sourceEntrance ||
    zoneClosed(sourceEntrance) ||
    zoneClosed(entrance) ||
    !contactCanEnter(state, target, entrance.id, actor, undefined, at, false)
  )
    return false;
  const live = scene && {
    ...scene,
    continuity: undefined,
    sceneAttendance: scene.sceneAttendance && { ...scene.sceneAttendance, layout: undefined },
  };
  return !!contactPath(state, origin, fromZone, sourceEntrance.id, actor, live, at, false, withPlayer);
}

export function outingPresence(state: VillageState, at: Date) {
  const local = new ZonedDate(at, state.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone);
  return villagePresence(state, local.getHours() * 60 + local.getMinutes(), local);
}

export function outingCapacity(presence: ReturnType<typeof outingPresence>, to: string, actors: string[]) {
  const others = [...presence].filter(
    ([id, place]) => !actors.includes(id) && place.id === to && place.zoneId === "exterior",
  );
  return Math.max(0, MAX_ZONE_VILLAGERS - others.length);
}

export function outingAvailable(state: VillageState, id: string, at: Date) {
  const resident = state.villagers.find((row) => row.characterId === id);
  if (!resident) return false;
  const local = new ZonedDate(at, state.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone);
  const block = agendaAt(resident.agenda, local.getHours() * 60 + local.getMinutes(), local);
  return !block?.commitmentId && !block?.essential && block?.purpose !== "work";
}

export function playerOuting(
  state: VillageState,
  scene: VenueScene,
  destination: string,
  at: Date,
  presence = outingPresence(state, at),
) {
  const companions = (scene.movementAgreements ?? [])
    .filter((row) => row.following && (row.outingVenue === destination || row.outingVenue === "*"))
    .flatMap((row) => {
      const person = state.villagers.find(
        (resident) => resident.characterId === row.actorId && resident.incarnation === row.incarnation,
      );
      if (!person || !contactPosition(scene, row.actorId)) return [];
      const reason =
        !sameSceneRoutine(state, scene, row.actorId, at) || !outingAvailable(state, row.actorId, at)
          ? "Their schedule changed"
          : contactPosition(scene, row.actorId) !== scene.zoneId
            ? "Meet up before leaving"
            : !outingRoute(state, scene.placeId, scene.zoneId!, destination, row.actorId, at, scene, true)
              ? "They cannot take this route"
              : !outingCapacity(presence, destination, [row.actorId])
                ? "The Entrance is full"
                : undefined;
      return [{ id: row.actorId, name: person.cardSnapshot.name, available: !reason, ...(reason && { reason }) }];
    });
  const allowed = outingRoute(state, scene.placeId, scene.zoneId!, destination, "player", at, scene);
  const available = companions.filter((row) => row.available).map((row) => row.id);
  const maxCompanions = Math.min(available.length, outingCapacity(presence, destination, available));
  return { allowed, companions, maxCompanions };
}

/** Named company already promised for this destination counts toward the party that must fit. */
export function outingPartyFits(
  presence: ReturnType<typeof outingPresence>,
  destination: string,
  committed: string[],
  actor: string,
) {
  const party = [...new Set([...committed, actor])];
  return party.length <= outingCapacity(presence, destination, party);
}
export function committedOutingParty(state: VillageState, scene: VenueScene, destination: string, at: Date) {
  return (scene.movementAgreements ?? [])
    .filter(
      (row) =>
        row.following &&
        (row.outingVenue === destination || row.outingVenue === "*") &&
        contactPosition(scene, row.actorId) &&
        state.villagers.some(
          (resident) => resident.characterId === row.actorId && resident.incarnation === row.incarnation,
        ) &&
        sameSceneRoutine(state, scene, row.actorId, at) &&
        outingAvailable(state, row.actorId, at),
    )
    .map((row) => row.actorId);
}
