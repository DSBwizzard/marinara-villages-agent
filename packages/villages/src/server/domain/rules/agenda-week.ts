import type { VillageAgenda, VillageAgendaBlock, VillageVenue } from "../models/world.js";
import { composeAgenda, type CapturedAgendaShape } from "./agenda-composition.js";
import {
  fixedRestAgendaBlock,
  flexibleAgendaBlock,
  normalizeAgendaNap,
  readAgendaPurpose,
  scheduledAgendaActivity,
} from "./agenda-flexibility.js";
import { calendarAt } from "../../../shared/helpers/zoned-date.js";
import { routineDay } from "./owned-routine.js";
import { memoryHash } from "./memory-integrity.js";
import { VILLAGE_WEEKDAYS } from "./village-clock.js";

export { agendaDateKey } from "../../../shared/helpers/calendar-day.js";
import { agendaDateKey } from "../../../shared/helpers/calendar-day.js";
import { AGENDA_WEEK_DAYS } from "../../../shared/contracts/agenda.js";

const block = (startMinute: number, endMinute: number, venueId: string, activity: string): VillageAgendaBlock => ({
  startMinute,
  endMinute,
  venueId,
  activity,
});

const openDay = (): VillageAgendaBlock[] => [
  {
    ...block(0, 1440, "", "Taking care of their own affairs"),
    purpose: "unplanned",
    flexible: true,
  },
];

/** Open intervals can receive dated plans and commitments. */
export function workingAgendaWeek(): Record<string, VillageAgendaBlock[]> {
  return Object.fromEntries(VILLAGE_WEEKDAYS.map((weekday) => [weekday, openDay()]));
}

export function agendaReadyOn(agenda: VillageAgenda | null, date: string): boolean {
  if (!agenda) return false;
  if ((agenda.starterWeekThrough ?? "") >= date && (agenda.starterWeekFrom ?? "") <= date) return true;
  if (agenda.weeklyFrom && agenda.weeklyThrough && agenda.weeklyFrom <= date && agenda.weeklyThrough >= date)
    return true;
  const manual = agenda.manualWeek;
  if (!manual || manual.through < date) return false;
  const through = Date.parse(manual.through);
  if (!Number.isFinite(through)) return false;
  const from = manual.from ?? new Date(through - (AGENDA_WEEK_DAYS - 1) * 86_400_000).toISOString().slice(0, 10);
  return from <= date;
}

export function agendaTracksDatedPlans(agenda: VillageAgenda | null): boolean {
  return !!(
    agenda?.calendarVersion === 1 &&
    (agenda.starterWeekFrom ||
      agenda.starterWeekThrough ||
      agenda.manualWeek ||
      agenda.weeklyThrough ||
      agenda.personalizationPending)
  );
}

export function agendaPersonalPlansPending(agenda: VillageAgenda, date: string): boolean {
  return agendaTracksDatedPlans(agenda) && !agendaReadyOn(agenda, date);
}

/** Preserve valid proposed intervals and fill every gap with the working week. */
export function completeAgendaWeek(
  proposed: unknown,
  fallback: Record<string, VillageAgendaBlock[]>,
  venues?: readonly VillageVenue[],
): Record<string, VillageAgendaBlock[]> {
  const source =
    proposed && typeof proposed === "object" && !Array.isArray(proposed) ? (proposed as Record<string, unknown>) : {};
  const validPlaces = new Set(venues?.map((venue) => venue.id));
  return Object.fromEntries(
    VILLAGE_WEEKDAYS.map((weekday) => {
      const raw = Array.isArray(source[weekday]) ? (source[weekday] as unknown[]) : [];
      const candidates = raw
        .flatMap((entry): VillageAgendaBlock[] => {
          if (!entry || typeof entry !== "object" || Array.isArray(entry)) return [];
          const row = entry as Record<string, unknown>;
          const start = row.startMinute;
          const end = row.endMinute;
          const activity = typeof row.activity === "string" ? row.activity.trim().slice(0, 240) : "";
          if (
            !Number.isInteger(start) ||
            !Number.isInteger(end) ||
            (start as number) < 0 ||
            (end as number) > 1440 ||
            (start as number) >= (end as number) ||
            !activity
          )
            return [];
          const venueId =
            typeof row.venueId === "string" && (venues === undefined || validPlaces.has(row.venueId))
              ? row.venueId
              : "";
          return [
            {
              ...block(start as number, end as number, venueId, normalizeAgendaNap(activity)),
              ...(row.pursuit === "habit" || row.pursuit === "interest" || row.pursuit === "volunteer"
                ? { pursuit: row.pursuit }
                : {}),
              ...(row.project &&
              typeof row.project === "object" &&
              "key" in row.project &&
              typeof row.project.key === "string" &&
              /^\d{4}-\d\d-\d\d:[0-9]{1,2}$/.test(row.project.key) &&
              "step" in row.project &&
              typeof row.project.step === "number" &&
              Number.isInteger(row.project.step) &&
              row.project.step >= 1 &&
              row.project.step <= 7
                ? {
                    project: {
                      key: row.project.key,
                      step: row.project.step,
                      ...("displaced" in row.project && row.project.displaced === true
                        ? { displaced: true as const }
                        : {}),
                    },
                  }
                : {}),
              ...(readAgendaPurpose(row.purpose) ? { purpose: readAgendaPurpose(row.purpose) } : {}),
              ...(row.restKind === "sleep" || row.restKind === "other" || row.restKind === "nap"
                ? { restKind: row.restKind }
                : {}),
              zoneId: typeof row.zoneId === "string" ? row.zoneId : undefined,
              ...(row.essential === true ? { essential: true } : {}),
              ...(typeof row.commitmentId === "string" ? { commitmentId: row.commitmentId } : {}),
              flexible: row.flexible === true,
            },
          ];
        })
        .sort((a, b) => a.startMinute - b.startMinute)
        .slice(0, 1440);
      const result: VillageAgendaBlock[] = [];
      let cursor = 0;
      for (const candidate of candidates) {
        if (candidate.startMinute < cursor) continue;
        if (candidate.startMinute > cursor)
          result.push(...fillFromFallback(fallback[weekday]!, cursor, candidate.startMinute));
        result.push(candidate);
        cursor = candidate.endMinute;
      }
      if (cursor < 1440) result.push(...fillFromFallback(fallback[weekday]!, cursor, 1440));
      return [weekday, result];
    }),
  ) as Record<string, VillageAgendaBlock[]>;
}

function fillFromFallback(fallback: VillageAgendaBlock[], start: number, end: number): VillageAgendaBlock[] {
  return fallback.flatMap((entry) => {
    const from = Math.max(start, entry.startMinute);
    const to = Math.min(end, entry.endMinute);
    return from < to ? [{ ...entry, startMinute: from, endMinute: to }] : [];
  });
}

const intersects = (a: VillageAgendaBlock, b: Pick<VillageAgendaBlock, "startMinute" | "endMinute">) =>
  a.startMinute < b.endMinute && b.startMinute < a.endMinute;

function withRecurringRest(
  agenda: VillageAgenda,
  key: string,
  base: readonly VillageAgendaBlock[],
  blocks: VillageAgendaBlock[],
  restoreAfter: number,
) {
  const windows = base.filter(
    (block) => (block.restKind || block.activity === "Sleeping") && !flexibleAgendaBlock(block),
  );
  if (!windows.length || agenda.repairedDays?.includes(key)) return blocks;
  let result = blocks;
  // Existing commitments keep their times when composing a dated plan with recurring sleep.
  const commitments = (agenda.reservations ?? []).filter((entry) => entry.dateKey === key && entry.source !== "work");
  const protectedBlocks = result.filter((block) => !flexibleAgendaBlock(block) || fixedRestAgendaBlock(block));
  for (const window of windows) {
    if (window.endMinute <= restoreAfter) continue;
    let pieces = [{ ...window, startMinute: Math.max(window.startMinute, restoreAfter) }];
    for (const occupied of [...protectedBlocks, ...commitments])
      pieces = pieces.flatMap((part) => withoutInterval(part, occupied));
    for (const piece of pieces) {
      result = result.flatMap((block) => withoutInterval(block, piece));
      result.push(piece);
    }
  }
  return result === blocks ? blocks : result.sort((a, b) => a.startMinute - b.startMinute);
}

export function activeAgendaSleep(agenda: VillageAgenda | null, now: Date) {
  const day = agenda?.activeDay;
  if (!agenda?.calendarVersion || !day || day.dateKey !== agendaDateKey(now)) return;
  if (agendaPersonalPlansPending(agenda, day.dateKey)) return;
  const minute = now.getHours() * 60 + now.getMinutes();
  const activeBlocks = composeAgenda(
    day.blocks,
    (agenda.reservations ?? []).filter((reservation) => reservation.dateKey === day.dateKey),
  );
  const current = activeBlocks.find(({ startMinute, endMinute }) => minute >= startMinute && minute < endMinute);
  const blocks = withRecurringRest(
    agenda,
    day.dateKey,
    agenda.repairedWeek?.[day.weekday] ?? agenda.week?.[day.weekday] ?? [],
    day.blocks,
    current && scheduledAgendaActivity(current) ? current.endMinute : minute,
  );
  if (blocks !== day.blocks) return blocks;
}

function withoutInterval(block: VillageAgendaBlock, interval: Pick<VillageAgendaBlock, "startMinute" | "endMinute">) {
  if (!intersects(block, interval)) return [block];
  return [
    ...(block.startMinute < interval.startMinute ? [{ ...block, endMinute: interval.startMinute }] : []),
    ...(block.endMinute > interval.endMinute ? [{ ...block, startMinute: interval.endMinute }] : []),
  ];
}

export function ordinaryAgendaBlocksFor(
  agenda: VillageAgenda,
  at: Date,
  activating = false,
  captured = false,
  includeRecurringRest = false,
): VillageAgendaBlock[] {
  const key = agendaDateKey(at);
  const weekday = VILLAGE_WEEKDAYS[(at.getDay() + 6) % 7]!;
  const dated = agenda.activeDay?.dateKey === key ? agenda.activeDay.blocks : agenda.plannedDays?.[key];
  const repeating = agenda.repairedWeek?.[weekday];
  const pending = agendaPersonalPlansPending(agenda, key);
  const preserved = agenda.repairedDays?.includes(key) || (agenda.activeDay && key < agenda.activeDay.dateKey);
  // Old saves may already have written copies of the starter week into dated rows.
  if (!captured && agendaTracksDatedPlans(agenda) && (!dated || (pending && !preserved))) {
    if (repeating) return repeating;
    const sleep = (agenda.week?.[weekday] ?? []).filter(
      (row) =>
        (includeRecurringRest && fixedRestAgendaBlock(row)) ||
        row.restKind === "sleep" ||
        (row.activity === "Sleeping" && !flexibleAgendaBlock(row)),
    );
    return withRecurringRest(agenda, key, sleep, openDay(), 0);
  }
  const influence = !agenda.calendarVersion ? agenda.scheduleInfluenceSnapshot : undefined;
  const blocks =
    dated ??
    repeating ??
    (agenda.calendarVersion && agenda.routineProfile?.baseWeek ? agenda.week?.[weekday] : undefined) ??
    (agenda.routineProfile
      ? routineDay(agenda.routineProfile, agenda.generatedAt || agenda.routineSummary, at, influence, {
          version: 1,
          enabled: influence?.enabled === true,
          categories: {
            rhythm: true,
            busyFree: true,
            weekdayWeekend: true,
            interests: true,
            establishedEntities: true,
          },
        })
      : undefined) ??
    agenda.week?.[weekday] ??
    agenda.day.map((entry) => ({
      ...block(entry.startMinute, entry.endMinute, entry.venueId, entry.activity),
      ...(entry.purpose ? { purpose: entry.purpose } : {}),
      zoneId: entry.zoneId,
    }));
  return agenda.calendarVersion === 1 && (agenda.activeDay ? key > agenda.activeDay.dateKey : activating)
    ? withRecurringRest(agenda, key, repeating ?? agenda.week?.[weekday] ?? [], blocks, 0)
    : blocks;
}

export function bookedAgendaDays(agenda: VillageAgenda, now: Date) {
  const today = agendaDateKey(now);
  const dates = new Set(
    (agenda.reservations ?? [])
      .filter((row) => row.source !== "work" && row.dateKey >= today)
      .map((row) => row.dateKey),
  );
  return Object.fromEntries([...dates].map((key) => [key, ordinaryAgendaBlocksFor(agenda, calendarAt(now, key, 720))]));
}

/** The overlap flag changes with time. Preserve the actual plan terms
 * for both in-flight narration and historical comparisons. */
export function agendaTerms(blocks: VillageAgendaBlock[] | undefined) {
  return blocks?.map((b) => (b.project ? { ...b, project: { key: b.project.key, step: b.project.step } } : b));
}

/** Capture elapsed conflicts before the booking cache rolls over. Future
 * bookings remain reversible until their actual overlap starts. */
// Only the owner can carry this precise flexible activity into a reservation.
// A later edit changes its identity. This is never proof of completion.
export function activityIdentity(date: string, b: VillageAgendaBlock) {
  return memoryHash([
    date,
    b.startMinute,
    b.endMinute,
    b.activity,
    b.venueId,
    b.zoneId,
    b.project?.key,
    b.project?.step,
    b.pursuit,
  ]).slice(0, 32);
}
export function rememberDisplacements(agenda: VillageAgenda, at: Date) {
  const date = agendaDateKey(at);
  const minute = at.getHours() * 60 + at.getMinutes();
  for (const r of agenda.reservations ?? []) {
    if (r.dateKey > date) continue;
    const end = r.dateKey === date ? Math.min(r.endMinute, minute) : r.endMinute;
    if (end <= r.startMinute) continue;
    const remember = (blocks?: VillageAgendaBlock[]) => {
      for (const b of blocks ?? [])
        if (
          b.project &&
          r.startMinute < b.endMinute &&
          b.startMinute < end &&
          r.continues !== activityIdentity(r.dateKey, b)
        )
          b.project.displaced = true;
    };
    remember(agenda.plannedDays?.[r.dateKey]);
    if (agenda.activeDay?.dateKey === r.dateKey) remember(agenda.activeDay.blocks);
  }
}

/** Keep the proposal in the owner's calendar, but don't act on a dependent
 * step while an earlier step is missing, displaced or explicitly corrected. */
export function projectInterrupted(agenda: VillageAgenda, date: string, block: VillageAgendaBlock) {
  const project = block.project;
  if (!project || project.step === 1) return false;
  const previous = new Set<number>();
  for (const [day, blocks] of Object.entries(agenda.plannedDays ?? {})) {
    if (day >= date) continue;
    for (const item of blocks) {
      if (
        item.project?.key !== project.key ||
        item.project.displaced ||
        item.project.step >= project.step ||
        item.purpose !== "ordinary"
      )
        continue;
      if (
        agenda.reservations?.some(
          (r) =>
            r.dateKey === day &&
            r.startMinute < item.endMinute &&
            r.endMinute > item.startMinute &&
            r.continues !== activityIdentity(day, item),
        )
      )
        continue;
      previous.add(item.project.step);
    }
  }
  return previous.size !== project.step - 1;
}

export function agendaBlocksFor(
  agenda: VillageAgenda,
  at: Date,
  capturedShape?: CapturedAgendaShape,
): VillageAgendaBlock[] {
  const ordinary = ordinaryAgendaBlocksFor(agenda, at);
  const key = agendaDateKey(at);
  const empty =
    ordinary.length === 1 &&
    ordinary[0]!.startMinute === 0 &&
    ordinary[0]!.endMinute === 1440 &&
    !scheduledAgendaActivity(ordinary[0]!) &&
    flexibleAgendaBlock(ordinary[0]!);
  // A failed starter routine can be an all-day placeholder. Preserve authored nights,
  // work and prior reservations, even if they cross our default rest window.
  const basic =
    !capturedShape &&
    empty &&
    !!agenda.personalizationFailure &&
    !agenda.generatedAt &&
    !agenda.repairedDays?.includes(key);
  const fallback = (startMinute: number, endMinute: number, activity: string): VillageAgendaBlock => ({
    startMinute,
    endMinute,
    venueId: "",
    activity,
    flexible: true,
    purpose: "ordinary",
  });
  const blocks = composeAgenda(
    basic
      ? [
          fallback(0, 420, "Quiet time"),
          fallback(420, 600, "Starting the day"),
          fallback(600, 930, "Personal time"),
          fallback(930, 1200, "Free time"),
          fallback(1200, 1380, "Winding down"),
          fallback(1380, 1440, "Quiet time"),
        ]
      : ordinary.map((b) =>
          projectInterrupted(agenda, key, b)
            ? {
                ...block(b.startMinute, b.endMinute, "", "Taking care of their own affairs"),
                purpose: "unplanned" as const,
                flexible: true,
              }
            : b,
        ),
    (agenda.reservations ?? []).filter((reservation) => reservation.dateKey === agendaDateKey(at)),
    capturedShape,
  );
  // Overlay prior commitments first. Only unreserved night fragments become sleep.
  if (basic)
    return blocks.map((block) =>
      block.flexible && (block.endMinute <= 420 || block.startMinute >= 1380)
        ? {
            startMinute: block.startMinute,
            endMinute: block.endMinute,
            venueId: "",
            activity: "Sleeping",
            purpose: "rest",
            restKind: "sleep",
          }
        : block,
    );
  if (capturedShape !== "untyped-joined") return blocks;
  return blocks.map(({ purpose, ...row }) =>
    purpose === "unplanned" && row.activity === "Taking care of their own affairs" ? row : { ...row, purpose },
  );
}
