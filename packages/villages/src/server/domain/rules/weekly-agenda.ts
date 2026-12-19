import { foundingReadyForPlay } from "./founding-tasks.js";
import { calendarAt, calendarDate, ZonedDate } from "../../../shared/helpers/zoned-date.js";
import type { Job } from "../models/background-model.js";
import type { VillageAgenda, VillageAgendaBlock, VillageState, VillageVillager } from "../models/world.js";
import { AGENDA_NAP_ACTIVITY, fixedRestAgendaBlock, flexibleAgendaBlock } from "./agenda-flexibility.js";
import { agendaDateKey, agendaReadyOn, agendaTracksDatedPlans, ordinaryAgendaBlocksFor } from "./agenda-week.js";
import { AGENDA_WEEK_DAYS } from "../../../shared/contracts/agenda.js";
import { validateRoutineDay } from "./owned-routine.js";
import { routineVenues } from "./prompt-preset.js";
import { accessibleVenueRoute } from "./venue-path.js";
import { zoneActivityFits } from "./venue-presence.js";
import { canOccupyZone, resolveVenueZone, venueZones, zoneClosed } from "./venue-zones.js";
import { hashString } from "./village-clock.js";
import { asRecord } from "./coerce.js";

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
export function weeklyAgendaDue(prior: Job | null, seed: string, start: string): boolean {
  if (prior?.seed !== seed || !prior.highWaterDate) return true;
  if (prior.replacement || prior.status === "running") return false;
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

function freeAgendaPeriods(agenda: VillageAgenda, date: Date) {
  const key = agendaDateKey(date);
  if (agenda.repairedDays?.includes(key)) return [];
  const reservations = (agenda.reservations ?? []).filter((entry) => entry.dateKey === key);
  const spans = ordinaryAgendaBlocksFor(agenda, date)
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

/** Give each date its own rhythm within contiguous stretches of free time. */
export function weeklyAgendaSlots(agenda: VillageAgenda, date: Date, residentId: string) {
  const key = agendaDateKey(date);
  const periods = freeAgendaPeriods(agenda, date);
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

export type WeeklyAgendaChoice = { activity: string; venueId: string; maxMinutes?: number; nap?: boolean };

export type ActivityIdea = {
  choice: WeeklyAgendaChoice;
  part?: number;
  date?: string;
  rhythm: "habit" | "once" | "sometimes";
};

// A dated activity stays on its date. A favourite may recur, but not at every
// opening. Place scarce ideas first and spread the remainder across days.
export function arrangeWeek(id: string, slots: readonly WeeklyAgendaSlot[], ideas: ActivityIdea[], recent: string[]) {
  const out = slots.map<WeeklyAgendaChoice | null>(() => null);
  const used = new Map<string, number[]>();
  const previous = new Set(recent.map(agendaActivityKey));
  const key = (idea: ActivityIdea) => agendaActivityKey(idea.choice.activity);
  const dates = [...new Set(slots.map((s) => s.date))];
  const count = (i: number) => used.get(key(ideas[i]!))?.length ?? 0;
  const seed = [id, dates[0]].join("/");
  const ordered = ideas
    .map((_, i) => i)
    .sort(
      (a, b) =>
        Number(!!ideas[b]!.date) - Number(!!ideas[a]!.date) ||
        Number(ideas[b]!.part !== undefined) - Number(ideas[a]!.part !== undefined) ||
        Number(previous.has(key(ideas[a]!))) - Number(previous.has(key(ideas[b]!))) ||
        hashString(seed + key(ideas[a]!)) - hashString(seed + key(ideas[b]!)),
    );
  for (let round = 0; round < 5; round++)
    for (const i of ordered) {
      const idea = ideas[i]!;
      const limit = idea.date || idea.rhythm === "once" ? 1 : idea.rhythm === "habit" ? 5 : 2;
      if (round >= limit || count(i) !== round) continue;
      const prior = used.get(key(idea)) ?? [];
      let best = -1,
        high = -Infinity;
      let selected = idea.choice;
      for (const [j, slot] of slots.entries()) {
        if (out[j] || (idea.date && slot.date !== idea.date)) continue;
        const day = dates.indexOf(slot.date);
        const distance = prior.length ? Math.min(...prior.map((n) => Math.abs(n - day))) : 7;
        if (!distance || (distance === 1 && idea.rhythm !== "habit")) continue;
        const sameDay = out.filter((x, k) => x && slots[k]!.date === slot.date);
        if (idea.choice.nap && sameDay.some((x) => x?.nap)) continue;
        // An unspecified errand should not absorb a whole free morning. Vary its
        // length by day, keeping replay stable and explicit durations intact.
        const minutes = idea.choice.maxMinutes ?? 45 + (hashString([seed, slot.date, key(idea)].join("/")) % 4) * 15;
        const middle = slot.startMinute + Math.min(slot.endMinute - slot.startMinute, minutes) / 2;
        if (idea.part !== undefined && dayParts.findIndex((end) => middle < end) !== idea.part) continue;
        const samePlace = idea.choice.venueId && sameDay.some((x) => x?.venueId === idea.choice.venueId);
        const score =
          -sameDay.length * 2 -
          (samePlace ? 3 : 0) +
          Math.min(distance, 3) +
          hashString([seed, key(idea), slot.date, slot.startMinute].join("/")) / 2 ** 32;
        if (score > high) {
          high = score;
          best = j;
          selected = { ...idea.choice, maxMinutes: minutes };
        }
      }
      if (best >= 0) {
        out[best] = selected;
        used.set(key(idea), [...prior, dates.indexOf(slots[best]!.date)]);
      }
    }
  return out;
}

// Older saved choices marked naps only by their reserved activity title.
export const weeklyChoiceIsNap = (choice: WeeklyAgendaChoice) => choice.nap ?? choice.activity === AGENDA_NAP_ACTIVITY;

export function weeklyChoiceBlock(
  choice: WeeklyAgendaChoice,
  startMinute: number,
  endMinute: number,
): VillageAgendaBlock {
  const nap = weeklyChoiceIsNap(choice);
  return {
    activity: choice.activity,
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
    preserveDate,
  }: {
    preserveThrough?: string;
    todayAfter?: number;
    onPlaced?: (date: string) => void;
    preserveDate?: (date: string) => boolean;
  } = {},
): number {
  const agenda = resident.agenda;
  if (!agenda) return 0;
  const today = agendaDateKey(now);
  let placed = 0;
  for (const key of new Set(offered.map(({ date }) => date))) {
    const planToday = key === today && todayAfter !== undefined;
    if (
      key <= preserveThrough ||
      preserveDate?.(key) ||
      (!planToday && (key <= today || agenda.activeDay?.dateKey === key))
    )
      continue;
    const date = calendarAt(now, key, 720);
    const livePeriods = freeAgendaPeriods(agenda, date);
    let blocks = ordinaryAgendaBlocksFor(agenda, date);
    const before = placed;
    for (const [index, slot] of offered.entries()) {
      if (slot.date !== key) continue;
      const choice = choices[index];
      if (!choice) continue;
      for (const available of livePeriods) {
        const startMinute = Math.max(available.startMinute, slot.startMinute, planToday ? todayAfter : 0);
        const block = weeklyChoiceBlock(choice, startMinute, Math.min(available.endMinute, slot.endMinute));
        const { endMinute } = block;
        if (endMinute - startMinute < minActivityMinutes) continue;
        const [plan] = validateRoutineDay([block], resident, state, date);
        if (!plan || plan.venueId !== choice.venueId || !venueFits(state, resident.characterId, date, plan)) continue;
        blocks = blocks.flatMap((block) =>
          block.endMinute <= startMinute || block.startMinute >= endMinute
            ? [block]
            : [
                ...(block.startMinute < startMinute ? [{ ...block, endMinute: startMinute }] : []),
                ...(block.endMinute > endMinute ? [{ ...block, startMinute: endMinute }] : []),
              ],
        );
        blocks.push(plan);
        placed++;
        if (choice.maxMinutes !== undefined || weeklyChoiceIsNap(choice)) break;
      }
    }
    if (placed > before) {
      (agenda.plannedDays ??= {})[key] = blocks.sort((a, b) => a.startMinute - b.startMinute);
      if (agenda.activeDay?.dateKey === key) agenda.activeDay.blocks = blocks;
      onPlaced?.(key);
    }
  }
  return placed;
}
