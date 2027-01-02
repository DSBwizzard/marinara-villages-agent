import type { VillageVenue, VillageVenueSpace } from "../models/world.js";

/** Familiarity guides portrayal only. It grants neither access nor control. */
export function familiarWithZone(venue: VillageVenue, zoneId: string, id: string): boolean {
  const where = venue.destinations?.[id];
  return !!(
    where &&
    zoneId !== "exterior" &&
    ((venue.residentIds?.includes(id) && (where.home === zoneId || where.sleep === zoneId)) ||
      (venue.workerIds?.includes(id) && where.work === zoneId))
  );
}

export { MAX_ZONE_VILLAGERS } from "../../../shared/helpers/founding-venues.js";
export function venueResidentIds(venue: Pick<VillageVenue, "residentIds" | "occupancy">): string[] {
  return venue.residentIds ?? [];
}
export function venueSleepers(venue: VillageVenue, zoneId: string): string[] {
  return [...venueResidentIds(venue), ...(venue.occupancy.playerHome ? ["player"] : [])].filter(
    (id) => venue.destinations?.[id]?.sleep === zoneId,
  );
}
export function venueAssignedCount(venue: Pick<VillageVenue, "residentIds" | "occupancy">): number {
  return venueResidentIds(venue).length + Number(venue.occupancy.playerHome);
}
export function defaultVenueSpace(id = "space", description = ""): VillageVenueSpace {
  return { id, description, image: null };
}
