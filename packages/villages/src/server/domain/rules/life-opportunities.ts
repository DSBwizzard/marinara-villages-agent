import type { VillageAgenda, VillageState, VillageVenueZone, VillageVenue } from "../models/world.js";
import { activityIdentity, agendaDateKey, ordinaryAgendaBlocksFor, projectInterrupted } from "./agenda-week.js";
import { flexibleAgendaBlock } from "./agenda-flexibility.js";
import { workTime } from "../../../shared/helpers/venue-work.js";
import { calendarDate, calendarAt } from "../../../shared/helpers/zoned-date.js";
import { accessibleVenueRoute } from "./venue-path.js";
import { canOccupyZone, venueZones, zoneClosed } from "./venue-zones.js";
import { ordinaryUseRestricted } from "./narrative-environment.js";

export type PersonalPlace = {
  id: string;
  name: string;
  zoneId?: string;
  role?: "public" | "home" | "duty";
  use?: string;
  setting?: string;
  slots?: number[];
};

export function roomRole(venue: VillageVenue, zone: VillageVenueZone, actor: string) {
  if (zone.kind === "exterior" || zoneClosed(zone)) return;
  if (zone.kind === "public" && (!zone.access || zone.access.mode === "public")) return "public";
  if (zone.ownerId === actor || venue.destinations?.[actor]?.home === zone.id) return "home";
  if (venue.access?.work?.some((w) => w.characterId === actor && w.zoneId === zone.id)) return "duty";
}

// The authored room is a source of possibilities, never a list of permitted verbs.
// Only describe shared public space. No private room prose or third-party plans.
export function roomBrief(zone: VillageVenueZone) {
  if (zone.kind !== "public" || (zone.access && zone.access.mode !== "public") || zoneClosed(zone)) return {};
  return {
    use: zone.purpose?.trim().slice(0, 96) || undefined,
    setting: zone.description?.trim().slice(0, 190) || undefined,
  };
}

export function personalPlaces(
  state: VillageState,
  actor: string,
  agenda: VillageAgenda,
  start: Date,
  slots: readonly { date: string; startMinute: number; endMinute: number }[],
): PersonalPlace[] {
  const places: PersonalPlace[] = [];
  const times = slots.map((slot) => {
    const starts: Date[] = [];
    for (let m = slot.startMinute; m + 30 <= slot.endMinute; m += 15) starts.push(calendarAt(start, slot.date, m));
    return starts;
  });
  for (const venue of state.venues) {
    for (const zone of venueZones(venue)) {
      const role = roomRole(venue, zone, actor);
      if (!role) continue;
      const available = times.flatMap((openings, i) =>
        openings.some(
          (at) =>
            !ordinaryUseRestricted(state.narrative, at.toISOString(), venue.id, zone.id) &&
            canOccupyZone(venue, zone, actor, { at, environment: state.narrative }) &&
            accessibleVenueRoute(state, venue, actor, zone.id, at),
        )
          ? [i]
          : [],
      );
      if (!available.length) continue;
      places.push({
        id: venue.id,
        zoneId: zone.id,
        name: venue.name + " / " + zone.name,
        role,
        ...roomBrief(zone),
        slots: available,
      });
    }
  }
  // Preserve the actual work room in large maps. Avoid crowding the input with
  // every room in one building before offering another place to go.
  const work = places.filter((p) =>
    agenda.reservations?.some((r) => r.source === "work" && r.venueId === p.id && r.zoneId === p.zoneId),
  );
  const first = [...Map.groupBy(places, (p) => p.id).values()].map((list) => list[0]!);
  return [...new Set([...work, ...first, ...places])].slice(0, 32);
}

// Only the resident's own flexible intentions. A scheduled step is never
// evidence of what happened, or a source of facts about someone else's day.
export function personalFocus(state: VillageState, actor: string, at: Date) {
  const agenda = state.villagers.find((v) => v.characterId === actor)?.agenda;
  if (!agenda) return [];
  const minute = at.getHours() * 60 + at.getMinutes();
  return [0, -1, 1]
    .flatMap((offset) => {
      const day = calendarDate(at, at.getFullYear(), at.getMonth(), at.getDate() + offset, 12);
      const date = agendaDateKey(day);
      return ordinaryAgendaBlocksFor(agenda, day).flatMap((b) => {
        if (!flexibleAgendaBlock(b) || b.purpose === "unplanned" || b.purpose === "work" || b.restKind) return [];
        const key = activityIdentity(date, b);
        const displaced =
          b.project?.displaced ||
          agenda.reservations?.some(
            (r) =>
              r.dateKey === date && r.startMinute < b.endMinute && r.endMinute > b.startMinute && r.continues !== key,
          );
        const paused = projectInterrupted(agenda, date, b);
        if ((offset === -1 || (!offset && b.endMinute <= minute)) && !displaced && !b.project) return [];
        const venue = state.venues.find((v) => v.id === b.venueId);
        const room = venue?.zones?.find((z) => z.id === b.zoneId);
        return [
          {
            date,
            key,
            from: workTime(b.startMinute),
            until: workTime(b.endMinute),
            activity: b.activity.slice(0, 80),
            ...(venue ? { place: [venue.name, room?.name].filter(Boolean).join(" / ") } : {}),
            ...(b.pursuit ? { pursuit: b.pursuit } : {}),
            ...(b.project ? { step: b.project.step } : {}),
            status: paused ? "paused" : displaced ? "displaced" : "planned",
          },
        ];
      });
    })
    .sort(
      (a, b) => Number(a.status === "planned") - Number(b.status === "planned") || Number(!!b.step) - Number(!!a.step),
    )
    .slice(0, 4);
}
