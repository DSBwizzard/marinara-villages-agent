import { refreshWorkReservations } from "./venue-work.js";
import { agendaCalendar } from "./weekly-agenda.js";
import type { VenueScene } from "../models/scene-model.js";
import type { VillageState, VillageVenue } from "../models/world.js";
import { restoreResidenceRequests } from "./residence-agreement.js";
import { capturePlaceContext } from "./places.js";
import { requireSceneZoneId, sceneLayoutVenue } from "./scene-layout.js";
import { contactNeighbors, contactPosition } from "./venue-contact.js";
import type { ZonedDate } from "../../../shared/helpers/zoned-date.js";
import { scheduledPublicHours } from "./venue-access.js";
import { venueZones } from "./venue-zones.js";
import { immutableMemoryValue, memoryHash } from "./memory-integrity.js";
import { continuityActor } from "./continuity-actors.js";

/** Only the two visible crossings establish a shared absence. The route and events
 * elsewhere are never part of the account for someone who stayed behind. */
export function sharedSceneReturn(scene: VenueScene, world: VillageState, listeners: readonly string[]) {
  if (!listeners.length || scene.trespass || scene.trespassReaction || scene.unawareOccupants?.length) return;
  const moves = scene.navigationReceipts?.filter((r) => r.originZoneId !== r.destinationZoneId);
  const arrival = moves?.at(-1);
  if (!arrival || arrival.trespass || arrival.destinationZoneId !== scene.zoneId) return;
  const departure = moves?.findLast((r) => r.originZoneId === scene.zoneId);
  if (!departure?.departureWitnesses) return;
  const line = scene.lines.findLast((l) => l.id.startsWith("arrival-"));
  if (
    line?.at !== arrival.at ||
    line.zoneId !== scene.zoneId ||
    line.id !== "arrival-" + memoryHash([scene.id, arrival.id]).slice(0, 32)
  )
    return;
  const shared = listeners.every(
    (id) =>
      line.physicalIdsAfter?.includes(id) &&
      departure.departureWitnesses!.some(
        (actor) => actor.id === id && actor.incarnation === continuityActor(world, id)?.incarnation,
      ),
  );
  if (!shared) return;
  const awayMs = Date.parse(arrival.at) - Date.parse(departure.at);
  if (!Number.isFinite(awayMs) || awayMs < 0) return;
  const minutes = Math.floor(awayMs / 60000);
  const together = (move: typeof arrival) => move.companions?.filter((id) => listeners.includes(id));
  return {
    playerAwayFromRoom: minutes ? minutes + (minutes === 1 ? " minute" : " minutes") : "under a minute",
    leftWith: together(departure),
    returnedWith: together(arrival),
    sharedObservation: "Player left this room and came back.",
  };
}

/** Report a reunion once, from recorded attendance only. A pause, a new
 * participant or a group moving together establishes no individual absence. */
export function rejoinedSceneListeners(scene: VenueScene, world: VillageState, listeners: readonly string[]) {
  if (listeners.length < 2 || scene.trespass || scene.trespassReaction || scene.unawareOccupants?.length) return;
  const last = world.episodes.records.findLast((ep) => ep.sceneId === scene.id);
  if (!last || last.id === scene.conversationThrough) return;
  const start = scene.lines.findLastIndex((l) => l.id === last.segments[0]?.id);
  if (start < 0) return;
  const changes = scene.lines.slice(start).filter((l) => l.physicalIdsAfter && !l.contactHidden && !l.narratorOnly);
  const present = changes.at(-1)?.physicalIdsAfter;
  if (!present || !listeners.every((id) => present.includes(id))) return;
  const together = (ep: typeof last, id: string) => {
    const zone = ep.actors.find((a) => a.id === "player")?.zoneId;
    return (
      !!zone &&
      ep.actors.some(
        (a) => a.id === id && a.zoneId === zone && a.incarnation === continuityActor(world, id)?.incarnation,
      )
    );
  };
  const apart = listeners.filter(
    (id) => !together(last, id) || changes.some((line) => !line.physicalIdsAfter!.includes(id)),
  );
  if (!apart.length || apart.length === listeners.length) return;
  const through = scene.conversationThrough
    ? world.episodes.records.findLastIndex((ep) => ep.id === scene.conversationThrough)
    : -1;
  if (scene.conversationThrough && through < 0) return;
  // Admissions already appear in the accepted cast. Their assigned Zone
  // cannot prove they were present before an earlier attendance snapshot.
  const rejoined = apart.filter(
    (id) =>
      world.episodes.records.findLastIndex(
        (ep) =>
          ep.sceneId === scene.id &&
          together(ep, id) &&
          (ep !== last || !ep.commandReceipts.some((r) => r.admission && r.targetId === id)),
      ) > through,
  );
  return rejoined.length ? rejoined : undefined;
}

/** Current writer context, never evidence or a public attendance/room disclosure. */
export function sceneLocationContext(
  scene: VenueScene,
  venue: VillageVenue,
  actorIds: readonly string[],
  activities: readonly { actorId: string; doing: string }[] = [],
  authority?: VillageState,
  requestTime?: ZonedDate,
) {
  const current = sceneLayoutVenue(venue, scene);
  const zones = venueZones(current);
  const origin = requireSceneZoneId(scene);
  const adjacent = contactNeighbors(venue, origin, scene);
  const visitorHours = zones.flatMap((zone) => {
    if (!requestTime || (zone.id !== origin && !adjacent.includes(zone.id))) return [];
    const hours = scheduledPublicHours(current, zone, requestTime);
    return hours ? [{ zone: zone.name, ...hours }] : [];
  });
  const knownZone = (id: string) => {
    const zone = zones.find((row) => row.id === id);
    return zone && (id === origin || zone.seen) ? { id: zone.id, name: zone.name, kind: zone.kind } : undefined;
  };
  const move = scene.navigationReceipts?.findLast((row) => row.originZoneId !== row.destinationZoneId);
  const lastArrival = scene.lines.findLast((line) => line.id.startsWith("arrival-"));
  const arrivedFrom =
    move?.destinationZoneId === origin &&
    move.originZoneId === scene.enteredFromZoneId &&
    lastArrival?.zoneId === origin &&
    lastArrival.at === move.at &&
    lastArrival.id === "arrival-" + memoryHash([scene.id, move.id]).slice(0, 32)
      ? knownZone(move.originZoneId)
      : undefined;
  return {
    venue: scene.placeName,

    player: { zone: knownZone(origin) ?? { id: origin } },
    ...(visitorHours.length ? { publicVisitingHours: visitorHours } : {}),
    residents: [...new Set(actorIds)]
      .filter((id) => !scene.departedIds?.includes(id))
      .map((characterId) => {
        const physicalZone = contactPosition(scene, characterId);
        const position = physicalZone || (scene.activeIds.includes(characterId) ? origin : "");
        const doing = activities.find((activity) => activity.actorId === characterId)?.doing;
        const traveler =
          arrivedFrom && physicalZone === origin && move?.companions?.includes(characterId) && authority
            ? continuityActor(authority, characterId)
            : undefined;
        const priorIdentity =
          traveler &&
          authority?.episodes.records
            .findLast(
              (episode) =>
                episode.sceneId === scene.id &&
                episode.seed === scene.villageSeed &&
                episode.acceptedAt <= move!.at &&
                episode.actors.some((actor) => actor.id === characterId),
            )
            ?.actors.find((actor) => actor.id === characterId);
        return {
          characterId,
          name: scene.participants.find((row) => row.characterId === characterId)?.name ?? characterId,
          location: !position
            ? "unrecorded"
            : position === origin
              ? "with player"
              : adjacent.includes(position)
                ? "adjacent Zone, apart from player"
                : "offstage, apart from player",
          ...(scene.arrival?.outing?.party[characterId]?.incarnation &&
          scene.arrival.outing.party[characterId].incarnation ===
            scene.continuity?.facts.villagers.find((row) => row.characterId === characterId)?.incarnation
            ? { arrivedWithPlayer: { from: scene.arrival.outing.from, at: scene.startedAt } }
            : {}),
          ...(knownZone(position) ? { zone: knownZone(position) } : {}),
          ...(traveler && priorIdentity?.incarnation === traveler.incarnation
            ? { arrivedWithPlayerFrom: arrivedFrom }
            : {}),
          ...(doing ? { doing } : {}),
        };
      }),
  };
}

// Request snapshots contain native circumstances; continuity and accepted history retain their own immutable evidence.
export const sceneContinuityFields = [
  "name",
  "setting",
  "worldName",
  "worldRules",
  "narrative",
  "foundedAt",
  "seed",
  "timeZone",
  "playerName",
  "playerDescription",
  "playerPersonaId",
  "playerPersonaName",
  "playerPersonaIdentity",
  "playerIdentityRepair",
  "playerBackground",
  "villagers",
  "visitors",
  "venues",
  "residences",
  "residentPlans",
  "opening",
] as const satisfies readonly (keyof VillageState)[];

export type SceneContinuity = {
  version: 4;
  seed: string;
  setupAt: string;
  capturedAt: string;
  facts: Pick<VillageState, (typeof sceneContinuityFields)[number]> & { worldPlaces?: VillageState["worldPlaces"] };
};
export function cloneSceneFacts(facts: SceneContinuity["facts"]): SceneContinuity["facts"] {
  return structuredClone(facts);
}
export function captureSceneContinuity(state: VillageState, scene: VenueScene, now: number): SceneContinuity {
  const facts = cloneSceneFacts(
    Object.fromEntries(sceneContinuityFields.map((key) => [key, state[key]])) as unknown as SceneContinuity["facts"],
  );
  // The simulation cursor can lag behind an arrival. Project shifts once at admission.
  refreshWorkReservations(facts, agendaCalendar(state, new Date(now)));
  const attending = new Set([
    ...scene.participants.map((person) => person.characterId),
    ...(scene.sceneAttendance?.occupants ?? []).map((person) => person.characterId),
  ]);
  if (facts.visitors) facts.visitors = facts.visitors.filter((person) => attending.has(person.characterId));
  else delete facts.visitors;
  facts.worldPlaces = capturePlaceContext(
    state,
    scene.placeId,
    scene.participants.map((person) => person.characterId),
  );
  return immutableMemoryValue({
    version: 4,
    seed: state.seed,
    setupAt: state.setupAt,
    capturedAt: new Date(now).toISOString(),
    facts,
  });
}

/** Frozen native request circumstances never replace live write authority or individual continuity. */
export function sceneContinuityView(current: VillageState, scene: VenueScene): VillageState {
  const context = scene.continuity;
  if (!context || context.seed !== current.seed || scene.villageSeed !== current.seed) return current;
  const view = {
    ...current,
    ...cloneSceneFacts(context.facts),
    playerIdentityRepair: context.facts.playerIdentityRepair,
    visitors: context.facts.visitors ?? [],
  };
  restoreResidenceRequests(view);
  return view;
}
