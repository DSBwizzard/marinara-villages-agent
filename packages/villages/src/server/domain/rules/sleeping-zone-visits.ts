import { calendarAt, ZonedDate } from "../../../shared/helpers/zoned-date.js";
import type { VillageState, VillageVillager } from "../models/world.js";
import { agendaAt, restingAgendaBlock } from "./agenda-plan.js";
import { agendaBlocksFor, agendaDateKey } from "./agenda-week.js";
import { villagePresence } from "./village-projections.js";
import { accessibleVenueRoute } from "./venue-path.js";

/** A saved routine is evidence of an opportunity, never proof of a completed action. */
export function hadRoomTime(
  state: VillageState,
  resident: VillageVillager,
  assignment: NonNullable<VillageVillager["sleepingZoneTouches"]>,
  at: string,
  departure?: string,
) {
  const venue = state.venues.find((v) => v.id === assignment.placeId);
  const agenda = resident.agenda;
  if (!venue || !agenda) return false;
  const end = Date.parse(at);
  const since = Math.max(
    Date.parse(assignment.reviewedAt ?? assignment.assignedAt ?? resident.addedAt),
    Date.parse(resident.addedAt),
    departure ? Date.parse(departure) : 0,
    end - 7 * 86400000,
  );
  if (!(since < end)) return false;
  const zone = state.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const day = new ZonedDate(end, zone);
  const id = resident.characterId;
  const outing = state.residentPlans.outings?.[id];
  const present = (time: number) => {
    const when = new ZonedDate(time, zone);
    const pos = villagePresence(state, when.getHours() * 60 + when.getMinutes(), when).get(id);
    return (
      pos?.id === venue.id &&
      pos.zoneId === assignment.zoneId &&
      accessibleVenueRoute(state, venue, id, assignment.zoneId, when)
    );
  };
  const asleep = (time: number) => {
    const when = new ZonedDate(time, zone);
    return restingAgendaBlock(agendaAt(agenda, when.getHours() * 60 + when.getMinutes(), when));
  };
  // Walk actual dated blocks. Adjacent rest across midnight is a single sleep.
  day.setHours(0, 0, 0, 0);
  for (let i = 0; i < 9; i++, day.setDate(day.getDate() - 1)) {
    const key = agendaDateKey(day);
    if (calendarAt(day, key, 1440).getTime() < since) break;
    for (const block of agendaBlocksFor(agenda, day)) {
      const start = calendarAt(day, key, block.startMinute).getTime();
      const stop = calendarAt(day, key, block.endMinute).getTime();
      if (stop <= since || start > end || stop <= start) continue;
      if (restingAgendaBlock(block)) {
        if (start > since && !asleep(start - 1) && present(start)) return true;
        if (stop <= end && !asleep(stop) && present(stop - 1)) return true;
        continue;
      }
      if (block.purpose === "work" || block.purpose === "repair" || block.commitmentId) continue;
      const left = Math.max(start, since),
        right = Math.min(stop, end);
      if (right <= left) continue;
      const cuts = [left, right];
      if (outing)
        for (const time of [Date.parse(outing.from), Date.parse(outing.until)])
          if (time > left && time < right) cuts.push(time);
      cuts.sort((a, b) => a - b);
      for (let j = 1; j < cuts.length; j++) if (present(Math.floor((cuts[j - 1]! + cuts[j]!) / 2))) return true;
    }
  }
  return false;
}
