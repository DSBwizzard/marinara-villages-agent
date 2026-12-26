import {
  cardCharacters,
  findCardCharacter,
  planningPeople,
  tripParticipant,
  tripRevision,
  tripWindows,
  withVisitorPresence,
} from "./visitors.js";
import { roomRole } from "./life-opportunities.js";
import { zoneActivityFits } from "./venue-presence.js";
import { hashString } from "./village-clock.js";
import { calendarAt, ZonedDate } from "../../../shared/helpers/zoned-date.js";
import { restingAgendaBlock } from "./agenda-plan.js";
import { flexibleAgendaBlock } from "./agenda-flexibility.js";
import type { SocialPlan } from "../models/resident-plans.js";
import type { ReturnCatchupCapture, VillageState } from "../models/world.js";
import type { VenueScene } from "../models/scene-model.js";
import { sceneAccessContext } from "./venue-contact.js";
import { activityIdentity, agendaBlocksFor, agendaDateKey, ordinaryAgendaBlocksFor } from "./agenda-week.js";
import { workTime } from "../../../shared/helpers/venue-work.js";
import { accessibleVenueRoute } from "./venue-path.js";
import { evaluateZoneAccess } from "./venue-access.js";
import { resolveVenueZone, venueZones, zoneClosed } from "./venue-zones.js";
import { routineRevision, routineRevisionMatches } from "./wish-policy.js";
import { refreshAgendaReservations } from "./agenda-reservations.js";
import { memoryHash, memoryRequire } from "./memory-integrity.js";
import { retainNativeFact } from "./native-continuity.js";
import { continuityHolderKey, continuityConstraints } from "./continuity.js";
import { villagePresence } from "./village-projections.js";
const localDate = (state: VillageState, at: Date) =>
  new ZonedDate(at, state.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone);

export function canEnter(
  village: VillageState,
  venueId: string,
  zoneId: string,
  actorId: string,
  at = new Date(),
): boolean {
  const venue = village.venues.find((place) => place.id === venueId),
    zone = venue && resolveVenueZone(venue, zoneId);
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
export function nextPlanningDay(now: Date) {
  const tomorrow = calendarAt(now, agendaDateKey(now), 720);
  tomorrow.setDate(tomorrow.getDate() + 1);
  return tomorrow;
}
export function socialPlanValid(
  village: VillageState,
  plan: SocialPlan,
  now = new Date(),
  requireFuture = true,
): boolean {
  now = localDate(village, now);
  const future = plan.dateKey > agendaDateKey(now);
  if (
    plan.status !== "planned" ||
    (plan.continuation?.hold &&
      (!plan.privateTime || !plan.personal || plan.continuation.owner !== plan.actors[0]?.id)) ||
    (plan.dateKey !== agendaDateKey(now) &&
      !(
        plan.followThrough &&
        (plan.kind === "meeting" || plan.personal) &&
        plan.dateKey === agendaDateKey(nextPlanningDay(now))
      )) ||
    plan.actors.length !== (plan.kind === "meeting" ? 2 : 1) ||
    new Set(plan.actors.map((actor) => actor.id)).size !== plan.actors.length ||
    plan.actors.some(
      (actor) =>
        actor.id === "player" ||
        !cardCharacters(village).some(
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
    (requireFuture && !future && plan.startMinute <= minute)
  )
    return false;
  if (
    village.residentPlans.plans.some(
      (other) =>
        other.id !== plan.id &&
        (other.status === "planned" || other.status === "completed") &&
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
  const visitor = tripParticipant(village, now);
  if (future) now = nextPlanningDay(now);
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
      const venue = village.venues.find((v) => v.id === plan.venueId);
      if (!venue) return false;
      for (let atMinute = plan.startMinute; atMinute < plan.endMinute; atMinute++) {
        const instant = calendarAt(now, plan.dateKey, atMinute);
        if (
          !canEnter(village, plan.venueId, plan.zoneId, actorId, instant) ||
          !accessibleVenueRoute(village, venue, actorId, plan.zoneId, instant)
        )
          return false;
      }
      if (!actor && visitor?.characterId === actorId) {
        const zone = venueZones(venue).find((z) => z.id === plan.zoneId);
        return !!(
          plan.followThrough &&
          zone?.access?.mode === "public" &&
          !zone.access.accompanied &&
          tripRevision(visitor) === plan.revisions[actorId] &&
          tripWindows(village, visitor, now).some(
            (b) => b.startMinute <= plan.startMinute && b.endMinute >= plan.endMinute,
          )
        );
      }
      if (!agenda || !routineRevisionMatches(agenda, plan.revisions[actorId]!)) return false;
      const blocks = agendaBlocksFor(
        {
          ...agenda,
          reservations: projected.villagers
            .find((resident) => resident.characterId === actorId)
            ?.agenda?.reservations?.filter((reservation) => reservation.id !== plan.id),
        },
        now,
        village.residentPlans.plans.some((p) => p.id === plan.id && p.status === "planned")
          ? "original-starter"
          : undefined,
      );
      if (
        plan.continuation?.hold &&
        !ordinaryAgendaBlocksFor(agenda, now).some(
          (b) =>
            activityIdentity(plan.dateKey, b) === plan.continuation!.key &&
            b.venueId === plan.venueId &&
            b.zoneId === plan.zoneId &&
            b.startMinute <= plan.startMinute &&
            b.endMinute >= plan.endMinute,
        )
      )
        return false;
      let covered = plan.startMinute;
      for (const block of blocks.filter(
        (entry) => entry.endMinute > plan.startMinute && entry.startMinute < plan.endMinute,
      )) {
        if (
          plan.continuation?.hold &&
          (block.venueId !== plan.venueId || block.zoneId !== plan.zoneId || block.purpose === "unplanned")
        )
          return false;
        if (block.startMinute > covered || !flexibleAgendaBlock(block) || restingAgendaBlock(block)) return false;
        covered = Math.max(covered, block.endMinute);
      }
      return covered >= plan.endMinute;
    })
  );
}
// Hold only an exact, still-flexible stretch of the resident's own Agenda.
export function privateAgendaTime(
  state: VillageState,
  actor: string,
  now: Date,
  focus: { date: string; key?: string; status: string; from: string; until: string },
  offers: SocialPlan[],
): SocialPlan | undefined {
  const resident = state.villagers.find((v) => v.characterId === actor);
  if (!resident?.agenda || !focus.key || focus.status !== "planned") return;
  const today = agendaDateKey(now) === focus.date;
  const day = today ? now : nextPlanningDay(now);
  if (agendaDateKey(day) !== focus.date) return;
  const block = ordinaryAgendaBlocksFor(resident.agenda, day).find(
    (b) => activityIdentity(focus.date, b) === focus.key,
  );
  if (!block?.venueId || !block.zoneId || !flexibleAgendaBlock(block) || restingAgendaBlock(block)) return;
  const slot = agendaBlocksFor(resident.agenda, day).find(
    (b) =>
      b.startMinute >= block.startMinute &&
      b.endMinute <= block.endMinute &&
      workTime(b.startMinute) === focus.from &&
      workTime(b.endMinute) === focus.until &&
      flexibleAgendaBlock(b),
  );
  if (!slot) return;
  const lead = state.backgroundPace === "quiet" ? 60 : 30;
  const start = today ? Math.ceil((now.getHours() * 60 + now.getMinutes() + lead) / 15) * 15 : 0;
  const offer = offers.find(
    (p) => p.dateKey === focus.date && p.startMinute < slot.endMinute && p.endMinute > slot.startMinute,
  );
  if (offers.length && !offer) return;
  const startMinute = Math.max(slot.startMinute, offer?.startMinute ?? start);
  const endMinute = Math.min(slot.endMinute, offer?.endMinute ?? startMinute + 60);
  if (endMinute - startMinute < 30) return;
  const plan: SocialPlan = {
    id: "",
    dateKey: focus.date,
    actors: [{ id: actor, incarnation: resident.incarnation }],
    startMinute,
    endMinute,
    venueId: block.venueId,
    zoneId: block.zoneId,
    revisions: { [actor]: routineRevision(resident.agenda) },
    kind: "avoidance",
    status: "planned",
    followThrough: true,
    personal: true,
    privateTime: true,
    continuation: { owner: actor, key: focus.key, hold: true },
  };
  plan.id = "social-plan-" + memoryHash([state.seed, plan]).slice(0, 32);
  if (!state.residentPlans.plans.some((p) => p.id === plan.id) && socialPlanValid(state, plan, now)) return plan;
}

/** Feasibility candidates are not character preferences. System chooses a plan or no change. */
export const meetingPeriod = (minute: number) =>
  minute < 360 ? "overnight" : minute < 720 ? "morning" : minute < 1020 ? "afternoon" : "evening";

export function socialPlanCandidates(
  village: VillageState,
  now = new Date(),
  offeredActors?: readonly string[],
  initiator?: string,
  tomorrow: boolean | { venueId: string; zoneId: string } = false,
  windows = false,
  pendingPeer?: string,
  spareVisits?: SocialPlan[],
): SocialPlan[] {
  now = localDate(village, now);
  if (tomorrow && !initiator) return [];
  const here = typeof tomorrow === "object" ? tomorrow : undefined;
  const day = tomorrow ? nextPlanningDay(now) : now;
  const dateKey = agendaDateKey(day);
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
  const residents = (initiator ? planningPeople(projected, now) : projected.villagers).filter(
    (resident) => resident.agenda && (!offeredActors || offeredActors.includes(resident.characterId)),
  );
  const groups = residents.flatMap((resident, index) => [
    { kind: "avoidance" as const, actors: [resident] },
    ...residents.slice(index + 1).map((other) => ({ kind: "meeting" as const, actors: [resident, other] })),
  ]);
  const lead = village.backgroundPace === "quiet" ? 60 : 30;
  for (const group of groups) {
    if (tomorrow && group.kind !== "meeting") continue;
    if (initiator && !group.actors.some((r) => r.characterId === initiator)) continue;
    const actors = group.actors.map(({ characterId: id, incarnation }) => ({ id, incarnation }));
    const actorIds = group.actors.map((actor) => actor.characterId);
    const blocks = group.actors.map((actor) =>
      agendaBlocksFor(actor.agenda!, day).filter((block) => flexibleAgendaBlock(block) && !restingAgendaBlock(block)),
    );
    const receiver = initiator && actors.length > 1 ? actorIds.findIndex((id) => id !== initiator) : -1;
    // Offer tomorrow when a reply can arrive today or before the meeting tomorrow.
    const canAnswerToday =
      tomorrow &&
      receiver >= 0 &&
      agendaBlocksFor(group.actors[receiver]!.agenda!, now).some(
        (b) =>
          flexibleAgendaBlock(b) &&
          !restingAgendaBlock(b) &&
          Math.max(b.startMinute, minute + lead) < b.endMinute &&
          minute + lead < 1440,
      );
    const earliestAnswer =
      here || canAnswerToday
        ? -lead
        : receiver < 0
          ? minute
          : Math.min(
              ...blocks[receiver]!.map((b) =>
                Math.max(b.startMinute, tomorrow ? 0 : minute + lead) < b.endMinute
                  ? Math.max(b.startMinute, tomorrow ? 0 : minute + lead)
                  : Infinity,
              ),
            );
    const revisions = Object.fromEntries(
      group.actors.map((actor) => [
        actor.characterId,
        "visitsEnabled" in actor ? tripRevision(actor) : routineRevision(actor.agenda!),
      ]),
    );
    for (const first of blocks[0] ?? [])
      for (const second of blocks[1] ?? [first]) {
        const earliest = Math.max(
          first.startMinute,
          second.startMinute,
          initiator ? earliestAnswer + lead : minute + 15,
        );
        // A long flexible interval can support later plans, even when the review itself is early.
        const starts = initiator ? new Set([Math.ceil(earliest / 15) * 15, 600, 750, 960, 1080, 1200]) : [earliest];
        for (const startMinute of starts) {
          if (startMinute < earliest || (initiator && startMinute < 420 && first.startMinute === 0 && !first.venueId))
            continue;
          const endMinute = Math.min(first.endMinute, second.endMinute, startMinute + 60);
          if (endMinute - startMinute < 30) continue;
          const startsAt = calendarAt(now, dateKey, startMinute);
          for (const venue of village.venues)
            for (const zone of venueZones(venue)) {
              if (here && (venue.id !== here.venueId || zone.id !== here.zoneId)) continue;
              if (
                zone.kind === "exterior" ||
                !actorIds.every((actorId) => canEnter(village, venue.id, zone.id, actorId, startsAt))
              )
                continue;
              if (!initiator && group.kind === "avoidance" && venue.id === first.venueId && zone.id === first.zoneId)
                continue;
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
                ...(initiator && group.kind === "avoidance"
                  ? { personal: true as const, followThrough: true as const }
                  : {}),
              };
              plan.id = "social-plan-" + memoryHash([village.seed, plan]).slice(0, 32);
              if (!village.residentPlans.plans.some((p) => p.id === plan.id)) result.push(plan);
            }
        }
      }
  }
  const priority = (plan: SocialPlan) => hashString(plan.id);
  if (initiator) {
    // Reserve room for continuity and a temporary guest before rotating through
    // less familiar contacts. A failed booking is not time spent together.
    const visits = new Map<string, number>();
    for (const p of village.residentPlans.plans) {
      if (
        p.kind !== "meeting" ||
        p.status !== "completed" ||
        !p.actors.some((a) => a.id === initiator) ||
        !p.actors.every((a) => findCardCharacter(village, a.id)?.incarnation === a.incarnation)
      )
        continue;
      const peer = p.actors.find((a) => a.id !== initiator)!.id;
      visits.set(peer, (visits.get(peer) ?? 0) + 1);
    }
    const chosen: SocialPlan[] = [];
    const pools = new Map<string, SocialPlan[]>();
    for (const plan of result) {
      const key = plan.actors.find((a) => a.id !== initiator)?.id ?? initiator;
      const pool = pools.get(key) ?? [];
      pool.push(plan);
      pools.set(key, pool);
    }
    const tie = (id: string) => hashString([village.seed, dateKey, initiator, id].join("|"));
    const rotation = [...pools.keys()]
      .filter((k) => k !== initiator)
      .sort((a, b) => (visits.get(a) ?? 0) - (visits.get(b) ?? 0) || tie(a) - tie(b));
    const guest = tripParticipant(village, now)?.characterId;
    const own = residents.find((r) => r.characterId === initiator);
    const destinations = own?.agenda
      ? agendaBlocksFor(own.agenda, day).filter(
          (b) => b.venueId && !restingAgendaBlock(b) && (tomorrow || b.endMinute > minute),
        )
      : [];
    const crossing = (id: string) => {
      const peer = residents.find((r) => r.characterId === id);
      return (
        peer?.agenda &&
        agendaBlocksFor(peer.agenda, day).some(
          (b) =>
            !restingAgendaBlock(b) &&
            destinations.some(
              (a) =>
                a.venueId === b.venueId &&
                a.zoneId === b.zoneId &&
                Math.max(a.startMinute, b.startMinute, tomorrow ? 0 : minute) < Math.min(a.endMinute, b.endMinute),
            ),
        )
      );
    };
    const familiar = (id: string) =>
      village.episodes.records.some(
        (e) =>
          (e.sceneId || e.opportunity?.kind === "encounter") &&
          [id, initiator].every(
            (who) =>
              e.actors.some((a) => a.id === who && a.incarnation === findCardCharacter(village, who)?.incarnation) &&
              e.segments.some((l) => l.speakerId === who && l.heardBy.includes(who === id ? initiator : id)),
          ),
      );
    const rank = (p: SocialPlan) =>
      (p.startMinute < 480 || p.startMinute >= 1320 ? 4 : 0) +
      (destinations.some(
        (b) =>
          b.venueId === p.venueId &&
          b.zoneId === p.zoneId &&
          p.startMinute >= b.startMinute &&
          p.endMinute <= b.endMinute,
      )
        ? -1
        : 0) +
      (p.endMinute - p.startMinute < 60 ? 1 : 0) +
      priority(p) / 2 ** 32;
    for (const pool of pools.values()) pool.sort((a, b) => rank(a) - rank(b));
    const first = new Map<string, SocialPlan | undefined>();
    const viable = (id: string) => {
      if (!first.has(id))
        first.set(
          id,
          pools.get(id)?.find((p) => socialPlanValid(village, p, now)),
        );
      return !!first.get(id);
    };
    const returning =
      rotation
        .filter((id) => visits.has(id))
        .sort((a, b) => tie(a) - tie(b))
        .find(viable) ?? rotation.find((id) => familiar(id) && viable(id));
    const overlap = rotation.find((id) => crossing(id) && viable(id));
    const contacts = [
      ...new Set(
        [guest, pendingPeer, returning, overlap, ...rotation].filter(
          (id): id is string => !!id && id !== initiator && pools.has(id),
        ),
      ),
    ];
    const included: string[] = [];
    for (let round = 0; round < 2; round++)
      for (const contact of [...(round ? included : contacts), initiator]) {
        if (!round && contact !== initiator && included.length >= 4) continue;
        const pool = pools.get(contact);
        if (!pool) continue; // At most four contacts and one solo option per round.
        const earlier = chosen.find(
          (p) => p.actors.length === (contact === initiator ? 1 : 2) && p.actors.some((a) => a.id === contact),
        );
        const available = (p: SocialPlan) =>
          (!earlier || Math.abs(earlier.startMinute - p.startMinute) >= 60) && socialPlanValid(village, p, now);
        const samePlace =
          earlier?.kind === "meeting"
            ? pool.find((p) => p.venueId === earlier.venueId && p.zoneId === earlier.zoneId && available(p))
            : undefined;
        const found = !earlier && first.has(contact) ? first.get(contact) : (samePlace ?? pool.find(available));
        if (found) {
          chosen.push(found);
          if (!round && contact !== initiator) included.push(contact);
        }
      }
    // Expand only the private decision being captured, never every scheduler probe.
    // Keep distinct parts of the day before adding a second location at the same hour.
    if (windows)
      for (const peer of included) {
        const pool = pools.get(peer)!;
        const covered = new Set<string>();
        const places = new Set<string>();
        const mark = (p: SocialPlan) => {
          covered.add(meetingPeriod(p.startMinute));
          places.add(p.venueId);
        };
        for (const p of chosen) if (p.actors.some((a) => a.id === peer)) mark(p);
        let extra = 0;
        for (const byTime of [true, false]) {
          for (const p of pool) {
            if (extra >= 4) break;
            if (byTime ? covered.has(meetingPeriod(p.startMinute)) : places.has(p.venueId)) continue;
            if (!socialPlanValid(village, p, now)) continue;
            chosen.push(p);
            mark(p);
            extra++;
          }
        }
      }
    if (windows) {
      const same = (p: SocialPlan, q: SocialPlan) =>
        p.startMinute === q.startMinute &&
        p.endMinute === q.endMinute &&
        p.zoneId === q.zoneId &&
        p.venueId === q.venueId;
      // Project a legal shared slot down to a visit. Recheck capacity, since
      // removing a companion can put them back on their ordinary route.
      const solos = chosen.filter((p) => p.personal);
      for (const p of chosen.filter((p) => p.kind === "meeting")) {
        if (solos.length >= 7 || solos.some((s) => same(p, s))) continue;
        const solo: SocialPlan = {
          ...p,
          id: "",
          actors: p.actors.filter((a) => a.id === initiator),
          revisions: { [initiator]: p.revisions[initiator]! },
          kind: "avoidance",
          personal: true,
        };
        solo.id = "social-plan-" + memoryHash([village.seed, solo]).slice(0, 32);
        if (!village.residentPlans.plans.some((x) => x.id === solo.id) && socialPlanValid(village, solo, now)) {
          chosen.push(solo);
          solos.push(solo);
        }
      }
      // Start with the owner's preferred outing, too. Never add a companion
      // without a real candidate, including the time needed for an answer.
      for (const solo of solos)
        for (const id of included) {
          if (chosen.some((p) => same(p, solo) && p.actors.some((a) => a.id === id))) continue;
          const match = pools.get(id)?.find((p) => same(p, solo) && socialPlanValid(village, p, now));
          if (match) chosen.push(match);
        }
      // Sample extra destinations only after preserving the original choices.
      // Retain up to two public workplaces in the owner's own pool. Never
      // consult whether anyone who works there will actually be on duty.
      if (!spareVisits) return chosen;
      let added = 0;
      for (const candidate of pools.get(initiator) ?? []) {
        if (added >= 2) break;
        if (!candidate.personal || solos.some((s) => s.venueId === candidate.venueId)) continue;
        const venue = village.venues.find((v) => v.id === candidate.venueId);
        const zone = venue?.zones?.find((z) => z.id === candidate.zoneId);
        if (
          !venue?.workerIds?.some((id) => id !== initiator && id !== "player") ||
          !zone ||
          roomRole(venue, zone, initiator) !== "public" ||
          !socialPlanValid(village, candidate, now)
        )
          continue;
        spareVisits.push(candidate);
        solos.push(candidate);
        added++;
      }
    }
    return chosen;
  }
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
  const pending = village.residentPlans.invitations;
  if (pending?.length) {
    const live = pending.filter((x) =>
      x.offers.some(
        (p) => p.dateKey > agendaDateKey(now) || (p.dateKey === agendaDateKey(now) && p.startMinute > minute),
      ),
    );
    if (live.length !== pending.length) {
      village.residentPlans.invitations = live;
      changed = true;
    }
  }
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
  memoryRequire(
    (simulation || !!village.villageLife || village.residentPlans.selectedDate < plan.dateKey) &&
      socialPlanValid(village, plan, now),
    "free-time plan authority changed",
  );
  village.residentPlans.plans = [
    ...village.residentPlans.plans
      .filter((row) => row.followThrough || row.dateKey >= agendaDateKey(localDate(village, now)))
      .slice(-63),
    { ...structuredClone(plan), ...(wishId ? { wishId } : {}) },
  ];
  if (village.residentPlans.selectedDate < plan.dateKey) village.residentPlans.selectedDate = plan.dateKey;
  refreshAgendaReservations(village);
}

// Replaying or replacing a Scene replaces its evidence too. Derive the handoff
// from the committed episode instead of adding a second non-retryable receipt.
export function witnessedConversation(
  state: VillageState,
  ids: string[],
  venueId: string,
  zoneId: string,
  date: string,
  plan?: SocialPlan,
  fitted?: ReadonlySet<string>,
) {
  if (plan) ids = plan.actors.map((a) => a.id);
  if (ids.length < 2) return;
  return state.episodes?.records.findLast((e) => {
    if (!e.sceneId || (fitted && !fitted.has(e.id)) || e.room?.placeId !== venueId || e.room.zoneId !== zoneId)
      return false;
    const at = localDate(state, new Date(e.capturedAt)),
      minute = at.getHours() * 60 + at.getMinutes();
    if (agendaDateKey(at) !== date || (plan && (minute < plan.startMinute || minute >= plan.endMinute))) return false;
    return ids.every(
      (id) =>
        e.actors.some(
          (a) => a.id === id && a.zoneId === zoneId && findCardCharacter(state, id)?.incarnation === a.incarnation,
        ) &&
        e.segments.some(
          (l) =>
            l.role === "assistant" &&
            l.speakerId === id &&
            (!l.zoneId || l.zoneId === zoneId) &&
            ids.every((peer) => peer === id || l.heardBy.includes(peer)),
        ),
    );
  });
}
export function sceneMeeting(state: VillageState, plan: SocialPlan, fitted?: ReadonlySet<string>) {
  return plan.kind === "meeting" &&
    plan.followThrough &&
    plan.actors.every((a) => findCardCharacter(state, a.id)?.incarnation === a.incarnation)
    ? witnessedConversation(
        state,
        plan.actors.map((a) => a.id),
        plan.venueId,
        plan.zoneId,
        plan.dateKey,
        plan,
        fitted,
      )
    : undefined;
}

/** Only a deliberate public visit can cross an ongoing meeting. Presence
 * is checked again at the observation, even if one plan began earlier. */
export function publicVisitsAt(village: VillageState, at: Date, meeting: SocialPlan, present: readonly string[]) {
  const venue = village.venues.find((v) => v.id === meeting.venueId);
  const zone = venue && resolveVenueZone(venue, meeting.zoneId);
  const minute = at.getHours() * 60 + at.getMinutes();
  const here = (p: SocialPlan) =>
    p.followThrough &&
    p.status === "completed" &&
    p.dateKey === agendaDateKey(at) &&
    p.venueId === meeting.venueId &&
    p.zoneId === meeting.zoneId &&
    p.startMinute <= minute &&
    minute < p.endMinute &&
    p.actors.every(
      (a) =>
        present.includes(a.id) &&
        findCardCharacter(village, a.id)?.incarnation === a.incarnation &&
        canEnter(village, p.venueId, p.zoneId, a.id, at),
    );
  if (
    !village.villageLife ||
    meeting.kind !== "meeting" ||
    !here(meeting) ||
    !venue ||
    !zone ||
    roomRole(venue, zone, meeting.actors[0]!.id) !== "public"
  )
    return [];
  return village.residentPlans.plans.filter(
    (p) => p.personal && !p.privateTime && here(p) && !meeting.actors.some((a) => a.id === p.actors[0]!.id),
  );
}

/** The schedule can establish attendance, never a conversation or fulfillment. */
export function recordSocialAttendance(village: VillageState, now: Date, conflicts: ReadonlySet<string>): void {
  const at = localDate(village, now);
  const minute = at.getHours() * 60 + at.getMinutes();
  const arrivals = new Set<string>();
  for (const plan of village.residentPlans.plans) {
    if (!plan.followThrough || !socialContinuationValid(village, plan.id, plan, at)) continue;
    const ids = plan.actors.map(({ id }) => id);
    const played = sceneMeeting(village, plan);
    if (played) {
      recordAttendance(village, village, plan, new Date(played.capturedAt));
      continue;
    }
    if (ids.some((id) => conflicts.has(id))) continue;
    const presence = withVisitorPresence(village, at, villagePresence(village, minute, at));
    if (!ids.every((id) => presence.get(id)?.id === plan.venueId && presence.get(id)?.zoneId === plan.zoneId)) continue;
    recordAttendance(village, village, plan, at);
    arrivals.add(plan.id);
  }
  if (!arrivals.size || !village.villageLife) return;
  const presence = withVisitorPresence(village, at, villagePresence(village, minute, at));
  for (const meeting of village.residentPlans.plans) {
    if (meeting.kind !== "meeting" || meeting.status !== "completed") continue;
    const present = [...presence]
      .filter(([id, v]) => !conflicts.has(id) && v?.id === meeting.venueId && v.zoneId === meeting.zoneId)
      .map(([id]) => id);
    for (const visit of publicVisitsAt(village, at, meeting, present)) {
      if (!arrivals.has(meeting.id) && !arrivals.has(visit.id)) continue;
      const ids = [...meeting.actors, ...visit.actors].map((a) => a.id);
      const names = ids.map((id) => findCardCharacter(village, id)!.cardSnapshot.name);
      const venue = village.venues.find((v) => v.id === meeting.venueId)!;
      const zone = resolveVenueZone(venue, meeting.zoneId)!;
      retainNativeFact(
        village,
        {
          id: memoryHash([meeting.id, visit.id]) + ":crossing",
          kind: "meeting",
          targetId: visit.id,
          revision: 1,
          text:
            names[0] +
            ", " +
            names[1] +
            " and " +
            names[2] +
            " saw each other at " +
            venue.name +
            " (" +
            zone.name +
            ").",
          witnesses: ids,
          observedBy: ids,
        },
        at.toISOString(),
        { about: ids, current: false },
      );
    }
  }
}

function markAttended(village: VillageState, plan: SocialPlan) {
  const run = village.eventAttempts?.simulation;
  if (
    run &&
    !run.restored &&
    plan.kind === "meeting" &&
    !plan.personal &&
    plan.status === "planned" &&
    (village.clock?.simulationAt !== undefined ||
      (run.steps === 1 &&
        village.returnCatchup?.batch?.id === run.id &&
        ["queued", "running"].includes(village.returnCatchup.batch.status)))
  )
    run.meetings = (run.meetings ?? 0) + 1;
  plan.status = "completed";
}

/** A solo visit creates an opportunity while it is actually happening.
 * A reservation or the passage of time never proves the activity succeeded. */
export function soloWishAt(state: VillageState, plan: SocialPlan, at: Date) {
  if (!plan.personal || !plan.wishId || !plan.wishVersion || plan.status !== "completed" || plan.actors.length !== 1)
    return;
  const now = localDate(state, at),
    minute = now.getHours() * 60 + now.getMinutes();
  if (agendaDateKey(now) !== plan.dateKey || minute < plan.startMinute || minute >= plan.endMinute) return;
  const owner = { kind: "actor" as const, ...plan.actors[0] };
  const record = state.continuity.records.find((r) => r.id === plan.wishId);
  if (
    !record ||
    record.owner?.id !== owner.id ||
    record.owner.incarnation !== owner.incarnation ||
    !state.villagers.some((r) => r.characterId === owner.id && r.incarnation === owner.incarnation)
  )
    return;
  const head = record.heads[continuityHolderKey(owner)];
  if (!head?.current || head.versionId !== plan.wishVersion) return;
  const goal = state.continuity.versions.find((v) => v.id === head.versionId);
  if (
    !goal ||
    goal.class !== "desire" ||
    goal.closed ||
    goal.administrative ||
    goal.parentId ||
    goal.wishPartner ||
    goal.about.some((a) => a.id !== owner.id || a.incarnation !== owner.incarnation) ||
    (goal.wishPlace && (goal.wishPlace.placeId !== plan.venueId || goal.wishPlace.zoneId !== plan.zoneId)) ||
    continuityConstraints(state.continuity, [owner, { kind: "room", placeId: plan.venueId, zoneId: plan.zoneId }])
      .length
  )
    return;
  return { id: "solo-wish-" + memoryHash([plan.id, goal.id]), wishId: goal.rootId };
}

function recordAttendance(village: VillageState, source: VillageState, plan: SocialPlan, at: Date): void {
  const ids = plan.actors.map(({ id }) => id);
  const venue = source.venues.find(({ id }) => id === plan.venueId)!;
  const zone = resolveVenueZone(venue, plan.zoneId)!;
  const names = ids.map((id) => findCardCharacter(source, id)!.cardSnapshot.name);
  retainNativeFact(
    village,
    {
      id: plan.id + ":attendance",
      kind: "meeting",
      targetId: plan.id,
      revision: 1,
      text: plan.personal
        ? `${names[0]} spent time at ${venue.name} (${zone.name}) as planned.`
        : `${names.join(" and ")} were both at ${venue.name} (${zone.name}) during their planned meetup.`,
      witnesses: ids,
      observedBy: ids,
    },
    at.toISOString(),
    { about: ids, current: false },
  );
  markAttended(village, plan);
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
    const played = sceneMeeting(state, plan);
    if (played) {
      recordAttendance(state, state, plan, new Date(played.capturedAt));
      continue;
    }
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
          findCardCharacter(state, id)?.incarnation !== incarnation,
      )
    ) {
      plan.status = "missed";
      continue;
    }
    const source = {
      ...state,
      ...structuredClone(departure.world),
      visitors: departure.world.visitors ?? [],
      clock: null,
    };
    refreshAgendaReservations(source);
    const positions = withVisitorPresence(
      source,
      at,
      villagePresence(source, at.getHours() * 60 + at.getMinutes(), at),
    );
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
  markAttended(village, plan);
  refreshAgendaReservations(village);
}
