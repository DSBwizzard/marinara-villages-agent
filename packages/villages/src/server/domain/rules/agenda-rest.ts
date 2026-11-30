import type { VillageAgenda, VillageAgendaBlock } from "../models/world.js";
import { calendarAt, calendarDate } from "../../../shared/helpers/zoned-date.js";
import { agendaDateKey, ordinaryAgendaBlocksFor } from "./agenda-week.js";
import { fixedRestAgendaBlock } from "./agenda-flexibility.js";
import { hashString, VILLAGE_WEEKDAYS } from "./village-clock.js";

const dayLength = 1440;
const offsets = [0, -15, 15, -30, 30];
type Interval = Pick<VillageAgendaBlock, "startMinute" | "endMinute">;
type RestDay = { date: Date; key: string; fixed: Interval[]; rest: VillageAgendaBlock[] };
type CanUseRest = (date: Date, rest: readonly VillageAgendaBlock[]) => boolean;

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

function setRestTimes(
  days: RestDay[],
  index: number,
  first: VillageAgendaBlock,
  next: VillageAgendaBlock | undefined,
  seed: string,
  canUseRest: CanUseRest,
) {
  const day = days[index];
  const following = days[index + 1];
  if (!day || (next && !following)) return;
  const parts = [{ day, template: first }, ...(next && following ? [{ day: following, template: next }] : [])];
  const ordinaryEnd = next ? next.endMinute + dayLength : first.endMinute;
  const duration = ordinaryEnd - first.startMinute;
  // Compare the whole interval before updating either side of midnight.
  const baselineParts = parts.map(({ day: date, template }) =>
    date.rest.find((block) => restKind(block) === restKind(template) && overlaps(block, template)),
  );
  const origin = hashString(seed + ":" + day.key + ":" + first.startMinute);
  for (let attempt = 0; attempt < offsets.length ** 2; attempt++) {
    const variant = (origin + attempt) % offsets.length ** 2;
    const start = first.startMinute + offsets[variant % offsets.length]!;
    const end = ordinaryEnd + offsets[Math.floor(variant / offsets.length)]!;
    if (
      start < 0 ||
      start >= dayLength ||
      end - start < Math.min(duration, 60) ||
      (next ? end <= dayLength || end > 2 * dayLength : end > dayLength)
    )
      continue;
    const windows = parts.map(({ template }, slice) => ({
      ...template,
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
export function planDatedRest(agenda: VillageAgenda, days: readonly Date[], seed: string, canUseRest: CanUseRest) {
  if (!days.length) return new Map<string, VillageAgendaBlock[]>();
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
    return { date, key, fixed, rest: rest.sort((a, b) => a.startMinute - b.startMinute) };
  });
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
      setRestTimes(plans, index, block, next, seed, canUseRest);
    }
  }
  return new Map(
    plans.flatMap(({ key, rest }, index) =>
      editable.has(key) && JSON.stringify(rest) !== before[index] ? [[key, rest] as const] : [],
    ),
  );
}
