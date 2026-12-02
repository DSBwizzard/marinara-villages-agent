import { calendarAt, ZonedDate } from "../../../shared/helpers/zoned-date.js";
import type { VillageState, VillageVillager } from "../models/world.js";
import { agendaAt } from "./agenda-plan.js";
import { agendaBlocksFor, agendaDateKey } from "./agenda-week.js";
import { memoryHash } from "./memory-integrity.js";
import { resolveVenueZone } from "./venue-zones.js";

function routine(resident: VillageVillager, at: Date) {
  return agendaAt(resident.agenda, at.getHours() * 60 + at.getMinutes(), at);
}

export function activeOuting(state: VillageState, resident: VillageVillager, at: Date) {
  const row = state.residentPlans?.outings?.[resident.characterId];
  if (!row || row.incarnation !== resident.incarnation || at.toISOString() < row.from || at.toISOString() >= row.until)
    return undefined;
  const local = new ZonedDate(at, state.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone);
  if (row.routine !== memoryHash(routine(resident, local))) return undefined;
  const venue = state.venues.find((venue) => venue.id === row.venueId);
  const zone = venue && resolveVenueZone(venue, row.zoneId);
  return venue && zone ? { row, venue, zone } : undefined;
}

/** The next Agenda change ends the visit even when nobody has the Village open. */
export function outingPositionAt(
  state: VillageState,
  resident: VillageVillager,
  venueId: string,
  zoneId: string,
  at: Date,
  withPlayer: boolean,
) {
  const local = new ZonedDate(at, state.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone);
  const current = routine(resident, local);
  const minute = local.getHours() * 60 + local.getMinutes();
  const next = resident.agenda && agendaBlocksFor(resident.agenda, local).find((block) => block.startMinute > minute);
  const until = calendarAt(local, agendaDateKey(local), current?.endMinute ?? next?.startMinute ?? 1440);
  return {
    incarnation: resident.incarnation,
    venueId,
    zoneId,
    withPlayer,
    from: at.toISOString(),
    until: until.toISOString(),
    routine: memoryHash(current),
  };
}
