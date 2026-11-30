import { calendarAt, calendarDate, ZonedDate } from "../../../shared/helpers/zoned-date.js";
import type { Job } from "../models/background-model.js";
import type { VillageAgenda, VillageAgendaBlock, VillageState, VillageVillager } from "../models/world.js";
import {
  AGENDA_NAP_ACTIVITY,
  fixedRestAgendaBlock,
  flexibleAgendaBlock,
  scheduledAgendaActivity,
} from "./agenda-flexibility.js";
import {
  agendaDateKey,
  agendaReadyOn,
  agendaTracksDatedPlans,
  openDay,
  ordinaryAgendaBlocksFor,
  withoutInterval,
} from "./agenda-week.js";
import { AGENDA_WEEK_DAYS } from "../../../shared/contracts/agenda.js";
import { scheduledTrespassDestination, validateRoutineDay } from "./owned-routine.js";
import { routineVenues } from "./prompt-preset.js";
import { accessibleVenueRoute, scheduledVisitZone } from "./venue-path.js";
import { zoneActivityFits } from "./venue-presence.js";
import { canOccupyZone, resolveVenueZone, venueZones, zoneClosed } from "./venue-zones.js";
import { hashString, VILLAGE_WEEKDAYS } from "./village-clock.js";
import { conflict } from "./errors.js";
import { defaultRequiredRest, fixedDayCommitment, planDatedRest, scheduledRest } from "./agenda-rest.js";
import { defaultRestFlexibility, type RestFlexibility } from "./agenda-rest-profile.js";

export { AGENDA_WEEK_DAYS, agendaReadyOn };
const dayParts = [360, 720, 1020, 1440];
const minActivityMinutes = 30;
const maxActivityMinutes = 240;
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

export function weeklyAgendaResidents(state: Pick<VillageState, "villagers" | "foundingPreparation">) {
  if (state.foundingPreparation && state.foundingPreparation.status !== "ready") return [];
  const started = state.villagers.some(({ agenda }) => agendaTracksDatedPlans(agenda));
  if (!started) return [];
  return state.villagers.filter(({ agenda }) => agenda?.calendarVersion === 1);
}

export function agendaCoverage(state: Pick<VillageState, "villagers" | "foundingPreparation" | "timeZone">, now: Date) {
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

export function assertTodayAgendas(state: VillageState, now: Date) {
  if (todayAgendasPending(state, now)) throw conflict("Wait for today’s Agendas to finish preparing.");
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
        !zoneClosed(state, place, zone) &&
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

function lockedAgendaDay(agenda: VillageAgenda, date: Date, rebuild: boolean) {
  return (
    agenda.repairedDays?.includes(agendaDateKey(date)) ||
    (rebuild && !!agenda.repairedWeek?.[VILLAGE_WEEKDAYS[(date.getDay() + 6) % 7]!])
  );
}

export function agendaPlanningStart(agenda: VillageAgenda, date: Date, minute: number) {
  const activity =
    agenda.activeDay?.dateKey === agendaDateKey(date) &&
    agenda.activeDay.blocks.find((block) => block.startMinute <= minute && minute < block.endMinute);
  return activity && scheduledAgendaActivity(activity) ? activity.endMinute : minute;
}

function fillPlan(protectedBlocks: VillageAgendaBlock[]) {
  let free = openDay();
  for (const block of protectedBlocks) free = free.flatMap((part) => withoutInterval(part, block));
  return [...protectedBlocks, ...free].sort((a, b) => a.startMinute - b.startMinute);
}

function releaseRequiredRest(blocks: VillageAgendaBlock[], preserveBefore: number) {
  return blocks.flatMap((block) => {
    if (fixedDayCommitment(block) || !scheduledRest(block) || block.endMinute <= preserveBefore) return [block];
    return [
      ...(block.startMinute < preserveBefore ? [{ ...block, endMinute: preserveBefore }] : []),
      { ...openDay()[0]!, startMinute: Math.max(preserveBefore, block.startMinute), endMinute: block.endMinute },
    ];
  });
}

function planningDay(
  agenda: VillageAgenda,
  date: Date,
  rebuild: boolean,
  preserveBefore = 0,
  datedRest?: readonly VillageAgendaBlock[],
) {
  const captured = ordinaryAgendaBlocksFor(agenda, date, false, rebuild && preserveBefore > 0);
  if (agenda.repairedWeek?.[VILLAGE_WEEKDAYS[(date.getDay() + 6) % 7]!]) return captured;
  const original = agenda.restRequired === false ? releaseRequiredRest(captured, preserveBefore) : captured;
  const fallback = (protectedBlocks: VillageAgendaBlock[]) => {
    if (original.some(scheduledRest)) return [];
    const key = agendaDateKey(date);
    const occupied = [...protectedBlocks, ...(agenda.reservations ?? []).filter((row) => row.dateKey === key)];
    return defaultRequiredRest(agenda).flatMap((block) => {
      let parts =
        block.endMinute > preserveBefore
          ? [{ ...block, startMinute: Math.max(block.startMinute, preserveBefore) }]
          : [];
      for (const reservation of occupied) parts = parts.flatMap((part) => withoutInterval(part, reservation));
      return parts;
    });
  };
  if (!rebuild) {
    const rest = fallback(original.filter((block) => !openBlock(block)));
    if (!rest.length) return original;
    let blocks = original;
    for (const block of rest) blocks = blocks.flatMap((part) => withoutInterval(part, block));
    return [...blocks, ...rest].sort((a, b) => a.startMinute - b.startMinute);
  }
  const protectedBlocks = original.flatMap((block) => {
    const rest = scheduledRest(block);
    if (rest) return datedRest ? [] : [rest];
    if (fixedDayCommitment(block)) return [block];
    return block.startMinute < preserveBefore
      ? [{ ...block, endMinute: Math.min(block.endMinute, preserveBefore) }]
      : [];
  });
  const rest = datedRest ?? fallback(protectedBlocks);
  return fillPlan([...protectedBlocks, ...rest]);
}

function freeAgendaPeriods(agenda: VillageAgenda, date: Date, blocks: VillageAgendaBlock[], preserveBefore = 0) {
  const key = agendaDateKey(date);
  const reservations = (agenda.reservations ?? []).filter((entry) => entry.dateKey === key);
  const spans = blocks
    .filter((block) => openBlock(block) && block.endMinute > preserveBefore)
    .flatMap(({ startMinute, endMinute }) => {
      let free = [{ startMinute: Math.max(startMinute, preserveBefore), endMinute }];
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
export function weeklyAgendaSlots(
  agenda: VillageAgenda,
  date: Date,
  residentId: string,
  rebuild = false,
  preserveBefore = 0,
  datedRest?: readonly VillageAgendaBlock[],
) {
  const key = agendaDateKey(date);
  if (lockedAgendaDay(agenda, date, rebuild)) return [];
  const periods = freeAgendaPeriods(
    agenda,
    date,
    planningDay(agenda, date, rebuild, preserveBefore, datedRest),
    preserveBefore,
  );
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

export function weeklyRestPlans(
  agenda: VillageAgenda,
  days: readonly Date[],
  residentId: string,
  restFlexibility = agenda.restFlexibility ?? defaultRestFlexibility,
  continuousRest = true,
) {
  return planDatedRest(
    agenda,
    days.filter((date) => !lockedAgendaDay(agenda, date, true)),
    residentId,
    (date, rest) => weeklyAgendaSlots(agenda, date, residentId, true, 0, rest).length > 0,
    restFlexibility,
    continuousRest,
  );
}

export function hasUnfilledAgendaDate(
  resident: Pick<VillageVillager, "agenda" | "characterId">,
  now: Date,
  start: string,
  placed: ReadonlySet<string>,
  todayAfter: number | undefined,
  preserveDate?: (date: string) => boolean,
  rebuild = false,
): boolean {
  const today = agendaDateKey(now);
  if (!resident.agenda) return false;
  const first = calendarAt(now, start, 720);
  for (let offset = 0; offset < AGENDA_WEEK_DAYS; offset++) {
    const at = shiftAgendaDate(first, offset);
    const date = agendaDateKey(at);
    if (date < today || placed.has(date) || preserveDate?.(date) || (date === today && todayAfter === undefined))
      continue;
    const protect =
      rebuild && date === today && todayAfter !== undefined ? agendaPlanningStart(resident.agenda, at, todayAfter) : 0;
    if (
      weeklyAgendaSlots(resident.agenda, at, resident.characterId, rebuild, protect).some(
        ({ endMinute }) => date > today || endMinute - (todayAfter ?? 1440) >= minActivityMinutes,
      )
    )
      return true;
  }
  return false;
}

export type WeeklyAgendaChoice = {
  activity: string;
  venueId: string;
  zoneId?: string;
  trespass?: true;
  maxMinutes?: number;
  nap?: true;
};

export function weeklyChoiceBlock(
  choice: WeeklyAgendaChoice,
  startMinute: number,
  endMinute: number,
): VillageAgendaBlock {
  return {
    activity: choice.activity,
    venueId: choice.venueId,
    ...(choice.zoneId
      ? { zoneId: choice.zoneId, ...(choice.trespass ? { trespass: true as const } : { exactZone: true as const }) }
      : {}),
    startMinute,
    endMinute: Math.min(
      endMinute,
      startMinute + (choice.maxMinutes ?? (choice.activity === AGENDA_NAP_ACTIVITY ? 60 : 1440)),
    ),
    flexible: true,
    purpose: choice.nap || choice.activity === AGENDA_NAP_ACTIVITY ? "rest" : "ordinary",
    ...(choice.nap ? { restKind: "nap" as const } : {}),
  };
}

export function weeklyTrespassFits(
  state: VillageState,
  residentId: string,
  date: Date,
  block: Pick<VillageAgendaBlock, "trespass" | "venueId" | "zoneId" | "startMinute" | "endMinute">,
): boolean {
  const { startMinute, endMinute, venueId, zoneId } = block;
  const key = agendaDateKey(date);
  const denied = (at: Date) => scheduledTrespassDestination(state, residentId, block, at)?.reason !== undefined;
  if (!denied(calendarAt(date, key, startMinute)) || !denied(calendarAt(date, key, endMinute - 1))) return false;
  let available = true;
  return (
    zoneActivityFits(
      state,
      [residentId],
      venueId,
      (at) => {
        available &&= denied(at);
        return available ? zoneId : undefined;
      },
      startMinute,
      endMinute,
      date,
    ) && available
  );
}

export function weeklyVenueFits(
  state: VillageState,
  residentId: string,
  date: Date,
  block: Pick<VillageAgendaBlock, "venueId" | "zoneId" | "trespass" | "exactZone" | "startMinute" | "endMinute">,
  checkCapacity = true,
): boolean {
  if (!block.venueId) return true;
  if (block.trespass) return weeklyTrespassFits(state, residentId, date, block);
  const venue = state.venues.find(({ id }) => id === block.venueId);
  const zone = venue && resolveVenueZone(venue, block.zoneId ?? "");
  if (!venue || !zone) return false;
  const accessible = (at: Date) =>
    block.exactZone
      ? !!scheduledVisitZone(state, venue, residentId, zone.id, at)
      : canOccupyZone(venue, zone, residentId, { at, environment: state.narrative }) &&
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
      checkCapacity,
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
    onSettledDate,
    preserveDate,
    rebuild = false,
    varyRest = false,
    restFlexibility,
    continuousRest = true,
  }: {
    preserveThrough?: string;
    todayAfter?: number;
    onSettledDate?: (date: string) => void;
    preserveDate?: (date: string) => boolean;
    rebuild?: boolean;
    varyRest?: boolean;
    restFlexibility?: RestFlexibility;
    continuousRest?: boolean;
  } = {},
): number {
  const agenda = resident.agenda;
  if (!agenda) return 0;
  const today = agendaDateKey(now);
  const dates = [...new Set(offered.map(({ date }) => date))];
  const datedRest = varyRest
    ? weeklyRestPlans(
        agenda,
        dates
          .filter(
            (key) => key > today && key !== agenda.activeDay?.dateKey && key > preserveThrough && !preserveDate?.(key),
          )
          .map((key) => calendarAt(now, key, 720))
          .filter((date) => weeklyAgendaSlots(agenda, date, resident.characterId, rebuild).length > 0),
        resident.characterId,
        restFlexibility,
        continuousRest,
      )
    : undefined;
  let placed = 0;
  const settled = new Map<string, VillageAgendaBlock[]>();
  for (const key of dates) {
    const planToday = key === today && todayAfter !== undefined;
    if (
      key <= preserveThrough ||
      preserveDate?.(key) ||
      (!planToday && (key <= today || agenda.activeDay?.dateKey === key))
    )
      continue;
    const date = calendarAt(now, key, 720);
    if (lockedAgendaDay(agenda, date, rebuild)) continue;
    const preserveBefore = planToday ? (rebuild ? agendaPlanningStart(agenda, date, todayAfter) : todayAfter) : 0;
    const rest = datedRest?.get(key);
    let blocks = planningDay(agenda, date, rebuild, preserveBefore, rest);
    const livePeriods = freeAgendaPeriods(agenda, date, blocks, preserveBefore);
    const before = placed;
    let keptPreviousActivity = false;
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
        if (!plan || plan.venueId !== choice.venueId || !weeklyVenueFits(state, resident.characterId, date, plan)) {
          // A settled reply may outlive the access, route or capacity offered when it was captured.
          keptPreviousActivity ||= !!choice.zoneId;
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
        placed++;
        if (choice.maxMinutes !== undefined || choice.activity === AGENDA_NAP_ACTIVITY) break;
      }
    }
    if (placed > before || keptPreviousActivity) {
      if (rebuild && placed === before) {
        const oldDay = ordinaryAgendaBlocksFor(agenda, date);
        if (agenda.restRequired === false) blocks = releaseRequiredRest(oldDay, preserveBefore);
        else if (rest) {
          let activities = oldDay.filter((block) => !scheduledRest(block));
          for (const block of rest) activities = activities.flatMap((entry) => withoutInterval(entry, block));
          blocks = fillPlan([...activities, ...rest]);
        } else blocks = oldDay;
      }
      settled.set(
        key,
        blocks.toSorted((a, b) => a.startMinute - b.startMinute),
      );
    }
  }
  // A changed rest window may remove time on one date and add it on another. Publish both together.
  if (continuousRest && datedRest && [...datedRest.keys()].some((key) => !settled.has(key))) return 0;
  for (const [key, blocks] of settled) {
    (agenda.plannedDays ??= {})[key] = blocks;
    if ((datedRest?.has(key) || agenda.restRequired === false) && !agenda.datedRestDays?.includes(key))
      (agenda.datedRestDays ??= []).push(key);
    if (agenda.activeDay?.dateKey === key) agenda.activeDay.blocks = blocks;
    onSettledDate?.(key);
  }
  return placed;
}
