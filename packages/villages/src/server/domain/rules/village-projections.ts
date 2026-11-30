import type { VillagePlaceView, VillageState, VillageVillager } from "../models/world.js";
import { findLocation } from "./places.js";
import { agendaAt } from "./agenda-plan.js";
import { scheduledTrespassDestination } from "./owned-routine.js";
import { badRequest, conflict } from "./errors.js";
import { homeBuildingOptions } from "./prompt-preset.js";
import { MAX_ZONE_VILLAGERS, venueResidentIds } from "./venue-model.js";
import { canOccupyZone, chooseAgendaZone, venueZones, zoneClosed } from "./venue-zones.js";
import { evaluateZoneAccess } from "./venue-access.js";
import { scheduledVisitZone } from "./venue-path.js";
import { deriveVillageMoment } from "./village-clock.js";

export { readPlayerIdentity } from "./player-identity.js";

function preferredVillagerPlace(
  village: VillageState,
  villager: VillageVillager,
  minuteOfDay = deriveVillageMoment({
    foundedAt: village.foundedAt,
    environment: village.narrative,
    seed: village.seed,
    now: new Date(),
  }).minuteOfDay,
  at = new Date(),
): VillagePlaceView | null {
  const agenda = agendaAt(villager.agenda, minuteOfDay, at);
  const venueId = agenda?.venueId ?? "";
  // Resolve the saved location against current Places, then fall back if it was removed.
  const venue = venueId.length > 0 ? findLocation(village, venueId) : undefined;
  const scheduled = agenda?.trespass
    ? scheduledTrespassDestination(village, villager.characterId, agenda, at)
    : undefined;
  const exact =
    agenda?.exactZone && venue
      ? scheduledVisitZone(village, venue, villager.characterId, agenda.zoneId, at)
      : undefined;
  if (venue && (!agenda?.trespass || scheduled) && (!agenda?.exactZone || exact)) {
    const zone =
      scheduled?.zone ??
      exact ??
      chooseAgendaZone(venue, villager.characterId, agenda, agenda?.zoneId, village, {
        at,
      });
    return {
      id: venue.id,
      name: venue.name,
      image: venue.presentation.image,
      kind: "venue",
      zoneId: zone.id,
      zoneName: zone.name,
    };
  }
  // Where they are when nothing has sent them anywhere: their own house. Named
  // after the BUILDING rather than after whoever lives there, because the name
  // of the person is already on the plate in front of them and the tab reads
  // that one — what this answers is only what kind of house it is.
  const home = village.venues.find((entry) => venueResidentIds(entry).includes(villager.characterId));
  if (!home) return null;
  const building = homeBuildingOptions().find((option) => option.kind === home.occupancy.homeKind);
  const preferredHome = chooseAgendaZone(
    home,
    villager.characterId,
    agenda,
    agenda?.exactZone ? undefined : agenda?.zoneId,
    village,
    {
      at,
    },
  );
  const zone = agenda?.exactZone
    ? [preferredHome, ...venueZones(home)].find((entry) =>
        scheduledVisitZone(village, home, villager.characterId, entry.id, at),
      )
    : preferredHome;
  if (!zone) return null;
  return {
    id: home.id,
    name: building?.name ?? home.name,
    image: home.presentation.image,
    kind: "home",
    zoneId: zone.id,
    zoneName: zone.name,
  };
}

/** Resolve the entire roster together, after every agenda overlay. Never hide overflow. */
export function villagePresence(
  village: VillageState,
  minuteOfDay: number,
  at: Date,
  positions?: ReadonlyMap<string, VillagePlaceView>,
) {
  const result = new Map<string, VillagePlaceView>();
  const counts = new Map<string, number>();
  const key = (venueId: string, zoneId: string) => JSON.stringify([venueId, zoneId]);
  const residents = [...village.villagers].sort(
    (a, b) =>
      Number(positions?.has(b.characterId)) - Number(positions?.has(a.characterId)) ||
      a.characterId.localeCompare(b.characterId),
  );
  const pending: typeof residents = [];
  const place = (resident: VillageVillager, view: VillagePlaceView) => {
    const id = key(view.id, view.zoneId ?? "exterior");
    if ((counts.get(id) ?? 0) >= MAX_ZONE_VILLAGERS) return false;
    counts.set(id, (counts.get(id) ?? 0) + 1);
    result.set(resident.characterId, view);
    return true;
  };
  for (const resident of residents) {
    const preferred =
      positions?.get(resident.characterId) ?? preferredVillagerPlace(village, resident, minuteOfDay, at);
    if (preferred && !place(resident, preferred)) pending.push(resident);
  }
  for (const resident of pending) {
    const preferred =
      positions?.get(resident.characterId) ?? preferredVillagerPlace(village, resident, minuteOfDay, at)!;
    const origin = findLocation(village, preferred.id)!;
    const home = village.venues.find((venue) => venueResidentIds(venue).includes(resident.characterId));
    const block = !positions?.has(resident.characterId) && agendaAt(resident.agenda, minuteOfDay, at);
    const fullOuting = block && block.exactZone && block.venueId === origin.id && block.zoneId === preferred.zoneId;
    const destinations = [
      ...new Set(
        [origin, home, ...village.venues].filter(
          (venue) => !!venue && (!fullOuting || venue !== origin || venue === home),
        ),
      ),
    ];
    let placed = false;
    for (const venue of destinations) {
      for (const zone of venueZones(venue)) {
        // Other households' interiors are never a generic overflow destination.
        if (venue !== origin && venue !== home && zone.kind !== "exterior") continue;
        const allowed =
          block && block.exactZone
            ? !!scheduledVisitZone(village, venue, resident.characterId, zone.id, at)
            : !zoneClosed(village, venue, zone) &&
              (venue.access
                ? evaluateZoneAccess(venue, zone, resident.characterId, {
                    at,
                  }).allowed
                : canOccupyZone(venue, zone, resident.characterId));
        if (!allowed) continue;
        if (
          place(resident, {
            id: venue.id,
            name: venue.name,
            image: venue.presentation.image,
            kind: venueResidentIds(venue).includes(resident.characterId) ? "home" : "venue",
            zoneId: zone.id,
            zoneName: zone.name,
          })
        ) {
          placed = true;
          break;
        }
      }
      if (placed) break;
    }
    if (!placed) throw conflict("No permitted Zone has room for this villager. Saved positions are preserved.");
  }
  return result;
}

export function villagerPlaceView(
  village: VillageState,
  villager: VillageVillager,
  minuteOfDay = deriveVillageMoment({
    foundedAt: village.foundedAt,
    environment: village.narrative,
    seed: village.seed,
    now: new Date(),
  }).minuteOfDay,
  at = new Date(),
): VillagePlaceView | null {
  return villagePresence(village, minuteOfDay, at).get(villager.characterId) ?? null;
}

export function readBool(value: unknown): boolean {
  if (typeof value !== "boolean") throw badRequest("Image context controls must be on or off.");
  return value;
}
export function readVenueImageContext(value: unknown) {
  const row = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  return {
    useAssignedVillagerContext:
      row.useAssignedVillagerContext === undefined ? true : readBool(row.useAssignedVillagerContext),
    useVisualLore: row.useVisualLore === undefined ? true : readBool(row.useVisualLore),
  };
}
