import type { VillageVenue } from "../contracts/village.js";
export const MAX_VILLAGERS = 12;
export const MAX_ZONE_VILLAGERS = 4;
// Tested with separate homes for the player and twelve residents, plus two destinations on each of four maps.
export const MAX_VENUES = 21;
export const FOUNDING_ROSTER_PROBLEM = "Choose between 1 and " + MAX_VILLAGERS + " available Villagers.";
export function foundingVenueShapeProblem(venues: readonly VillageVenue[]): string {
  if (!venues.length) return "A Village requires at least one Venue.";
  if (venues.length > MAX_VENUES) return "Choose up to " + MAX_VENUES + " starting Venues.";
  for (const venue of venues) {
    const sleepers = new Map<string, number>();
    for (const id of venue.residentIds ?? []) {
      const room = venue.destinations?.[id]?.sleep;
      if (!room) continue;
      const count = (sleepers.get(room) ?? 0) + 1;
      if (count > MAX_ZONE_VILLAGERS) {
        const zone = [...(venue.spaces ?? []), ...(venue.privateSpaces ?? [])].find((z) => z.id === room);
        return (
          "Choose another sleeping space for someone at " +
          venue.name +
          ". " +
          (zone?.name || "This room") +
          " fits " +
          MAX_ZONE_VILLAGERS +
          " Villagers."
        );
      }
      sleepers.set(room, count);
    }
  }
  return "";
}
