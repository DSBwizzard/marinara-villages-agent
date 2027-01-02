import { AGENDA_COVERAGE_STAGE, type WorkFailure } from "./work-failure.js";
import { WORK_DAYS, workTime } from "../../../shared/helpers/venue-work.js";
import { foundingReadyForPlay } from "./founding-tasks.js";
import { calendarAt, calendarDate, ZonedDate } from "../../../shared/helpers/zoned-date.js";
import type { AgendaSlots, Job } from "../models/background-model.js";
import type { VillageAgenda, VillageAgendaBlock, VillageState, VillageVillager } from "../models/world.js";
import { fixedRestAgendaBlock, flexibleAgendaBlock } from "./agenda-flexibility.js";
import {
  agendaBlocksFor,
  agendaDateKey,
  agendaReadyOn,
  agendaTracksDatedPlans,
  ordinaryAgendaBlocksFor,
} from "./agenda-week.js";
import { AGENDA_WEEK_DAYS } from "../../../shared/contracts/agenda.js";
import { validateRoutineDay } from "./owned-routine.js";
import { routineVenues } from "./prompt-preset.js";
import { accessibleVenueRoute } from "./venue-path.js";
import { zoneActivityFits } from "./venue-presence.js";
import { canOccupyZone, resolveVenueZone, venueZones, zoneClosed } from "./venue-zones.js";
import { hashString } from "./village-clock.js";
import { asRecord } from "./coerce.js";
import { roomRole, type PersonalPlace } from "./life-opportunities.js";

export { AGENDA_WEEK_DAYS, agendaReadyOn };
const dayParts = [360, 720, 1020, 1440];
export const minActivityMinutes = 30;
export const maxActivityMinutes = 240;
const openBlock = (block: VillageAgendaBlock) => flexibleAgendaBlock(block) && !fixedRestAgendaBlock(block);

export const agendaActivityKey = (activity: string) =>
  activity
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

export function preparedAgendaThrough(agenda: VillageAgenda | null | undefined): string {
  return [agenda?.manualWeek?.through ?? "", agenda?.starterWeekThrough ?? "", agenda?.weeklyThrough ?? ""]
    .sort()
    .at(-1)!;
}

export function weeklyAgendaResidents(state: VillageState) {
  if (!foundingReadyForPlay(state)) return [];
  return state.villagers.filter(({ agenda }) => agendaTracksDatedPlans(agenda));
}

export function agendaCoverage(state: VillageState, now: Date) {
  const today = agendaCalendar(state, now);
  const residents = weeklyAgendaResidents(state);
  const readyOn = (day: Date) => residents.filter(({ agenda }) => agendaReadyOn(agenda, agendaDateKey(day)));
  const ready = readyOn(today);
  const start = ready.length === residents.length ? shiftAgendaDate(today, 1) : today;
  return { today, start, residents, ready, prepared: readyOn(start) };
}

export function todayAgendasPending(state: VillageState, now: Date): boolean {
  const { residents, ready } = agendaCoverage(state, now);
  return ready.length !== residents.length;
}

export function shiftAgendaDate(date: Date, days: number): Date {
  return calendarDate(date, date.getFullYear(), date.getMonth(), date.getDate() + days, 12);
}

export function agendaCalendar(state: Pick<VillageState, "timeZone">, now: Date): Date {
  return state.timeZone ? new ZonedDate(now, state.timeZone) : now;
}

export function weeklyAgendaVenues(state: VillageState, residentId: string, start: Date) {
  const key = agendaDateKey(start);
  return routineVenues(state.venues).filter((place) =>
    venueZones(place).some(
      (zone) =>
        !zoneClosed(zone) &&
        [480, 780, 1140].some((minute) =>
          canOccupyZone(place, zone, residentId, { at: calendarAt(start, key, minute), environment: state.narrative }),
        ),
    ),
  );
}

/** Admission uses civil dates, including when a week spans a clock change. */
export function weeklyAgendaDue(prior: Job | null, seed: string, start: string, repeatWeekId?: string): boolean {
  if (prior?.seed !== seed || !prior.highWaterDate) return true;
  if (prior.replacement || prior.status === "running") return false;
  if (repeatWeekId && prior.repeatWeekId !== repeatWeekId && prior.status === "completed") return true;
  const elapsed = (Date.parse(start) - Date.parse(prior.highWaterDate)) / 86_400_000;
  return (
    elapsed >= AGENDA_WEEK_DAYS ||
    (elapsed > 0 &&
      ["paused", "queued", "obsolete"].includes(prior.status) &&
      prior.requests === 0 &&
      !prior.attemptHistory?.some(({ requests }) => requests > 0))
  );
}

export function matchesWeeklyAgendaResident(resident: VillageVillager, plan: unknown): boolean {
  const row = asRecord(plan);
  return (
    !!resident.agenda &&
    !resident.agenda.personalizationPending &&
    resident.characterId === row.id &&
    resident.incarnation === row.incarnation &&
    resident.agendaGeneration === row.generation &&
    resident.agenda.generatedAt === row.generatedAt
  );
}

export function legacyWeeklyAgendaOwnsResident(
  job: Job | null,
  resident: VillageVillager,
  seed: string,
  start: string,
  end: string,
): boolean {
  if (job?.seed !== seed || !["queued", "running", "paused", "failed", "interrupted"].includes(job.status))
    return false;
  const input = asRecord(job.input);
  return (
    typeof input.start === "string" &&
    typeof input.end === "string" &&
    input.start <= end &&
    start <= input.end &&
    Array.isArray(input.residents) &&
    input.residents.some((plan) => matchesWeeklyAgendaResident(resident, plan))
  );
}

// Ask for the same free hours a resident actually has, including default rest
// after a failed first routine. Never copy the composed bookings into a plan.
function planningDay(agenda: VillageAgenda, date: Date, renewing: boolean) {
  return agenda.personalizationFailure && !agenda.generatedAt
    ? agendaBlocksFor(agenda, date)
    : ordinaryAgendaBlocksFor(agenda, date, false, false, renewing);
}
function freeAgendaPeriods(agenda: VillageAgenda, date: Date, renewing = false) {
  const key = agendaDateKey(date);
  if (agenda.repairedDays?.includes(key)) return [];
  const reservations = (agenda.reservations ?? []).filter((entry) => entry.dateKey === key);
  const spans = planningDay(agenda, date, renewing)
    .filter(openBlock)
    .flatMap(({ startMinute, endMinute }) => {
      let free = [{ startMinute, endMinute }];
      for (const reserved of reservations) {
        free = free.flatMap((span) =>
          span.endMinute <= reserved.startMinute || span.startMinute >= reserved.endMinute
            ? [span]
            : [
                { startMinute: span.startMinute, endMinute: reserved.startMinute },
                { startMinute: reserved.endMinute, endMinute: span.endMinute },
              ].filter((piece) => piece.startMinute < piece.endMinute),
        );
      }
      return free;
    });
  const joined: typeof spans = [];
  for (const span of spans) {
    const previous = joined.at(-1);
    if (previous?.endMinute === span.startMinute) previous.endMinute = span.endMinute;
    else joined.push(span);
  }
  return joined;
}

// Capture only this resident's schedule. Booked time needs no names, messages
// or private reasons. Recent entries describe plans, never proof of completion.
export function renewalCalendar(
  agenda: VillageAgenda,
  today: Date,
  days: Date[],
  places: PersonalPlace[],
  habitsOnly = false,
) {
  const local = (from: number, until: number) => workTime(from) + "-" + workTime(until);
  const current = agendaDateKey(today);
  const recent = new Map<string, { label: string; days: number; last: string }>();
  for (let offset = 0; offset > -AGENDA_WEEK_DAYS; offset--) {
    const date = agendaDateKey(shiftAgendaDate(today, offset));
    const seen = new Set<string>();
    for (const block of agenda.plannedDays?.[date] ?? []) {
      if (!flexibleAgendaBlock(block) || block.purpose === "unplanned" || block.purpose === "work") continue;
      // Repetition in a starter calendar is not evidence of a chosen
      // habit. In particular, do not teach a resident an extra shift.
      if (
        habitsOnly &&
        (block.pursuit !== "habit" ||
          block.project ||
          agenda.reservations?.some(
            (r) => r.dateKey === date && r.startMinute < block.endMinute && r.endMinute > block.startMinute,
          ))
      )
        continue;
      const key = agendaActivityKey(block.activity);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const previous = recent.get(key);
      if (previous) previous.days++;
      else recent.set(key, { label: block.activity.slice(0, 80), days: 1, last: date });
    }
  }
  const calendar = days.map((day) => {
    const date = agendaDateKey(day);
    const holds = (agenda.reservations ?? []).filter((r) => r.dateKey === date);
    const shifts = holds
      .filter((r) => r.source === "work")
      .map((r) => ({
        hours: local(r.startMinute, r.endMinute),
        job: r.activity.slice(0, 80),
        place: places.findIndex((p) => p.id === r.venueId && (!p.zoneId || p.zoneId === r.zoneId)) + 1 || undefined,
      }));
    const booked = holds.filter((r) => r.source !== "work").map((r) => local(r.startMinute, r.endMinute));
    const rest = planningDay(agenda, day, true)
      .filter(fixedRestAgendaBlock)
      .map((b) => local(b.startMinute, b.endMinute));
    const free = agendaReadyOn(agenda, date)
      ? []
      : freeAgendaPeriods(agenda, day, true).flatMap((w) => {
          const from =
            date === current ? Math.max(w.startMinute, today.getHours() * 60 + today.getMinutes()) : w.startMinute;
          return w.endMinute - from >= minActivityMinutes ? [local(from, w.endMinute)] : [];
        });
    return { date, day: WORK_DAYS[(day.getDay() + 6) % 7], shifts, booked, rest, free };
  });
  return { calendar, recent: [...recent.values()].sort((a, b) => b.days - a.days).slice(0, 24) };
}

/** Give each date its own rhythm within contiguous stretches of free time. */
export function weeklyAgendaSlots(agenda: VillageAgenda, date: Date, residentId: string, renewalAt?: Date) {
  const key = agendaDateKey(date);
  const periods = freeAgendaPeriods(agenda, date, !!renewalAt);
  if (renewalAt && key === agendaDateKey(renewalAt))
    for (const span of periods)
      span.startMinute = Math.max(span.startMinute, renewalAt.getHours() * 60 + renewalAt.getMinutes());
  const slots = dayParts.flatMap((end, part) => {
    const start = dayParts[part - 1] ?? 0;
    return periods.flatMap((span) => {
      const from = Math.max(span.startMinute, start);
      const length = Math.min(span.endMinute, end) - from;
      if (length < minActivityMinutes) return [];
      const count = Math.ceil(length / maxActivityMinutes);
      return Array.from({ length: count }, (_, index) => ({
        date: key,
        part,
        startMinute: from + Math.floor((index * length) / count),
        endMinute: from + Math.floor(((index + 1) * length) / count),
      }));
    });
  });
  // Slide shared boundaries only where both blocks are flexible, in quarter-hour steps.
  for (let index = 1; index < slots.length; index++) {
    const previous = slots[index - 1]!;
    const next = slots[index]!;
    if (previous.endMinute !== next.startMinute) continue;
    const earliest = Math.max(previous.startMinute + minActivityMinutes, next.endMinute - maxActivityMinutes);
    const latest = Math.min(previous.startMinute + maxActivityMinutes, next.endMinute - minActivityMinutes);
    const shift = ((hashString(`${residentId}:${key}:${next.startMinute}`) % 7) - 3) * 15;
    const boundary = Math.max(earliest, Math.min(latest, next.startMinute + shift));
    previous.endMinute = boundary;
    next.startMinute = boundary;
  }
  return slots;
}

export type WeeklyAgendaSlot = ReturnType<typeof weeklyAgendaSlots>[number];

export function hasUnfilledAgendaDate(
  resident: Pick<VillageVillager, "agenda" | "characterId">,
  now: Date,
  start: string,
  placed: ReadonlySet<string>,
  todayAfter: number | undefined,
  preserveDate?: (date: string) => boolean,
): boolean {
  const today = agendaDateKey(now);
  if (!resident.agenda) return false;
  const first = calendarAt(now, start, 720);
  for (let offset = 0; offset < AGENDA_WEEK_DAYS; offset++) {
    const at = shiftAgendaDate(first, offset);
    const date = agendaDateKey(at);
    if (date < today || placed.has(date) || preserveDate?.(date) || (date === today && todayAfter === undefined))
      continue;
    if (
      weeklyAgendaSlots(resident.agenda, at, resident.characterId).some(
        ({ endMinute }) => date > today || endMinute - (todayAfter ?? 1440) >= minActivityMinutes,
      )
    )
      return true;
  }
  return false;
}

export type WeeklyAgendaChoice = {
  zoneId?: string;
  pursuit?: VillageAgendaBlock["pursuit"];
  project?: VillageAgendaBlock["project"];
  activity: string;
  venueId: string;
  maxMinutes?: number;
  flexibleDuration?: true;
  fallbackSlots?: number[];
  otherSlots?: number[];
  nap?: boolean;
  afterSlot?: number;
  extra?: true;
  personal?: true;
  period?: number;
};

export type ActivityIdea = {
  choice: WeeklyAgendaChoice;
  available?: number[];
  part?: number;
  date?: string;
  rhythm: "habit" | "once" | "sometimes";
  times?: number;
  project?: string;
};

// A booking can split an opening while the first reply is in flight.
export function remainingTime(
  slot: Pick<WeeklyAgendaSlot, "startMinute" | "endMinute">,
  value: AgendaSlots[number],
  access?: [number, number][],
): [number, number][] {
  if (value === "free") value = [[slot.startMinute, slot.endMinute]];
  if (!Array.isArray(value)) return [];
  if (!access) return value;
  return value.flatMap(([start, end]) =>
    access
      .map(([a, b]): [number, number] => [Math.max(start, a), Math.min(end, b)])
      .filter(([a, b]) => b - a >= minActivityMinutes),
  );
}

// Apply the same midpoint convention as placement, including slots whose
// flexible boundaries cross noon or another part of the day.
export function fitsAgendaOpening(slot: WeeklyAgendaSlot, minutes: number, part?: number, access?: [number, number][]) {
  return (access ?? [[slot.startMinute, slot.endMinute]]).some(([from, until]) => {
    if (until - from < minutes) return false;
    if (part === undefined) return true;
    const first = from + minutes / 2;
    const last = first + 15 * Math.floor((until - from - minutes) / 15);
    return first < dayParts[part]! && last >= (dayParts[part - 1] ?? 0);
  });
}

// Project IDs use the position in the answer. Use disjoint ranges for the
// two allowed replies, even when the second continues the same interest.
export const maxAgendaIdeas = 32;
export type FittedWeek = { choices: readonly (WeeklyAgendaChoice | null)[]; slots: AgendaSlots };

export function fittedChoices(slots: readonly WeeklyAgendaSlot[], kept?: FittedWeek) {
  return slots.map<WeeklyAgendaChoice | null>((_, i) => {
    const from = kept?.slots[i];
    if (!kept || typeof from !== "number") return null;
    const choice = kept.choices[from];
    if (!choice || (slots[from]?.date !== slots[i]?.date && !choice.otherSlots?.includes(i)))
      throw new Error("The saved Agenda placement changed.");
    if (choice.otherSlots) return { ...choice, fallbackSlots: [], otherSlots: undefined };
    return choice.afterSlot === undefined ? choice : { ...choice, afterSlot: kept.slots.indexOf(choice.afterSlot) };
  });
}

// A dated activity stays on its date. A favourite may recur, but not at every
// opening. Place scarce ideas first and spread the remainder across days.
export function arrangeWeek(
  id: string,
  slots: readonly WeeklyAgendaSlot[],
  ideas: ActivityIdea[],
  recent: string[],
  fitOpenings = false,
  kept?: FittedWeek,
  spread = false,
) {
  const out = fittedChoices(slots, kept);
  if (kept) {
    const existing = new Set(out.flatMap((choice) => (choice ? [agendaActivityKey(choice.activity)] : [])));
    ideas = ideas.filter((idea) => !existing.has(agendaActivityKey(idea.choice.activity)));
  }
  const used = new Map<string, number[]>();
  const previous = new Set(recent.map(agendaActivityKey));
  const key = (idea: ActivityIdea) => agendaActivityKey(idea.choice.activity);
  const dates = [...new Set(slots.map((s) => s.date))];
  const count = (i: number) => used.get(key(ideas[i]!))?.length ?? 0;
  const seed = [id, dates[0]].join("/");
  const projects = new Map<string, number>();
  const sequences = new Map<string, number[]>();
  ideas.forEach((idea, i) => {
    if (idea.project && idea.choice.pursuit) {
      const list = sequences.get(idea.project) ?? [];
      list.push(i);
      sequences.set(idea.project, list);
    }
  });
  // A room can be available on the requested day but only for a short
  // interval. Save those scarce openings for the ideas that need them.
  // Older captures keep their original slot selection and replay behavior.
  const feasible = fitOpenings
    ? ideas.map((idea) =>
        slots.flatMap((slot, j) => {
          if ((idea.available && !idea.available.includes(j)) || (idea.date && slot.date !== idea.date)) return [];
          const free = kept && remainingTime(slot, kept.slots[j]!);
          if (!fitsAgendaOpening(slot, idea.choice.maxMinutes ?? minActivityMinutes, idea.part, free)) return [];
          return [j];
        }),
      )
    : undefined;
  const ordered = ideas
    .map((_, i) => i)
    .sort(
      (a, b) =>
        (ideas[a]!.project && ideas[b]!.project ? a - b : Number(!!ideas[b]!.project) - Number(!!ideas[a]!.project)) ||
        Number(!!ideas[b]!.date) - Number(!!ideas[a]!.date) ||
        (feasible ? feasible[a]!.length - feasible[b]!.length : 0) ||
        Number(!!ideas[b]!.times) - Number(!!ideas[a]!.times) ||
        Number(ideas[b]!.part !== undefined) - Number(ideas[a]!.part !== undefined) ||
        Number(previous.has(key(ideas[a]!))) - Number(previous.has(key(ideas[b]!))) ||
        hashString(seed + key(ideas[a]!)) - hashString(seed + key(ideas[b]!)),
    );
  for (let round = 0; round < AGENDA_WEEK_DAYS; round++)
    for (const i of ordered) {
      const idea = ideas[i]!;
      const limit =
        idea.project || idea.date || idea.rhythm === "once" ? 1 : (idea.times ?? (idea.rhythm === "habit" ? 5 : 2));
      if (round >= limit || count(i) !== round) continue;
      const prior = used.get(key(idea)) ?? [];
      const afterSlot = idea.project ? projects.get(idea.project) : undefined;
      if (afterSlot === -1) continue;
      const series = idea.project ? sequences.get(idea.project) : undefined;
      const step = series ? series.indexOf(i) + 1 : 0;
      const project = series ? { key: dates[0] + ":" + (series[0]! + (kept ? maxAgendaIdeas : 0)), step } : undefined;
      // Give flexible projects a different start across renewals, reserving
      // enough days for the remaining steps and any explicitly dated step.
      let latest = dates.length - 1;
      if (series)
        for (let k = series.length - 1; k >= step; k--) {
          const date = ideas[series[k]!]!.date;
          latest = Math.min(latest, date ? dates.indexOf(date) : latest) - 1;
        }
      const firstDay = afterSlot === undefined ? 0 : dates.indexOf(slots[afterSlot]!.date) + 1;
      const target =
        firstDay +
        (hashString(seed + "/" + idea.project + "/" + step) % Math.max(1, Math.min(3, latest - firstDay + 1)));
      let best = -1,
        high = -Infinity;
      let selected = idea.choice;
      for (const [j, slot] of slots.entries()) {
        if (
          out[j] ||
          (feasible
            ? !feasible[i]!.includes(j)
            : (idea.available && !idea.available.includes(j)) || (idea.date && slot.date !== idea.date))
        )
          continue;
        if (afterSlot !== undefined && slot.date <= slots[afterSlot]!.date) continue;
        const day = dates.indexOf(slot.date);
        const distance = prior.length ? Math.min(...prior.map((n) => Math.abs(n - day))) : 7;
        if (!distance || (distance === 1 && idea.rhythm !== "habit" && !idea.times)) continue;
        const sameDay = out.filter((x, k) => x && slots[k]!.date === slot.date);
        if (idea.choice.nap && sameDay.some((x) => x?.nap)) continue;
        // An unspecified errand should not absorb a whole free morning. Vary its
        // length by day, keeping replay stable and explicit durations intact.
        const minutes = idea.choice.maxMinutes ?? 45 + (hashString([seed, slot.date, key(idea)].join("/")) % 4) * 15;
        const middle = slot.startMinute + Math.min(slot.endMinute - slot.startMinute, minutes) / 2;
        if (!feasible && idea.part !== undefined && dayParts.findIndex((end) => middle < end) !== idea.part) continue;
        const samePlace = idea.choice.venueId && sameDay.some((x) => x?.venueId === idea.choice.venueId);
        const score =
          (project ? -Math.abs(day - target) * 6 - (day > latest ? 48 : 0) : idea.project ? -day * 12 : 0) -
          (feasible && idea.part !== undefined && dayParts.findIndex((end) => middle < end) !== idea.part ? 4 : 0) -
          sameDay.length * 2 -
          (samePlace ? 3 : 0) +
          Math.min(distance, 3) +
          hashString([seed, key(idea), slot.date, slot.startMinute].join("/")) / 2 ** 32;
        if (score > high) {
          high = score;
          best = j;
          selected = {
            ...idea.choice,
            ...(project ? { project } : {}),
            maxMinutes: minutes,
            ...((idea.choice.pursuit || idea.choice.personal) &&
            !idea.choice.maxMinutes &&
            !idea.choice.extra &&
            !idea.choice.nap
              ? { flexibleDuration: true as const }
              : {}),
            ...(afterSlot !== undefined ? { afterSlot } : {}),
          };
        }
      }
      if (idea.project) projects.set(idea.project, best);
      if (best >= 0) {
        // A starter can arrive mid-day. Keep its date and any requested period
        // when an earlier opening has elapsed, just as for a renewal.
        if ((selected.pursuit || feasible) && !selected.extra && !selected.nap)
          selected.fallbackSlots = slots.flatMap((s, j) =>
            j !== best &&
            s.date === slots[best]!.date &&
            (feasible ? feasible[i]!.includes(j) : !idea.available || idea.available.includes(j))
              ? [j]
              : [],
          );
        out[best] = selected;
        used.set(key(idea), [...prior, dates.indexOf(slots[best]!.date)]);
      }
    }
  // Keep eligible alternatives for independent, undated activities. Leave
  // recurring rhythms and ordered steps on their chosen dates.
  if (spread && feasible && !kept)
    for (const [i, idea] of ideas.entries()) {
      if (idea.date || idea.project || idea.choice.nap || idea.choice.extra || count(i) !== 1) continue;
      const choice = out.find((c) => c?.activity === idea.choice.activity);
      if (choice) choice.otherSlots = feasible[i];
    }
  return out;
}

export function weeklyChoiceBlock(
  choice: WeeklyAgendaChoice,
  startMinute: number,
  endMinute: number,
): VillageAgendaBlock {
  const nap = choice.nap === true;
  return {
    activity: choice.activity,
    ...(choice.zoneId ? { zoneId: choice.zoneId } : {}),
    ...(choice.pursuit ? { pursuit: choice.pursuit } : {}),
    ...(choice.project ? { project: choice.project } : {}),
    venueId: choice.venueId,
    startMinute,
    endMinute: Math.min(endMinute, startMinute + (choice.maxMinutes ?? (nap ? 60 : 1440))),
    flexible: true,
    purpose: nap ? "rest" : "ordinary",
    ...(nap ? { restKind: "nap" as const } : {}),
  };
}

function venueFits(state: VillageState, residentId: string, date: Date, block: VillageAgendaBlock): boolean {
  if (!block.venueId) return true;
  const venue = state.venues.find(({ id }) => id === block.venueId);
  const zone = venue && resolveVenueZone(venue, block.zoneId ?? "");
  if (!venue || !zone) return false;
  const accessible = (at: Date) =>
    canOccupyZone(venue, zone, residentId, { at, environment: state.narrative }) &&
    accessibleVenueRoute(state, venue, residentId, zone.id, at);
  let available = !!accessible(calendarAt(date, agendaDateKey(date), block.endMinute - 1));
  return (
    available &&
    zoneActivityFits(
      state,
      [residentId],
      venue.id,
      (at) => {
        available &&= !!accessible(at);
        return available ? zone.id : undefined;
      },
      block.startMinute,
      block.endMinute,
      date,
    ) &&
    available
  );
}

// A date needs personal plans only if the resident can actually fit an activity.
// A single ritual repeated all week leaves room for other interests unless the
// commitments and the ritual already account for every available opportunity.
export function personalWeekFit(slots: AgendaSlots = []) {
  const open = new Map<number, string>();
  const personal = new Map<string, number>();
  const labels = new Set<string>();
  return {
    slots,
    opening(date: string, index: number, free: AgendaSlots[number]) {
      open.set(index, date);
      slots[index] = free;
    },
    placed(date: string, choice: WeeklyAgendaChoice, source: number, target: number) {
      slots[target] = source;
      open.delete(target);
      if (choice.nap || choice.extra) return;
      personal.set(date, (personal.get(date) ?? 0) + 1);
      labels.add(agendaActivityKey(choice.activity));
    },
    moves(choices: readonly (WeeklyAgendaChoice | null)[], offered: readonly WeeklyAgendaSlot[]) {
      const available = new Map(personal);
      const moves = new Map<number, number>();
      for (const [target, date] of open) {
        if (available.has(date)) continue;
        const source = choices.findIndex(
          (choice, i) =>
            i !== target &&
            choice?.otherSlots?.includes(target) &&
            !moves.has(i) &&
            fitsAgendaOpening(
              offered[target]!,
              choice.flexibleDuration ? minActivityMinutes : (choice.maxMinutes ?? minActivityMinutes),
              choice.period,
              remainingTime(offered[target]!, slots[target]!),
            ) &&
            (!slots.includes(i) || available.get(offered[i]!.date)! > 1),
        );
        if (source < 0) continue;
        if (slots.includes(source)) {
          const from = offered[source]!.date;
          available.set(from, available.get(from)! - 1);
        }
        available.set(date, 1);
        moves.set(source, target);
      }
      return moves;
    },
    missing(): WorkFailure | undefined {
      const uncovered = [...open.values()].some((date) => !personal.has(date));
      // Target uncovered dates first. When only one ritual fills the week, any spare time can add variety.
      if (uncovered) for (const [index, date] of open) if (personal.has(date)) slots[index] = null;
      if (uncovered || (personal.size > 1 && labels.size === 1 && open.size > 0))
        return {
          cause: "missing_result",
          stage: AGENDA_COVERAGE_STAGE,
          message: "The resident has free time without personal plans.",
        };
    },
  };
}

/** Recheck free time against live reservations and compose into the owner’s dated Agenda. */
export function applyWeeklyAgenda(
  state: VillageState,
  resident: VillageVillager,
  now: Date,
  offered: readonly WeeklyAgendaSlot[],
  choices: readonly (WeeklyAgendaChoice | null)[],
  {
    preserveThrough = "",
    todayAfter,
    onPlaced,
    fit,
    preserveDate,
    renewing = false,
  }: {
    renewing?: boolean;
    preserveThrough?: string;
    todayAfter?: number;
    onPlaced?: (date: string) => void;
    fit?: ReturnType<typeof personalWeekFit>;
    preserveDate?: (date: string) => boolean;
  } = {},
): number {
  const agenda = resident.agenda;
  if (!agenda) return 0;
  // A move is provisional until the same live placement checks accept it.
  const beforeWeek =
    fit && choices.some((c) => c?.otherSlots)
      ? { ...agenda, plannedDays: { ...agenda.plannedDays }, activeDay: agenda.activeDay && { ...agenda.activeDay } }
      : undefined;
  const today = agendaDateKey(now);
  if (fit) {
    fit.slots.length = offered.length;
    fit.slots.fill(null);
  }
  let placed = 0;
  const applied = new Set<number>();
  for (const key of new Set(offered.map(({ date }) => date))) {
    const planToday = key === today && todayAfter !== undefined;
    if (
      key <= preserveThrough ||
      preserveDate?.(key) ||
      (!planToday && (key <= today || agenda.activeDay?.dateKey === key))
    )
      continue;
    const date = calendarAt(now, key, 720);
    const livePeriods = freeAgendaPeriods(agenda, date, renewing);
    let blocks = ordinaryAgendaBlocksFor(agenda, date, false, false, renewing);
    const before = placed;
    const used = new Set<number>();
    for (const [index, slot] of offered.entries()) {
      if (slot.date !== key) continue;
      const choice = choices[index];
      if (!choice || (choice.afterSlot !== undefined && !applied.has(choice.afterSlot))) continue;
      let workZone: string | undefined;
      if (renewing) {
        const work = (agenda.reservations ?? []).filter((r) => r.source === "work");
        if (choice.zoneId) {
          const venue = state.venues.find((v) => v.id === choice.venueId);
          const zone = venue && resolveVenueZone(venue, choice.zoneId);
          const role = zone && venue && roomRole(venue, zone, resident.characterId);
          if (!role || (role === "duty" && !choice.extra)) continue;
        }
        const worksHere = work.some(
          (r) => r.venueId === choice.venueId && (!choice.zoneId || r.zoneId === choice.zoneId),
        );
        if (choice.extra ? !worksHere || work.some((r) => r.dateKey === key) : worksHere && !choice.personal) continue;
        if (choice.extra) {
          const zones = new Set(
            work
              .filter((r) => r.venueId === choice.venueId && (!choice.zoneId || r.zoneId === choice.zoneId))
              .map((r) => r.zoneId),
          );
          workZone = zones.values().next().value;
          if (zones.size !== 1 || !workZone) continue;
        }
        if (choice.nap && blocks.some((b) => b.restKind === "nap")) continue;
      }
      // A place may open late or close partway through the offered period.
      // Refit only flexible plans, within the same day and offered access windows.
      slots: for (const target of [index, ...(choice.fallbackSlots ?? [])]) {
        const period = offered[target];
        if (!period || key !== period.date || used.has(target) || (target !== index && choices[target])) continue;
        for (const available of livePeriods) {
          const earliest = Math.max(available.startMinute, period.startMinute, planToday ? todayAfter : 0);
          const last = Math.min(available.endMinute, period.endMinute);
          for (let startMinute = earliest; startMinute + minActivityMinutes <= last; startMinute += 15) {
            const block = weeklyChoiceBlock(choice, startMinute, last);
            if (workZone) block.zoneId = workZone;
            if (
              (choice.pursuit || choice.personal) &&
              !choice.flexibleDuration &&
              choice.maxMinutes &&
              block.endMinute - startMinute !== choice.maxMinutes
            )
              break;
            for (
              ;
              block.endMinute - startMinute >= minActivityMinutes;
              block.endMinute =
                block.endMinute - startMinute === minActivityMinutes
                  ? startMinute
                  : Math.max(startMinute + minActivityMinutes, block.endMinute - 15)
            ) {
              const { endMinute } = block;
              if (
                choice.period !== undefined &&
                dayParts.findIndex((end) => (startMinute + endMinute) / 2 < end) !== choice.period
              ) {
                if (!choice.flexibleDuration) break;
                continue;
              }
              const [plan] = validateRoutineDay([block], resident, state, date);
              if (!plan || plan.venueId !== choice.venueId || !venueFits(state, resident.characterId, date, plan)) {
                if (!choice.flexibleDuration) break;
                continue;
              }
              blocks = blocks.flatMap((block) =>
                block.endMinute <= startMinute || block.startMinute >= endMinute
                  ? [block]
                  : [
                      ...(block.startMinute < startMinute ? [{ ...block, endMinute: startMinute }] : []),
                      ...(block.endMinute > endMinute ? [{ ...block, startMinute: endMinute }] : []),
                    ],
              );
              blocks.push(plan);
              applied.add(index);
              fit?.placed(key, choice, index, target);
              placed++;
              used.add(target);
              if (choice.maxMinutes !== undefined || choice.nap) break slots;
              break;
            }
            if ((!choice.pursuit && !choice.personal) || choice.extra || choice.nap || used.has(target)) break;
          }
        }
      }
    }
    if (fit)
      for (const [i, slot] of offered.entries()) {
        if (slot.date !== key || used.has(i)) continue;
        const free = livePeriods
          .map((span): [number, number] => [
            Math.max(span.startMinute, slot.startMinute, planToday ? todayAfter : 0),
            Math.min(span.endMinute, slot.endMinute),
          ])
          .filter(([start, end]) => end - start >= minActivityMinutes);
        if (free.length)
          fit.opening(key, i, free[0]![0] === slot.startMinute && free[0]![1] === slot.endMinute ? "free" : free);
      }
    if (placed > before) {
      (agenda.plannedDays ??= {})[key] = blocks.sort((a, b) => a.startMinute - b.startMinute);
      if (agenda.activeDay?.dateKey === key) agenda.activeDay.blocks = blocks;
      onPlaced?.(key);
    }
  }
  if (fit && beforeWeek) {
    const moves = fit.moves(choices, offered);
    if (moves.size) {
      const next = choices.map((choice) => choice && { ...choice, otherSlots: undefined });
      for (const source of moves.keys()) next[source] = null;
      for (const [source, target] of moves)
        next[target] = { ...choices[source]!, fallbackSlots: [], otherSlots: undefined };
      const trial = personalWeekFit();
      const total = applyWeeklyAgenda(state, { ...resident, agenda: beforeWeek }, now, offered, next, {
        fit: trial,
        preserveThrough,
        preserveDate,
        renewing,
        todayAfter,
      });
      // Preserve every original placement, including steps that depend on it.
      if (
        total === placed + [...moves.keys()].filter((source) => !fit.slots.includes(source)).length &&
        fit.slots.every((source, i) => typeof source !== "number" || moves.has(source) || trial.slots[i] === source) &&
        [...moves.values()].every((target) => trial.slots[target] === target)
      ) {
        agenda.plannedDays = beforeWeek.plannedDays;
        agenda.activeDay = beforeWeek.activeDay;
        for (const [source, target] of moves) {
          const from = fit.slots.indexOf(source);
          if (from >= 0) fit.slots[from] = null;
          fit.placed(offered[target]!.date, choices[source]!, source, target);
          onPlaced?.(offered[target]!.date);
        }
        return total;
      }
    }
  }
  return placed;
}
