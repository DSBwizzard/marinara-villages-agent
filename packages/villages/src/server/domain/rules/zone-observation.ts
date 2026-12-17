import type { VillageState, VillageVenue, VillageVenueZone, ZoneObservation } from "../models/world.js";
import { zoneAppearanceContext } from "./zone-picture.js";
import { generationRoomViews } from "./continuity-retrieval.js";
import { continuityProtectionUnits, continuityVersionUnit } from "./continuity.js";
import { protectedGenerationSources } from "./episodes.js";
import { episodeSourceGraph } from "../decoding/episode-codec.js";

/** Known presentation from authoring or a settled visit; never physical or access authority. */
export function captureZoneObservation(
  venue: VillageVenue,
  zone: VillageVenueZone,
  description: string,
): ZoneObservation {
  return {
    context: zoneAppearanceContext(description, venue.form),
    name: zone.name,
    description,
    purpose: zone.purpose,
    roomSpecification: zone.roomSpecification,
    form: venue.form,
    image: zone.image,
    dayNight: zone.dayNight !== false,
    daylight: zone.picture?.daylight,
    night: zone.picture?.night,
    pictureContext: zone.picture?.context ?? zone.picture?.baseline,
  };
}

export function captureRoomObservation(state: VillageState, venue: VillageVenue, zone: VillageVenueZone, at: string) {
  const room = { kind: "room" as const, placeId: venue.id, zoneId: zone.id };
  const observed = generationRoomViews(state.continuity, state.episodes, room, at).filter(
    ({ version }) => version.room?.visibility === "observable",
  );
  return {
    ...captureZoneObservation(venue, zone, observed.map(({ version }) => version.text).join("\n\n")),
    roomVersions: observed.map(({ version }) => version.id),
  };
}

export function usableRoomObservation(state: VillageState, venueId: string, zone: VillageVenueZone) {
  if (!zone.observed) return false;
  if (!zone.observed.roomVersions?.length) return true;
  const room = { kind: "room" as const, placeId: venueId, zoneId: zone.id };
  const shared = protectedGenerationSources(state.continuity, state.episodes, "room");
  const own = continuityProtectionUnits(state.continuity, room, episodeSourceGraph(state.episodes.records, room));
  return zone.observed.roomVersions.every(
    (id) => !shared.has(continuityVersionUnit(id)) && !own.has(continuityVersionUnit(id)),
  );
}

export function rememberZoneArtwork(zone: VillageVenueZone, fromObservation = false): void {
  if (!zone.observed) return;
  zone.observed.image = zone.image;
  if (!fromObservation) zone.observed.dayNight = zone.dayNight !== false;
  zone.observed.daylight = zone.picture?.daylight;
  zone.observed.night = zone.picture?.night;
  zone.observed.pictureContext = zone.picture?.context ?? zone.picture?.baseline;
}

export function observedZone(zone: VillageVenueZone, authoring: boolean): VillageVenueZone {
  const observed = zone.observed;
  return authoring
    ? zone
    : {
        ...zone,
        observed: undefined,
        description: observed?.description ?? "",
        purpose: observed?.purpose ?? "",
        roomSpecification: observed?.roomSpecification,
        image: observed?.image ?? null,
        dayNight: observed?.dayNight,
        preparation: undefined,
        picture: observed ? { base: observed.image, daylight: observed.daylight, night: observed.night } : undefined,
      };
}

/** Only remembered physical inputs; artwork changes do not create a new observation. */
export function zoneObservationKey(observed: ZoneObservation): string {
  return JSON.stringify([
    observed.context,
    observed.name,
    observed.description,
    observed.purpose,
    observed.roomSpecification,
    observed.form,
    observed.dayNight,
    ...(observed.roomVersions ? [observed.roomVersions] : []),
  ]);
}
export function observedPictureKey(state: VillageState, venueId: string, zone: VillageVenueZone): string {
  return JSON.stringify([
    zone.observed,
    usableRoomObservation(state, venueId, zone),
    state.sceneryArtStyle,
    state.sceneryStyleProfileId,
    state.setting,
    state.worldRules,
    state.worldName,
  ]);
}
