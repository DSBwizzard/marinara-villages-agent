import { agendaDateKey } from "../../../shared/helpers/calendar-day.js";
import { calendarAt, ZonedDate } from "../../../shared/helpers/zoned-date.js";
import { flexibleAgendaBlock, restingAgendaBlock } from "./agenda-flexibility.js";
import type { VillageVenue, VillagePlaceView, VillageState, VillageVillager } from "../models/world.js";
import { findLocation } from "./places.js";
import { agendaAt } from "./agenda-plan.js";
import { appointmentEntry } from "./venue-access.js";
import { continuityActor } from "./continuity-actors.js";
import { activeOuting } from "./outing-presence.js";
import { badRequest, conflict } from "./errors.js";
import { homeBuildingOptions } from "./prompt-preset.js";
import { MAX_ZONE_VILLAGERS, venueResidentIds } from "./venue-model.js";
import { canOccupyZone, chooseAgendaZone, venueZones, zoneClosed } from "./venue-zones.js";
import { deriveVillageMoment } from "./village-clock.js";

export { readPlayerIdentity } from "./player-identity.js";

/** A confirmed appointment supplies presence, never a general entry grant. */
export function appointmentGuestRoom(village: VillageState, venue: VillageVenue, actor: string, at: Date) {
  if (!venue.occupancy.playerHome || !village.residentPlans.appointments?.length) return;
  const resident = village.villagers.find((r) => r.characterId === actor);
  if (!resident?.agenda) return;
  const local = new ZonedDate(at, village.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone);
  const minute = local.getHours() * 60 + local.getMinutes();
  const block = agendaAt(resident.agenda, minute, local);
  if (
    !block?.commitmentId ||
    block.venueId !== venue.id ||
    !village.residentPlans.appointments.some(
      (row) =>
        !row.cancelled &&
        row.id === block.commitmentId &&
        row.resident.id === actor &&
        row.resident.incarnation === resident.incarnation &&
        row.playerIncarnation === continuityActor(village, "player")?.incarnation &&
        row.time.venueId === venue.id &&
        row.time.zoneId === block.zoneId &&
        row.time.date === agendaDateKey(local) &&
        local >= calendarAt(local, row.time.date, row.time.startMinute) &&
        local < calendarAt(local, row.time.date, row.time.endMinute),
    )
  )
    return;
  return venueZones(venue).find(
    (room) => room.id === block.zoneId && !zoneClosed(room) && appointmentEntry(venue, room, actor, local),
  );
}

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
  const outing = activeOuting(village, villager, at);
  if (outing)
    return {
      id: outing.venue.id,
      name: outing.venue.name,
      image: outing.venue.presentation.image,
      kind: "venue",
      zoneId: outing.zone.id,
      zoneName: outing.zone.name,
    };
  const agenda = agendaAt(villager.agenda, minuteOfDay, at);
  const venueId = agenda?.venueId ?? "";
  // Resolve the saved location against current Places, then fall back if it was removed.
  const venue = venueId.length > 0 ? findLocation(village, venueId) : undefined;
  if (venue) {
    const guestRoom = agenda?.commitmentId && appointmentGuestRoom(village, venue, villager.characterId, at);
    const zone = guestRoom || chooseAgendaZone(venue, villager.characterId, agenda, agenda?.zoneId, village, { at });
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
  const zone = chooseAgendaZone(home, villager.characterId, agenda, agenda?.zoneId, village, {
    at,
  });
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
  type Arrival = { resident: VillageVillager; preferred: VillagePlaceView };
  const pending: Arrival[] = [];
  const place = (resident: VillageVillager, view: VillagePlaceView) => {
    const id = key(view.id, view.zoneId ?? "exterior");
    if ((counts.get(id) ?? 0) >= MAX_ZONE_VILLAGERS) return false;
    counts.set(id, (counts.get(id) ?? 0) + 1);
    result.set(resident.characterId, view);
    return true;
  };
  const movable = (resident: VillageVillager) => {
    const block = agendaAt(resident.agenda, minuteOfDay, at);
    return (
      !positions?.has(resident.characterId) &&
      !activeOuting(village, resident, at) &&
      (!block || (flexibleAgendaBlock(block) && !restingAgendaBlock(block)))
    );
  };
  const groups = new Map<string, Arrival[]>();
  for (const resident of residents) {
    const preferred =
      positions?.get(resident.characterId) ?? preferredVillagerPlace(village, resident, minuteOfDay, at);
    if (!preferred) continue;
    const id = key(preferred.id, preferred.zoneId ?? "exterior");
    const group = groups.get(id) ?? [];
    group.push({ resident, preferred });
    groups.set(id, group);
  }
  for (const group of groups.values()) {
    if (group.length > MAX_ZONE_VILLAGERS) {
      const { preferred } = group[0]!;
      const venue = findLocation(village, preferred.id)!;
      const zone = venueZones(venue).find((row) => row.id === preferred.zoneId);
      // Preserve live positions, commitments and the people whose assigned
      // sleeping place is this room. Take turns only among flexible callers.
      const fixed: Arrival[] = [],
        atHome: Arrival[] = [],
        waiting: Arrival[] = [];
      for (const row of group) {
        const resident = row.resident,
          id = resident.characterId;
        if (!movable(resident)) fixed.push(row);
        else if (venue.destinations?.[id]?.sleep === preferred.zoneId) atHome.push(row);
        else waiting.push(row);
      }
      let first = 0;
      if (waiting.length && zone?.kind === "public" && zone.access?.mode === "public") {
        const local = new ZonedDate(at, village.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone);
        first = Math.floor(Date.parse(agendaDateKey(local)) / 86_400_000) % waiting.length;
      }
      group.splice(0, group.length, ...fixed, ...atHome, ...waiting.slice(first), ...waiting.slice(0, first));
    }
    for (const row of group) if (!place(row.resident, row.preferred)) pending.push(row);
  }
  for (const { resident, preferred } of pending) {
    const origin = findLocation(village, preferred.id)!;
    const home = village.venues.find((venue) => venueResidentIds(venue).includes(resident.characterId));
    const destinations = [...new Set([origin, home, ...village.venues].filter((venue) => !!venue))];
    let placed = false;
    for (const venue of destinations) {
      // In a crowded household, use an assigned room before taking the
      // shared Entrance away from someone who has no other place to go.
      const ownRoom = venue === home ? home.destinations?.[resident.characterId]?.sleep : undefined;
      const zones = venueZones(venue);
      for (const zone of ownRoom
        ? zones.toSorted((a, b) => Number(b.id === ownRoom) - Number(a.id === ownRoom))
        : zones) {
        // Other households' interiors are never a generic overflow destination.
        if (venue !== origin && venue !== home && zone.kind !== "exterior") continue;
        if (
          zoneClosed(zone) ||
          !canOccupyZone(venue, zone, resident.characterId, { at, environment: village.narrative })
        )
          continue;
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

    if (!placed && home) {
      // Trade a full shared spot for one housemate's spare bedroom. The
      // shared spot stays occupied, so only the bedroom count changes.
      for (const other of residents) {
        const id = other.characterId;
        const spot = result.get(id);
        const bed = home.destinations?.[id]?.sleep;
        if (!spot || spot.id !== home.id || !spot.zoneId || !bed || bed === spot.zoneId || !movable(other)) continue;
        const room = chooseAgendaZone(home, id, null, bed, village, { at });
        if (
          room.id !== bed ||
          chooseAgendaZone(home, resident.characterId, null, spot.zoneId, village, { at }).id !== spot.zoneId
        )
          continue;
        if (!place(other, { ...spot, zoneId: bed, zoneName: room.name })) continue;
        result.set(resident.characterId, spot);
        placed = true;
        break;
      }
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
