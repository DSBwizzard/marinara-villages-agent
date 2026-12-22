import type { ResidentPlanningOpportunity, VillageState } from "../models/world.js";
import { planRoutineDays } from "./resident-agenda.js";
import { localDateKey } from "./resident-planning.js";
import { cloneVillageContext } from "./world-context-copy.js";
import { agendaTerms as terms, agendaPersonalPlansPending, ordinaryAgendaBlocksFor } from "./agenda-week.js";
import { canEnter } from "./social-rules.js";
import { resolveVenueZone, venueZones } from "./venue-zones.js";
import { memoryHash } from "./memory-integrity.js";
import { structuralShape } from "./venue-structure.js";
import { accessibleVenueRoute } from "./venue-path.js";

export const returnCatchupSubject = (batchId: string, opportunityId: string): string =>
  "return:" + batchId + ":" + opportunityId;
export class ReturnOpportunityUnavailable extends Error {}

export function sameReturnVenue(
  historical: VillageState,
  current: VillageState,
  opportunity: ResidentPlanningOpportunity,
  at: Date,
): boolean {
  const { venueId, zoneId, actorIds } = opportunity;
  if (!venueId || !zoneId) return true;
  const details = (world: VillageState) => {
    const venue = world.venues.find((row) => row.id === venueId);
    const zone = venue && resolveVenueZone(venue, zoneId);
    if (!venue || !zone) return;
    return {
      form: venue.form,
      layout: venueZones(venue).map(structuralShape),
      room: [zone.description, zone.roomSpecification, zone.preparation?.status],
      access: actorIds.map((id) => ({
        room: canEnter(world, venueId, zoneId, id, at),
        route: accessibleVenueRoute(world, venue, id, zoneId, at),
      })),
    };
  };
  const old = details(historical),
    live = details(current);
  return !!old && !!live && memoryHash(old) === memoryHash(live);
}

/** Current-day projection may roll over while the captured routine stays unchanged. */
export function sameReturnResident(
  before: VillageState["villagers"][number],
  live: VillageState["villagers"][number],
  at: Date,
  historical: VillageState,
  current: VillageState,
): boolean {
  const work = (world: VillageState) =>
    world.venues
      .flatMap((venue) =>
        (venue.access?.work ?? [])
          .filter((row) => row.characterId === before.characterId)
          .map((terms) => ({ venueId: venue.id, terms })),
      )
      .sort((a, b) => a.venueId.localeCompare(b.venueId));
  if (JSON.stringify(work(historical)) !== JSON.stringify(work(current))) return false;
  const date = localDateKey(at);
  const { agenda: oldAgenda, ...oldResident } = before;
  const { agenda: newAgenda, ...newResident } = live;
  if (JSON.stringify(oldResident) !== JSON.stringify(newResident)) return false;
  if (!oldAgenda || !newAgenda) return oldAgenda === newAgenda;
  const {
    activeDay: oldDay,
    plannedDays: oldPlans,
    manualWeek: _oldManualWeek,
    starterWeekFrom: _oldStarterStart,
    starterWeekThrough: _oldStarterWeek,
    weeklyThrough: _oldWeeklyThrough,
    weeklyFrom: _oldWeeklyFrom,
    repairedDays: _oldRepairs,
    calendarVersion: _oldCalendarVersion,
    recentChanges: _oldChanges,
    ...oldRoutine
  } = oldAgenda;
  const {
    activeDay: newDay,
    plannedDays: newPlans,
    manualWeek: _newManualWeek,
    starterWeekFrom: _newStarterStart,
    starterWeekThrough: _newStarterWeek,
    weeklyThrough: _newWeeklyThrough,
    weeklyFrom: _newWeeklyFrom,
    repairedDays: _newRepairs,
    calendarVersion: _newCalendarVersion,
    recentChanges: _newChanges,
    ...newRoutine
  } = newAgenda;
  // Work dates are a derived query window; compare their accepted terms above instead.
  const withoutWork = (routine: typeof oldRoutine) => ({
    ...routine,
    reservations: routine.reservations?.filter((row) => row.source !== "work"),
  });
  if (JSON.stringify(withoutWork(oldRoutine)) !== JSON.stringify(withoutWork(newRoutine))) return false;
  const dayTerms = (day: typeof oldDay) => day && { ...day, blocks: terms(day.blocks) };
  if (oldDay?.dateKey === newDay?.dateKey && JSON.stringify(dayTerms(oldDay)) !== JSON.stringify(dayTerms(newDay))) {
    const rebuiltPendingDay =
      oldDay?.dateKey === date &&
      newDay?.dateKey === date &&
      oldDay.scheduleInformed === newDay.scheduleInformed &&
      agendaPersonalPlansPending(newAgenda, date) &&
      !newAgenda.repairedDays?.includes(date) &&
      JSON.stringify(newDay.blocks) === JSON.stringify(ordinaryAgendaBlocksFor(newAgenda, at));
    if (!rebuiltPendingDay) return false;
  }
  if (newPlans?.[date]) {
    let expected = oldPlans?.[date] ?? (oldDay?.dateKey === date ? oldDay.blocks : undefined);
    if (!expected) {
      const projected = cloneVillageContext(historical);
      planRoutineDays(projected, at);
      expected = projected.villagers.find((row) => row.characterId === before.characterId)?.agenda?.plannedDays?.[date];
    }
    if (JSON.stringify(terms(expected)) !== JSON.stringify(terms(newPlans[date]))) return false;
  }
  return true;
}
