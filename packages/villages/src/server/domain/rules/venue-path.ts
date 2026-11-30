import type { VillageState, VillageVenue } from "../models/world.js";
import { contactNeighborIds } from "../../../shared/helpers/zone-contact.js";
import { isTrespassReason } from "../../../shared/helpers/venue-access.js";
import { evaluateZoneAccess } from "./venue-access.js";
import { venueZones, zoneClosed } from "./venue-zones.js";
import { ordinaryUseRestricted } from "./narrative-environment.js";

/** Scheduled Villager travel may cross restricted Zones with eligible access denials. */
export function accessibleVenueRoute(
  state: Pick<VillageState, "projects" | "narrative">,
  venue: VillageVenue,
  actor: string,
  targetId: string,
  at: Date,
  preparing = false,
  ordinary = true,
  scheduled?: "authorized" | "trespass",
): boolean {
  const zones = venueZones(venue);
  if (
    scheduled &&
    (zones.find(({ id }) => id === "exterior")?.closed ||
      ordinaryUseRestricted(state.narrative, at.toISOString(), venue.id, "exterior"))
  )
    return false;
  const reachable = new Set(["exterior"]);
  const queue = ["exterior"];
  for (const id of queue)
    for (const next of contactNeighborIds(zones, id)) {
      const zone = zones.find((row) => row.id === next)!;
      if (reachable.has(next) || (ordinary && ordinaryUseRestricted(state.narrative, at.toISOString(), venue.id, next)))
        continue;
      const access = evaluateZoneAccess(venue, zone, actor, {
        at,
        environment: state.narrative,
        unavailable: (!!scheduled && zone.closed) || (!preparing && zoneClosed(state, venue, zone)),
      });
      if (
        !access.allowed &&
        !(
          scheduled === "trespass" &&
          zone.kind === "restricted" &&
          venue.access &&
          zone.access &&
          isTrespassReason(access.reason)
        )
      )
        continue;
      reachable.add(next);
      queue.push(next);
    }
  return reachable.has(targetId);
}

export function scheduledVisitZone(
  state: Pick<VillageState, "projects" | "narrative">,
  venue: VillageVenue,
  actor: string,
  zoneId: string | undefined,
  at: Date,
) {
  if (zoneId && accessibleVenueRoute(state, venue, actor, zoneId, at, false, true, "authorized"))
    return venueZones(venue).find((zone) => zone.id === zoneId);
}
