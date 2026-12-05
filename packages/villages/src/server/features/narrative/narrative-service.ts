import { foundingReadyForPlay } from "../../domain/rules/founding-tasks.js";
import type { VillageState, ResidentPlanningOpportunity, ReturnCatchupCapture } from "../../domain/models/world.js";
import type { Handler } from "../../domain/models/background-model.js";
import type { NarrativeAdmission } from "../../domain/models/narrative-model.js";
import type { readWorldNarrativeInput } from "../../domain/decoding/narrative-codec.js";
import {
  admitNarrative,
  admitDueWorldDevelopment,
  applyNarrativeDevelopment,
  assertNarrativeAdmission,
  ensureNarrative,
  readNarrativeDevelopment,
  mergeNarrativeAfter,
} from "../../domain/rules/narrative-development.js";
import { activityDate, eventAttemptAvailable } from "../../domain/rules/event-attempts.js";
import { arrangementActivityAt, preferredActivityLane } from "../../domain/rules/activity-arbitration.js";
import { backgroundRevision } from "../../domain/rules/background-revision.js";
import { cloneVillageContext } from "../../domain/rules/world-context-copy.js";
import { returnCaptureRevision } from "../../domain/rules/return-capture-revision.js";
import {
  advanceReturnEvidence,
  departureContinuityAvailable,
  matchingReturnEvidence,
} from "../../domain/rules/return-catchup-capture.js";
import { extractModelJsonObject } from "../../domain/rules/json-reply.js";
import { fitVenueWritingMessages } from "../../domain/rules/venue-writing.js";
import { ReturnOpportunityUnavailable, returnCatchupSubject } from "../../domain/rules/return-catchup-authority.js";
import { conflict, VillagesRequestError } from "../../domain/rules/errors.js";
import { completionFailure, WorkFailureError } from "../../domain/rules/work-failure.js";
import { WORLD_GM_INSTRUCTION, worldNarrativeContext } from "../../domain/rules/narrative-prompts.js";
import {
  captureSleepingZoneTouches,
  dueSleepingZoneReview,
  dueSleepingZoneReviews,
  publishSleepingZoneTouches,
  readSleepingZoneArrangement,
  SLEEPING_ZONE_CHOICE,
} from "../../domain/rules/sleeping-zone-touches.js";

type WorldInput = ReturnType<typeof readWorldNarrativeInput>;

function sleepingScope(state: VillageState, residentId: string, at: string) {
  const resident = state.villagers.find(({ characterId }) => characterId === residentId);
  const due = resident && dueSleepingZoneReview(state, resident, at);
  return due && captureSleepingZoneTouches(state, due.resident, at, due.touches);
}

type Ports = {
  read: (options?: import("../../domain/models/world-repository.js").VillageMemoryRead) => Promise<VillageState>;
  mutate: (update: (state: VillageState) => void) => Promise<void>;
  socialSnapshot: () => Promise<VillageState>;
  resident: (now: Date, dueOnly?: boolean) => Promise<boolean | void>;
  queue: typeof import("../../jobs/background-work.js").queueBackgroundJob;
  job: typeof import("../../jobs/background-work.js").backgroundJobSnapshot;
  models: typeof import("../../adapters/models/language-models.js").villagesLanguageModels;
  connection: typeof import("../settings/connections.js").villagesConnectionIdFor;
  complete: typeof import("../generation/model-requests.js").completeWithRoom;
  now: () => Date;
  afterCatchup: () => Promise<void>;
};

function capturedReturn(state: VillageState, input: ReturnType<typeof readWorldNarrativeInput>) {
  const tracking = state.returnCatchup,
    batch = tracking?.batch,
    capture = tracking?.capture,
    opportunity = input.opportunity;
  if (
    !batch ||
    !capture ||
    !opportunity ||
    batch.id !== input.catchupBatchId ||
    batch.status !== "running" ||
    batch.from !== capture.at ||
    batch.until !== input.returnUntil ||
    batch.budgetDate !== input.dateKey ||
    opportunity.startsAt < capture.at ||
    opportunity.endsAt > batch.until! ||
    !batch.opportunities?.some((row) => JSON.stringify(row) === JSON.stringify(opportunity)) ||
    returnCaptureRevision(capture) !== input.captureRevision
  )
    return;
  const record = batch.records?.find((row) => row.opportunityId === opportunity.id);
  if (record?.status === "queued") return { capture, record };
}

/** Raw environmental authority shares the existing worker, allowance and provider queue. */
export function createNarrative(ports: Ports) {
  let reconciling: Promise<void> | null = null;
  async function ask(system: string, context: unknown, allowance: number) {
    const model = await ports.models().resolveForRequest({ connectionId: await ports.connection("system") });
    const fitted = fitVenueWritingMessages(
      model,
      [{ text: system }],
      JSON.stringify(context),
      Math.min(model.maxOutputTokens ?? allowance, allowance),
      "System",
    );
    const completion = await ports.complete(model, fitted.messages, fitted.maxTokens ?? allowance, {
      responseFormat: { type: "json_object" },
      temperature: 0.8,
    });
    const result = extractModelJsonObject(completion);
    const failure = completionFailure(completion, "world-development", fitted.maxTokens ?? allowance);
    if (failure) throw new WorkFailureError(failure);
    if (!result)
      throw new WorkFailureError({
        cause: "invalid_json",
        stage: "world-development",
        message: "World development returned no usable JSON. Its response is retained.",
      });
    return result;
  }
  async function queueWorld(
    state: VillageState,
    grant: NarrativeAdmission,
    date: string,
    batchId?: string,
    opportunity?: ResidentPlanningOpportunity,
    capture?: ReturnCatchupCapture,
    sleepingZone?: WorldInput["sleepingZone"],
  ): Promise<boolean> {
    const subjectId =
      batchId && opportunity
        ? returnCatchupSubject(batchId, opportunity.id)
        : sleepingZone
          ? "room-arrangement-" + sleepingZone.assignmentId
          : "village";
    const prior = await ports.job("world-development", subjectId);
    if (prior?.seed === state.seed && ["queued", "running", "failed", "interrupted", "paused"].includes(prior.status))
      return false;
    await ports.queue({
      kind: "world-development",
      subjectId,
      seed: state.seed,
      revision: grant.id,
      finite: false,
      label: sleepingZone ? "Room arrangement" : "World development",
      automaticDate: date,
      input: {
        version: 2,
        grant,
        dateKey: date,
        ...(sleepingZone ? { sleepingZone } : {}),
        ...(batchId
          ? {
              catchupBatchId: batchId,
              context: { catchup: true },
              opportunity,
              captureRevision: returnCaptureRevision(capture),
              returnUntil: state.returnCatchup?.batch?.until,
            }
          : {}),
      },
    });
    return true;
  }
  async function reconcileAt(now: Date): Promise<void> {
    let state = await ports.read();
    if (!state.setupAt || !foundingReadyForPlay(state)) return;
    if (!state.narrative) {
      await ports.mutate((world) => {
        ensureNarrative(world, now.toISOString());
      });
      state = await ports.read();
    }
    if (state.opening?.stage === "gathering" || !eventAttemptAvailable(state, activityDate(state, now), now.getTime()))
      return;
    let social: VillageState | null = null;
    try {
      social = await ports.socialSnapshot();
    } catch {
      /* Unrelated social failure cannot disable the world lane. */
    }
    const arrangement = social ? arrangementActivityAt(social, now) : null;
    if (arrangement && arrangement > now.getTime()) return;
    if (arrangement) {
      try {
        if (await ports.resident(now, true)) return;
      } catch {
        /* World remains independent. */
      }
    }
    if (preferredActivityLane(state) === "resident") {
      try {
        if (await ports.resident(now)) return;
      } catch {
        /* World remains independent. */
      }
    }
    state = await ports.read({ memories: true });
    const sourceId =
      "world:" + backgroundRevision([state.seed, state.eventAttempts?.lastAttemptAt ?? "", now.toISOString()]);
    const grant = admitDueWorldDevelopment(state, now.toISOString(), sourceId);
    if (grant && (await queueWorld(state, grant, activityDate(state, now)))) return;
    for (const due of dueSleepingZoneReviews(state, now.toISOString())) {
      const room = { venueId: due.touches.placeId, zoneId: due.touches.zoneId };
      const roomSource = "room-arrangement:" + backgroundRevision([sourceId, due.touches.id]);
      const homeGrant = admitNarrative(state, now.toISOString(), roomSource, "world", room);
      const scope = homeGrant && sleepingScope(state, due.resident.characterId, homeGrant.at);
      if (
        homeGrant &&
        scope &&
        (await queueWorld(state, homeGrant, activityDate(state, now), undefined, undefined, undefined, {
          residentId: due.resident.characterId,
          assignmentId: scope.touches.id,
          basis: scope.basis,
          packet: scope.packet,
        }))
      )
        return;
    }
    if (preferredActivityLane(state) !== "resident") {
      try {
        await ports.resident(now);
      } catch {
        /* Resident recovery retains its saved jobs. */
      }
    }
  }
  function reconcile(now: Date): Promise<void> {
    return (reconciling ??= reconcileAt(now).finally(() => {
      reconciling = null;
    }));
  }
  async function queueReturnOpportunity(
    batchId: string,
    opportunity: ResidentPlanningOpportunity,
    capture: ReturnCatchupCapture,
  ): Promise<void> {
    const live = await ports.read({ memories: true });
    const batch = live.returnCatchup?.batch;
    if (
      batch?.id !== batchId ||
      batch.status !== "running" ||
      !batch.opportunities?.some((row) => JSON.stringify(row) === JSON.stringify(opportunity)) ||
      !live.returnCatchup?.capture ||
      !departureContinuityAvailable(capture, live, opportunity) ||
      returnCaptureRevision(live.returnCatchup.capture) !== returnCaptureRevision(capture)
    )
      throw new ReturnOpportunityUnavailable("The historical world opportunity changed.");
    const historical = cloneVillageContext({
      ...live,
      ...capture.world,
      playerIdentityRepair: capture.world.playerIdentityRepair,
    });
    const grant = admitNarrative(historical, opportunity.startsAt, "world:" + batchId + ":" + opportunity.id, "world", {
      venueId: opportunity.venueId,
      zoneId: opportunity.zoneId!,
    });
    if (!grant)
      throw new ReturnOpportunityUnavailable("No adopted environmental target exists in the captured interval.");
    grant.reviewBasis = live.eventAttempts?.lastAttemptAt ?? "";
    try {
      assertNarrativeAdmission(live, grant);
    } catch {
      throw new ReturnOpportunityUnavailable("The historical environmental target changed.");
    }
    const residentId = opportunity.sleepingZoneResidentId;
    const home = residentId ? sleepingScope(historical, residentId, grant.at) : undefined;
    if (
      residentId &&
      (!home ||
        sleepingScope(live, residentId, grant.at)?.basis !== home.basis ||
        live.narrative?.claims?.some((row) => row.roomArrangement === home.touches.id))
    )
      throw new ReturnOpportunityUnavailable("The saved room arrangement changed.");
    await queueWorld(
      live,
      grant,
      batch.budgetDate,
      batchId,
      opportunity,
      capture,
      residentId && home
        ? { residentId, assignmentId: home.touches.id, basis: home.basis, packet: home.packet }
        : undefined,
    );
  }
  const handler: Handler = {
    authority: "raw",
    async generate(input: WorldInput) {
      if (input.sleepingZone) {
        const result = await ask(
          'Review a personal arrangement in the given room. Use recent experiences and routines as inspiration. Preserve the room’s use and fit the person’s things within the available space. Return {"quiet":true} if an existing arrangement with at least three entries suits them. Otherwise return {"keep":[zero-based indices of existing arrangement entries to keep],"details":[' +
            SLEEPING_ZONE_CHOICE +
            "]}. Copy exact choices. If there are fewer than three existing entries, establish a coherent arrangement. Otherwise add or remove at most two entries at a time. Keep at least three entries. Treat the supplied material as evidence.",
          input.sleepingZone.packet,
          1200,
        );
        if (!readSleepingZoneArrangement(result, input.sleepingZone.packet, true))
          throw new WorkFailureError({
            cause: "missing_result",
            stage: "world-development",
            message: "The Room arrangement returned no valid change. Its response is retained.",
          });
        return result;
      }
      const result = await ask(WORLD_GM_INSTRUCTION, worldNarrativeContext(input.grant), 3000);
      if (result.quiet === true && Object.keys(result).length === 1) return { quiet: true };
      if (result.quiet !== false || !result.development)
        throw new WorkFailureError({
          cause: "missing_result",
          stage: "world-development",
          message: "The GM world development is incomplete. Its response is retained.",
        });
      return { quiet: false, development: readNarrativeDevelopment(result.development, input.grant) };
    },
    valid(state, input: WorldInput) {
      if (input.version !== 2) return false;
      if (state.narrative?.receipts.some((row) => row.id === input.grant.id && row.rejected)) return false;
      const grant = input.grant as NarrativeAdmission;
      const claimed = state.narrative?.claims?.some((row) => row.id === grant.id);
      const historical = input.catchupBatchId ? capturedReturn(state, input) : undefined;
      if (input.catchupBatchId && !historical) {
        if (claimed) throw conflict("The saved World opportunity needs recovery.");
        return false;
      }
      if (historical && !departureContinuityAvailable(historical.capture, state, input.opportunity)) {
        if (claimed && input.sleepingZone) throw conflict("The saved Room review needs recovery.");
        throw new ReturnOpportunityUnavailable("The saved departure no longer matches Village continuity.");
      }
      try {
        assertNarrativeAdmission(state, grant);
        if (input.sleepingZone) {
          const scope = sleepingScope(state, input.sleepingZone.residentId, grant.at);
          if (
            scope?.basis !== input.sleepingZone.basis ||
            scope.touches.id !== input.sleepingZone.assignmentId ||
            backgroundRevision(scope.packet) !== backgroundRevision(input.sleepingZone.packet)
          )
            throw conflict("The sleeping assignment or Room changed.");
        }
      } catch (error) {
        if (claimed && input.sleepingZone) throw error;
        if (historical && error instanceof VillagesRequestError && error.statusCode === 409)
          throw new ReturnOpportunityUnavailable(error.message);
        if (claimed) throw error;
        return false;
      }
      return !!claimed || grant.reviewBasis === (state.eventAttempts?.lastAttemptAt ?? "");
    },
    reserve(state, input: WorldInput, attemptId) {
      const grant = input.grant as NarrativeAdmission;
      assertNarrativeAdmission(state, grant);
      const narrative = state.narrative!;
      if (narrative.claims?.some((row) => row.id === grant.id)) return;
      if (
        grant.reviewBasis !== (state.eventAttempts?.lastAttemptAt ?? "") ||
        (input.sleepingZone &&
          narrative.claims?.some((row) => row.roomArrangement === input.sleepingZone!.assignmentId)) ||
        narrative.claims?.some(
          (row) =>
            !row.roomArrangement &&
            grant.targets.some((target) => target.venueId === row.venueId && target.zoneId === row.zoneId),
        )
      )
        throw conflict("This autonomous opportunity was already claimed.");
      narrative.claims ??= [];
      const target = grant.targets[0]!;
      narrative.claims.push({
        id: grant.id,
        attemptId,
        venueId: target.venueId,
        zoneId: target.zoneId,
        fingerprint: backgroundRevision(grant),
        ...(input.sleepingZone ? { roomArrangement: input.sleepingZone.assignmentId } : {}),
        ...(input.catchupBatchId ? { batchId: input.catchupBatchId } : {}),
      });
    },
    apply(state, input: WorldInput, result) {
      const historical = input.catchupBatchId ? capturedReturn(state, input) : undefined;
      if (input.catchupBatchId && !historical)
        throw conflict("The departure continuity or opportunity changed. The saved World result is retained.");
      const verified = historical ? matchingReturnEvidence(historical.capture, state) : [];
      let receipt = null;
      let roomOutcome: { quiet: boolean } | undefined;
      if (input.sleepingZone) {
        const { residentId, basis } = input.sleepingZone;
        const scope = sleepingScope(state, residentId, input.grant.at);
        if (!scope || scope.basis !== basis) throw conflict("The sleeping assignment or Room changed.");
        const reply = readSleepingZoneArrangement(result, scope.packet, true);
        if (!reply) throw conflict("The saved Room arrangement could not be applied.");
        if (!reply.quiet) publishSleepingZoneTouches(state, scope, reply.text, input.grant.at, true);
        scope.touches.reviewedAt = input.grant.at;
        state.villagers.find(({ characterId }) => characterId === residentId)!.sleepingZoneTouches = scope.touches;
        roomOutcome = { quiet: reply.quiet };
      } else if (!result.quiet) receipt = applyNarrativeDevelopment(state, input.grant, result.development);
      if (state.narrative?.claims)
        state.narrative.claims = state.narrative.claims.filter((row) => row.id !== input.grant.id);
      if (historical) {
        const { capture, record } = historical;
        record.status = "settled";
        record.outcome = structuredClone(roomOutcome ?? result);
        if (input.sleepingZone) {
          const live = state.villagers.find(({ characterId }) => characterId === input.sleepingZone!.residentId);
          const saved = capture.world.villagers.find(({ characterId }) => characterId === live?.characterId);
          if (saved && live) saved.sleepingZoneTouches = structuredClone(live.sleepingZoneTouches);
        }
        if (receipt && capture.world.narrative) {
          mergeNarrativeAfter(capture.world.narrative, receipt.after);
          capture.world.narrative.receipts.push(structuredClone(receipt));
          capture.world.narrative.revision++;
        }
        capture.world.eventAttempts = structuredClone(state.eventAttempts);
        advanceReturnEvidence(capture, state, verified);
      }
    },
    afterApply: async (input) => {
      if (input.catchupBatchId) await ports.afterCatchup();
    },
    afterFailure: async (input) => {
      if (input.catchupBatchId) await ports.afterCatchup();
    },
  };
  return { reconcile, queueReturnOpportunity, handler };
}
