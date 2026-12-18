import { foundingHistoryReady, historyReviewed } from "../../domain/rules/starting-history.js";
import { foundingActivityReady } from "../../domain/rules/founding-tasks.js";
import { measureAutomaticInput } from "../../domain/rules/automatic-input.js";
import { fitOptionalRecall, RecallCapacityError } from "../../domain/rules/recall-capacity.js";
import { relationshipPlayView } from "../../domain/rules/authored-relationships.js";
import { plannerSource } from "../../domain/rules/weekly-planner.js";
import { ZonedDate } from "../../../shared/helpers/zoned-date.js";
import { villageNow } from "../../adapters/time/clock-gate.js";
import { calendarReplay } from "../../domain/rules/clock-state.js";
import type { GenerationRetry, Handler } from "../../domain/models/background-model.js";
import type { ResidentPlanningOpportunity, ReturnCatchupCapture, VillageState } from "../../domain/models/world.js";
import { continuityActor } from "../../domain/rules/continuity-actors.js";
import { continuityHolderKey, continuityVersionUnit } from "../../domain/rules/continuity.js";
import { activityMoments, keepsakeAvailable } from "../../domain/rules/activity-followup.js";
import { dueRelationshipAnswers, perceptionPrompt } from "../../domain/rules/continuity-library.js";
import {
  activityDate,
  emptyEventAttempts,
  eventAttemptAvailable,
  planningView,
  stepPace,
} from "../../domain/rules/event-attempts.js";
import { extractModelJsonObject } from "../../domain/rules/json-reply.js";
import { acceptResidentLetter } from "../../domain/rules/mail-delivery.js";
import { memoryHash, memoryRequire } from "../../domain/rules/memory-integrity.js";
import { villageCurrentSetting } from "../../domain/rules/prompt-preset.js";
import { residenceProposal } from "../../domain/rules/residence-agreement.js";
import { planRoutineDays, restoreCapturedAgendaDay } from "../../domain/rules/resident-agenda.js";
import {
  captureResidentNarration,
  assertResidentNarrationCurrent,
  acceptResidentNarration,
} from "../../domain/rules/resident-narration.js";
import {
  answerIdentity,
  personalPlans,
  optionalPlanningReviews,
  buildResidentPlanningMessages,
  localDateKey,
  planningAllowance,
  readResidentPlanningInput,
  readResidentPlanningProposal,
  residentPlanningOpportunity,
  unchangedPerception,
  type ResidentPlanningContext,
  type ResidentPlanningInput,
} from "../../domain/rules/resident-planning.js";
import { responseDiagnostics } from "../../domain/rules/response-diagnostics.js";
import {
  ReturnOpportunityUnavailable,
  returnCatchupSubject,
  sameReturnResident,
  sameReturnVenue,
} from "../../domain/rules/return-catchup-authority.js";
import {
  advanceReturnEvidence,
  departureContinuityAvailable,
  matchingReturnEvidence,
} from "../../domain/rules/return-catchup-capture.js";
import { returnCaptureRevision } from "../../domain/rules/return-capture-revision.js";
import { capturedSceneCalendar } from "../../domain/rules/scene-calendar.js";
import { retainNativeFact } from "../../domain/rules/native-continuity.js";
import { relationshipAttitudes } from "../../domain/rules/continuity-retrieval.js";
import { settleElapsedMeetups } from "../../domain/rules/social-rules.js";
import { liveSceneEncounterConflicts, sameSceneRoutine } from "../../domain/rules/scene-attendance.js";
import { sceneAccessContext } from "../../domain/rules/venue-contact.js";
import {
  acceptSocialPlan,
  completeSocialPlan,
  recordSocialAttendance,
  socialContinuationValid,
  socialPlanCandidates,
  socialPlanValid,
} from "../../domain/rules/social-rules.js";
import { venueZones } from "../../domain/rules/venue-zones.js";
import { venueResidentIds } from "../../domain/rules/venue-model.js";
import { fitVenueWritingMessages, venueCardProfile } from "../../domain/rules/venue-writing.js";
import { deriveVillageMoment } from "../../domain/rules/village-clock.js";
import { readPlayerIdentity } from "../../domain/rules/village-projections.js";
import {
  completionFailure,
  isResidentSourceFailure,
  ObsoleteBackgroundWork,
  WorkFailureError,
} from "../../domain/rules/work-failure.js";

export type ResidentPlanningPorts = {
  activeVenueSession: () => Promise<import("../../domain/models/scene-model.js").VenueScene | null>;
  afterCatchup?: (input: unknown) => Promise<void>;
  afterCatchupFailure?: (input: unknown) => Promise<void>;
  readVillageState: typeof import("../world/village-store.js").readVillageState;
  mutateVillageState?: typeof import("../world/village-store.js").mutateVillageState;
  withSceneNavigation?<T>(work: () => Promise<T>): Promise<T>;
  attendanceScene?: ResidentPlanningPorts["activeVenueSession"];
  hasActiveScene?: () => Promise<boolean>;
  readEffectiveVillagerCard: typeof import("../../adapters/engine/catalog.js").readEffectiveVillagerCard;
  queueBackgroundJob: typeof import("../../jobs/background-work.js").queueBackgroundJob;
  backgroundJobSnapshot: typeof import("../../jobs/background-work.js").backgroundJobSnapshot;
  villagesLanguageModels: typeof import("../../adapters/models/language-models.js").villagesLanguageModels;
  villagesConnectionIdFor: typeof import("../settings/connections.js").villagesConnectionIdFor;
  completeWithRoom: typeof import("../generation/model-requests.js").completeWithRoom;
};

/** One captured GM choice and its native/continuity consequences share the job's Village CAS. */
export function createResidentPlanning(ports: ResidentPlanningPorts) {
  function pendingResidents(state: VillageState) {
    return new Set(
      foundingHistoryReady(state)
        ? state.villagers
            .filter((person) => !historyReviewed(state.startingHistory, person))
            .map((person) => person.characterId)
        : [],
    );
  }
  function assertHistory(state: VillageState, context: ResidentPlanningContext) {
    const pending = pendingResidents(state);
    memoryRequire(!context.narration.opportunity.actorIds.some((id) => pending.has(id)), "Resident history is pending");
  }
  function absentPlayerConflicts(
    state: VillageState,
    scene: Awaited<ReturnType<ResidentPlanningPorts["activeVenueSession"]>>,
    at: Date,
  ) {
    if (!scene || Date.parse(scene.startedAt) > at.getTime()) return new Set<string>();
    const conflicts = liveSceneEncounterConflicts(state, scene, at);
    if (scene.status === "closed" || scene.villageSeed !== state.seed) return conflicts;
    const positions = sceneAccessContext(scene).positions ?? {},
      zone = positions.player;
    for (const resident of state.villagers)
      if (zone && positions[resident.characterId] === zone && sameSceneRoutine(state, scene, resident.characterId, at))
        conflicts.add(resident.characterId);
    return conflicts;
  }
  function personalOptions(
    state: VillageState,
    opportunity: ResidentPlanningOpportunity,
    now: Date,
  ): Pick<ResidentPlanningContext, "plans" | "personal"> {
    const actor = opportunity.actorIds[0]!;
    const reply = state.residentPlans.invitations?.find((note) => answerIdentity(note.id) === opportunity.id);
    const plans = reply
      ? reply.offers.filter((p) => socialPlanValid(state, p, now))
      : personalPlans(
          state,
          actor,
          new ZonedDate(now, state.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone),
          pendingResidents(state),
        );
    const choices = plans.map((plan, i) => {
      const venue = state.venues.find((r) => r.id === plan.venueId)!;
      const zone = venue.zones?.find((z) => z.id === plan.zoneId);
      const contact = plan.actors.find((a) => a.id !== actor);
      return {
        option: "P" + (i + 1),
        id: plan.id,
        place: [venue.name, zone?.name].filter(Boolean).join(" / "),
        ...(contact
          ? {
              person: contact.id,
              contact: state.villagers.find((p) => p.characterId === contact.id)!.cardSnapshot.name,
            }
          : {}),
      };
    });
    const owner = continuityActor(state, actor)!;
    const people = [...new Set(choices.map((c) => c.person))].flatMap((id) => {
      if (!id) return [];
      const person = continuityActor(state, id)!;
      const feelings = relationshipAttitudes(state.continuity, [owner, person]).find((x) => x.for === actor);
      return [
        {
          id,
          name: choices.find((c) => c.person === id)!.contact!,
          warmth: feelings?.score,
          interest: feelings?.romanticInterest,
        },
      ];
    });
    return {
      plans,
      personal: { choices, contacts: people, purposeful: true, samePlaceTimes: true, ...(reply ? { reply } : {}) },
    };
  }
  function contextFor(
    state: VillageState,
    opportunity: ResidentPlanningOpportunity,
    catchup: boolean,
    share: number,
  ): ResidentPlanningContext {
    const now = new ZonedDate(opportunity.endsAt, state.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone),
      moment = deriveVillageMoment({
        foundedAt: state.foundedAt,
        environment: state.narrative,
        seed: state.seed,
        timeZone: state.timeZone || undefined,
        now,
      }),
      narration = captureResidentNarration(state, opportunity, catchup, share),
      play = relationshipPlayView(state),
      limited = catchup || opportunity.kind === "relationship" || opportunity.kind === "activity",
      perception = opportunity.kind === "relationship" ? perceptionPrompt(state, opportunity.actorIds) : [];
    for (const { id, incarnation, previousVersionId } of perception) {
      if (!previousVersionId) continue;
      const key = continuityHolderKey({ kind: "actor", id, incarnation });
      narration.context.provenance[key] = [
        ...new Set([...(narration.context.provenance[key] ?? []), continuityVersionUnit(previousVersionId)]),
      ];
    }
    if (
      perception.length &&
      (Buffer.byteLength(JSON.stringify(narration.context)) > 160000 ||
        Buffer.byteLength(JSON.stringify(narration)) > 192000)
    )
      throw new RecallCapacityError("Memory: required relationship context does not fit before generation");
    return {
      format: 1,
      ...(catchup ? { catchup: true as const } : {}),
      village: state.name,
      setting: villageCurrentSetting(play),
      playerBackground: play.playerBackground,
      playerPersonaName: readPlayerIdentity(state).name,
      moment,
      environment: { weather: moment.weather },
      residents: opportunity.actorIds.map((id) => {
        const resident = play.villagers.find((row) => row.characterId === id)!,
          card = ports.readEffectiveVillagerCard(resident);
        return {
          characterId: id,
          name: card.name,
          profile: venueCardProfile(card, readPlayerIdentity(state).name),
        };
      }),
      housing:
        limited || opportunity.id.startsWith("initiative-")
          ? []
          : opportunity.actorIds
              .filter((id) => !state.residences.some((row) => row.characterId === id && row.status !== "current"))
              .map((characterId) => ({
                characterId,
                destinations: state.venues
                  .filter(
                    (venue) =>
                      !venue.occupancy.playerHome &&
                      !venueResidentIds(venue).length &&
                      venueZones(venue).some((zone) => zone.kind !== "exterior") &&
                      !state.residences.some(
                        (row) => row.proposedVenueId === venue.id && ["pending", "moving"].includes(row.status),
                      ),
                  )
                  .map(({ id, name }) => ({ id, name })),
              })),
      ...(limited
        ? { plans: [] }
        : opportunity.id.startsWith("initiative-")
          ? personalOptions(state, opportunity, now)
          : { plans: state.villageLife ? [] : socialPlanCandidates(state, now, opportunity.actorIds) }),
      ...(perception.length ? { perception } : {}),
      narration,
    };
  }
  function assertCurrent(state: VillageState, input: ResidentPlanningInput) {
    assertHistory(state, input.context);
    const { context, catchup } = input,
      opportunity = context.narration.opportunity,
      relationship = opportunity.kind === "relationship";
    memoryRequire(
      relationship ||
        context.narration.room?.soloEntry ||
        context.setting === villageCurrentSetting(state) ||
        context.setting === villageCurrentSetting(relationshipPlayView(state)),
      "resident planning setting changed",
    );
    if (context.activity) {
      const activity = state.residentPlans.activities?.[opportunity.id];
      const current =
        activity?.outcome === "pending" &&
        (activity.purpose ?? "") === (context.activity.purpose ?? "") &&
        memoryHash(activityMoments(state, activity).map(({ id, text }) => ({ id, text }))) ===
          memoryHash(context.activity.moments.map(({ id, text }) => ({ id, text })));
      if (catchup && !current) throw new ReturnOpportunityUnavailable("The Activity’s witnessed moments changed.");
      memoryRequire(current, "The Activity's witnessed moments changed.");
    }
    if (catchup) {
      const tracking = state.returnCatchup,
        batch = tracking?.batch,
        capture = tracking?.capture;
      memoryRequire(
        batch?.id === catchup.batchId &&
          batch.status === "running" &&
          batch.until === catchup.until &&
          capture &&
          returnCaptureRevision(capture) === catchup.captureRevision &&
          memoryHash(capture.world) === memoryHash(catchup.world) &&
          batch.opportunities?.some((row) => memoryHash(row) === memoryHash(opportunity)),
        "historical resident opportunity changed",
      );
      if (!relationship && !context.activity && !departureContinuityAvailable(capture, state, opportunity))
        throw new ReturnOpportunityUnavailable("The saved departure no longer matches Village continuity.");
      if (relationship) {
        memoryRequire(
          batch.records?.every(
            (row) => row.opportunityId === opportunity.id || row.status === "settled" || row.status === "rejected",
          ),
          "relationship blurbs must follow settled catch-up history",
        );
        return;
      }
      if (context.activity) {
        assertResidentNarrationCurrent(state, context.narration);
        return;
      }
      const historical = { ...state, ...structuredClone(catchup.world) },
        at = new ZonedDate(opportunity.endsAt, historical.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone);
      if (
        !opportunity.actorIds.every((id) => {
          const old = historical.villagers.find((row) => row.characterId === id),
            live = state.villagers.find((row) => row.characterId === id);
          return old && live && sameReturnResident(old, live, at, historical, state);
        })
      )
        throw new ReturnOpportunityUnavailable("The historical resident changed.");
      if (!sameReturnVenue(historical, state, opportunity, at))
        throw new ReturnOpportunityUnavailable("The historical Venue changed.");
      if (memoryHash(state.opening) !== memoryHash(historical.opening))
        throw new ReturnOpportunityUnavailable("The historical opening changed.");
      projectAdmittedHistory(state, catchup.world, context.narration, at);
    } else {
      if (
        context.personal &&
        context.plans.some((p) =>
          p.actors.some((a) => !state.villagers.some((r) => r.characterId === a.id && r.incarnation === a.incarnation)),
        )
      )
        throw new ObsoleteBackgroundWork("A potential participant changed.");
      const reply = context.personal?.reply;
      if (reply)
        memoryRequire(
          state.residentPlans.invitations?.some((n) => memoryHash(n) === memoryHash(reply)),
          "Invitation changed before the answer",
        );
      assertResidentNarrationCurrent(state, context.narration, villageNow().toISOString());
      memoryRequire(
        !input.socialPlan ||
          socialContinuationValid(state, input.socialPlan.id, input.socialPlan, new Date(context.narration.context.at)),
        "due resident plan changed",
      );
    }
  }
  function projectAdmittedHistory(
    state: VillageState,
    world: NonNullable<ResidentPlanningInput["catchup"]>["world"],
    narration: ResidentPlanningInput["context"]["narration"],
    at: Date,
  ) {
    const historical = { ...state, ...structuredClone(world) };
    planRoutineDays(historical, at);
    try {
      assertResidentNarrationCurrent(historical, narration);
      return historical;
    } catch (error) {
      if (!(error instanceof Error) || !error.message.includes("resident narration native authority changed"))
        throw error;
      const captured = { ...state, ...structuredClone(world) };
      restoreCapturedAgendaDay(captured, at);
      planRoutineDays(captured, at);
      assertResidentNarrationCurrent(captured, narration);
      return captured;
    }
  }
  function relationshipContextCurrent(state: VillageState, context: ResidentPlanningContext) {
    if (context.setting !== villageCurrentSetting(state)) return false;
    if (
      context.perception &&
      memoryHash(context.perception) !== memoryHash(perceptionPrompt(state, context.narration.opportunity.actorIds))
    )
      return false;
    try {
      assertResidentNarrationCurrent(state, context.narration);
      return true;
    } catch {
      return false;
    }
  }
  async function planningModel(relationship: boolean) {
    return ports.villagesLanguageModels().resolveForRequest({
      connectionId: await ports.villagesConnectionIdFor(relationship ? "narration" : "system"),
    });
  }
  // Plan with less optional history, without silently cutting character cards, facts or protections.
  // Connection availability belongs to job execution. Recheck the exact messages there on every attempt.
  async function recallCheck(state: VillageState, opportunity: ResidentPlanningOpportunity) {
    const model = await planningModel(opportunity.kind === "relationship").catch(() => undefined);
    return (context: ResidentPlanningContext, share: number) => {
      if (!share) return;
      const messages = buildResidentPlanningMessages(context);
      if (measureAutomaticInput(model, messages, 4096, { type: "json_object" }, state, "routine", false).blocked)
        throw new RecallCapacityError("Trim optional recall before reserving an automatic review.");
    };
  }
  async function reconcile(now: Date, dueOnly = false, simulationStep?: string): Promise<boolean | void> {
    const live = await ports.readVillageState({ memories: true }),
      state = planningView(live, stepPace(live, simulationStep)),
      dateKey = activityDate(state, now),
      allowance = planningAllowance(state.backgroundPace, state.seed, dateKey, state);
    if (
      !foundingActivityReady(state) ||
      !allowance ||
      !eventAttemptAvailable(state, dateKey, now.getTime(), undefined, simulationStep)
    )
      return;
    const moment = deriveVillageMoment({
        foundedAt: state.foundedAt,
        environment: state.narrative,
        seed: state.seed,
        timeZone: state.timeZone || undefined,
        now,
      }),
      pending = pendingResidents(state),
      conflicts = new Set([...pending, ...absentPlayerConflicts(state, await ports.activeVenueSession(), now)]),
      due = state.residentPlans.plans.find(
        (plan) =>
          (plan.followThrough
            ? !!state.villageLife &&
              plan.status === "completed" &&
              !state.processedActionIds.includes(plan.id + "-encounter")
            : plan.status === "planned") &&
          plan.kind === "meeting" &&
          !plan.actors.some((actor) => conflicts.has(actor.id)) &&
          (plan.followThrough || socialContinuationValid(state, plan.id, plan, now)) &&
          plan.dateKey === dateKey &&
          plan.startMinute <= moment.minuteOfDay &&
          plan.endMinute > moment.minuteOfDay,
      );
    const catchupStatus = state.returnCatchup?.batch?.status;
    const used = state.eventAttempts?.attempts.filter((row) => row.date === dateKey).length || 0;
    const protectedTurn = state.villageLife && !due && !dueOnly && optionalPlanningReviews(state, now, pending) <= 0;
    const independent =
      state.villageLife &&
      !due &&
      !dueOnly &&
      (protectedTurn ||
        used % 2 === 0 ||
        state.residentPlans.invitations?.some((note) => note.offers.some((p) => socialPlanValid(state, p, now))))
        ? residentPlanningOpportunity(state, moment, state.simulatedThrough, conflicts, pending)
        : null;
    if (protectedTurn && !independent) return;
    const pendingPerception =
      !independent && !due && !dueOnly && (!catchupStatus || ["completed", "cancelled"].includes(catchupStatus))
        ? perceptionPrompt(
            state,
            state.villagers.filter((p) => !pending.has(p.characterId)).map(({ characterId }) => characterId),
          ).slice(0, 4)
        : [];
    const priorPerception = pendingPerception.length
      ? await ports.backgroundJobSnapshot("resident-planning", "relationship")
      : undefined;
    const refresh =
      pendingPerception.length &&
      !(
        priorPerception?.seed === state.seed &&
        ["queued", "running", "failed", "interrupted", "paused"].includes(priorPerception.status)
      );
    let followup;
    if (!due && !dueOnly && !refresh) {
      if (!independent)
        for (const row of Object.values(state.residentPlans.activities ?? {}).toReversed()) {
          if (
            row.outcome !== "pending" ||
            now.getTime() - Date.parse(row.endedAt) > 86_400_000 ||
            conflicts.has(row.resident.id) ||
            !activityMoments(state, row).length
          )
            continue;
          const work = await ports.backgroundJobSnapshot("resident-planning", "activity:" + row.id);
          if (
            work?.seed === state.seed &&
            ["queued", "running", "failed", "interrupted", "paused"].includes(work.status)
          )
            continue;
          followup = row;
          break;
        }
    }
    if (dueOnly && !due) return false;
    const subjectId = due
        ? "social:" + due.id
        : refresh
          ? "relationship"
          : followup
            ? "activity:" + followup.id
            : "village",
      prior = refresh ? priorPerception : await ports.backgroundJobSnapshot("resident-planning", subjectId);
    if (prior?.seed === state.seed && ["queued", "running", "failed", "interrupted", "paused"].includes(prior.status))
      return;
    const opportunity = due
      ? {
          id: due.id + (due.followThrough ? "-encounter" : ":encounter"),
          kind: "encounter" as const,
          startsAt: now.toISOString(),
          endsAt: now.toISOString(),
          actorIds: due.actors.map((actor) => actor.id),
          venueId: due.venueId,
          zoneId: due.zoneId,
          facts: ["An accepted free-time plan is happening now."],
        }
      : refresh
        ? {
            id: "perception-" + memoryHash([dateKey, used, pendingPerception]).slice(0, 32),
            kind: "relationship" as const,
            startsAt: now.toISOString(),
            endsAt: now.toISOString(),
            actorIds: pendingPerception.map(({ id }) => id),
            venueId: "",
            facts: [],
          }
        : followup
          ? {
              id: followup.id,
              kind: "activity" as const,
              actorIds: [followup.resident.id],
              startsAt: now.toISOString(),
              endsAt: now.toISOString(),
              venueId: "",
              facts: [],
            }
          : (independent ?? residentPlanningOpportunity(state, moment, state.simulatedThrough, conflicts, pending));
    if (!opportunity || state.processedActionIds.includes(opportunity.id)) return;
    const checkRecall = await recallCheck(state, opportunity);
    const input = fitOptionalRecall((share) => {
      const context = contextFor(state, opportunity, false, share);
      if (followup)
        context.activity = {
          ...(followup.purpose ? { purpose: followup.purpose } : {}),
          ...(keepsakeAvailable(state, followup, now.toISOString()) ? {} : { recentKeepsake: true as const }),
          moments: activityMoments(state, followup),
        };
      if (due) context.plans = [];
      if (due?.followThrough) {
        context.housing = [];
        context.bookedMeeting = true;
      }
      checkRecall(context, share);
      return readResidentPlanningInput({
        ...(share < 1 ? { reducedRecall: true as const } : {}),
        format: 1,
        context,
        dateKey,
        reviewBasis: state.eventAttempts?.lastAttemptAt || "",
        ...(due && !due.followThrough ? { socialPlan: due } : {}),
      });
    });
    await ports.queueBackgroundJob({
      kind: "resident-planning",
      subjectId,
      seed: state.seed,
      revision: dateKey + ":" + used,
      finite: false,
      label: refresh ? "Relationship blurbs" : followup ? "Activity follow-up" : "Resident activity",
      automaticDate: dateKey,
      ...(simulationStep ? { simulationStep } : {}),
      input,
    });
    return true;
  }
  async function queueReturnOpportunity(
    batchId: string,
    opportunity: ResidentPlanningOpportunity,
    capture: ReturnCatchupCapture,
  ) {
    const state = await ports.readVillageState({ memories: true }),
      batch = state.returnCatchup?.batch,
      eventAt = Date.parse(opportunity.startsAt),
      returnAt = Date.parse(batch?.until || ""),
      relationship = opportunity.kind === "relationship",
      followup = opportunity.kind === "activity";
    if (
      batch?.id !== batchId ||
      batch.status !== "running" ||
      batch.from !== capture.at ||
      returnCaptureRevision(state.returnCatchup?.capture) !== returnCaptureRevision(capture) ||
      !batch.opportunities?.some((row) => memoryHash(row) === memoryHash(opportunity)) ||
      !Number.isFinite(eventAt) ||
      !Number.isFinite(returnAt) ||
      eventAt < Date.parse(capture.at) ||
      eventAt > returnAt ||
      returnAt > villageNow().getTime() ||
      opportunity.startsAt !== opportunity.endsAt ||
      (relationship || followup
        ? eventAt !== returnAt
        : !["encounter", "routine"].includes(opportunity.kind) ||
          !departureContinuityAvailable(capture, state, opportunity))
    )
      throw new ReturnOpportunityUnavailable(
        "The historical opportunity is no longer supported by its departure capture.",
      );
    const calendar = capturedSceneCalendar({ startedAt: opportunity.startsAt }, state.timeZone);
    if (relationship && !dueRelationshipAnswers(state, calendar, opportunity.actorIds).owners.length)
      throw new ReturnOpportunityUnavailable("No relationship blurb is due.");
    const source = relationship || followup ? state : { ...state, ...structuredClone(capture.world) };
    if (!relationship && !followup)
      planRoutineDays(
        source,
        new ZonedDate(opportunity.startsAt, source.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone),
      );
    let followupContext: ResidentPlanningContext["activity"];
    if (followup) {
      const activity = state.residentPlans.activities?.[opportunity.id];
      const prior = await ports.backgroundJobSnapshot("resident-planning", "activity:" + opportunity.id);
      const moments = activity && activityMoments(state, activity);
      if (prior?.seed === state.seed)
        throw new ReturnOpportunityUnavailable("This follow-up already has its own saved request.");
      if (!activity || activity.outcome !== "pending" || !moments?.length)
        throw new ReturnOpportunityUnavailable("The Activity’s witnessed moments are unavailable.");
      followupContext = {
        ...(activity.purpose ? { purpose: activity.purpose } : {}),
        ...(keepsakeAvailable(state, activity, opportunity.endsAt) ? {} : { recentKeepsake: true as const }),
        moments,
      };
    }
    const checkRecall = await recallCheck(state, opportunity);
    const input = fitOptionalRecall((share) => {
      const context = contextFor(source, opportunity, !relationship && !followup, share);
      if (followupContext) context.activity = followupContext;
      checkRecall(context, share);
      return readResidentPlanningInput({
        ...(share < 1 ? { reducedRecall: true as const } : {}),
        format: 1,
        context,
        dateKey: batch.budgetDate,
        catchup: {
          batchId,
          captureRevision: returnCaptureRevision(capture),
          until: batch.until!,
          world: capture.world,
        },
      });
    });
    assertCurrent(state, input);
    await ports.queueBackgroundJob({
      kind: "resident-planning",
      subjectId: returnCatchupSubject(batchId, opportunity.id),
      seed: state.seed,
      revision: batchId + ":" + opportunity.id,
      finite: false,
      label: relationship ? "Relationship blurbs" : "Return catch-up",
      automaticDate: batch.budgetDate,
      input,
    });
  }
  async function fitPlanningRequest(input: ResidentPlanningInput, retry?: GenerationRetry) {
    const relationship = input.context.narration.opportunity.kind === "relationship",
      model = await planningModel(relationship),
      messages = buildResidentPlanningMessages(input.context),
      limitedReply =
        input.catchup && retry?.previousFailure?.cause === "output_limit" ? retry.previousFailure : undefined,
      sourceRetry = input.catchup && isResidentSourceFailure(retry?.previousFailure),
      reasoningEffort = "none" as const,
      previousLimit =
        limitedReply?.requestedOutputTokens ?? limitedReply?.responseDiagnostics?.requestedOutputTokens ?? 4096,
      output = limitedReply || sourceRetry ? 8192 : 4096,
      requested = Math.min(model.maxOutputTokens ?? output, output),
      fitted = fitVenueWritingMessages(
        model,
        [{ text: String(messages[0].content) }],
        String(messages[1].content),
        requested,
        relationship ? "Narration" : "System",
      ),
      maxTokens = Math.min(requested, fitted.maxTokens ?? requested);
    if (
      limitedReply &&
      (maxTokens < previousLimit ||
        (maxTokens === previousLimit &&
          (limitedReply.responseDiagnostics?.responseLength !== 0 || retry?.previousReasoning === reasoningEffort)))
    )
      throw new WorkFailureError({
        cause: "insufficient_budget",
        stage: "resident-planning",
        message: "The configured connection needs a higher output limit to retry catch-up.",
        requestedOutputTokens: maxTokens,
      });
    return { model, messages: fitted.messages, maxTokens, reasoningEffort };
  }
  const handler: Handler = {
    authority: "raw",
    reserve(state, raw) {
      const input = readResidentPlanningInput(raw);
      memoryRequire(
        input.reviewBasis === undefined || input.reviewBasis === (state.eventAttempts?.lastAttemptAt || ""),
        "automatic activity opportunity was already used",
      );
    },
    async beforeRetry(raw, retry) {
      if (retry.previousFailure?.cause !== "output_limit" && !isResidentSourceFailure(retry.previousFailure)) return;
      const input = readResidentPlanningInput(raw);
      if (input.catchup) await fitPlanningRequest(input, retry);
    },
    async generate(raw, retry) {
      const input = readResidentPlanningInput(raw),
        state = await ports.readVillageState({ memories: true }),
        relationship = input.context.narration.opportunity.kind === "relationship";
      if (!input.context.perception || input.catchup) assertCurrent(state, input);
      else assertHistory(state, input.context);
      if (relationship && (!input.context.perception || input.catchup))
        memoryRequire(relationshipContextCurrent(state, input.context), "relationship refresh context changed");
      const active = await ports.activeVenueSession(),
        conflicts = absentPlayerConflicts(state, active, new Date(input.context.narration.context.at));
      const overlapsScene =
        !relationship &&
        !input.context.personal &&
        input.context.narration.actors.some((actor) => conflicts.has(actor.id));
      if (overlapsScene && input.context.narration.room?.soloEntry)
        throw new ObsoleteBackgroundWork("The resident entered a live Scene.");
      if (input.catchup && overlapsScene) throw new ReturnOpportunityUnavailable("The resident entered a live Scene.");
      memoryRequire(!overlapsScene, "resident entered a live Scene");
      // A pre-freeze save may already have passed the appointment before the player retried.
      // Keep the immutable capture for recovery, but never offer an expired slot to a new generation.
      const checkOffers = (current: VillageState) => {
        if (input.context.personal && input.context.plans.some((p) => !socialPlanValid(current, p, villageNow())))
          throw new ObsoleteBackgroundWork("The offered times changed.");
      };
      checkOffers(state);
      if (!input.context.personal && !input.catchup && input.context.narration.opportunity.id.startsWith("initiative-"))
        input.context = {
          ...input.context,
          plans: input.context.plans.filter((plan) => socialPlanValid(state, plan, villageNow())),
        };
      const { model, messages, maxTokens, reasoningEffort } = await fitPlanningRequest(input, retry),
        completion = await ports.completeWithRoom(model, messages, maxTokens, {
          responseFormat: { type: "json_object" },
          reasoningEffort,
          checkpointId: "resident-planning:gm:" + input.context.narration.opportunity.id,
          beforeBackgroundDispatch: async () => {
            const latest = await ports.readVillageState({ memories: true });
            checkOffers(latest);
            if (!input.context.perception || input.catchup) assertCurrent(latest, input);
            else assertHistory(latest, input.context);
            if (relationship && (!input.context.perception || input.catchup))
              memoryRequire(relationshipContextCurrent(latest, input.context), "relationship refresh context changed");
            const conflicts = absentPlayerConflicts(
              latest,
              await ports.activeVenueSession(),
              new Date(input.context.narration.context.at),
            );
            const overlapsScene =
              !relationship &&
              !input.context.personal &&
              input.context.narration.actors.some((actor) => conflicts.has(actor.id));
            if (overlapsScene && input.context.narration.room?.soloEntry)
              throw new ObsoleteBackgroundWork("The resident entered a live Scene.");
            if (input.catchup && overlapsScene)
              throw new ReturnOpportunityUnavailable("The resident entered a live Scene.");
            memoryRequire(!overlapsScene, "resident entered a live Scene");
          },
          usagePurpose: "background",
          temperature: 0.85,
        }),
        payload = extractModelJsonObject(completion),
        failure = completionFailure(completion, "resident-planning", maxTokens);
      if (!payload || failure)
        throw new WorkFailureError({
          ...failure,
          cause: failure?.cause ?? "invalid_json",
          stage: "resident-planning",
          message: failure?.message ?? "Resident activity returned no usable result. Retry unfinished work explicitly.",
          responseDiagnostics: responseDiagnostics(model, completion, maxTokens, payload),
        });
      try {
        return {
          proposal: readResidentPlanningProposal(payload, input.context),
          responseDigest: memoryHash(completion.content),
        };
      } catch (error) {
        throw new WorkFailureError({
          ...(error instanceof WorkFailureError
            ? error.failure
            : { cause: "missing_result", stage: "resident-planning", message: String(error).slice(0, 2000) }),
          responseDiagnostics: responseDiagnostics(model, completion, maxTokens, payload),
        });
      }
    },
    recoverSavedResult(raw, steps) {
      const input = readResidentPlanningInput(raw),
        saved = steps.filter(
          (step) =>
            step.status === "completed" &&
            step.key === "resident-planning:gm:" + input.context.narration.opportunity.id,
        );
      memoryRequire(saved.length === 1 && saved[0].response, "resident activity needs its exact saved GM response");
      const completion = saved[0].response,
        payload = extractModelJsonObject(completion),
        failure = completionFailure(completion, "resident-planning", 4096);
      memoryRequire(payload && !failure, "saved resident response is incomplete");
      return {
        proposal: readResidentPlanningProposal(payload, input.context),
        responseDigest: memoryHash(completion.content),
      };
    },
    valid(state, raw, admission) {
      const input = readResidentPlanningInput(raw),
        id = input.context.narration.opportunity.id;
      if (state.seed !== input.context.narration.context.seed) return false;
      if (input.context.activity && state.residentPlans.activities?.[id]?.outcome !== "pending")
        return !!state.residentPlans.activities?.[id];
      if (state.processedActionIds.includes(id)) return true;
      if (input.context.perception && !input.catchup && !relationshipContextCurrent(state, input.context)) return false;
      assertCurrent(state, input);
      const capture = input.context.narration;
      if (
        capture.opportunity.kind === "relationship" &&
        !admission?.activityDate &&
        (!relationshipContextCurrent(state, input.context) ||
          !dueRelationshipAnswers(
            state,
            capture.calendar,
            capture.relationshipAnswerIds ?? [],
            undefined,
            capture.context.continuityRevision,
          ).owners.length)
      )
        return false;
      return (
        !!input.catchup ||
        admission?.activityDate === input.dateKey ||
        !!state.eventAttempts?.attempts.some(
          (row) => row.id === admission?.activityAttemptId && row.date === input.dateKey && !row.batchId,
        ) ||
        localDateKey(
          new ZonedDate(state.simulatedThrough, state.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone),
        ) <= input.dateKey
      );
    },
    apply(state, raw, saved, job) {
      const input = readResidentPlanningInput(raw),
        proposal = readResidentPlanningProposal(
          input.context.personal ? (saved.proposal as { intent?: unknown }).intent : saved.proposal,
          input.context,
        ),
        capture = input.context.narration,
        opportunity = capture.opportunity,
        replayed = state.processedActionIds.includes(opportunity.id);
      if (input.context.perception && !input.catchup && (replayed || !relationshipContextCurrent(state, input.context)))
        return;
      if (input.context.activity && state.residentPlans.activities?.[opportunity.id]?.outcome !== "pending") return;
      memoryRequire(
        typeof saved.responseDigest === "string" && /^[a-f0-9]{64}$/.test(saved.responseDigest),
        "resident response lost its source digest",
      );
      if (!replayed) assertCurrent(state, input);
      const next = {
          ...state,
          villagers: structuredClone(state.villagers),
          residences: structuredClone(state.residences),
          residentPlans: structuredClone(state.residentPlans),
          returnCatchup: structuredClone(state.returnCatchup),
        },
        at = villageNow().toISOString();
      let encounterOutcome:
        | {
            encounter: typeof proposal.encounter;
            episodeId: string;
            memoryVersionIds: string[];
            skippedUpdates: number;
          }
        | undefined;
      if (proposal.mail) {
        const from = continuityActor(next, proposal.mail.senderId)!,
          to = continuityActor(next, "player")!;
        const letterId = "resident-mail-" + memoryHash([state.seed, opportunity.id]).slice(0, 32);
        const writer = continuityHolderKey(from);
        const activity = input.context.activity && next.residentPlans.activities?.[opportunity.id];
        const momentUnits = activity ? activityMoments(next, activity).map(({ unit }) => unit) : [];
        const mailContext = momentUnits.length
          ? {
              ...capture.context,
              provenance: {
                ...capture.context.provenance,
                [writer]: [...new Set([...(capture.context.provenance[writer] ?? []), ...momentUnits])],
              },
            }
          : capture.context;
        acceptResidentLetter(
          next,
          mailContext,
          {
            id: letterId,
            at: capture.context.at,
            from,
            to,
          },
          proposal.mail.text,
          opportunity.id,
          { keep: proposal.keep, requires: proposal.requires },
          saved.responseDigest,
          at,
          capture.room
            ? {
                holder: capture.room.holder,
                provenance: capture.room.provenance,
                fingerprint: capture.room.fingerprint,
                protectedRoots: capture.room.protections.map((row) => row.id),
              }
            : undefined,
        );
        if (input.context.activity) {
          const activity = next.residentPlans.activities![opportunity.id];
          activity.outcome = "letter";
          if (proposal.mail.keepsake && keepsakeAvailable(next, activity, at))
            activity.keepsake = { letterId, ...proposal.mail.keepsake };
        }
      } else if (input.context.activity) {
        next.residentPlans.activities![opportunity.id].outcome = "quiet";
      } else if (opportunity.kind !== "relationship" || relationshipContextCurrent(state, input.context)) {
        const target =
          input.catchup && capture.historical
            ? projectAdmittedHistory(
                next,
                input.catchup.world,
                capture,
                new ZonedDate(
                  capture.context.at,
                  input.catchup.world.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone,
                ),
              )
            : next;
        const unchanged = new Set(
          proposal.keep.flatMap((row) => {
            const result = unchangedPerception.safeParse(row);
            return result.success ? [result.data.owner] : [];
          }),
        );
        const fiction = {
            ...(proposal.discovery ? { discovery: proposal.discovery } : {}),
            ...(proposal.encounter ? { encounter: proposal.encounter } : {}),
            ...(proposal.reflection ? { reflection: proposal.reflection } : {}),
            keep: input.context.perception
              ? proposal.keep.filter((row) => !unchangedPerception.safeParse(row).success)
              : proposal.keep,
            requires: proposal.requires,
            commands: proposal.commands,
          },
          accepted = acceptResidentNarration(target, capture, fiction, saved.responseDigest, at);
        memoryRequire(
          !accepted.held,
          "Resident activity held: " + accepted.rejected.map((row) => row.id + ": " + row.reason).join("; "),
        );
        if (input.catchup && proposal.encounter && accepted.episode) {
          encounterOutcome = {
            encounter: structuredClone(proposal.encounter),
            episodeId: accepted.episode.id,
            memoryVersionIds: [...accepted.episode.continuityVersionIds],
            skippedUpdates: accepted.rejected.length,
          };
        }
        next.continuity = target.continuity;
        if (input.context.perception) {
          const written = new Set(
            next.continuity.versions
              .filter((row) => row.createdRevision > state.continuity.revision && row.relationshipAnswer)
              .map(({ rootId }) => rootId),
          );
          for (const row of input.context.perception) {
            const resident = next.villagers.find(
              ({ characterId, incarnation }) => characterId === row.id && incarnation === row.incarnation,
            )!;
            if (
              unchanged.has(row.id) ||
              next.continuity.records.some(
                ({ id, owner }) => written.has(id) && owner?.id === row.id && owner.incarnation === row.incarnation,
              )
            )
              resident.perceptionAssessed = row.basis;
          }
        }
        next.episodes = target.episodes;
      }
      if (replayed) return;
      const now = new ZonedDate(villageNow(), state.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone);
      if (proposal.planWishId) {
        const wish = next.continuity.records.find((row) => row.id === proposal.planWishId);
        memoryRequire(
          wish?.owner &&
            capture.context.supplied.some((target) => target.id === wish.id && target.recordRevision === wish.revision),
          "meetup Wish changed",
        );
      }
      const intent = proposal.intent;
      const sent = intent && "invite" in intent ? intent : undefined;
      const by = opportunity.actorIds[0]!;
      const first = input.context.plans.find((p) => p.id === sent?.invite);
      const to = first?.actors.find((a) => a.id !== by)?.id;
      const residentName = (id: string) => next.villagers.find((p) => p.characterId === id)!.cardSnapshot.name;
      if (sent && to && first) {
        const offers = input.context.plans
          .filter((p) => p.id === first.id || p.id === sent.alternative)
          .sort((a, b) => Number(b.id === first.id) - Number(a.id === first.id));
        const live = offers.filter((p) => socialPlanValid(next, p, now));
        const note = { id: opportunity.id, by, to, offers: live, activity: sent.activity };
        const pending = (next.residentPlans.invitations ?? []).filter((n) =>
          n.offers.some((p) => socialPlanValid(next, p, now)),
        );
        // Sending does not grant consent or reserve either calendar.
        if (live.length) next.residentPlans.invitations = [...pending, note];
        const slot = live[0] ?? first;
        const place = next.venues.find((v) => v.id === slot.venueId)?.name;
        const when = (m: number) => String(Math.floor(m / 60)).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0");
        retainNativeFact(
          next,
          {
            id: opportunity.id + ":invitation",
            kind: "meeting",
            targetId: slot.id,
            revision: 1,
            text:
              residentName(by) +
              " privately invited " +
              residentName(to) +
              " to meet at " +
              place +
              " on " +
              slot.dateKey +
              " from " +
              when(slot.startMinute) +
              " to " +
              when(slot.endMinute) +
              ". " +
              sent.activity +
              (live.length ? "" : " The time passed before an answer."),
            witnesses: [by, to],
            observedBy: [by, to],
          },
          at,
          { about: [by, to], current: false },
        );
      }
      if (input.context.personal?.reply) {
        next.residentPlans.invitations = next.residentPlans.invitations?.filter(
          (n) => n.id !== input.context.personal!.reply!.id,
        );
      }
      const invite = proposal.invitation;
      const selectedId = invite
        ? invite.answer === "counter"
          ? invite.alternative
          : invite.answer === "accept"
            ? invite.offer
            : undefined
        : proposal.planId;
      acceptSocialPlan(next, input.context.plans, selectedId, now, proposal.planWishId, job?.simulation);
      if (invite) {
        const ids = [invite.by, invite.to],
          plan = input.context.plans.find((p) => p.id === (selectedId ?? invite.offer))!;
        const names = ids.map(residentName);
        const venue = next.venues.find((row) => row.id === plan.venueId)!;
        const time = (minute: number) =>
          String(Math.floor(minute / 60)).padStart(2, "0") + ":" + String(minute % 60).padStart(2, "0");
        retainNativeFact(
          next,
          {
            id: opportunity.id + ":invitation",
            kind: "meeting",
            targetId: plan.id,
            revision: 1,
            text:
              names[0] +
              " privately invited " +
              names[1] +
              " to meet. " +
              (invite.answer === "decline"
                ? names[1] + " declined."
                : invite.answer === "counter"
                  ? "They agreed on a different slot."
                  : "They agreed.") +
              " " +
              venue.name +
              ", " +
              plan.dateKey +
              " " +
              time(plan.startMinute) +
              " to " +
              time(plan.endMinute) +
              "." +
              (input.context.personal?.reply ? " " + input.context.personal.reply.activity : ""),
            witnesses: ids,
            observedBy: ids,
          },
          at,
          { about: ids, current: false },
        );
      }
      if (input.socialPlan) {
        memoryRequire(!!proposal.encounter, "due encounter must preserve its accepted plan");
        completeSocialPlan(
          next,
          input.socialPlan,
          opportunity.actorIds,
          opportunity.venueId,
          opportunity.zoneId!,
          new ZonedDate(capture.context.at, state.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone),
        );
      }
      for (const request of proposal.housingRequests) {
        const venue = next.venues.find((row) => row.id === request.venueId);
        memoryRequire(
          venue &&
            !venue.occupancy.playerHome &&
            !venueResidentIds(venue).length &&
            venueZones(venue).some((zone) => zone.kind !== "exterior") &&
            !next.residences.some(
              (row) =>
                row.status !== "current" &&
                (row.characterId === request.characterId || row.proposedVenueId === venue.id),
            ),
          "housing destination changed",
        );
        const residence = residenceProposal(
            next,
            request.characterId,
            venue,
            "villager",
            capture.context.at,
            "",
            opportunity.id + ":" + request.characterId,
          ),
          index = next.residences.findIndex((row) => row.characterId === request.characterId);
        if (index < 0) next.residences.push(residence);
        else next.residences[index] = residence;
      }
      next.lastPlanningDate = next.lastPlanningDate < input.dateKey ? input.dateKey : next.lastPlanningDate;
      next.planningUsage = {
        dateKey: input.dateKey,
        count: (next.planningUsage.dateKey === input.dateKey ? next.planningUsage.count : 0) + 1,
      };
      if (
        !input.context.perception ||
        input.catchup ||
        input.context.perception.some((row) =>
          next.villagers.some(
            (resident) => resident.characterId === row.id && resident.perceptionAssessed === row.basis,
          ),
        )
      )
        next.processedActionIds = [...next.processedActionIds, opportunity.id].slice(-256);
      if (input.catchup) {
        const tracking = next.returnCatchup,
          record = tracking?.batch?.records?.find((row) => row.opportunityId === opportunity.id);
        memoryRequire(
          tracking?.capture && tracking.batch?.id === input.catchup.batchId && record,
          "historical resident record changed",
        );
        record.outcome =
          opportunity.kind === "relationship"
            ? { relationshipBlurbs: next.continuity.versions.length - state.continuity.versions.length }
            : (encounterOutcome ?? structuredClone(proposal));
        record.status = "settled";
        advanceReturnEvidence(tracking.capture, next, matchingReturnEvidence(tracking.capture, state));
      }
      if (next.villageLife || job?.simulation) {
        next.eventAttempts ??= emptyEventAttempts();
        const history = next.eventAttempts.decisions ?? [];
        const decision = sent
          ? "Sent an invitation"
          : intent && "visit" in intent
            ? "Planned a personal outing"
            : intent && "thought" in intent && intent.wish
              ? "Pursued a Wish"
              : invite
                ? invite.answer === "decline"
                  ? "Declined the invitation"
                  : invite.answer === "counter"
                    ? "Agreed to a counteroffer"
                    : "Accepted the invitation"
                : proposal.reflection
                  ? "Considered a private intention"
                  : proposal.encounter
                    ? "Shared an encounter"
                    : proposal.mail
                      ? "Wrote a letter"
                      : proposal.discovery
                        ? "Noticed something"
                        : input.context.perception
                          ? "Considered a relationship"
                          : "No change";
        const people =
          sent && to
            ? [by, to]
            : proposal.reflection && !invite
              ? [proposal.reflection.actorId]
              : proposal.mail
                ? [proposal.mail.senderId]
                : invite
                  ? [invite.by, invite.to]
                  : opportunity.actorIds;
        next.eventAttempts.decisions = [
          ...history,
          {
            ...(job?.simulationId ? { simulationId: job.simulationId } : {}),
            ...(input.context.personal && !input.context.personal.reply
              ? { invitationOffered: input.context.plans.some((p) => p.kind === "meeting") }
              : {}),
            at: opportunity.endsAt,
            kind: input.context.personal?.reply
              ? "Invitation reply"
              : opportunity.id.startsWith("initiative-")
                ? "Free time"
                : opportunity.id.endsWith("encounter")
                  ? "Planned meeting"
                  : opportunity.kind,
            people,
            source: plannerSource(
              state,
              next,
              opportunity.id,
              people,
              proposal.housingRequests.map((row) => row.venueId),
              selectedId,
            ),
            result: decision,
            updates: Math.max(0, next.continuity.revision - state.continuity.revision),
            historical: !!input.catchup,
          },
        ].slice(-256);
      }
      Object.assign(state, next);
    },
    afterApply: async (raw) => {
      const input = readResidentPlanningInput(raw);
      if (input.catchup) await ports.afterCatchup?.(input);
    },
    afterFailure: async (raw) => {
      const input = readResidentPlanningInput(raw);
      if (input.catchup) await ports.afterCatchupFailure?.(input);
    },
  };
  async function settleAttendance(now: Date): Promise<void> {
    if (!ports.mutateVillageState) return;
    const state = await ports.readVillageState();
    if (
      !state.residentPlans.plans.some(
        (plan) =>
          plan.followThrough &&
          plan.status === "planned" &&
          (state.villageLife || socialContinuationValid(state, plan.id, plan, now)),
      )
    )
      return;
    const mutate = ports.mutateVillageState;
    const settle = async () => {
      // A live Scene may own positions that the Agenda cannot establish.
      if (!ports.attendanceScene && (await ports.hasActiveScene?.())) return;
      const scene = (await ports.attendanceScene?.()) ?? null;
      await mutate(
        (current) => {
          const at = villageNow();
          if (current.seed !== state.seed || current.setupAt !== state.setupAt || calendarReplay(current, at)) return;
          recordSocialAttendance(current, at, absentPlayerConflicts(current, scene, at));
          if (
            current.villageLife &&
            (!current.returnCatchup?.batch || ["completed", "cancelled"].includes(current.returnCatchup.batch.status))
          )
            settleElapsedMeetups(current, current.returnCatchup?.capture, at, scene);
        },
        { memories: true },
      );
    };
    await (ports.withSceneNavigation ? ports.withSceneNavigation(settle) : settle());
  }
  return { reconcile, settleAttendance, queueReturnOpportunity, handler };
}
