import type { NarrationReadset } from "../models/narration-model.js";
import type { VenueScene } from "../models/scene-model.js";
import type { VillageState } from "../models/world.js";
import { continuityActor } from "./continuity-actors.js";
import { memoryHash } from "./memory-integrity.js";
import { findLocation } from "./places.js";
import { accessExits, projectLiveAttendance, sceneZoneOccupants } from "./scene-attendance.js";
import { sceneAccessContext } from "./venue-contact.js";

export function sceneAudienceMatches(state: VillageState, scene: VenueScene, readset: NarrationReadset, now: Date) {
  const { source, setupAt } = readset;
  const venue = findLocation(state, scene.placeId);
  if (
    !venue ||
    state.setupAt !== setupAt ||
    state.seed !== source.seed ||
    scene.zoneId !== source.scene.zoneId ||
    source.actors.some((actor) => continuityActor(state, actor.id)?.incarnation !== actor.incarnation)
  )
    return false;
  const live = projectLiveAttendance(state, scene, venue, now);
  const projected = {
    ...scene,
    accompanying: live.accompanying,
    departedIds: live.departedIds,
    sceneAttendance: live.attendance,
  };
  const before = sceneAccessContext(source.scene).positions!,
    after = sceneAccessContext(projected).positions!;
  const visible = new Set([
    "player",
    ...source.scene.activeIds,
    ...(source.scene.contactGeneration?.remoteIds ?? []),
    ...(source.scene.doorwayContacts ?? []).map((contact) => contact.characterId),
  ]);
  const local = (value: VenueScene) =>
    sceneZoneOccupants(value, venue, scene.zoneId!)
      .map((person) => person.characterId)
      .sort();
  if (
    (source.scene.doorwayContacts ?? []).some((contact) => !live.sameRoutine(contact.characterId)) ||
    Array.from(visible).some((id) => before[id] !== after[id]) ||
    memoryHash(local(projected)) !== memoryHash(local(source.scene)) ||
    memoryHash(live.attendance.layout) !== memoryHash(source.scene.sceneAttendance?.layout) ||
    accessExits({ ...projected, continuity: undefined }, state, venue).some(({ actor }) => visible.has(actor))
  )
    return false;
  return true;
}
