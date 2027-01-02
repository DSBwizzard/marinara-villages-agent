import { followupInWindow } from "../../domain/rules/activity-followup.js";
import { discardNarrativeClaims } from "../../domain/rules/sleeping-zone-touches.js";
import { continuousLife } from "../../../shared/helpers/activity-policy.js";
import { lifeRequestAvailable, simulationAbsence, simulationRunsHidden } from "../../domain/rules/event-attempts.js";
import { randomUUID } from "node:crypto";
import type { ReturnCatchupCapture, VillageState } from "../../domain/models/world.js";
import type { VenueScene } from "../../domain/models/scene-model.js";
import { settleMissedInvitedVisit } from "../../domain/rules/visitors.js";
import { returnCaptureRevision } from "../../domain/rules/return-capture-revision.js";
import { captureReturnContext, departureContinuityAvailable } from "../../domain/rules/return-catchup-capture.js";
import { ReturnOpportunityUnavailable, returnCatchupSubject } from "../../domain/rules/return-catchup-authority.js";
import {
  canAutomaticallyRetryBackgroundJob,
  catchupGenerationRetry,
  savedCatchupApplication,
  rejectedSimulationReply,
} from "../../domain/rules/work-recovery.js";
import {
  discoverReturnBatch,
  expirePlayerVisitsOnReturn,
  playerVisitAbsenceElapsed,
  recordReturnVisibility,
  settleLocalReturn,
} from "../../domain/rules/return-catchup-state.js";
import { conflict } from "../../domain/rules/errors.js";
import { backgroundRevision, backgroundSlotId } from "../../domain/rules/background-revision.js";
import { foundingActivityReady, foundingReadyForPlay } from "../../domain/rules/founding-tasks.js";
import { foundingHistoryReady, historyReviewed, startingHistoryReady } from "../../domain/rules/starting-history.js";

type Ports = {
  readAuthority?: () => Promise<VillageState>;
  mutateAuthority?: (update: (state: VillageState) => void) => Promise<void>;
  readSnapshot: typeof import("../world/village-store.js").readVillageSnapshot;
  mutate: typeof import("../world/village-store.js").mutateVillageState;
  queue: (
    batchId: string,
    opportunity: import("../../domain/models/world.js").ResidentPlanningOpportunity,
    capture: import("../../domain/models/world.js").ReturnCatchupCapture,
  ) => Promise<void>;
  job: typeof import("../../jobs/background-work.js").backgroundJobSnapshot;
  retryJob: typeof import("../../jobs/background-work.js").retryBackgroundJob;
  decidingAutomaticRetry?: typeof import("../../jobs/background-work.js").decidingAutomaticRetry;
  hasPresence: () => boolean;
  recoverDeparture?: (state: VillageState) => "recovering" | "unmatched" | "failed" | undefined;
  now: () => Date;
  activityChanged?: () => void;
  afterSettle?: () => Promise<unknown>;
  readScene?: () => Promise<VenueScene | null>;
  settleScene?: () => Promise<boolean>;
  queueStartingHistory?: () => Promise<void>;
  withReturnAdmission?<T>(work: () => Promise<T>): Promise<T>;
  stillSettled?: (scene: VenueScene | null) => Promise<boolean>;
};

export async function existingReturnActivities(
  state: VillageState,
  capture: Pick<ReturnCatchupCapture, "world"> | undefined,
  at: Date,
  job: Ports["job"],
) {
  const queued = new Set<string>();
  if (!capture) return queued;
  const candidates = Object.values(capture.world.residentPlans.activities ?? {}).filter(
    (row) =>
      row.outcome === "pending" &&
      state.residentPlans.activities?.[row.id]?.outcome === "pending" &&
      followupInWindow(row, at),
  );
  for (const row of candidates) {
    if ((await job("resident-planning", "activity:" + row.id))?.seed === state.seed) queued.add(row.id);
  }
  return queued;
}

/** One durable batch uses the existing background worker and its atomic acceptance. */
export function createReturnCatchup(ports: Ports) {
  const mutate = ports.mutateAuthority ?? ports.mutate;
  const readAuthority = ports.readAuthority ?? (() => ports.readSnapshot({ memories: true }));
  let tail: Promise<unknown> = Promise.resolve();
  let advancing = false;
  let checks = 0;
  let sceneChecks = 0;
  let sceneBlocked = false;
  async function settleScene(): Promise<boolean> {
    if (!ports.settleScene) return true;
    sceneChecks++;
    try {
      const settled = await ports.settleScene();
      sceneBlocked = !settled;
      return settled;
    } finally {
      sceneChecks--;
    }
  }
  function serial<T>(work: () => Promise<T>): Promise<T> {
    const result = tail.then(work, work);
    tail = result.catch(() => {});
    return result;
  }
  async function prepare(now: Date, id: string, clockRevision?: number): Promise<void> {
    checks++;
    try {
      await checkReturn(now, id, clockRevision);
    } finally {
      checks--;
    }
  }
  async function checkReturn(now: Date, id: string, expectedClockRevision?: number): Promise<void> {
    const wallTime = Date.now();
    const needsSceneSettlement = (world: VillageState): boolean => {
      const { batch, capture } = world.returnCatchup ?? {};
      return (
        !!(batch && !["completed", "cancelled"].includes(batch.status)) ||
        playerVisitAbsenceElapsed(world, wallTime) ||
        !!(capture && capture.at !== batch?.from && now.getTime() - Date.parse(capture.at) >= 60 * 60_000)
      );
    };
    const state = await readAuthority();
    const clockRevision = state.clock?.revision;
    if (expectedClockRevision !== undefined && expectedClockRevision !== clockRevision)
      throw conflict("Village time changed. Check your return again.");
    const checkingScene = needsSceneSettlement(state);
    if (!checkingScene && !sceneChecks) sceneBlocked = false;
    if (checkingScene && !(await settleScene())) throw conflict("The saved Scene is still settling.");
    const scene = (await ports.readScene?.()) ?? null;
    const queued = await existingReturnActivities(state, state.returnCatchup?.capture, now, ports.job);
    if (!scene && state.foundingPreparation && foundingReadyForPlay(state) && !startingHistoryReady(state))
      await ports.queueStartingHistory?.();
    const commit = async () => {
      if (checkingScene && ports.stillSettled && !(await ports.stillSettled(scene)))
        throw conflict("The saved Scene is still settling.");
      await mutate((state) => {
        if (state.clock?.revision !== clockRevision) throw conflict("Village time changed. Check your return again.");
        if (!checkingScene && needsSceneSettlement(state)) throw conflict("The Village return has changed. Try again.");
        const tracking = state.returnCatchup;
        const active = tracking?.batch && !["completed", "cancelled"].includes(tracking.batch.status);
        if (
          active &&
          tracking.deferredCapture &&
          now.getTime() - Date.parse(tracking.deferredCapture.at) >= 60 * 60_000
        ) {
          if (!tracking.deferredReturnAt) {
            tracking.deferredReturnAt = now.toISOString();
            settleMissedInvitedVisit(state, tracking.deferredCapture.at, now);
          }
        } else if (foundingActivityReady(state)) {
          discoverReturnBatch(state, now, id, queued);
          if (tracking?.batch?.id === id && tracking.capture) {
            if (tracking.batch.status === "completed") settleLocalReturn(state, tracking.capture, now, scene);
            else settleMissedInvitedVisit(state, tracking.capture.at, now);
          }
        }
        expirePlayerVisitsOnReturn(state, wallTime);
      });
    };
    await (ports.withReturnAdmission ? ports.withReturnAdmission(commit) : commit());
  }
  function finishBatch(
    state: VillageState,
    now: Date,
    id: string,
    scene: VenueScene | null,
    queued: ReadonlySet<string>,
  ) {
    const tracking = state.returnCatchup!;
    const batch = tracking.batch!;
    if (batch.until) settleLocalReturn(state, tracking.capture, new Date(batch.until), scene);
    batch.status = "completed";
    const run = simulationAbsence(state, batch.id);
    if (run) run.advancedAt = Date.now();
    const { deferredCapture, deferredReturnAt } = tracking;
    delete tracking.deferredCapture;
    delete tracking.deferredCaptureRevision;
    delete tracking.deferredReturnAt;
    if (deferredCapture && deferredReturnAt) {
      tracking.capture = deferredCapture;
      discoverReturnBatch(state, new Date(deferredReturnAt), id, queued);
      if (tracking.batch?.status === "completed")
        settleLocalReturn(state, deferredCapture, new Date(deferredReturnAt), scene);
    } else if (!ports.hasPresence() && !continuousLife(state)) {
      if (deferredCapture) tracking.capture = deferredCapture;
      else delete tracking.capture;
    } else {
      recordReturnVisibility(state, now);
    }
  }
  async function checkpointContinuous(now: Date) {
    await mutate((state) => {
      if (continuousLife(state) && !ports.hasPresence()) recordReturnVisibility(state, now);
    });
  }
  async function recordVisible(now: Date, visible = true): Promise<void> {
    const wallTime = Date.now();
    await mutate((state) => {
      if (ports.hasPresence() !== visible || !state.seed || !state.setupAt) return;
      state.returnCatchup ??= {};
      state.returnCatchup.lastPresenceWallTime = Math.max(state.returnCatchup.lastPresenceWallTime ?? 0, wallTime);
      const tracking = state.returnCatchup;
      if (
        tracking.batch &&
        !["completed", "cancelled"].includes(tracking.batch.status) &&
        !tracking.deferredReturnAt &&
        !tracking.deferredCaptureDamaged
      ) {
        tracking.deferredCapture = captureReturnContext(state, now);
        tracking.deferredCaptureRevision = returnCaptureRevision(tracking.deferredCapture);
      }
      recordReturnVisibility(state, now);
    });
  }
  async function update(batchId: string, change: (state: VillageState) => void): Promise<void> {
    await mutate((state) => {
      if (state.returnCatchup?.batch?.id !== batchId) throw conflict("Village catch-up changed. Refresh its status.");
      if (["completed", "cancelled"].includes(state.returnCatchup.batch.status)) return;
      change(state);
    });
    ports.activityChanged?.();
  }
  function advance(): Promise<void> {
    if (advancing) return Promise.resolve();
    advancing = true;
    return serial(async () => {
      for (let iteration = 0; iteration < 48; iteration++) {
        const state = await readAuthority();
        ports.recoverDeparture?.(state);
        const tracking = state.returnCatchup,
          batch = tracking?.batch,
          capture = tracking?.capture;
        if (!batch || !["queued", "running", "failed"].includes(batch.status)) return;
        if (!capture || tracking?.deferredCaptureDamaged) return;
        if (!(await settleScene())) return;
        const scene = (await ports.readScene?.()) ?? null;
        if (!scene && foundingReadyForPlay(state) && (state.foundingPreparation || foundingHistoryReady(state))) {
          if (!foundingHistoryReady(state)) return;
          const pending = new Set(
            state.villagers
              .filter((person) => !historyReviewed(state.startingHistory, person))
              .map((person) => person.incarnation),
          );
          if (pending.size) {
            const held = new Set(
              capture.world.villagers
                .filter((person) => pending.has(person.incarnation))
                .map((person) => person.characterId),
            );
            const unfinished = new Set(
              batch.records
                ?.filter((row) => !["settled", "rejected"].includes(row.status))
                .map((row) => row.opportunityId),
            );
            if (
              batch.opportunities?.some(
                (o) =>
                  unfinished.has(o.id) &&
                  (o.actorIds.some((id) => held.has(id)) ||
                    (!!o.sleepingZoneResidentId && held.has(o.sleepingZoneResidentId))),
              )
            )
              return;
          }
        }
        const now = ports.now();
        const nextId = randomUUID();
        const queued = tracking?.deferredReturnAt
          ? await existingReturnActivities(
              state,
              tracking.deferredCapture,
              new Date(tracking.deferredReturnAt),
              ports.job,
            )
          : new Set<string>();
        if (
          capture &&
          batch.records?.length &&
          batch.records.every((row) => ["settled", "rejected"].includes(row.status))
        ) {
          let completed = false;
          await update(batch.id, (world) => {
            completed = false;
            const live = world.returnCatchup!.batch!;
            if (live.records?.some((row) => !["settled", "rejected"].includes(row.status))) return;
            finishBatch(world, now, nextId, scene, queued);
            completed = true;
          });
          if (completed && (ports.hasPresence() || continuousLife(state))) await ports.afterSettle?.();
          return;
        }
        const canProcess = () => ports.hasPresence() || continuousLife(state) || simulationRunsHidden(state, batch.id);
        if (batch.status === "failed") {
          const record = batch.records?.find((row) => !["settled", "rejected"].includes(row.status));
          const opportunity = batch.opportunities?.find((row) => row.id === record?.opportunityId);
          if (!record || !opportunity) return;
          const subject = returnCatchupSubject(batch.id, opportunity.id);
          const job = await ports.job(
            opportunity.kind === "world" ? "world-development" : "resident-planning",
            subject,
          );
          // The worker may have closed this reply while the batch was held or during startup.
          if (
            job?.closedReview &&
            job.status === "obsolete" &&
            job.seed === state.seed &&
            job.subjectId === subject &&
            (record.status === "held" || record.status === "queued") &&
            !record.outcome
          ) {
            await update(batch.id, (world) => {
              const active = world.returnCatchup!.batch!;
              const row = active.records?.find((item) => item.opportunityId === opportunity.id);
              if (!row || row.status !== record.status || row.outcome || active.status !== "failed") return;
              row.status = "rejected";
              row.error = job.error;
              active.status = "running";
              if (world.narrative?.claims)
                discardNarrativeClaims(world, (claim) => claim.attemptId === job.id && claim.batchId === batch.id);
            });
            continue;
          }
          if (job || !canProcess() || !lifeRequestAvailable(state, batch.id) || record.automaticRetryUsed) return;
          await update(batch.id, (world) => {
            const row = world.returnCatchup!.batch!.records!.find((item) => item.opportunityId === opportunity.id)!;
            row.automaticRetryUsed = true;
            row.status = "queued";
            world.returnCatchup!.batch!.status = "running";
          });
          continue;
        }
        if (batch.status === "queued") {
          await update(batch.id, (world) => {
            world.returnCatchup!.batch!.status = "running";
          });
          continue;
        }
        const independent = batch.opportunities?.some((row) => row.kind === "world");
        let record = batch.records?.find((row) => !["settled", "rejected", "held"].includes(row.status));
        if (!record) {
          const held = batch.records?.find((row) => row.status === "held");
          if (held && simulationAbsence(state, batch.id) && !lifeRequestAvailable(state, batch.id)) record = held;
          else if (held) {
            await update(batch.id, (world) => {
              world.returnCatchup!.batch!.status = "failed";
            });
            continue;
          }
        }
        if (!record) {
          let completed = false;
          await update(batch.id, (world) => {
            completed = false;
            const active = world.returnCatchup!.batch!;
            if (active.records?.some((row) => !["settled", "rejected"].includes(row.status))) return;
            if (!active.records?.length && !departureContinuityAvailable(capture, world)) {
              active.reason = "Resident continuity changed before the absence could be verified.";
              active.status = "failed";
              return;
            }
            finishBatch(world, now, nextId, scene, queued);
            completed = true;
          });
          if (completed && (ports.hasPresence() || continuousLife(state))) await ports.afterSettle?.();
          return;
        }
        const opportunity = batch.opportunities?.find((row) => row.id === record.opportunityId);
        if (!opportunity) throw conflict("The saved catch-up opportunity is missing.");
        if (!canProcess()) return;
        const subject = returnCatchupSubject(batch.id, opportunity.id);
        const job = await ports.job(opportunity.kind === "world" ? "world-development" : "resident-planning", subject);
        if ((record.status === "queued" || record.status === "held") && job) {
          if (
            (!lifeRequestAvailable(state, batch.id, undefined, batch.budgetDate, job.id) ||
              ((state.villageLife || simulationAbsence(state, batch.id)) &&
                job.automaticRetryUsed &&
                canAutomaticallyRetryBackgroundJob({ ...job, automaticRetryUsed: undefined }))) &&
            !ports.decidingAutomaticRetry?.(job) &&
            !savedCatchupApplication(job) &&
            ((job.status === "paused" &&
              ["Activity allowance reached.", "Village Life reached its request limit."].includes(job.error ?? "")) ||
              (job.status === "failed" &&
                (canAutomaticallyRetryBackgroundJob({ ...job, automaticRetryUsed: undefined }) ||
                  !!catchupGenerationRetry(job) ||
                  (!!simulationAbsence(state, batch.id) && rejectedSimulationReply(job)))))
          ) {
            await update(batch.id, (world) => {
              const pending = world.returnCatchup!.batch!.records!.find((row) => row.opportunityId === opportunity.id)!;
              pending.status = "rejected";
              pending.error = "Village Life exhausted its attempts for this review.";
              if (world.narrative?.claims)
                discardNarrativeClaims(world, (claim) => claim.attemptId === job.id && claim.batchId === batch.id);
            });
            continue;
          }
          if (job.status === "queued" || job.status === "running" || (job.status === "paused" && !job.connectionPaused))
            return;
          if (["failed", "interrupted", "paused"].includes(job.status)) {
            // A worker saves the failure before deciding whether to admit its automatic retry.
            if (ports.decidingAutomaticRetry?.(job)) return;
            if (independent && record.status !== "held") {
              await update(batch.id, (world) => {
                const row = world.returnCatchup!.batch!.records!.find((item) => item.opportunityId === opportunity.id)!;
                row.status = "held";
                row.heldStage = "queued";
                row.error = job.error;
              });
              continue;
            }
            await update(batch.id, (world) => {
              world.returnCatchup!.batch!.status = "failed";
              world.returnCatchup!.batch!.records!.find((row) => row.opportunityId === opportunity.id)!.error =
                job.error;
            });
            return;
          }
          if (job.status === "completed") throw conflict("The saved catch-up result needs recovery.");
          await update(batch.id, (world) => {
            const row = world.returnCatchup!.batch!.records!.find((item) => item.opportunityId === opportunity.id)!;
            row.status = "rejected";
            row.error = job.error || "The opportunity is no longer valid.";
            if (world.narrative?.claims)
              discardNarrativeClaims(world, (claim) => claim.attemptId === job.id && claim.batchId === batch.id);
          });
          continue;
        }
        if (!lifeRequestAvailable(state, batch.id)) {
          await update(batch.id, (world) => {
            const pending = world.returnCatchup!.batch!.records!.find((row) => row.opportunityId === opportunity.id)!;
            pending.status = "rejected";
            pending.error = "Activity allowance reached.";
          });
          continue;
        }
        if (record.status === "pending")
          await update(batch.id, (world) => {
            world.returnCatchup!.batch!.records!.find((row) => row.opportunityId === opportunity.id)!.status = "queued";
          });
        try {
          await ports.queue(batch.id, opportunity, capture);
          return;
        } catch (error) {
          if (independent && opportunity.kind !== "world" && !(error instanceof ReturnOpportunityUnavailable)) {
            await update(batch.id, (world) => {
              const row = world.returnCatchup!.batch!.records!.find((item) => item.opportunityId === opportunity.id)!;
              row.status = "held";
              row.heldStage = "queued";
              row.error = String(error).slice(0, 300);
            });
            continue;
          }
          await update(batch.id, (world) => {
            const row = world.returnCatchup!.batch!.records!.find((item) => item.opportunityId === opportunity.id)!;
            row.error = (error instanceof Error ? error.message : String(error)).slice(0, 300);
            if (error instanceof ReturnOpportunityUnavailable) row.status = "rejected";
            else world.returnCatchup!.batch!.status = "failed";
          });
        }
      }
      throw new Error("Village catch-up did not settle within its bounded work limit.");
    })
      .catch(async (error: unknown) => {
        const state = await readAuthority();
        const batch = state.returnCatchup?.batch;
        if (!batch || !["queued", "running"].includes(batch.status)) throw error;
        await update(batch.id, (world) => {
          const active = world.returnCatchup!.batch!;
          const record = active.records?.find((row) => !["settled", "rejected"].includes(row.status));
          active.status = "failed";
          if (record) record.error = (error instanceof Error ? error.message : String(error)).slice(0, 300);
        });
      })
      .finally(() => {
        advancing = false;
      });
  }
  async function retry(
    batchId: string,
    actionId: string,
    expected: { instanceId: string; attempt: number; savedReply?: string } | { opportunityId: string },
  ): Promise<void> {
    if (advancing) throw conflict("Catch-up is updating. Try again in a moment.");
    advancing = true;
    try {
      const state = await readAuthority();
      const batch = state.returnCatchup?.batch;
      if (!batch || batch.id !== batchId) throw conflict("Village catch-up changed. Refresh its status.");
      if (!state.returnCatchup?.capture || state.returnCatchup.deferredCaptureDamaged)
        throw conflict("The saved departure needs recovery.");
      const record = batch.records?.find((row) => !["settled", "rejected"].includes(row.status));
      if (!record) throw conflict("There is no unfinished catch-up work.");
      if (batch.status !== "failed") throw conflict("Catch-up does not need a retry.");
      const opportunity = batch.opportunities?.find((row) => row.id === record.opportunityId);
      const kind = opportunity?.kind === "world" ? "world-development" : "resident-planning";
      const subjectId = returnCatchupSubject(batch.id, record.opportunityId);
      const job = await ports.job(kind, subjectId);
      const savedReply = "savedReply" in expected ? expected.savedReply : undefined;
      if (savedReply === undefined && !lifeRequestAvailable(state, batch.id, undefined, batch.budgetDate, job?.id))
        throw conflict("Activity allowance reached.");
      if ("opportunityId" in expected) {
        if (job || !opportunity || opportunity.id !== expected.opportunityId)
          throw conflict("Catch-up preparation changed. Refresh its status.");
      } else {
        if (
          savedReply !== undefined &&
          job?.instanceId === expected.instanceId &&
          job.retryActions.includes(backgroundRevision([job.instanceId, actionId]))
        )
          return;
        const saved = savedCatchupApplication(job);
        if (savedReply !== undefined && savedReply !== saved?.savedReply)
          throw conflict("The saved catch-up reply changed. Refresh its status.");
        const current = savedReply === undefined ? catchupGenerationRetry(job) : saved;
        if (!current || current.instanceId !== expected.instanceId || current.attempt !== expected.attempt)
          throw conflict("The catch-up attempt changed. Refresh its status.");
      }
      await update(batch.id, (world) => {
        const active = world.returnCatchup!.batch!;
        const row = active.records?.find((item) => !["settled", "rejected"].includes(item.status));
        if (active.status !== "failed" || row?.opportunityId !== record.opportunityId)
          throw conflict("The catch-up activity changed. Refresh its status.");
        active.status = "running";
        if (row.status === "held") row.status = "queued";
        row.error = undefined;
      });
      try {
        if (job && ["failed", "interrupted", "paused"].includes(job.status))
          await ports.retryJob(
            backgroundSlotId({ kind, subjectId }),
            job.attempt,
            actionId,
            job.instanceId,
            undefined,
            savedReply,
          );
        // With no saved job, the next poll will admit the original opportunity.
      } catch (error) {
        const latest = await ports.job(kind, subjectId);
        if (
          !job ||
          (latest?.instanceId === job.instanceId && latest.attempt === job.attempt && latest.status === job.status)
        ) {
          await update(batch.id, (world) => {
            const active = world.returnCatchup!.batch!;
            const pending = active.records?.find((row) => !["settled", "rejected"].includes(row.status));
            if (active.status === "running" && pending?.opportunityId === record.opportunityId)
              active.status = "failed";
          });
        }
        throw error;
      }
    } finally {
      advancing = false;
    }
  }
  return {
    prepare,
    recordVisible,
    checkpointContinuous,
    departureRecovery: ports.recoverDeparture,
    advance,
    retry,
    checking: () => checks > 0,
    settlingScene: () => sceneChecks > 0 || sceneBlocked,
  };
}
