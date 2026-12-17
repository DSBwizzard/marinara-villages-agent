import { calendarAt, ZonedDate } from "../../../shared/helpers/zoned-date.js";
import type { VillageAgendaBlock, VillageState, VillageVillager } from "../models/world.js";
import { agendaAt } from "./agenda-plan.js";
import { agendaBlocksFor, agendaDateKey } from "./agenda-week.js";
import { memoryHash } from "./memory-integrity.js";
import { resolveVenueZone } from "./venue-zones.js";

function routine(resident: VillageVillager, at: Date) {
  return agendaAt(resident.agenda, at.getHours() * 60 + at.getMinutes(), at);
}

export function routineIdentity(block: VillageAgendaBlock | undefined | null) {
  if (!block) return memoryHash(null);
  const { startMinute: _start, endMinute: _end, ...activity } = block;
  return memoryHash(activity);
}

/** A flexible activity without a destination can be done where the Villager already is. */
export function positionUntil(resident: VillageVillager, at: Date) {
  const current = routine(resident, at);
  const minute = at.getHours() * 60 + at.getMinutes();
  const blocks = resident.agenda ? agendaBlocksFor(resident.agenda, at) : [];
  let end = current?.endMinute ?? blocks.find((block) => block.startMinute > minute)?.startMinute ?? 1440;
  for (const block of blocks) {
    if (block.startMinute < end) continue;
    if (
      block.startMinute !== end ||
      !block.flexible ||
      block.zoneId ||
      block.venueId ||
      block.essential ||
      block.commitmentId ||
      (block.purpose !== "ordinary" && block.purpose !== "unplanned")
    )
      break;
    end = block.endMinute;
  }
  return end;
}

export function activeOuting(state: VillageState, resident: VillageVillager, at: Date) {
  const row = state.residentPlans?.outings?.[resident.characterId];
  if (!row || row.incarnation !== resident.incarnation || at.toISOString() < row.from || at.toISOString() >= row.until)
    return undefined;
  const local = new ZonedDate(at, state.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone);
  const start = new ZonedDate(row.from, local.zone);
  if (
    (row.routine !== routineIdentity(routine(resident, start)) &&
      row.routine !== memoryHash(routine(resident, start))) ||
    local.getHours() * 60 + local.getMinutes() >= positionUntil(resident, start)
  )
    return undefined;
  const venue = state.venues.find((venue) => venue.id === row.venueId);
  const zone = venue && resolveVenueZone(venue, row.zoneId);
  return venue && zone ? { row, venue, zone } : undefined;
}

/** The next activity that requires a change ends the visit even when nobody has the Village open. */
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
  const until = calendarAt(local, agendaDateKey(local), positionUntil(resident, local));
  return {
    incarnation: resident.incarnation,
    venueId,
    zoneId,
    withPlayer,
    from: at.toISOString(),
    until: until.toISOString(),
    routine: routineIdentity(current),
  };
}
