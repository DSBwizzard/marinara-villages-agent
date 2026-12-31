import { MAX_VENUES } from "../../../shared/helpers/founding-venues.js";
import type { VillageState, VillageVenue } from "../models/world.js";
import { conflict } from "./errors.js";

export function villageVenueLimit(_state?: unknown): number {
  return MAX_VENUES;
}
export function assertVillageVenueCapacity(state: VillageState, venues = state.venues): void {
  const limit = villageVenueLimit(state);
  if (venues.length > limit) throw conflict("The Village has no room for another Venue (maximum " + limit + " total).");
}
export function assertCanAddVillageVenue(state: VillageState): void {
  assertVillageVenueCapacity(state, [
    ...state.venues,
    {
      id: "__capacity_candidate__",
      occupancy: { playerHome: false, residentCharacterId: null, homeKind: null },
    } as VillageVenue,
  ]);
}
