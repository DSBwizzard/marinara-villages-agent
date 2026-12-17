import { ordinaryUseRestricted } from "./narrative-environment.js";
import { zoneActivityFits } from "./venue-presence.js";
import { hashString } from "./village-clock.js";
import { calendarAt, ZonedDate } from "../../../shared/helpers/zoned-date.js";
import { restingAgendaBlock } from "./agenda-plan.js";
import { flexibleAgendaBlock } from "./agenda-flexibility.js";
import type { SocialPlan } from "../models/resident-plans.js";
import type { ReturnCatchupCapture, VillageState } from "../models/world.js";
import type { VenueScene } from "../models/scene-model.js";
import { sceneAccessContext } from "./venue-contact.js";
import { agendaBlocksFor, agendaDateKey } from "./agenda-week.js";
import { evaluateZoneAccess } from "./venue-access.js";
import { resolveVenueZone, venueZones, zoneClosed } from "./venue-zones.js";
import { routineRevision, routineRevisionMatches } from "./wish-policy.js";
import { refreshAgendaReservations } from "./agenda-reservations.js";
import { memoryHash, memoryRequire } from "./memory-integrity.js";
import { latestRelationshipScores, relationshipKey } from "./continuity.js";
import { retainNativeFact } from "./native-continuity.js";
import { villagePresence } from "./village-projections.js";
import { WARMTH_THRESHOLDS } from "../../../shared/contracts/relationships.js";
const localDate = (state: VillageState, at: Date) =>
  new ZonedDate(at, state.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone);

function pairingWarmth(
  scores: ReturnType<typeof latestRelationshipScores>,
  first: SocialPlan["actors"][number],
  second: SocialPlan["actors"][number],
) {
  const forward = scores.get(relationshipKey(first, second))?.relationshipScore ?? 0;
  const reverse = scores.get(relationshipKey(second, first))?.relationshipScore ?? 0;
  return { lower: Math.min(forward, reverse), higher: Math.max(forward, reverse) };
}

export function canEnter(
  village: VillageState,
  venueId: string,
  zoneId: string,
  actorId: string,
  at = new Date(),
): boolean {
  const venue = village.venues.find((place) => place.id === venueId),
    zone = venue && resolveVenueZone(venue, zoneId);
  if (ordinaryUseRestricted(village.narrative, at.toISOString(), venueId, zoneId)) return false;
  return (
    !!venue &&
    !!zone &&
    evaluateZoneAccess(venue, zone, actorId, {
      at,
      unavailable: zoneClosed(zone),
      environment: village.narrative,
    }).allowed
  );
}
export function socialPlanValid(
  village: VillageState,
  plan: SocialPlan,
  now = new Date(),
  requireFuture = true,
): boolean {
  now = localDate(village, now);
  if (
    plan.status !== "planned" ||
    plan.dateKey !== agendaDateKey(now) ||
    plan.actors.length !== (plan.kind === "meeting" ? 2 : 1) ||
    new Set(plan.actors.map((actor) => actor.id)).size !== plan.actors.length ||
    plan.actors.some(
      (actor) =>
        actor.id === "player" ||
        !village.villagers.some(
          (resident) => resident.characterId === actor.id && resident.incarnation === actor.incarnation,
        ),
    )
  )
    return false;
  const minute = now.getHours() * 60 + now.getMinutes();
  if (
    plan.startMinute < 0 ||
    plan.endMinute > 1440 ||
    plan.endMinute - plan.startMinute < 30 ||
    plan.endMinute - plan.startMinute > 60 ||
    (requireFuture && plan.startMinute <= minute)
  )
    return false;
  if (
    village.residentPlans.plans.some(
      (other) =>
        other.id !== plan.id &&
        other.status === "planned" &&
        other.dateKey === plan.dateKey &&
        other.startMinute < plan.endMinute &&
        other.endMinute > plan.startMinute &&
        other.actors.some((actor) => plan.actors.some((party) => party.id === actor.id)),
    )
  )
    return false;
  const projected = {
    ...village,
    villagers: village.villagers.map((resident) => ({
      ...resident,
      agenda: resident.agenda ? { ...resident.agenda } : null,
    })),
  };
  refreshAgendaReservations(projected);
  return (
    zoneActivityFits(
      projected,
      plan.actors.map((actor) => actor.id),
      plan.venueId,
      plan.zoneId,
      plan.startMinute,
      plan.endMinute,
      now,
    ) &&
    plan.actors.every(({ id: actorId }) => {
      const actor = village.villagers.find((person) => person.characterId === actorId),
        agenda = actor?.agenda;
      if (!agenda || !routineRevisionMatches(agenda, plan.revisions[actorId]!)) return false;
      for (let atMinute = plan.startMinute; atMinute < plan.endMinute; atMinute++)
        if (!canEnter(village, plan.venueId, plan.zoneId, actorId, calendarAt(now, plan.dateKey, atMinute)))
          return false;
      const blocks = agendaBlocksFor(
        {
          ...agenda,
          reservations: projected.villagers
            .find((resident) => resident.characterId === actorId)
            ?.agenda?.reservations?.filter((reservation) => reservation.id !== plan.id),
        },
        now,
      );
      let covered = plan.startMinute;
      for (const block of blocks.filter(
        (entry) => entry.endMinute > plan.startMinute && entry.startMinute < plan.endMinute,
      )) {
        if (block.startMinute > covered || !flexibleAgendaBlock(block) || restingAgendaBlock(block)) return false;
        covered = Math.max(covered, block.endMinute);
      }
      return covered >= plan.endMinute;
    })
  );
}
/** Feasibility candidates are not character preferences. System chooses a plan or no change. */
export function socialPlanCandidates(
  village: VillageState,
  now = new Date(),
  offeredActors?: readonly string[],
): SocialPlan[] {
  now = localDate(village, now);
  const dateKey = agendaDateKey(now);
  if (!village.villageLife && village.residentPlans.selectedDate >= dateKey) return [];
  const projected = {
    ...village,
    villagers: village.villagers.map((resident) => ({
      ...resident,
      agenda: resident.agenda ? { ...resident.agenda } : null,
    })),
  };
  refreshAgendaReservations(projected);
  const minute = now.getHours() * 60 + now.getMinutes(),
    result: SocialPlan[] = [];
  const residents = projected.villagers.filter(
    (resident) => resident.agenda && (!offeredActors || offeredActors.includes(resident.characterId)),
  );
  const scores = latestRelationshipScores(village.continuity);
  const groups = residents.flatMap((resident, index) => [
    { kind: "avoidance" as const, actors: [resident] },
    ...residents.slice(index + 1).map((other) => ({ kind: "meeting" as const, actors: [resident, other] })),
  ]);
  for (const group of groups) {
    const actors = group.actors.map(({ characterId: id, incarnation }) => ({ id, incarnation }));
    if (actors[1] && pairingWarmth(scores, actors[0]!, actors[1]).lower <= -WARMTH_THRESHOLDS[1]) continue;
    const actorIds = group.actors.map((actor) => actor.characterId);
    const blocks = group.actors.map((actor) =>
      agendaBlocksFor(actor.agenda!, now).filter((block) => flexibleAgendaBlock(block) && !restingAgendaBlock(block)),
    );
    const revisions = Object.fromEntries(
      group.actors.map((actor) => [actor.characterId, routineRevision(actor.agenda!)]),
    );
    for (const first of blocks[0] ?? [])
      for (const second of blocks[1] ?? [first]) {
        const startMinute = Math.max(first.startMinute, second.startMinute, minute + 15);
        const endMinute = Math.min(first.endMinute, second.endMinute, startMinute + 60);
        if (endMinute - startMinute < 30) continue;
        const startsAt = calendarAt(now, dateKey, startMinute);
        for (const venue of village.venues)
          for (const zone of venueZones(venue)) {
            if (
              zone.kind === "exterior" ||
              !actorIds.every((actorId) => canEnter(village, venue.id, zone.id, actorId, startsAt))
            )
              continue;
            if (group.kind === "avoidance" && venue.id === first.venueId && zone.id === first.zoneId) continue;
            const plan: SocialPlan = {
              id: "",
              dateKey,
              actors,
              venueId: venue.id,
              zoneId: zone.id,
              startMinute,
              endMinute,
              kind: group.kind,
              status: "planned",
              revisions,
              ...(offeredActors && group.kind === "meeting" ? { followThrough: true as const } : {}),
            };
            plan.id = "social-plan-" + memoryHash([village.seed, plan]).slice(0, 32);
            result.push(plan);
          }
      }
  }
  const priority = (plan: SocialPlan) => {
    const [first, second] = plan.actors;
    if (plan.kind !== "meeting" || !first || !second) return hashString(plan.id);
    const { lower, higher } = pairingWarmth(scores, first, second);
    // Mutual friendship gives optional outings priority. One-sided attraction never overrides avoidance.
    const mutual = lower >= WARMTH_THRESHOLDS[1] ? 20 : lower >= WARMTH_THRESHOLDS[0] ? 10 : 0;
    const warmth = 0.75 * lower + 0.25 * higher + mutual;
    return hashString(plan.id) - (warmth / 100) * 2 ** 30;
  };
  return (
    [...new Map(result.map((plan) => [plan.id, plan])).values()]
      .sort((a, b) => priority(a) - priority(b))
      // shortcut: only the first 36 ranked candidates get exact checks, revisit if valid busy villages routinely get no offer.
      .slice(0, 36)
      .filter((plan) => socialPlanValid(village, plan, now))
      .slice(0, 6)
  );
}
export function reconcileSocialPlans(village: VillageState, now = new Date()): boolean {
  now = localDate(village, now);
  const minute = now.getHours() * 60 + now.getMinutes();
  let changed = false;
  const plans = village.residentPlans.plans;
  for (const [index, plan] of plans.entries()) {
    if (plan.status !== "planned") continue;
    // Return reconciliation owns the outcome of an accepted, elapsed meetup.
    if (plan.followThrough && (plan.dateKey !== agendaDateKey(now) || plan.endMinute <= minute)) continue;
    if (
      plan.dateKey !== agendaDateKey(now) ||
      plan.endMinute <= minute ||
      !socialPlanValid(village, plan, now, false)
    ) {
      plans[index] = { ...plan, status: "cancelled" };
      changed = true;
    }
  }
  const oldest = localDate(village, now);
  oldest.setDate(oldest.getDate() - 7);
  const retained = plans.filter((plan) =>
    plan.followThrough ? plan.dateKey >= agendaDateKey(oldest) : plan.dateKey >= agendaDateKey(now),
  );
  if (retained.length !== plans.length) {
    village.residentPlans.plans = retained;
    changed = true;
  }
  return changed;
}
export function socialContinuationValid(
  village: VillageState,
  id: string,
  saved: SocialPlan | undefined,
  now = new Date(),
): boolean {
  now = localDate(village, now);
  const plan = village.residentPlans.plans.find((row) => row.id === id);
  const minute = now.getHours() * 60 + now.getMinutes();
  if (
    !plan ||
    !saved ||
    memoryHash(plan) !== memoryHash(saved) ||
    plan.id !== id ||
    plan.status !== "planned" ||
    plan.dateKey !== agendaDateKey(now) ||
    plan.startMinute > minute ||
    plan.endMinute <= minute
  )
    return false;
  return socialPlanValid(village, plan, now, false);
}

/** The chosen captured candidate and its daily admission publish with the resident result. */
export function acceptSocialPlan(
  village: VillageState,
  candidates: SocialPlan[],
  id: unknown,
  now: Date,
  wishId?: string,
  simulation = false,
) {
  if (id === undefined) return;
  const plan = candidates.find((candidate) => candidate.id === id);
  memoryRequire(plan, "free-time plan was not offered");
  const prior = village.residentPlans.plans.find((row) => row.id === id);
  if (prior) {
    memoryRequire(
      memoryHash({ ...prior, status: "planned" }) === memoryHash({ ...plan, ...(wishId ? { wishId } : {}) }),
      "free-time plan identity reused",
    );
    return;
  }
  const [first, second] = plan.actors;
  memoryRequire(
    plan.kind !== "meeting" ||
      !first ||
      !second ||
      pairingWarmth(latestRelationshipScores(village.continuity), first, second).lower > -WARMTH_THRESHOLDS[1],
    "the Villagers' willingness to plan a casual meetup changed",
  );
  memoryRequire(
    (simulation || !!village.villageLife || village.residentPlans.selectedDate < plan.dateKey) &&
      socialPlanValid(village, plan, now),
    "free-time plan authority changed",
  );
  village.residentPlans.plans = [
    ...village.residentPlans.plans.filter((row) => row.followThrough || row.dateKey >= plan.dateKey).slice(-63),
    { ...structuredClone(plan), ...(wishId ? { wishId } : {}) },
  ];
  village.residentPlans.selectedDate = plan.dateKey;
  refreshAgendaReservations(village);
}

/** The schedule can establish attendance, never a conversation or fulfillment. */
export function recordSocialAttendance(village: VillageState, now: Date, conflicts: ReadonlySet<string>): void {
  const at = localDate(village, now);
  const minute = at.getHours() * 60 + at.getMinutes();
  for (const plan of village.residentPlans.plans) {
    if (!plan.followThrough || !socialContinuationValid(village, plan.id, plan, at)) continue;
    const ids = plan.actors.map(({ id }) => id);
    if (ids.some((id) => conflicts.has(id))) continue;
    const presence = villagePresence(village, minute, at);
    if (!ids.every((id) => presence.get(id)?.id === plan.venueId && presence.get(id)?.zoneId === plan.zoneId)) continue;
    recordAttendance(village, village, plan, at);
  }
}

function recordAttendance(village: VillageState, source: VillageState, plan: SocialPlan, at: Date): void {
  const ids = plan.actors.map(({ id }) => id);
  const venue = source.venues.find(({ id }) => id === plan.venueId)!;
  const zone = resolveVenueZone(venue, plan.zoneId)!;
  const names = ids.map((id) => source.villagers.find(({ characterId }) => characterId === id)!.cardSnapshot.name);
  retainNativeFact(
    village,
    {
      id: plan.id + ":attendance",
      kind: "meeting",
      targetId: plan.id,
      revision: 1,
      text: `${names.join(" and ")} were both at ${venue.name} (${zone.name}) during their planned meetup.`,
      witnesses: ids,
      observedBy: ids,
    },
    at.toISOString(),
    { about: ids, current: false },
  );
  plan.status = "completed";
}

/** Settle the saved interval without assigning dialogue or moving live Scene participants. */
export function settleElapsedMeetups(
  state: VillageState,
  departure: ReturnCatchupCapture | undefined,
  now: Date,
  scene: VenueScene | null,
): void {
  const local = localDate(state, now);
  const scenePositions = scene?.villageSeed === state.seed ? (sceneAccessContext(scene).positions ?? {}) : {};
  for (const plan of state.residentPlans.plans) {
    if (!plan.followThrough || plan.status !== "planned") continue;
    const end = calendarAt(local, plan.dateKey, plan.endMinute);
    if (end > now) continue;
    const saved = departure?.world.residentPlans.plans.find((row) => row.id === plan.id);
    const at = calendarAt(local, plan.dateKey, Math.floor((plan.startMinute + plan.endMinute) / 2));
    if (
      !departure ||
      at <= new Date(departure.at) ||
      departure.world.timeZone !== state.timeZone ||
      !saved ||
      memoryHash(saved) !== memoryHash(plan) ||
      plan.actors.some(
        ({ id, incarnation }) =>
          (Object.hasOwn(scenePositions, id) && scene!.startedAt <= end.toISOString()) ||
          !state.villagers.some((resident) => resident.characterId === id && resident.incarnation === incarnation),
      )
    ) {
      plan.status = "missed";
      continue;
    }
    const source = { ...state, ...structuredClone(departure.world) };
    refreshAgendaReservations(source);
    const positions = villagePresence(source, at.getHours() * 60 + at.getMinutes(), at);
    if (
      socialContinuationValid(source, plan.id, saved, at) &&
      plan.actors.every(({ id }) => positions.get(id)?.id === plan.venueId && positions.get(id)?.zoneId === plan.zoneId)
    )
      recordAttendance(state, source, plan, at);
    else plan.status = "missed";
  }
}

/** Completing an accepted encounter never releases its remaining reserved interval. */
export function completeSocialPlan(
  village: VillageState,
  required: SocialPlan | undefined,
  actorIds: string[],
  venueId: string,
  zoneId: string,
  now: Date,
) {
  if (!required) return;
  const plan = village.residentPlans.plans.find((row) => row.id === required.id);
  memoryRequire(
    plan &&
      socialContinuationValid(village, required.id, required, now) &&
      plan.kind === "meeting" &&
      plan.venueId === venueId &&
      plan.zoneId === zoneId &&
      plan.actors.every((actor) => actorIds.includes(actor.id)),
    "accepted encounter changed its required free-time plan",
  );
  plan.status = "completed";
  refreshAgendaReservations(village);
}
