import { planningView, recentLifeRequests, simulationAbsence } from "./event-attempts.js";
import { ZonedDate } from "../../../shared/helpers/zoned-date.js";
import { defaultVillageState } from "../decoding/village-codec.js";
import { RETURN_CATCHUP_HISTORY_LIMIT, type ReturnCatchupBatch, type VillageState } from "../models/world.js";
import { placeRegistry } from "./places.js";
import { calendarReplay } from "./clock-state.js";
import { dueRelationshipAnswers } from "./continuity-library.js";
import { foundingHistoryReady, historyReviewed } from "./starting-history.js";
import { captureReturnContext, departureContinuityAvailable } from "./return-catchup-capture.js";
import { returnCatchupOpportunities } from "./return-catchup-opportunities.js";
import { localDateKey, planningAllowance, optionalPlanningReviews } from "./resident-planning.js";
import { capturedSceneCalendar } from "./scene-calendar.js";
import { activityMoments } from "./activity-followup.js";
import type { VenueScene } from "../models/scene-model.js";
import { settleElapsedMeetups } from "./social-rules.js";
import { settleMissedInvitedVisit } from "./visitors.js";
import type { ReturnCatchupCapture } from "../models/world.js";

export function settleLocalReturn(
  state: VillageState,
  capture: ReturnCatchupCapture | undefined,
  now: Date,
  scene: VenueScene | null,
) {
  if (
    !capture ||
    now.getTime() - Date.parse(capture.at) < 60 * 60_000 ||
    calendarReplay(state, new ZonedDate(now, state.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone))
  )
    return;
  settleElapsedMeetups(state, capture, now, scene);
  settleMissedInvitedVisit(state, capture.at, now);
}

/** Retain recent finished accounts without copying departure snapshots or active work. */
const HISTORY_BYTES = 512 * 1024;
function rememberFinishedBatch(history: ReturnCatchupBatch[], batch: ReturnCatchupBatch): ReturnCatchupBatch[] {
  const next = [...history.filter((row) => row.id !== batch.id), structuredClone(batch)];
  while (
    next.length > RETURN_CATCHUP_HISTORY_LIMIT ||
    (next.length > 1 && new TextEncoder().encode(JSON.stringify(next)).length > HISTORY_BYTES)
  )
    next.shift();
  return next;
}
/** A first visible boundary initializes tracking without inventing an earlier absence. */
export function recordReturnVisibility(state: VillageState, now: Date): void {
  if (!state.seed || !state.setupAt) return;
  const batch = state.returnCatchup?.batch;
  if (batch && !["completed", "cancelled"].includes(batch.status)) return;
  if (state.returnCatchup?.capture && Date.parse(state.returnCatchup.capture.at) > now.getTime()) return;
  state.returnCatchup ??= {};
  state.returnCatchup.capture = captureReturnContext(state, now);
}

function dueOnReturn(state: VillageState, at: string) {
  const foundersReady = foundingHistoryReady(state);
  return dueRelationshipAnswers(
    state,
    capturedSceneCalendar({ startedAt: at }, state.timeZone),
    state.villagers
      .filter(
        (resident) =>
          resident.relationshipScene &&
          resident.relationshipScene.endedAt <= at &&
          (!foundersReady || historyReviewed(state.startingHistory, resident)),
      )
      .map((resident) => resident.characterId),
  ).owners.slice(0, 4);
}

/** Append once after historical outcomes settle, under the batch's original allowance. */
export function appendReturnRelationshipRefresh(state: VillageState, batch: ReturnCatchupBatch): boolean {
  if (!batch.relationshipRefresh) return false;
  delete batch.relationshipRefresh;
  const { until, records, opportunities, budgetDate } = batch;
  if (
    !until ||
    !records ||
    !opportunities ||
    opportunities.length >= batch.opportunityLimit ||
    records.some((row) => row.status !== "settled" && row.status !== "rejected")
  )
    return false;
  const actorIds = dueOnReturn(state, until).map(({ id }) => id);
  if (!actorIds.length) return false;
  const id = "relationship-" + budgetDate;
  opportunities.push({ id, kind: "relationship", startsAt: until, endsAt: until, actorIds, venueId: "", facts: [] });
  records.push({ opportunityId: id, status: "pending" });
  if (batch.labels)
    for (const resident of state.villagers)
      if (actorIds.includes(resident.characterId))
        batch.labels.residents[resident.characterId] = resident.cardSnapshot.name;
  return true;
}

/** Discover a fixed return interval locally, before background work is admitted. */
export function discoverReturnBatch(
  state: VillageState,
  now: Date,
  id: string,
  alreadyQueued: ReadonlySet<string> = new Set(),
): void {
  const tracking = state.returnCatchup;
  const capture = tracking?.capture;
  const prior = tracking?.batch;
  if (!tracking || !capture || (prior && !["completed", "cancelled"].includes(prior.status))) return;
  if (prior?.from === capture.at) return;
  if (!/^[a-zA-Z0-9-]{1,100}$/.test(id)) throw new Error("Invalid Village catch-up identity.");
  const elapsed = now.getTime() - Date.parse(capture.at);
  if (!Number.isFinite(elapsed) || elapsed < 60 * 60_000) return;
  const localNow = new ZonedDate(now, state.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone);
  const date = localDateKey(localNow);
  const used = state.eventAttempts?.attempts.filter((row) => row.date === date).length ?? 0;
  const absence = simulationAbsence(state, id);
  const planning = planningView(state, absence?.pace);
  const dailyReviewLimit = planningAllowance(planning.backgroundPace, state.seed, date, planning);
  const remaining = Math.max(
    0,
    planning.villageLife ? optionalPlanningReviews(planning, now) : dailyReviewLimit - used,
  );
  const life = state.villageLife;
  const opportunityLimit = absence
    ? Math.min(remaining, absence.limit)
    : life
      ? Math.max(
          0,
          Math.min(
            remaining,
            life.mode === "visible" ? 0 : life.returnLimit,
            life.requestLimit - recentLifeRequests(state).length,
          ),
        )
      : Math.min(6, remaining);
  let opportunities: NonNullable<NonNullable<VillageState["returnCatchup"]>["batch"]>["opportunities"] = [];
  let reason = "";
  let relationshipRefresh = false,
    reservedBlurb = false;
  if (calendarReplay(state, localNow)) reason = "The calendar is replaying a previously visited date.";
  else {
    const at = now.toISOString();
    const refreshedToday = [prior, ...(tracking.history ?? [])].some(
      (batch) => batch?.budgetDate === date && batch.opportunities?.some((row) => row.kind === "relationship"),
    );
    relationshipRefresh =
      opportunityLimit > 0 &&
      !refreshedToday &&
      state.villagers.some((resident) => resident.relationshipScene && resident.relationshipScene.endedAt <= at);
    reservedBlurb = relationshipRefresh && dueOnReturn(state, at).length > 0;
    const residentEligible = departureContinuityAvailable(capture, state);
    const pending = new Set(
      foundingHistoryReady(state)
        ? state.villagers
            .filter((person) => !historyReviewed(state.startingHistory, person))
            .map((person) => person.incarnation)
        : [],
    );
    const historical = {
      ...defaultVillageState(),
      ...capture.world,
      villageLife: planning.villageLife,
      processedActionIds: state.processedActionIds,
      villagers: capture.world.villagers.filter((person) => !pending.has(person.incarnation)),
      ...(residentEligible ? { continuity: state.continuity, episodes: state.episodes } : {}),
    };
    const selected = returnCatchupOpportunities(
      historical,
      new Date(capture.at),
      now,
      opportunityLimit - Number(reservedBlurb),
      residentEligible || !!capture.evidence,
      (opportunity) => departureContinuityAvailable(capture, state, opportunity),
    );
    opportunities = selected.opportunities;
    if (opportunities.length < opportunityLimit - Number(reservedBlurb)) {
      const activity = Object.values(capture.world.residentPlans.activities ?? {})
        .toReversed()
        .find((saved) => {
          const live = state.residentPlans.activities?.[saved.id];
          const ended = Date.parse(saved.endedAt);
          return (
            historical.villagers.some(
              (person) => person.characterId === saved.resident.id && person.incarnation === saved.resident.incarnation,
            ) &&
            !alreadyQueued.has(saved.id) &&
            live?.outcome === "pending" &&
            saved.outcome === "pending" &&
            ended <= now.getTime() &&
            now.getTime() - ended <= 86_400_000 &&
            activityMoments(state, live).length
          );
        });
      if (activity)
        opportunities.push({
          id: activity.id,
          kind: "activity",
          startsAt: at,
          endsAt: at,
          actorIds: [activity.resident.id],
          venueId: "",
          facts: [],
        });
    }
    reason = reservedBlurb && !opportunities.length ? "Relationship blurbs are due on return." : selected.reason;
    if (!residentEligible) reason += " Continuity changed after departure.";
  }
  if (prior?.id === id || tracking.history?.some((row) => row.id === id)) return;
  if (prior) tracking.history = rememberFinishedBatch(tracking.history ?? [], prior);
  const actorIds = new Set(opportunities.flatMap((row) => row.actorIds));
  const venueIds = new Set(opportunities.map((row) => row.venueId).filter(Boolean));
  const zoneIds = new Set(
    opportunities.filter((row) => row.venueId && row.zoneId).map((row) => JSON.stringify([row.venueId, row.zoneId])),
  );
  const residents = Object.fromEntries(
    capture.world.villagers
      .filter((resident) => actorIds.has(resident.characterId))
      .map((resident) => [resident.characterId, resident.cardSnapshot.name]),
  );
  const venues = Object.fromEntries(
    capture.world.venues.filter((venue) => venueIds.has(venue.id)).map((venue) => [venue.id, venue.name]),
  );
  const zones = Object.fromEntries(
    capture.world.venues
      .filter((venue) => venueIds.has(venue.id))
      .flatMap((venue) =>
        (venue.zones ?? [])
          .filter((zone) => zoneIds.has(JSON.stringify([venue.id, zone.id])))
          .map((zone) => [JSON.stringify([venue.id, zone.id]), zone.name]),
      ),
  );
  tracking.batch = {
    id,
    budgetDate: date,
    opportunityLimit,
    dailyReviewLimit,
    ...(absence?.pace ? { simulationPace: absence.pace } : {}),
    status: opportunities.length || reservedBlurb ? "queued" : "completed",
    from: capture.at,
    until: now.toISOString(),
    reason,
    ...(relationshipRefresh && (opportunities.length || reservedBlurb) ? { relationshipRefresh: true } : {}),
    labels: { residents, venues, zones },
    opportunities,
    records: opportunities.map((opportunity) => ({ opportunityId: opportunity.id, status: "pending" })),
  };
}

export function playerVisitAbsenceElapsed(state: VillageState, wallTime: number): boolean {
  const lastPresence = state.returnCatchup?.lastPresenceWallTime;
  return lastPresence !== undefined && wallTime - lastPresence >= 60 * 60_000;
}

/** Consume the return boundary in the same write as expiration. */
export function expirePlayerVisitsOnReturn(state: VillageState, wallTime: number): false | void {
  if (!state.returnCatchup || !playerVisitAbsenceElapsed(state, wallTime)) return false;
  state.returnCatchup.lastPresenceWallTime = wallTime;
  const locations = [
    ...state.venues,
    ...Object.values(placeRegistry(state)?.places ?? {}).map((place) => place.location),
  ];
  for (const { access } of locations) {
    if (!access) continue;
    const expired = access.permissions.filter(
      (grant) => !grant.revoked && grant.visitorId === "player" && grant.duration === "visit" && grant.sceneId,
    );
    if (!expired.length) continue;
    for (const grant of expired) grant.revoked = true;
    access.revision++;
  }
}
