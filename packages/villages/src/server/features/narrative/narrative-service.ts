import { foundingActivityReady } from "../../domain/rules/founding-tasks.js";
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
import { repeatingWeek } from "../../domain/rules/clock-state.js";
import { activityDate, eventAttemptAvailable, planningView, stepPace } from "../../domain/rules/event-attempts.js";
import { optionalPlanningReviews } from "../../domain/rules/resident-planning.js";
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

type Ports = {
  read: (options?: import("../../domain/models/world-repository.js").VillageMemoryRead) => Promise<VillageState>;
  mutate: (update: (state: VillageState) => void) => Promise<void>;
  socialSnapshot: () => Promise<VillageState>;
  resident: (now: Date, dueOnly?: boolean, simulationStep?: string) => Promise<boolean | void>;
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
      reasoningEffort: "none",
      responseFormat: { type: "json_object" },
      temperature: 0.8,
    });
    return { completion, maxTokens: fitted.maxTokens ?? allowance };
  }
  function parseWorld(
    grant: NarrativeAdmission,
    completion: Awaited<ReturnType<Ports["complete"]>>,
    maxTokens: number,
  ) {
    const result = extractModelJsonObject(completion);
    const failure = completionFailure(completion, "world-development", maxTokens);
    if (failure) throw new WorkFailureError(failure);
    if (!result)
      throw new WorkFailureError({
        cause: "invalid_json",
        stage: "world-development",
        message: "World development returned no usable JSON. Its response is retained.",
      });
    if (result.quiet === true && Object.keys(result).length === 1) return { quiet: true };
    if (result.quiet !== false || !result.development)
      throw new WorkFailureError({
        cause: "missing_result",
        stage: "world-development",
        message: "The GM world development is incomplete. Its response is retained.",
      });
    try {
      return { quiet: false, development: readNarrativeDevelopment(result.development, grant) };
    } catch (error) {
      if (!(error instanceof VillagesRequestError) || error.statusCode !== 502) throw error;
      throw new WorkFailureError({ cause: "invalid_reply", stage: "world-development", message: error.message });
    }
  }
  async function queueWorld(
    state: VillageState,
    grant: NarrativeAdmission,
    date: string,
    batchId?: string,
    opportunity?: ResidentPlanningOpportunity,
    capture?: ReturnCatchupCapture,
    simulationStep?: string,
  ): Promise<boolean> {
    const subjectId = batchId && opportunity ? returnCatchupSubject(batchId, opportunity.id) : "village";
    const prior = await ports.job("world-development", subjectId);
    if (prior?.seed === state.seed && ["queued", "running", "failed", "interrupted", "paused"].includes(prior.status))
      return false;
    await ports.queue({
      kind: "world-development",
      subjectId,
      seed: state.seed,
      revision: grant.id,
      finite: false,
      label: "World development",
      automaticDate: date,
      ...(simulationStep ? { simulationStep } : {}),
      input: {
        version: 2,
        grant,
        dateKey: date,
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
  async function reconcileAt(now: Date, simulationStep?: string): Promise<void> {
    let state = await ports.read();
    if (!state.setupAt || !foundingActivityReady(state)) return;
    if (!state.narrative) {
      await ports.mutate((world) => {
        ensureNarrative(world, now.toISOString());
      });
      state = await ports.read();
    }
    if (!eventAttemptAvailable(state, activityDate(state, now), now.getTime(), undefined, simulationStep)) {
      if (arrangementActivityAt(planningView(state, stepPace(state, simulationStep)), now) === now.getTime())
        await ports.resident(now, true, simulationStep);
      return;
    }
    let social: VillageState | null = null;
    try {
      social = await ports.socialSnapshot();
    } catch {
      /* Unrelated social failure cannot disable the world lane. */
    }
    const planning = social && planningView(social, stepPace(state, simulationStep));
    const arrangement = planning ? arrangementActivityAt(planning, now) : null;
    if (arrangement && arrangement > now.getTime()) return;
    if (arrangement) {
      try {
        if (await ports.resident(now, true, simulationStep)) return;
      } catch {
        /* World remains independent. */
      }
    }
    if (planning?.villageLife && optionalPlanningReviews(planning, now) <= 0) {
      await ports.resident(now, false, simulationStep);
      return;
    }
    if (preferredActivityLane(state) === "resident") {
      try {
        if (await ports.resident(now, false, simulationStep)) return;
      } catch {
        /* World remains independent. */
      }
    }
    state = await ports.read({ memories: true });
    const sourceId =
      "world:" + backgroundRevision([state.seed, state.eventAttempts?.lastAttemptAt ?? "", now.toISOString()]);
    const repeat = repeatingWeek(state, simulationStep);
    const grant = admitDueWorldDevelopment(
      repeat ? planningView(state, stepPace(state, simulationStep)) : state,
      now.toISOString(),
      repeat ? sourceId + ":" + repeat : sourceId,
    );
    if (
      grant &&
      (await queueWorld(state, grant, activityDate(state, now), undefined, undefined, undefined, simulationStep))
    )
      return;
    if (preferredActivityLane(state) !== "resident") {
      try {
        await ports.resident(now, false, simulationStep);
      } catch {
        /* Resident recovery retains its saved jobs. */
      }
    }
  }
  function reconcile(now: Date, simulationStep?: string): Promise<void> {
    return (reconciling ??= reconcileAt(now, simulationStep).finally(() => {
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
    await queueWorld(live, grant, batch.budgetDate, batchId, opportunity, capture);
  }
  const handler: Handler = {
    authority: "raw",
    async generate(input) {
      const { completion, maxTokens } = await ask(WORLD_GM_INSTRUCTION, worldNarrativeContext(input.grant), 3000);
      return parseWorld(input.grant, completion, maxTokens);
    },
    recoverSavedResult(input, steps) {
      const step = steps[0];
      if (input.version !== 2 || steps.length !== 1 || step.status !== "completed" || !step.response || step.key)
        return;
      return parseWorld(input.grant, step.response, step.timing?.requestedOutputTokens ?? 3000);
    },
    valid(state, input) {
      if (input.version !== 2) return false;
      if (state.narrative?.receipts.some((row) => row.id === input.grant.id && row.rejected)) return false;
      const grant = input.grant as NarrativeAdmission;
      const claimed = state.narrative?.claims?.some((row) => row.id === grant.id);
      const historical = input.catchupBatchId ? capturedReturn(state, input) : undefined;
      if (input.catchupBatchId && !historical) {
        if (claimed) throw conflict("The saved World opportunity needs recovery.");
        return false;
      }
      if (historical && !departureContinuityAvailable(historical.capture, state, input.opportunity))
        throw new ReturnOpportunityUnavailable("The saved departure no longer matches Village continuity.");
      try {
        assertNarrativeAdmission(state, grant);
      } catch (error) {
        if (historical && error instanceof VillagesRequestError && error.statusCode === 409)
          throw new ReturnOpportunityUnavailable(error.message);
        if (claimed) throw error;
        return false;
      }
      return !!claimed || grant.reviewBasis === (state.eventAttempts?.lastAttemptAt ?? "");
    },
    reserve(state, input, attemptId) {
      const grant = input.grant as NarrativeAdmission;
      assertNarrativeAdmission(state, grant);
      const narrative = state.narrative!;
      if (narrative.claims?.some((row) => row.id === grant.id)) return;
      if (
        grant.reviewBasis !== (state.eventAttempts?.lastAttemptAt ?? "") ||
        narrative.claims?.some((row) =>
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
        ...(input.catchupBatchId ? { batchId: input.catchupBatchId } : {}),
      });
    },
    apply(state, input, result) {
      const historical = input.catchupBatchId ? capturedReturn(state, input) : undefined;
      if (input.catchupBatchId && !historical)
        throw conflict("The departure continuity or opportunity changed. The saved World result is retained.");
      const verified = historical ? matchingReturnEvidence(historical.capture, state) : [];
      const receipt = !result.quiet ? applyNarrativeDevelopment(state, input.grant, result.development) : null;
      if (state.narrative?.claims)
        state.narrative.claims = state.narrative.claims.filter((row) => row.id !== input.grant.id);
      if (historical) {
        const { capture, record } = historical;
        record.status = "settled";
        record.outcome = structuredClone(result);
        if (receipt && capture.world.narrative) {
          mergeNarrativeAfter(capture.world.narrative, receipt.after);
          capture.world.narrative.receipts.push(structuredClone(receipt));
          capture.world.narrative.revision++;
        }
        capture.world.eventAttempts =
          state.eventAttempts && structuredClone({ ...state.eventAttempts, decisions: undefined });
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
