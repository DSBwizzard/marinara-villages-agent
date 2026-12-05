import { ZonedDate } from "../../../shared/helpers/zoned-date.js";
import { activeOuting } from "./outing-presence.js";
import type { ResidentPlanningOpportunity, VillageState } from "../models/world.js";
import { agendaBlocksFor } from "./agenda-week.js";

import { planRoutineDays } from "./resident-agenda.js";
import { localDateKey } from "./resident-planning.js";
import { hashString } from "./village-clock.js";
import { villagePresence } from "./village-projections.js";
import { restingAgendaBlock } from "./agenda-plan.js";
import { canEnter } from "./social-rules.js";
import { admitDueWorldDevelopment, admitNarrative } from "./narrative-development.js";
import { preferredActivityLane } from "./activity-arbitration.js";
import { cloneVillageContext } from "./world-context-copy.js";
import { dueSleepingZoneReviews } from "./sleeping-zone-touches.js";

const HOUR = 60 * 60_000;

/** Select bounded, dated possibilities using only the saved departure authority. */
export function returnCatchupOpportunities(
  captured: VillageState,
  from: Date,
  until: Date,
  limit: number,
  residentsEligible = true,
  eligible: (opportunity: ResidentPlanningOpportunity) => boolean = () => true,
): { opportunities: ResidentPlanningOpportunity[]; reason: string } {
  const start = from.getTime(),
    end = until.getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end) || end - start < HOUR)
    return { opportunities: [], reason: "The absence was shorter than one hour." };
  if (captured.opening?.stage === "gathering")
    return { opportunities: [], reason: "Automatic activity begins after the opening gathering." };
  const cap = Math.max(0, Math.min(6, Math.floor(limit)));
  if (!cap) return { opportunities: [], reason: "No resident activity allowance remains." };
  const zone = captured.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  // A fixed recent window bounds work even after years away. Schedule boundaries,
  // rather than periodic samples, preserve short overlapping appointments.
  const windowStart = Math.max(start, end - 7 * 24 * HOUR);
  const candidates: ResidentPlanningOpportunity[] = [];
  const seen = new Set<string>();
  const omissions = new Set<string>();
  const residents = (residentsEligible ? captured.villagers : []).filter((resident) => {
    const joined = Date.parse(resident.addedAt),
      card = Date.parse(resident.cardSnapshot.capturedAt);
    const eligible = Number.isFinite(joined) && joined <= start && Number.isFinite(card) && card <= start;
    if (!eligible) omissions.add("Some residents lacked departure-time identity or were held by the opening.");
    return eligible;
  });
  const day = new ZonedDate(windowStart, zone);
  day.setHours(0, 0, 0, 0);
  for (let dayCount = 0; dayCount < 9 && day.getTime() < end; dayCount++) {
    const projected = cloneVillageContext(captured);
    planRoutineDays(projected, day);
    const schedules = residents.map((original) => {
      const resident = projected.villagers.find((row) => row.characterId === original.characterId)!;
      return {
        resident,
        blocks: resident.agenda ? agendaBlocksFor(resident.agenda, day) : [],
      };
    });
    const scheduleBoundaries = new Set(
      [
        ...new Set([
          0,
          1440,
          ...schedules.flatMap(({ blocks }) => blocks.flatMap((row) => [row.startMinute, row.endMinute])),
        ]),
      ].filter((minute) => Number.isInteger(minute) && minute >= 0 && minute <= 1440),
    );
    const nextDay = new ZonedDate(day, zone);
    nextDay.setDate(nextDay.getDate() + 1);
    const boundaries = [day.getTime()];
    let previousMinute = -1;
    // Walk actual instants so repeated local minutes are included twice and
    // nonexistent spring-forward minutes never become opportunities.
    for (let instant = day.getTime(); instant < nextDay.getTime(); instant += 60_000) {
      const local = new ZonedDate(instant, zone);
      const minute = local.getHours() * 60 + local.getMinutes();
      if (
        (scheduleBoundaries.has(minute) || (previousMinute >= 0 && minute !== previousMinute + 1)) &&
        instant !== boundaries.at(-1)
      )
        boundaries.push(instant);
      previousMinute = minute;
    }
    boundaries.push(nextDay.getTime());
    for (const outing of Object.values(captured.residentPlans.outings ?? {}))
      for (const time of [Date.parse(outing.from), Date.parse(outing.until)])
        if (time > day.getTime() && time < nextDay.getTime() && !boundaries.includes(time)) boundaries.push(time);
    boundaries.sort((a, b) => a - b);
    for (let index = 0; index + 1 < boundaries.length; index++) {
      const left = Math.max(windowStart, boundaries[index]!),
        right = Math.min(end, boundaries[index + 1]!);
      if (right <= left) continue;
      const at = new ZonedDate(left + Math.floor((right - left) / 2), zone);
      const minute = at.getHours() * 60 + at.getMinutes();
      const presence = villagePresence(projected, minute, at);
      const groups = new Map<string, string[]>();
      for (const { resident, blocks } of schedules) {
        const block = blocks.find((row) => row.startMinute <= minute && row.endMinute > minute);
        const outing = activeOuting(projected, resident, at);
        if (!block && !outing) {
          omissions.add("Some intervals had no saved resident routine.");
          continue;
        }
        if (!outing && restingAgendaBlock(block ?? null)) {
          omissions.add("Sleeping intervals were skipped.");
          continue;
        }
        if (!outing && !block?.venueId) {
          omissions.add("Some routines did not identify a Venue for an encounter.");
          continue;
        }
        const venue = outing?.venue ?? captured.venues.find((row) => row.id === block?.venueId);
        if (!venue) {
          omissions.add("Some scheduled Venues were unavailable.");
          continue;
        }
        const place = presence.get(resident.characterId);
        if (
          !place ||
          place.id !== venue.id ||
          !place.zoneId ||
          (!outing && block?.zoneId && block.zoneId !== place.zoneId) ||
          !canEnter(projected, venue.id, place.zoneId, resident.characterId, at)
        ) {
          omissions.add("Some scheduled Zones could not be verified or entered.");
          continue;
        }
        const key = JSON.stringify([venue.id, place.zoneId]);
        groups.set(key, [...(groups.get(key) ?? []), resident.characterId]);
      }
      for (const [location, ids] of groups) {
        if (ids.length < 2) continue;
        const actorIds = ids.slice(0, 4);
        const [venueId, zoneId] = JSON.parse(location) as [string, string];
        const key = JSON.stringify([localDateKey(at), actorIds.toSorted(), venueId, zoneId]);
        if (seen.has(key)) continue;
        seen.add(key);
        const instant = at.toISOString();
        candidates.push({
          id:
            "return-" + at.getTime() + "-" + hashString([captured.seed, actorIds.join(","), venueId, zoneId].join("|")),
          kind: "encounter",
          startsAt: instant,
          endsAt: instant,
          actorIds,
          venueId,
          zoneId,
          facts: ["Captured routines place these residents together in this Zone."],
        });
      }
    }
    day.setDate(day.getDate() + 1);
  }
  const supported = candidates.filter(eligible);
  let chosen = supported.slice(0, cap).sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  if (captured.narrative?.situations.some((row) => row.status === "active")) {
    chosen = [];
    let lane = preferredActivityLane(captured);
    const width = (end - windowStart) / cap;
    for (let index = 0; index < cap; index++) {
      const left = windowStart + index * width,
        right = left + width;
      const resident = supported.find(
        (row) =>
          Date.parse(row.startsAt) >= left &&
          Date.parse(row.startsAt) < right &&
          !chosen.some((selected) => selected.id === row.id),
      );
      const instant = new Date(left + width / 2).toISOString();
      const grant = chosen.some((row) => row.kind === "world")
        ? null
        : admitDueWorldDevelopment(captured, instant, "return-world:" + instant);
      const world: ResidentPlanningOpportunity | null = grant
        ? {
            id: "return-world-" + Date.parse(instant),
            kind: "world",
            startsAt: instant,
            endsAt: instant,
            actorIds: [],
            venueId: grant.targets[0]!.venueId,
            zoneId: grant.targets[0]!.zoneId,
            facts: ["An independently grounded world opportunity within the saved departure interval."],
          }
        : null;
      const supportedWorld = world && eligible(world) ? world : null;
      const selected = lane === "world" ? (supportedWorld ?? resident) : (resident ?? supportedWorld);
      if (selected) {
        chosen.push(selected);
        lane = selected.kind === "world" ? "resident" : "world";
      }
    }
    chosen.sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  }
  if (
    residentsEligible &&
    !chosen.some((row) => row.kind === "world") &&
    (chosen.length < cap || preferredActivityLane(captured) === "world")
  ) {
    const at = until.toISOString();
    for (const home of dueSleepingZoneReviews(captured, at)) {
      const opportunity: ResidentPlanningOpportunity = {
        id: "return-room-" + home.touches.id,
        kind: "world",
        startsAt: at,
        endsAt: at,
        actorIds: [],
        venueId: home.touches.placeId,
        zoneId: home.touches.zoneId,
        sleepingZoneResidentId: home.resident.characterId,
        facts: ["An established room arrangement is due for review."],
      };
      if (
        eligible(opportunity) &&
        admitNarrative(captured, at, opportunity.id, "world", {
          venueId: opportunity.venueId,
          zoneId: home.touches.zoneId,
        })
      ) {
        if (chosen.length === cap) chosen.pop();
        chosen.push(opportunity);
        break;
      }
    }
  }
  if (supported.length !== candidates.length) omissions.add("Some departure evidence changed.");
  if (supported.length > chosen.length) omissions.add("Further opportunities exceeded the remaining allowance.");
  return {
    opportunities: chosen,
    reason: [
      chosen.length ? "Grounded in the saved departure context." : "No grounded resident opportunity was available.",
      ...(windowStart > start ? ["Only the latest seven days were considered."] : []),
      ...omissions,
    ].join(" "),
  };
}
