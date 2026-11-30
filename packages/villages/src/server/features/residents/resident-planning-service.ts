import { ZonedDate } from "../../../shared/helpers/zoned-date.js";
import { villageNow } from "../../adapters/time/clock-gate.js";
import { calendarReplay } from "../../domain/rules/clock-state.js";
import type { Handler } from "../../domain/models/background-model.js";
import { readSavedBackgroundCheckpoint } from "../../adapters/operations/background-context.js";
import type { CapabilityLanguageModelCompletion } from "@marinara-engine/shared";
import type { ResidentPlanningOpportunity, ReturnCatchupCapture, VillageState } from "../../domain/models/world.js";
import { continuityActor } from "../../domain/rules/continuity-actors.js";
import { activityMoments, keepsakeAvailable, type ActivityMoment } from "../../domain/rules/activity-followup.js";
import { backgroundRevision } from "../../domain/rules/background-revision.js";
import { dueRelationshipAnswers, perceptionPrompt } from "../../domain/rules/continuity-library.js";
import { activityDate, eventAttemptAvailable } from "../../domain/rules/event-attempts.js";
import { extractModelJsonObject } from "../../domain/rules/json-reply.js";
import { acceptActivityLetter, acceptResidentLetter } from "../../domain/rules/mail-delivery.js";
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
import { liveSceneEncounterConflicts, sameSceneRoutine } from "../../domain/rules/scene-attendance.js";
import { sceneAccessContext } from "../../domain/rules/venue-contact.js";
import {
  acceptSocialPlan,
  completeSocialPlan,
  recordSocialAttendance,
  socialContinuationValid,
  socialPlanCandidates,
} from "../../domain/rules/social-rules.js";
import { venueZones } from "../../domain/rules/venue-zones.js";
import { venueResidentIds } from "../../domain/rules/venue-model.js";
import {
  assembleVenueWritingMessages,
  fitVenueWritingMessages,
  venueCardProfile,
} from "../../domain/rules/venue-writing.js";
import { deriveVillageMoment } from "../../domain/rules/village-clock.js";
import { readPlayerIdentity } from "../../domain/rules/village-projections.js";
import { completionFailure, WorkFailureError } from "../../domain/rules/work-failure.js";

export type ResidentPlanningPorts = {
  activeVenueSession: () => Promise<import("../../domain/models/scene-model.js").VenueScene | null>;
  afterCatchup?: (input: unknown) => Promise<void>;
  afterCatchupFailure?: (input: unknown) => Promise<void>;
  readVillageState: typeof import("../world/village-store.js").readVillageState;
  mutateVillageState?: typeof import("../world/village-store.js").mutateVillageState;
  withSceneNavigation?<T>(work: () => Promise<T>): Promise<T>;
  hasActiveScene?: () => Promise<boolean>;
  readEffectiveVillagerCard: typeof import("../../adapters/engine/catalog.js").readEffectiveVillagerCard;
  queueBackgroundJob: typeof import("../../jobs/background-work.js").queueBackgroundJob;
  backgroundJobSnapshot: typeof import("../../jobs/background-work.js").backgroundJobSnapshot;
  villagesLanguageModels: typeof import("../../adapters/models/language-models.js").villagesLanguageModels;
  villagesConnectionIdFor: typeof import("../settings/connections.js").villagesConnectionIdFor;
  completeWithRoom: typeof import("../generation/model-requests.js").completeWithRoom;
};

function admittedActivityMoments(context: ResidentPlanningContext) {
  const moments = context.activity?.moments;
  return moments?.every((moment): moment is ActivityMoment => "episodeId" in moment) ? moments : undefined;
}

const planningCheckpoint = (input: ResidentPlanningInput) =>
  "resident-planning:gm:" + input.context.narration.opportunity.id;
function planningPromptFingerprint(context: ResidentPlanningContext) {
  const [instruction, prompt] = buildResidentPlanningMessages(context);
  return backgroundRevision(
    assembleVenueWritingMessages([{ text: String(instruction.content) }], String(prompt.content)),
  );
}

function readPlanningReply(
  completion: CapabilityLanguageModelCompletion,
  context: ResidentPlanningContext,
  scoped: boolean,
) {
  const payload = extractModelJsonObject(completion);
  memoryRequire(
    payload && !completionFailure(completion, "resident-planning", 4096),
    "saved resident response is incomplete",
  );
  const proposal = readResidentPlanningProposal(payload, context);
  const admitted = admittedActivityMoments(context);
  memoryRequire(!scoped || !proposal.mail || !!admitted, "Only a witnessed Activity can start a new autonomous letter");
  memoryRequire(!admitted || scoped, "Activity letter lost its exact dispatched prompt");
  return {
    proposal,
    responseDigest: memoryHash(completion.content),
    ...(admitted ? { activityPrompt: planningPromptFingerprint(context) } : {}),
  };
}

/** One captured GM choice and its native/continuity consequences share the job's Village CAS. */
export function createResidentPlanning(ports: ResidentPlanningPorts) {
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
  function contextFor(
    state: VillageState,
    opportunity: ResidentPlanningOpportunity,
    catchup = false,
  ): ResidentPlanningContext {
    const now = new ZonedDate(opportunity.endsAt, state.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone),
      moment = deriveVillageMoment({
        foundedAt: state.foundedAt,
        environment: state.narrative,
        seed: state.seed,
        timeZone: state.timeZone || undefined,
        now,
      }),
      narration = captureResidentNarration(state, opportunity, catchup),
      limited = catchup || opportunity.kind === "relationship" || opportunity.kind === "activity",
      perception = opportunity.kind === "relationship" ? perceptionPrompt(state, opportunity.actorIds) : [];
    return {
      format: 1,
      ...(catchup ? { catchup: true as const } : {}),
      village: state.name,
      setting: villageCurrentSetting(state),
      playerBackground: state.playerBackground,
      playerPersonaName: readPlayerIdentity(state).name,
      moment,
      environment: { weather: moment.weather },
      residents: opportunity.actorIds.map((id) => {
        const resident = state.villagers.find((row) => row.characterId === id)!,
          card = ports.readEffectiveVillagerCard(resident);
        return {
          characterId: id,
          name: card.name,
          profile: venueCardProfile(card, readPlayerIdentity(state).name),
        };
      }),
      housing: limited
        ? []
        : opportunity.actorIds
            .filter((id) => !state.residences.some((row) => row.characterId === id && row.status !== "current"))
            .map((characterId) => ({
              characterId,
              destinations: state.venues
                .filter(
                  (venue) =>
                    venue.constructionStatus !== "worksite" &&
                    !venue.occupancy.playerHome &&
                    !venueResidentIds(venue).length &&
                    venueZones(venue).some((zone) => zone.kind !== "exterior") &&
                    !state.residences.some(
                      (row) => row.proposedVenueId === venue.id && ["pending", "moving"].includes(row.status),
                    ),
                )
                .map(({ id, name }) => ({ id, name })),
            })),
      plans: limited ? [] : socialPlanCandidates(state, now, opportunity.actorIds),
      ...(perception.length ? { perception } : {}),
      narration,
    };
  }
  function assertCurrent(state: VillageState, input: ResidentPlanningInput) {
    const { context, catchup } = input,
      opportunity = context.narration.opportunity,
      relationship = opportunity.kind === "relationship";
    memoryRequire(
      relationship ||
        ((!!context.activity || context.setting === villageCurrentSetting(state)) &&
          (!!catchup || state.backgroundPace !== "off")),
      "resident planning setting or pace changed",
    );
    if (context.activity) {
      const activity = state.residentPlans.activities?.[opportunity.id];
      const resident = context.narration.actors[0];
      const current =
        activity?.outcome === "pending" &&
        activity.resident.id === resident.id &&
        activity.resident.incarnation === resident.incarnation &&
        activity.playerIncarnation === continuityActor(state, "player")?.incarnation &&
        (activity.purpose ?? "") === (context.activity.purpose ?? "") &&
        (() => {
          const admitted = admittedActivityMoments(context);
          const current = activityMoments(state, activity, admitted);
          return (
            memoryHash(admitted ? current : current.map(({ id, text }) => ({ id, text }))) ===
            memoryHash(context.activity!.moments)
          );
        })();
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
      assertResidentNarrationCurrent(state, context.narration);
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
    if (state.backgroundPace === "off" || context.setting !== villageCurrentSetting(state)) return false;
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
  async function reconcile(now: Date, dueOnly = false): Promise<boolean | void> {
    const state = await ports.readVillageState({ memories: true }),
      dateKey = activityDate(state, now),
      allowance = planningAllowance(state.backgroundPace, state.seed, dateKey);
    if (state.opening?.stage === "gathering" || !allowance || !eventAttemptAvailable(state, dateKey, now.getTime()))
      return;
    const moment = deriveVillageMoment({
        foundedAt: state.foundedAt,
        environment: state.narrative,
        seed: state.seed,
        timeZone: state.timeZone || undefined,
        now,
      }),
      conflicts = absentPlayerConflicts(state, await ports.activeVenueSession(), now),
      due = state.residentPlans.plans.find(
        (plan) =>
          !plan.followThrough &&
          plan.status === "planned" &&
          plan.kind === "meeting" &&
          !plan.actors.some((actor) => conflicts.has(actor.id)) &&
          socialContinuationValid(state, plan.id, plan, now) &&
          plan.dateKey === dateKey &&
          plan.startMinute <= moment.minuteOfDay &&
          plan.endMinute > moment.minuteOfDay,
      );
    const catchupStatus = state.returnCatchup?.batch?.status;
    const used = state.eventAttempts?.attempts.filter((row) => row.date === dateKey).length || 0;
    const pendingPerception =
      !due && !dueOnly && (!catchupStatus || ["completed", "cancelled"].includes(catchupStatus))
        ? perceptionPrompt(
            state,
            state.villagers.map(({ characterId }) => characterId),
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
      for (const row of Object.values(state.residentPlans.activities ?? {}).toReversed()) {
        if (
          row.outcome !== "pending" ||
          now.getTime() - Date.parse(row.endedAt) > 86_400_000 ||
          conflicts.has(row.resident.id) ||
          !activityMoments(state, row).length
        )
          continue;
        const work = await ports.backgroundJobSnapshot("resident-planning", "activity:" + row.id);
        if (work?.seed === state.seed && ["queued", "running", "failed", "interrupted", "paused"].includes(work.status))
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
          id: due.id + ":encounter",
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
          : residentPlanningOpportunity(state, moment, state.simulatedThrough, conflicts);
    if (!opportunity || state.processedActionIds.includes(opportunity.id)) return;
    const context = contextFor(state, opportunity);
    if (followup)
      context.activity = {
        ...(followup.purpose ? { purpose: followup.purpose } : {}),
        ...(keepsakeAvailable(state, followup, now.toISOString()) ? {} : { recentKeepsake: true as const }),
        moments: activityMoments(state, followup),
      };
    if (due) context.plans = [];
    const input = readResidentPlanningInput({
      format: 1,
      context,
      dateKey,
      reviewBasis: state.eventAttempts?.lastAttemptAt || "",
      ...(due ? { socialPlan: due } : {}),
    });
    await ports.queueBackgroundJob({
      kind: "resident-planning",
      subjectId,
      seed: state.seed,
      revision: dateKey + ":" + used,
      finite: false,
      label: refresh ? "Relationship blurbs" : followup ? "Activity follow-up" : "Resident activity",
      automaticDate: dateKey,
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
    const context = contextFor(source, opportunity, !relationship && !followup);
    if (followup) {
      const activity = state.residentPlans.activities?.[opportunity.id];
      const prior = await ports.backgroundJobSnapshot("resident-planning", "activity:" + opportunity.id);
      const moments = activity && activityMoments(state, activity);
      if (prior?.seed === state.seed)
        throw new ReturnOpportunityUnavailable("This follow-up already has its own saved request.");
      if (!activity || activity.outcome !== "pending" || !moments?.length)
        throw new ReturnOpportunityUnavailable("The Activity’s witnessed moments are unavailable.");
      context.activity = {
        ...(activity.purpose ? { purpose: activity.purpose } : {}),
        ...(keepsakeAvailable(state, activity, opportunity.endsAt) ? {} : { recentKeepsake: true as const }),
        moments,
      };
    }
    const input = readResidentPlanningInput({
      format: 1,
      context,
      dateKey: batch.budgetDate,
      catchup: { batchId, captureRevision: returnCaptureRevision(capture), until: batch.until!, world: capture.world },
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
  const handler: Handler = {
    authority: "raw",
    reserve(state, raw) {
      const input = readResidentPlanningInput(raw);
      memoryRequire(
        input.reviewBasis === undefined || input.reviewBasis === (state.eventAttempts?.lastAttemptAt || ""),
        "automatic activity opportunity was already used",
      );
    },
    async generate(raw) {
      const input = readResidentPlanningInput(raw),
        key = planningCheckpoint(input);
      const prior = readSavedBackgroundCheckpoint(key);
      if (prior) return readPlanningReply(prior, input.context, false);
      const checkpoint = key + ":scoped";
      const replay = readSavedBackgroundCheckpoint(checkpoint, planningPromptFingerprint(input.context));
      if (replay) return readPlanningReply(replay, input.context, true);
      memoryRequire(
        !input.context.activity || admittedActivityMoments(input.context),
        "The saved Activity has no exact witnessed excerpts.",
      );
      const state = await ports.readVillageState({ memories: true }),
        relationship = input.context.narration.opportunity.kind === "relationship";
      if (!input.context.perception || input.catchup) assertCurrent(state, input);
      if (relationship && (!input.context.perception || input.catchup))
        memoryRequire(relationshipContextCurrent(state, input.context), "relationship refresh context changed");
      const active = await ports.activeVenueSession(),
        conflicts = absentPlayerConflicts(state, active, new Date(input.context.narration.context.at));
      const overlapsScene = !relationship && input.context.narration.actors.some((actor) => conflicts.has(actor.id));
      if (input.catchup && overlapsScene) throw new ReturnOpportunityUnavailable("The resident entered a live Scene.");
      memoryRequire(!overlapsScene, "resident entered a live Scene");
      const model = await ports.villagesLanguageModels().resolveForRequest({
          connectionId: await ports.villagesConnectionIdFor(relationship ? "narration" : "system"),
        }),
        messages = buildResidentPlanningMessages(input.context),
        output = 4096,
        fitted = fitVenueWritingMessages(
          model,
          [{ text: String(messages[0].content) }],
          String(messages[1].content),
          Math.min(model.maxOutputTokens ?? output, output),
          relationship ? "Narration" : "System",
        ),
        completion = await ports.completeWithRoom(model, fitted.messages, fitted.maxTokens ?? output, {
          responseFormat: { type: "json_object" },
          checkpointId: checkpoint,
          beforeBackgroundDispatch: async () => {
            const latest = await ports.readVillageState({ memories: true });
            if (!input.context.perception || input.catchup) assertCurrent(latest, input);
            if (relationship && (!input.context.perception || input.catchup))
              memoryRequire(relationshipContextCurrent(latest, input.context), "relationship refresh context changed");
            const conflicts = absentPlayerConflicts(
              latest,
              await ports.activeVenueSession(),
              new Date(input.context.narration.context.at),
            );
            const overlapsScene =
              !relationship && input.context.narration.actors.some((actor) => conflicts.has(actor.id));
            if (input.catchup && overlapsScene)
              throw new ReturnOpportunityUnavailable("The resident entered a live Scene.");
            memoryRequire(!overlapsScene, "resident entered a live Scene");
          },
          usagePurpose: "background",
          temperature: 0.85,
        }),
        payload = extractModelJsonObject(completion),
        failure = completionFailure(completion, "resident-planning", fitted.maxTokens ?? output);
      if (!payload || failure)
        throw new WorkFailureError({
          ...failure,
          cause: failure?.cause ?? "invalid_json",
          stage: "resident-planning",
          message: failure?.message ?? "Resident activity returned no usable result. Retry unfinished work explicitly.",
          responseDiagnostics: responseDiagnostics(model, completion, fitted.maxTokens ?? output, payload),
        });
      try {
        return readPlanningReply(completion, input.context, true);
      } catch (error) {
        throw new WorkFailureError({
          cause: "missing_result",
          stage: "resident-planning",
          message: String(error).slice(0, 2000),
          responseDiagnostics: responseDiagnostics(model, completion, fitted.maxTokens ?? output, payload),
        });
      }
    },
    recoverSavedResult(raw, steps) {
      const input = readResidentPlanningInput(raw),
        key = planningCheckpoint(input),
        saved = steps.filter(
          (step) => step.status === "completed" && (step.key === key || step.key === key + ":scoped"),
        );
      memoryRequire(saved.length === 1 && saved[0].response, "resident activity needs its exact saved GM response");
      const scoped = saved[0].key === key + ":scoped";
      if (scoped)
        memoryRequire(
          saved[0].fingerprint === planningPromptFingerprint(input.context),
          "Activity letter lost its exact dispatched prompt",
        );
      return readPlanningReply(saved[0].response, input.context, scoped);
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
    apply(state, raw, saved) {
      const input = readResidentPlanningInput(raw),
        proposal = readResidentPlanningProposal(saved.proposal, input.context),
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
      if (proposal.mail) {
        const from = continuityActor(next, proposal.mail.senderId)!,
          to = continuityActor(next, "player")!;
        const letterId = "resident-mail-" + memoryHash([state.seed, opportunity.id]).slice(0, 32);
        const mail = { id: letterId, at: capture.context.at, from, to };
        const admitted = admittedActivityMoments(input.context);
        const activity = next.residentPlans.activities?.[opportunity.id];
        const keepsake = activity && keepsakeAvailable(next, activity, at) ? proposal.mail.keepsake : undefined;
        if (admitted) {
          memoryRequire(
            saved.activityPrompt === planningPromptFingerprint(input.context),
            "Activity letter lost its exact dispatched prompt",
          );
          acceptActivityLetter(
            next,
            capture.context,
            mail,
            proposal.mail.text,
            opportunity.id,
            admitted,
            keepsake?.moment,
            saved.responseDigest,
            at,
          );
        } else
          acceptResidentLetter(
            next,
            capture.context,
            mail,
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
        if (activity) {
          activity.outcome = "letter";
          if (keepsake) activity.keepsake = { letterId, ...keepsake };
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
      acceptSocialPlan(next, input.context.plans, proposal.planId, now, proposal.planWishId);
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
            venue.constructionStatus !== "worksite" &&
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
            : structuredClone(proposal);
        record.status = "settled";
        advanceReturnEvidence(tracking.capture, next, matchingReturnEvidence(tracking.capture, state));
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
        (plan) => plan.followThrough && socialContinuationValid(state, plan.id, plan, now),
      )
    )
      return;
    const mutate = ports.mutateVillageState;
    const settle = async () => {
      // A live Scene may own positions that the Agenda cannot establish.
      if (await ports.hasActiveScene?.()) return;
      await mutate(
        (current) => {
          const at = villageNow();
          if (current.seed !== state.seed || current.setupAt !== state.setupAt || calendarReplay(current, at)) return;
          recordSocialAttendance(current, at, new Set());
        },
        { memories: true },
      );
    };
    await (ports.withSceneNavigation ? ports.withSceneNavigation(settle) : settle());
  }
  return { reconcile, settleAttendance, queueReturnOpportunity, handler };
}
