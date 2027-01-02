import type { VillageAgenda, VillageState, VillageVenueZone, VillageVenue } from "../models/world.js";
import {
  activityIdentity,
  agendaBlocksFor,
  agendaDateKey,
  ordinaryAgendaBlocksFor,
  projectInterrupted,
} from "./agenda-week.js";
import { flexibleAgendaBlock, restingAgendaBlock } from "./agenda-flexibility.js";
import { workTime } from "../../../shared/helpers/venue-work.js";
import { calendarDate, calendarAt } from "../../../shared/helpers/zoned-date.js";
import { accessibleVenueRoute } from "./venue-path.js";
import { canOccupyZone, venueZones, zoneClosed } from "./venue-zones.js";

export type PersonalPlace = {
  id: string;
  name: string;
  zoneId?: string;
  role?: "public" | "home" | "duty";
  use?: string;
  setting?: string;
  slots?: number[];
  // Only partially open slots need additional bounds. No provider text.
  access?: Record<number, [number, number][]>;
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
  fitOpenings = false,
): PersonalPlace[] {
  const places: PersonalPlace[] = [];
  const times = slots.map((slot) => {
    const samples: { minute: number; start: Date; end?: Date }[] = [];
    for (let m = slot.startMinute; m + (fitOpenings ? 1 : 30) <= slot.endMinute; m += 15)
      samples.push({
        minute: m,
        start: calendarAt(start, slot.date, m),
        ...(fitOpenings ? { end: calendarAt(start, slot.date, Math.min(m + 15, slot.endMinute) - 1) } : {}),
      });
    return samples;
  });
  for (const venue of state.venues) {
    for (const zone of venueZones(venue)) {
      const role = roomRole(venue, zone, actor);
      if (!role) continue;
      const open = (at: Date) =>
        canOccupyZone(venue, zone, actor, { at, environment: state.narrative }) &&
        accessibleVenueRoute(state, venue, actor, zone.id, at);
      // Sample contiguous public access on the same quarter-hour grid used for
      // placement. Exact live access, routes and capacity still govern admission.
      const access: NonNullable<PersonalPlace["access"]> = {};
      const available = times.flatMap((samples, i) => {
        if (!fitOpenings) return samples.some((s) => open(s.start)) ? [i] : [];
        const slot = slots[i]!;
        const intervals: [number, number][] = [];
        for (const { minute, start, end } of samples) {
          if (!open(start) || !open(end!)) continue;
          const last = intervals.at(-1),
            until = Math.min(slot.endMinute, minute + 15);
          if (last?.[1] === minute) last[1] = until;
          else intervals.push([minute, until]);
        }
        const fits = intervals.filter(([from, until]) => until - from >= 30);
        if (!fits.length) return [];
        if (fits[0]![0] !== slot.startMinute || fits[0]![1] !== slot.endMinute) access[i] = fits;
        return [i];
      });
      if (!available.length) continue;
      places.push({
        id: venue.id,
        zoneId: zone.id,
        name: venue.name + " / " + zone.name,
        role,
        ...roomBrief(zone),
        slots: available,
        ...(Object.keys(access).length ? { access } : {}),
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
export function personalFocus(
  state: VillageState,
  actor: string,
  at: Date,
  offers: readonly { dateKey: string; startMinute: number; endMinute: number }[] = [],
) {
  const agenda = state.villagers.find((v) => v.characterId === actor)?.agenda;
  if (!agenda) return [];
  const minute = at.getHours() * 60 + at.getMinutes();
  const priority = (f: { date: string; from: string; until: string; status: string }) => {
    const i = offers.findIndex(
      (p) =>
        f.status === "planned" &&
        f.date === p.dateKey &&
        f.from < workTime(p.endMinute) &&
        workTime(p.startMinute) < f.until,
    );
    return i < 0 ? offers.length : i;
  };
  return [0, -1, 1]
    .flatMap((offset) => {
      const day = calendarDate(at, at.getFullYear(), at.getMonth(), at.getDate() + offset, 12);
      const date = agendaDateKey(day);
      // Both decisions use the same remaining minutes. Keep the original
      // identity for continuations and retain fully displaced project history.
      const ordinary = ordinaryAgendaBlocksFor(agenda, day);
      const composed = agendaBlocksFor(agenda, day);
      return ordinary.flatMap((source) => {
        const remaining = composed.filter(
          (b) => flexibleAgendaBlock(b) && b.startMinute >= source.startMinute && b.endMinute <= source.endMinute,
        );
        if (
          !flexibleAgendaBlock(source) ||
          source.purpose === "unplanned" ||
          source.purpose === "work" ||
          restingAgendaBlock(source)
        )
          return [];
        const key = activityIdentity(date, source);
        const paused = projectInterrupted(agenda, date, source);
        const blocks =
          remaining.length && !paused
            ? remaining.map((b) => ({ ...source, startMinute: b.startMinute, endMinute: b.endMinute }))
            : [source];
        return blocks.flatMap((b) => {
          const displaced =
            b.project?.displaced ||
            agenda.reservations?.some(
              (r) =>
                r.dateKey === date && r.startMinute < b.endMinute && r.endMinute > b.startMinute && r.continues !== key,
            );
          if (!remaining.length && !paused && !displaced) return [];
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
      });
    })
    .sort(
      (a, b) =>
        priority(a) - priority(b) ||
        Number(a.status === "planned") - Number(b.status === "planned") ||
        Number(!!b.step) - Number(!!a.step),
    )
    .slice(0, 4);
}
