import type { VillageAgenda, VillageAgendaBlock } from "../models/world.js";
import { calendarAt, calendarDate } from "../../../shared/helpers/zoned-date.js";
import { agendaDateKey, ordinaryAgendaBlocksFor } from "./agenda-week.js";
import { fixedRestAgendaBlock } from "./agenda-flexibility.js";
import { defaultRestFlexibility, REST_TIMING_STEP, type RestFlexibility } from "./agenda-rest-profile.js";
import { hashString, VILLAGE_WEEKDAYS } from "./village-clock.js";

const dayLength = 1440;
type Interval = Pick<VillageAgendaBlock, "startMinute" | "endMinute">;
type RestDay = {
  date: Date;
  key: string;
  fixed: Interval[];
  rest: VillageAgendaBlock[];
  priorByStart: Map<number, VillageAgendaBlock>;
};
type CanUseRest = (date: Date, rest: readonly VillageAgendaBlock[]) => boolean;
type RestPart = { day: RestDay; template: VillageAgendaBlock };
type RestMove = { parts: RestPart[]; first: VillageAgendaBlock; ordinaryEnd: number };

function overlaps(a: Interval, b: Interval) {
  return a.startMinute < b.endMinute && b.startMinute < a.endMinute;
}

export function scheduledRest(block: VillageAgendaBlock): VillageAgendaBlock | undefined {
  if (fixedRestAgendaBlock(block)) return block;
  // Older routines can describe overnight rest in prose without a rest category.
  if (
    !block.purpose &&
    block.essential &&
    (block.startMinute === 0 || block.endMinute === dayLength) &&
    /\bresting\b/iu.test(block.activity)
  )
    return { ...block, purpose: "rest", restKind: "sleep" };
}

export function fixedDayCommitment(block: VillageAgendaBlock): boolean {
  return !!block.commitmentId || block.purpose === "repair" || block.purpose === "work";
}

function restBlocks(blocks: readonly VillageAgendaBlock[]) {
  return blocks.flatMap((block) => scheduledRest(block) ?? []);
}

function restKind(block: VillageAgendaBlock) {
  return block.restKind === "other" || (block.purpose === "rest" && !block.restKind && block.activity !== "Sleeping")
    ? block.activity
    : "sleep";
}

function priorRests(rest: readonly VillageAgendaBlock[], templates: readonly VillageAgendaBlock[]) {
  const matched = new Map<number, VillageAgendaBlock>();
  for (const template of templates) {
    const block = rest.find(
      (part) => part.restOriginMinute === template.startMinute && restKind(part) === restKind(template),
    );
    if (block) matched.set(template.startMinute, block);
  }
  // Pair older windows one-to-one. Adjacent short rests could move clear of their usual hours.
  const legacy = rest.filter((block) => block.restOriginMinute === undefined);
  const usual = templates.filter((template) => !matched.has(template.startMinute));
  const distance = (block: VillageAgendaBlock, template: VillageAgendaBlock) => {
    const start = Math.abs(block.startMinute - template.startMinute);
    const end = Math.abs(block.endMinute - template.endMinute);
    return overlaps(block, template) || Math.max(start, end) <= defaultRestFlexibility.timingMinutes
      ? start + end
      : Infinity;
  };
  for (const kind of new Set(usual.map(restKind))) {
    const blocks = legacy.filter((block) => restKind(block) === kind);
    const periods = usual.filter((block) => restKind(block) === kind);
    if (
      blocks.length === periods.length &&
      periods.every((period, index) => distance(blocks[index]!, period) < Infinity)
    ) {
      for (const [index, period] of periods.entries()) matched.set(period.startMinute, blocks[index]!);
      continue;
    }
    const pairs = periods.flatMap((period) =>
      blocks.map((block) => ({ period, block, distance: distance(block, period) })),
    );
    const used = new Set<VillageAgendaBlock>();
    for (const { period, block, distance } of pairs.sort((a, b) => a.distance - b.distance)) {
      if (Number.isFinite(distance) && !matched.has(period.startMinute) && !used.has(block)) {
        matched.set(period.startMinute, block);
        used.add(block);
      }
    }
  }
  return matched;
}

function fitsDuration(duration: number, usual: number, flexibility: RestFlexibility) {
  return (
    duration >= Math.max(Math.min(usual, 60), usual - flexibility.shorterMinutes) &&
    duration <= usual + flexibility.longerMinutes
  );
}

function outsideFlexibility({ parts, first, ordinaryEnd }: RestMove, flexibility: RestFlexibility) {
  const start = parts[0]!.day.priorByStart.get(first.startMinute)?.startMinute;
  const last = parts.at(-1)!;
  const end = last.day.priorByStart.get(last.template.startMinute)?.endMinute;
  if (start === undefined || end === undefined) return false;
  const actualEnd = end + (parts.length === 2 ? dayLength : 0);
  return (
    Math.abs(start - first.startMinute) > flexibility.timingMinutes ||
    Math.abs(actualEnd - ordinaryEnd) > flexibility.timingMinutes ||
    !fitsDuration(actualEnd - start, ordinaryEnd - first.startMinute, flexibility)
  );
}

// Reset movable windows together when tighter limits make their old positions unsuitable.
function rebaseRest(moves: RestMove[], canUseRest: CanUseRest) {
  const candidates = new Set(moves);
  const days = new Set(moves.flatMap(({ parts }) => parts.map(({ day }) => day)));
  while (candidates.size) {
    const rebased = new Map<RestDay, { retained: VillageAgendaBlock[]; templates: VillageAgendaBlock[] }>();
    const rejected = new Set<RestMove>();
    for (const day of days) {
      const edits = [...candidates].flatMap((move) =>
        move.parts.filter((part) => part.day === day).map(({ template }) => ({ move, template })),
      );
      if (!edits.length) continue;
      const replaced = new Set(edits.map(({ template }) => day.priorByStart.get(template.startMinute)));
      const retained = day.rest.filter((block) => !replaced.has(block));
      const obstacles = [...day.fixed, ...retained];
      const blocked = edits.filter(({ template }) => obstacles.some((block) => overlaps(block, template)));
      if (blocked.length) {
        for (const { move } of blocked) rejected.add(move);
        continue;
      }
      const templates = edits.map(({ template }) => ({ ...template, restOriginMinute: template.startMinute }));
      if (!canUseRest(day.date, [...retained, ...templates])) {
        for (const { move } of edits) rejected.add(move);
        continue;
      }
      rebased.set(day, { retained, templates });
    }
    if (rejected.size) {
      for (const move of rejected) candidates.delete(move);
      continue;
    }
    for (const [day, { retained, templates }] of rebased) {
      day.rest = [...retained, ...templates].sort((a, b) => a.startMinute - b.startMinute);
      for (const template of templates) day.priorByStart.set(template.startMinute, template);
    }
    return;
  }
}

function setRestTimes(
  { parts, first, ordinaryEnd }: RestMove,
  seed: string,
  canUseRest: CanUseRest,
  flexibility: RestFlexibility,
  offsets: number[],
) {
  const duration = ordinaryEnd - first.startMinute;
  // Compare the whole interval before updating either side of midnight.
  const baselineParts = parts.map(({ day: date, template }) => date.priorByStart.get(template.startMinute));
  const origin = hashString(seed + ":" + parts[0]!.day.key + ":" + first.startMinute);
  for (let attempt = 0; attempt < offsets.length ** 2; attempt++) {
    const variant = (origin + attempt) % offsets.length ** 2;
    const start = first.startMinute + offsets[variant % offsets.length]!;
    const end = ordinaryEnd + offsets[Math.floor(variant / offsets.length)]!;
    if (
      start < 0 ||
      start >= dayLength ||
      !fitsDuration(end - start, duration, flexibility) ||
      (parts.length === 2 ? end <= dayLength || end > 2 * dayLength : end > dayLength)
    )
      continue;
    const windows = parts.map(({ template }, slice) => ({
      ...template,
      restOriginMinute: template.startMinute,
      startMinute: slice ? 0 : start,
      endMinute: slice ? end - dayLength : Math.min(end, dayLength),
    }));
    if (
      parts.some(({ day: date }, slice) =>
        [...date.fixed, ...date.rest.filter((block) => baselineParts[slice] !== block)].some((block) =>
          overlaps(block, windows[slice]!),
        ),
      )
    )
      continue;

    const revised = parts.map(({ day: date }, slice) =>
      [...date.rest.filter((block) => baselineParts[slice] !== block), windows[slice]!].sort(
        (a, b) => a.startMinute - b.startMinute,
      ),
    );
    if (parts.some(({ day: date }, slice) => !canUseRest(date.date, revised[slice]!))) continue;
    for (const [slice, { day: date }] of parts.entries()) date.rest = revised[slice]!;
    return;
  }
}

/** Apply date-seeded variation to the resident's established rest before filling activity slots. */
export function planDatedRest(
  agenda: VillageAgenda,
  days: readonly Date[],
  seed: string,
  canUseRest: CanUseRest,
  flexibility: RestFlexibility,
) {
  if (!days.length) return new Map<string, VillageAgendaBlock[]>();
  const offsets = [0];
  for (let shift = REST_TIMING_STEP; shift <= flexibility.timingMinutes; shift += REST_TIMING_STEP)
    offsets.push(-shift, shift);
  const dayKey = agendaDateKey;
  const editable = new Set(
    days
      .filter((date) => {
        const key = dayKey(date);
        // Keep the saved rest on a date whose local clock skips or repeats minutes.
        return calendarAt(date, key, 0).getTimezoneOffset() === calendarAt(date, key, dayLength).getTimezoneOffset();
      })
      .map(dayKey),
  );
  const usualRest = (date: Date) => restBlocks(agenda.week?.[VILLAGE_WEEKDAYS[(date.getDay() + 6) % 7]!] ?? agenda.day);
  const first = days[0]!;
  const last = days.at(-1)!;
  const shift = (date: Date, amount: number) =>
    calendarDate(date, date.getFullYear(), date.getMonth(), date.getDate() + amount, 12);
  const dates = [shift(first, -1)];
  while (dayKey(dates.at(-1)!) <= dayKey(last)) dates.push(shift(dates.at(-1)!, 1));
  const templates = dates.map(usualRest);
  const before: string[] = [];
  const plans = dates.map((date, index): RestDay => {
    const key = dayKey(date);
    const ordinary = ordinaryAgendaBlocksFor(agenda, date);
    const rest = restBlocks(ordinary);
    before.push(JSON.stringify(rest));
    const fixed = [
      ...ordinary.filter(fixedDayCommitment),
      ...(agenda.reservations ?? []).filter(({ dateKey }) => dateKey === key),
    ];
    if (!agenda.datedRestDays?.includes(key) && editable.has(key)) {
      for (const template of templates[index]!) {
        if (
          !rest.some((block) => overlaps(block, template)) &&
          !fixed.some((block) => overlaps(block, template)) &&
          canUseRest(date, [...rest, template])
        )
          rest.push(template);
      }
    }
    rest.sort((a, b) => a.startMinute - b.startMinute);
    return { date, key, fixed, rest, priorByStart: priorRests(rest, templates[index]!) };
  });
  const moves: RestMove[] = [];
  for (const [index, blocks] of templates.entries()) {
    if (!editable.has(plans[index]!.key)) continue;
    for (const block of blocks) {
      const carriedIn =
        block.startMinute === 0 &&
        templates[index - 1]?.some((prior) => prior.endMinute === dayLength && restKind(prior) === restKind(block));
      if (carriedIn) continue;
      const next =
        block.endMinute === dayLength
          ? templates[index + 1]?.find(
              (candidate) => candidate.startMinute === 0 && restKind(candidate) === restKind(block),
            )
          : undefined;
      if (next && !editable.has(plans[index + 1]!.key)) continue;
      moves.push({
        first: block,
        ordinaryEnd: next ? next.endMinute + dayLength : block.endMinute,
        parts: [{ day: plans[index]!, template: block }, ...(next ? [{ day: plans[index + 1]!, template: next }] : [])],
      });
    }
  }
  if (moves.some((move) => outsideFlexibility(move, flexibility))) rebaseRest(moves, canUseRest);
  for (const move of moves) setRestTimes(move, seed, canUseRest, flexibility, offsets);
  return new Map(
    plans.flatMap(({ key, rest }, index) =>
      editable.has(key) && JSON.stringify(rest) !== before[index] ? [[key, rest] as const] : [],
    ),
  );
}
