import type { VillageState, VillageVenue, VillageVenueZone, ZoneObservation } from "../models/world.js";
import type { ZoneStatus } from "../../../shared/contracts/village.js";
import { observableRoomDescription, zoneAppearanceContext } from "./zone-picture.js";
import { observedNarrativeStatuses } from "./narrative-environment.js";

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
    ...(zone.overview !== undefined ? { overview: zone.overview } : {}),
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

export function rememberZoneArtwork(zone: VillageVenueZone, fromObservation = false): void {
  if (!zone.observed) return;
  zone.observed.image = zone.image;
  if (!fromObservation) zone.observed.dayNight = zone.dayNight !== false;
  zone.observed.daylight = zone.picture?.daylight;
  zone.observed.night = zone.picture?.night;
  zone.observed.pictureContext = zone.picture?.context ?? zone.picture?.baseline;
}

/** Use only when the player has just observed this exact Zone. */
export function captureVisitedZone(
  state: VillageState,
  venue: VillageVenue,
  zone: VillageVenueZone,
  at: string,
): ZoneObservation {
  const observation = captureZoneObservation(venue, zone, observableRoomDescription(state, venue.id, zone.id, at));
  const statuses = observedNarrativeStatuses(state.narrative, venue.id, zone.id, at, zone.observed?.statuses);
  return { ...observation, ...(statuses.length ? { statuses } : {}) };
}

export function knownZoneStatuses(zone: VillageVenueZone, at: string) {
  const statuses = new Map<string, ZoneStatus>();
  for (const { id, text, endsAt, restricted, lastObserved } of zone.observed?.statuses ?? []) {
    if (endsAt && endsAt <= at) continue;
    const prior = statuses.get(id);
    if (!prior || (prior.lastObserved && !lastObserved))
      statuses.set(id, {
        id,
        text,
        ...(restricted || prior?.restricted ? { restricted: true } : {}),
        ...(lastObserved ? { lastObserved } : {}),
      });
    else if (restricted) prior.restricted = true;
  }
  return statuses.size ? [...statuses.values()] : undefined;
}

export function observedZone(zone: VillageVenueZone, authoring: boolean): VillageVenueZone {
  const observed = zone.observed;
  return authoring
    ? zone
    : {
        ...zone,
        observed: undefined,
        description: observed?.description ?? "",
        overview: observed?.overview,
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
  ]);
}
export function observedPictureKey(state: VillageState, zone: VillageVenueZone): string {
  const { overview: _overview, statuses: _statuses, ...appearance } = zone.observed ?? {};
  return JSON.stringify([
    zone.observed ? appearance : undefined,
    state.sceneryArtStyle,
    state.sceneryStyleProfileId,
    state.setting,
    state.worldRules,
    state.worldName,
  ]);
}
