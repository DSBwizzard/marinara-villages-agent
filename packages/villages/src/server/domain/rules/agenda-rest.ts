import type { VillageAgenda, VillageAgendaBlock } from "../models/world.js";
import { calendarAt, calendarDate } from "../../../shared/helpers/zoned-date.js";
import { agendaDateKey, ordinaryAgendaBlocksFor } from "./agenda-week.js";
import { fixedRestAgendaBlock } from "./agenda-flexibility.js";
import { defaultRestFlexibility, REST_TIMING_STEP, type RestFlexibility } from "./agenda-rest-profile.js";
import { hashString, VILLAGE_WEEKDAYS } from "./village-clock.js";

const dayLength = 1440;
type Interval = Pick<VillageAgendaBlock, "startMinute" | "endMinute">;
type RestDay = {
  index: number;
  date: Date;
  key: string;
  fixed: Interval[];
  rest: VillageAgendaBlock[];
  priorByStart: Map<number, VillageAgendaBlock>;
};
type CanUseRest = (date: Date, rest: readonly VillageAgendaBlock[]) => boolean;
type RestPart = { day: RestDay; block: VillageAgendaBlock };
type RestMove = { nominal: RestPart[]; prior: RestPart[] };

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

export function hasRoutineRest(agenda: VillageAgenda) {
  const profile = agenda.routineProfile;
  return (
    (!!profile &&
      !profile.baseWeek &&
      (profile.rhythm.length > 0 ||
        profile.activities.some((activity) =>
          fixedRestAgendaBlock({ ...activity, startMinute: 0, endMinute: activity.duration }),
        ))) ||
    [agenda.day, ...Object.values(agenda.week ?? {}), ...Object.values(profile?.baseWeek ?? {})].some((day) =>
      day.some((block) => !!scheduledRest(block)),
    )
  );
}

export function defaultRequiredRest(agenda: VillageAgenda): VillageAgendaBlock[] {
  return agenda.restRequired === true && !hasRoutineRest(agenda)
    ? [
        {
          startMinute: 0,
          endMinute: 420,
          venueId: "",
          activity: "Sleeping",
          purpose: "rest",
          restKind: "sleep",
          essential: true,
        },
        {
          startMinute: 1380,
          endMinute: 1440,
          venueId: "",
          activity: "Sleeping",
          purpose: "rest",
          restKind: "sleep",
          essential: true,
        },
      ]
    : [];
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
      (part) =>
        !part.restOriginDate && part.restOriginMinute === template.startMinute && restKind(part) === restKind(template),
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

function restEnd(parts: RestPart[], origin: RestDay) {
  const last = parts.at(-1)!;
  return (last.day.index - origin.index) * dayLength + last.block.endMinute;
}

function outsideFlexibility({ nominal, prior }: RestMove, flexibility: RestFlexibility, continuous: boolean) {
  if (!prior.length || (!continuous && prior.length !== nominal.length)) return false;
  const first = nominal[0]!;
  const saved = prior[0]!;
  const start = (saved.day.index - first.day.index) * dayLength + saved.block.startMinute;
  const end = restEnd(prior, first.day);
  const usualEnd = restEnd(nominal, first.day);
  return (
    Math.abs(start - first.block.startMinute) > flexibility.timingMinutes ||
    Math.abs(end - usualEnd) > flexibility.timingMinutes ||
    !fitsDuration(end - start, usualEnd - first.block.startMinute, flexibility)
  );
}

function datedPart(
  day: RestDay,
  template: VillageAgendaBlock,
  startMinute: number,
  endMinute: number,
  origin: RestPart,
  continuous: boolean,
): RestPart {
  return {
    day,
    block: {
      ...template,
      startMinute,
      endMinute,
      restOriginMinute: continuous ? origin.block.startMinute : template.startMinute,
      ...(continuous ? { restOriginDate: origin.day.key } : {}),
    },
  };
}

// Reset movable windows together when tighter limits make their old positions unsuitable.
function rebaseRest(moves: RestMove[], canUseRest: CanUseRest, continuous: boolean) {
  const candidates = new Set(moves);
  const days = new Set(moves.flatMap(({ nominal, prior }) => [...nominal, ...prior].map(({ day }) => day)));
  const baselines = new Map(
    moves.map((move) => [
      move,
      move.nominal.map(({ day, block }) =>
        datedPart(day, block, block.startMinute, block.endMinute, move.nominal[0]!, continuous),
      ),
    ]),
  );
  while (candidates.size) {
    const rebased = new Map<RestDay, VillageAgendaBlock[]>();
    const rejected = new Set<RestMove>();
    for (const day of days) {
      const changing = [...candidates].filter(({ nominal, prior }) =>
        [...nominal, ...prior].some((part) => part.day === day),
      );
      if (!changing.length) continue;
      const edits = changing.flatMap((move) =>
        baselines
          .get(move)!
          .filter((part) => part.day === day)
          .map(({ block }) => ({ move, block })),
      );
      const replaced = new Set(
        changing.flatMap(({ prior }) => prior.filter((part) => part.day === day).map(({ block }) => block)),
      );
      const retained = day.rest.filter((block) => !replaced.has(block));
      const obstacles = [...day.fixed, ...retained];
      const blocked = edits.filter(({ block }) => obstacles.some((obstacle) => overlaps(block, obstacle)));
      if (blocked.length) {
        for (const { move } of blocked) rejected.add(move);
        continue;
      }
      const rest = [...retained, ...edits.map(({ block }) => block)].sort((a, b) => a.startMinute - b.startMinute);
      if (!canUseRest(day.date, rest)) {
        for (const move of changing) rejected.add(move);
        continue;
      }
      rebased.set(day, rest);
    }
    if (rejected.size) {
      for (const move of rejected) candidates.delete(move);
      continue;
    }
    for (const [day, rest] of rebased) day.rest = rest;
    for (const move of candidates) move.prior = baselines.get(move)!;
    return;
  }
}

function setRestTimes(
  { nominal, prior }: RestMove,
  days: RestDay[],
  editable: ReadonlySet<string>,
  seed: string,
  canUseRest: CanUseRest,
  flexibility: RestFlexibility,
  offsets: number[],
  continuous: boolean,
) {
  const first = nominal[0]!;
  const ordinaryStart = first.block.startMinute;
  const ordinaryEnd = restEnd(nominal, first.day);
  const duration = ordinaryEnd - ordinaryStart;
  const replaced = new Set(prior.map(({ block }) => block));
  const origin = hashString(seed + ":" + first.day.key + ":" + ordinaryStart);
  for (let attempt = 0; attempt < offsets.length ** 2; attempt++) {
    const variant = (origin + attempt) % offsets.length ** 2;
    const start = ordinaryStart + offsets[variant % offsets.length]!;
    const end = ordinaryEnd + offsets[Math.floor(variant / offsets.length)]!;
    if (!fitsDuration(end - start, duration, flexibility)) continue;
    const from = Math.floor(start / dayLength);
    const through = Math.floor((end - 1) / dayLength);
    // Previously admitted plans offered slots using date-bound rest windows.
    if (!continuous && (from !== 0 || through !== nominal.length - 1)) continue;
    const windows = new Map<RestDay, VillageAgendaBlock>();
    for (let offset = from; offset <= through; offset++) {
      const day = days[first.day.index + offset];
      if (!day || !editable.has(day.key)) break;
      const template = nominal[Math.max(0, Math.min(offset, nominal.length - 1))]!.block;
      const part = datedPart(
        day,
        template,
        Math.max(0, start - offset * dayLength),
        Math.min(dayLength, end - offset * dayLength),
        first,
        continuous,
      );
      windows.set(day, part.block);
    }
    if (windows.size !== through - from + 1) continue;
    const revised = new Map<RestDay, VillageAgendaBlock[]>();
    const affected = new Set([...prior.map(({ day }) => day), ...windows.keys()]);
    for (const day of affected) {
      const retained = day.rest.filter((block) => !replaced.has(block));
      const window = windows.get(day);
      if (window && [...day.fixed, ...retained].some((obstacle) => overlaps(window, obstacle))) break;
      const rest = window ? [...retained, window].sort((a, b) => a.startMinute - b.startMinute) : retained;
      if (!canUseRest(day.date, rest)) break;
      revised.set(day, rest);
    }
    if (revised.size !== affected.size) continue;
    for (const [day, rest] of revised) day.rest = rest;
    return true;
  }
  return false;
}

/** Apply date-seeded variation to the resident's established rest before filling activity slots. */
export function planDatedRest(
  agenda: VillageAgenda,
  days: readonly Date[],
  seed: string,
  canUseRest: CanUseRest,
  flexibility: RestFlexibility,
  continuous: boolean,
) {
  if (!days.length || agenda.restRequired === false) return new Map<string, VillageAgendaBlock[]>();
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
  const fallbackRest = defaultRequiredRest(agenda);
  const usualRest = (date: Date) =>
    fallbackRest.length
      ? fallbackRest
      : restBlocks(agenda.week?.[VILLAGE_WEEKDAYS[(date.getDay() + 6) % 7]!] ?? agenda.day);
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
    if ((!agenda.datedRestDays?.includes(key) || (agenda.restRequired === true && !rest.length)) && editable.has(key)) {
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
    return { date, key, index, fixed, rest, priorByStart: priorRests(rest, templates[index]!) };
  });
  const identified = new Map<string, RestPart[]>();
  for (const day of plans) {
    for (const block of day.rest) {
      if (!block.restOriginDate || block.restOriginMinute === undefined) continue;
      const id = `${block.restOriginDate}:${block.restOriginMinute}`;
      const parts = identified.get(id) ?? [];
      parts.push({ day, block });
      identified.set(id, parts);
    }
  }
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
      const day = plans[index]!;
      const nominal = [{ day, block }, ...(next ? [{ day: plans[index + 1]!, block: next }] : [])];
      const id = `${day.key}:${block.startMinute}`;
      const prior =
        identified.get(id) ??
        nominal.flatMap(({ day, block }) => {
          const saved = day.priorByStart.get(block.startMinute);
          return saved ? [{ day, block: saved }] : [];
        });
      if (prior.some((part) => !editable.has(part.day.key))) continue;
      moves.push({ nominal, prior });
    }
  }
  if (moves.some((move) => outsideFlexibility(move, flexibility, continuous)))
    rebaseRest(moves, canUseRest, continuous);
  const settledNominalDates = new Set<string>();
  for (const move of moves) {
    if (setRestTimes(move, plans, editable, seed, canUseRest, flexibility, offsets, continuous) && continuous) {
      for (const { day } of move.nominal) settledNominalDates.add(day.key);
    }
  }
  return new Map(
    plans.flatMap(({ key, rest }, index) =>
      editable.has(key) &&
      (JSON.stringify(rest) !== before[index] || (settledNominalDates.has(key) && !agenda.datedRestDays?.includes(key)))
        ? [[key, rest] as const]
        : [],
    ),
  );
}
