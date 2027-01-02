import { ReturnOpportunityUnavailable } from "../domain/rules/return-catchup-authority.js";
import { residentAuthorityMatches } from "../domain/rules/resident-narration.js";
import { readResidentPlanningInput } from "../domain/rules/resident-planning.js";
import type { CapabilityDocumentStore, CapabilityRuntimeLogger } from "@marinara-engine/shared";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { ZonedDate } from "../../shared/helpers/zoned-date.js";
import { VILLAGES_PACKAGE_ID } from "../adapters/engine/runtime-host.js";
import { retainLateProviderResponse } from "../adapters/models/provider-deadline.js";
import { activityDate, releaseFinishedSimulation } from "../domain/rules/event-attempts.js";
import { measureAutomaticInput, INPUT_TOO_LARGE } from "../domain/rules/automatic-input.js";
import { recordBlockedInput, type withUsagePurpose } from "../adapters/models/usage-ledger.js";
import type { measurePipeline } from "../adapters/observability/pipeline-metrics.js";
import type { runtimeDebug } from "../adapters/observability/runtime-debug.js";
import type { BackgroundContext } from "../adapters/operations/background-context-service.js";
import {
  backgroundResponseClaim,
  backgroundResponseOwners,
  retainBackgroundJob,
  validateBackgroundJobRecord,
  backgroundResponseStore,
  nativeBackgroundJob,
} from "../adapters/storage/background-responses.js";
import { villageNow, withVillageClockWork } from "../adapters/time/clock-gate.js";
import type { BackgroundCompletion } from "../domain/models/background-completion-model.js";
import type {
  BackgroundInput,
  BackgroundKind,
  BackgroundStatus,
  BackgroundSummary,
  Handler,
  AgendaSlots,
  Job,
  Ticket,
} from "../domain/models/background-model.js";
import type { VillageState } from "../domain/models/world.js";
import {
  backgroundRevision,
  backgroundSlotId as slotId,
  isBackgroundInstance,
} from "../domain/rules/background-revision.js";
import { backgroundCompletionId, readBackgroundCompletion } from "../adapters/storage/background-completions.js";
import { asRecord } from "../domain/rules/coerce.js";
import { copyBackgroundWork } from "../domain/rules/world-context-copy.js";
import { assertCapturedJob, readCapturedInput } from "../adapters/storage/captured-admissions.js";
import { readVillageRoot } from "../adapters/storage/village-repository.js";
import { connectionFailureKind } from "../domain/rules/connection-failure.js";
import { badRequest, conflict } from "../domain/rules/errors.js";
import { discardNarrativeClaims } from "../domain/rules/sleeping-zone-touches.js";
import { continuousLife } from "../../shared/helpers/activity-policy.js";
import {
  reserveEventAttempt,
  eventAttemptAvailable,
  lifeRequestAvailable,
  reserveLifeRequest,
  reviewPace,
  simulationAbsence,
  simulationRunsHidden,
} from "../domain/rules/event-attempts.js";
import { agendaRequestCount, remainingRequests } from "../domain/rules/generation-budgets.js";
import { localDateKey } from "../domain/rules/resident-planning.js";
import { responseDiagnostics } from "../domain/rules/response-diagnostics.js";
import { VILLAGE_WEEKDAYS } from "../domain/rules/village-clock.js";
import { weeklyAgendaDue } from "../domain/rules/weekly-agenda.js";
import {
  AGENDA_COVERAGE_STAGE,
  ObsoleteBackgroundWork as Obsolete,
  supportWorkDiagnostic,
  type WorkFailure,
  WorkFailureError,
} from "../domain/rules/work-failure.js";
import {
  backgroundRecoveryState,
  canChooseCurrentWeek,
  canAutomaticallyRetryBackgroundJob,
  canSupplementAgenda,
  exhaustedProviderFailure,
  isBackgroundInput,
  isBackgroundRecoveryRecord,
  rejectedResidentSourceStep,
  rejectedSimulationReply,
  savedCatchupApplication,
  savedResidentApplication,
} from "../domain/rules/work-recovery.js";
import type { mutateVillageState, readVillageState } from "../features/world/village-store.js";
const KIND = "background-work";
type JobRecord = NonNullable<Awaited<ReturnType<CapabilityDocumentStore["getById"]>>>;
function sameCurrentJob(current: JobRecord | null, expected: JobRecord): boolean {
  if (!current) return false;
  validateBackgroundJobRecord(current);
  const before = expected.data as Job,
    next = current.data as Job;
  return (
    current.id === expected.id &&
    current.packageId === VILLAGES_PACKAGE_ID &&
    current.kind === KIND &&
    current.revision === expected.revision &&
    next.id === before.id &&
    next.instanceId === before.instanceId &&
    next.attempt === before.attempt &&
    next.owner === before.owner
  );
}
type Unsubmitted = { step?: number };
const jobId = (work: BackgroundInput) => backgroundRevision([work.seed, work.kind, work.subjectId, work.revision]);
function makeFinite(work: BackgroundInput) {
  if (!work.finite && work.kind === "agenda") work.input = { ...asRecord(work.input), automaticAgenda: true };
  work.finite = true;
}
const activityDispatched = (job: Job) =>
  job.requests > 0 || job.attemptHistory?.some((attempt) => attempt.requests > 0) === true;
const uncertainAttempt = (job: Job) =>
  backgroundRecoveryState({ ...job, replacement: undefined, status: "obsolete" }) === "uncertain";
// Project only current roster IDs. A replacement with the same card must not inherit an old failure.
function arrivalIds(job: Job, state: VillageState) {
  const { actors, pending } = asRecord(asRecord(job.input).source);
  if (!Array.isArray(actors) || !Array.isArray(pending)) return [];
  const captured = new Map(actors.map((actor) => [asRecord(actor).id, asRecord(actor).incarnation]));
  return [...state.villagers, ...(state.visitors ?? [])]
    .filter((p) => pending.includes(p.characterId) && captured.get(p.characterId) === p.incarnation)
    .map((p) => p.characterId);
}
function holdReplacement(job: Job): Job {
  const message = "The replaced request has an uncertain outcome. Retry deliberately.";
  return {
    ...job,
    status: "interrupted",
    error: message,
    failure: { cause: "unknown_request", stage: "recovery", message },
  };
}
function completedJob(job: Job): Job {
  if (job.replacement && uncertainAttempt(job)) return holdReplacement(job);
  return {
    ...job,
    completedCount: job.steps.length || job.completedCount,
    status: "completed",
    error: "",
    failure: undefined,
    failedAt: undefined,
    partialResult: false,
    steps: [],
    input: null,
    result: undefined,
    hasResult: false,
    retrying: false,
  };
}
export function retireBackgroundResident(state: VillageState, characterId: string): void {
  for (const kind of ["agenda", "wish"] as const)
    delete state.backgroundReceipts[slotId({ kind, subjectId: characterId })];
}
export interface BackgroundWorkPorts {
  readVillageAuthority?: typeof import("../features/world/village-store.js").readVillageAuthority;
  mutateVillageAuthority?: (
    update: (state: VillageState) => void,
    options?: import("../domain/models/world-repository.js").VillageMemoryWrite,
  ) => Promise<void>;
  villagesDocuments(): CapabilityDocumentStore;
  villagesLogger(): CapabilityRuntimeLogger;
  readVillageState: typeof readVillageState;
  mutateVillageState: typeof mutateVillageState;
  withUsagePurpose: typeof withUsagePurpose;
  measurePipeline: typeof measurePipeline;
  runtimeDebug: typeof runtimeDebug;
  backgroundCalls: BackgroundContext["backgroundCalls"];
  tracksProviderDispatch?(model: Parameters<BackgroundCompletion>[0]): boolean;
  handlers: Iterable<readonly [BackgroundKind, Handler]>;
  activityChanged?: () => void;
  withRepairWork?<T>(work: () => Promise<T>): Promise<T>;
  /** Full repair admission, then the existing World authority mutex, through acknowledgement. */
  withCurrentJobWrite<T>(work: () => Promise<T>): Promise<T>;
}
/** An application owns its handler registry, admission, recovery and provider queues. */
export function createBackgroundWork(ports: BackgroundWorkPorts) {
  const {
    villagesDocuments,
    villagesLogger,
    readVillageState,
    mutateVillageState,
    withUsagePurpose,
    measurePipeline,
    runtimeDebug,
    backgroundCalls,
  } = ports;
  const handlers = new Map<BackgroundKind, Handler>();
  class Paused extends Error {}
  function registerBackgroundHandler(kind: BackgroundKind, handler: Handler): void {
    handlers.set(kind, handler);
  }
  for (const [kind, handler] of ports.handlers) registerBackgroundHandler(kind, handler);
  let owner = randomUUID();
  let stopped = false;
  let recoveryReady: Promise<void> = Promise.resolve();
  let recoveryError = false;
  let presenceNow = () => performance.now();
  const reserving = new Map<string, Promise<void>>();
  const running = new Map<string, Promise<void>>();
  const relaunch = new Set<string>();
  const sessions = new Map<string, number>();
  const pendingPresence = new Map<string, symbol>();
  const pausedConnections = new Set<string>();
  const controllers = new Map<string, AbortController>();
  const pendingCatchupDispatch = new Map<string, string>();
  const superseded = new Set<string>();
  const tickets: Ticket[] = [];
  let dispatching = false;
  let catchupAdmission: Promise<unknown> = Promise.resolve();
  function withCatchupAdmission<T>(work: () => Promise<T>): Promise<T> {
    const result = catchupAdmission.then(work, work);
    catchupAdmission = result.catch(() => {});
    return result;
  }
  async function cancelReturnCatchup(batchId: string): Promise<void> {
    if (!/^[a-zA-Z0-9-]{1,100}$/.test(batchId)) throw badRequest("Choose a Village catch-up.");
    await withCatchupAdmission(async () => {
      for (const [id, pendingBatch] of pendingCatchupDispatch)
        if (pendingBatch === batchId) pendingCatchupDispatch.delete(id);
      const mutate = ports.mutateVillageAuthority ?? mutateVillageState;
      await mutate((state) => {
        const batch = state.returnCatchup?.batch;
        if (!batch || batch.id !== batchId) throw conflict("Village catch-up changed. Refresh its status.");
        if (["completed", "cancelled"].includes(batch.status)) return;
        discardNarrativeClaims(state, (claim) => claim.batchId === batchId);
        for (const record of batch.records ?? []) {
          if (record.status === "settled" || record.status === "rejected") continue;
          record.status = "rejected";
          record.error = "Skipped when continuing to the village.";
        }
        batch.status = "cancelled";
        delete state.returnCatchup!.capture;
      });
    });
    ports.activityChanged?.();
  }
  async function readJob(id: string, documents = villagesDocuments()): Promise<Job | null> {
    const record = await documents.getById(VILLAGES_PACKAGE_ID, id);
    if (!record) return null;
    if (record.id !== id || record.packageId !== VILLAGES_PACKAGE_ID)
      throw new Error("Background job record identity changed.");
    validateBackgroundJobRecord(record);
    const job = await backgroundResponseStore(documents).decode(record.data);
    if (!job || !Array.isArray(job.steps) || typeof job.id !== "string" || !handlers.has(job.kind))
      throw new Error("The saved background job could not be read. Restore it from a backup.");
    return job;
  }
  function countResponse(job: Job, response: Awaited<ReturnType<BackgroundCompletion>>) {
    const tokens =
      response.usage?.totalTokens ??
      (response.usage?.promptTokens !== undefined && response.usage?.completionTokens !== undefined
        ? response.usage.promptTokens + response.usage.completionTokens
        : undefined);
    if (tokens !== undefined) job.tokens = (job.tokens ?? 0) + tokens;
    else job.usageComplete = false;
  }
  async function adoptLateResponses(id: string, original: Job, documents = villagesDocuments()): Promise<Job> {
    if (running.has(id) || original.skipPending || original.closedReview) return original;
    const responses = backgroundResponseStore(documents);
    let job = original;
    for (const [index, step] of original.steps.entries()) {
      if (step.status === "completed") continue;
      const saved = await responses.pending(original, index);
      if (!saved) continue;
      job = await changeJob(
        id,
        (current) => {
          if (
            !current ||
            current.id !== original.id ||
            current.instanceId !== original.instanceId ||
            current.attempt !== original.attempt ||
            current.steps[index]?.fingerprint !== step.fingerprint
          )
            throw new Obsolete("The saved response belongs to another background attempt.");
          if (current.skipPending || current.closedReview) return current;
          if (current.steps[index].status !== "completed") {
            current.steps[index] = {
              ...current.steps[index],
              status: "completed",
              lateResponse: true,
              response: saved.response,
              responseRef: saved.ref,
              ...(current.steps[index].timing
                ? { timing: { ...current.steps[index].timing!, outcome: "complete" } }
                : {}),
            };
            countResponse(current, saved.response);
            current.failedStep = null;
          }
          return current;
        },
        documents,
      );
    }
    return job;
  }
  async function backgroundStatus(
    kind: BackgroundKind,
    subjectId: string,
    expectedInputId?: string,
  ): Promise<BackgroundStatus | null> {
    const job = await readJob(slotId({ kind, subjectId }));
    if (expectedInputId !== undefined && asRecord(job?.input).id !== expectedInputId) return null;
    return job?.status ?? null;
  }
  function changeJob(
    id: string,
    change: (job: Job | null) => Job,
    documents = villagesDocuments(),
    unsubmitted: Unsubmitted = {},
  ): Promise<Job> {
    const save = () => saveJob(id, change, documents, unsubmitted);
    return ports.withRepairWork ? ports.withRepairWork(save) : save();
  }
  async function saveJob(
    id: string,
    change: (job: Job | null) => Job,
    documents: CapabilityDocumentStore,
    unsubmitted: Unsubmitted,
  ): Promise<Job> {
    const responses = backgroundResponseStore(documents);
    for (let attempt = 0; attempt < 8; attempt++) {
      const record = await documents.getById(VILLAGES_PACKAGE_ID, id);
      if (record) {
        if (record.id !== id || record.packageId !== VILLAGES_PACKAGE_ID)
          throw new Error("Background job record identity changed.");
        validateBackgroundJobRecord(record);
      }
      const next = change(record ? await responses.decode(record.data) : null);
      const data = nativeBackgroundJob(next);
      assertCapturedJob(data);
      next.input = data.input;
      next.replacement = data.replacement;
      if (record && JSON.stringify(data) === JSON.stringify(record.data)) return next;
      let retention: { data: Job; uncertain: boolean } | undefined;
      if (record) {
        const before = record.data as Job,
          claims = new Set(backgroundResponseOwners(data).map((owner) => owner.claim.id));
        if (
          unsubmitted.step !== undefined &&
          (before.id !== next.id ||
            before.instanceId !== next.instanceId ||
            before.attempt !== next.attempt ||
            before.owner !== next.owner)
        )
          throw new Error("Unsubmitted background ownership changed.");
        const releasedClaims = backgroundResponseOwners(before).filter((owner) => {
          if (claims.has(owner.claim.id)) return false;
          if (owner.index !== unsubmitted.step) return true;
          if (owner.ref || before.steps[owner.index].status !== "running" || data.steps[owner.index])
            throw new Error("Undispatched background reservation changed.");
          return false;
        });
        const released =
          before.id !== next.id ||
          before.instanceId !== next.instanceId ||
          (before.input != null && next.input == null) ||
          releasedClaims.length > 0 ||
          (before.hasResult && !next.hasResult) ||
          (before.partialResult && !next.partialResult) ||
          (before.result !== undefined && next.result === undefined) ||
          (before.failure?.cause === "unknown_request" &&
            before.steps.length === 0 &&
            next.failure?.cause !== "unknown_request");
        if (released) {
          // A proven unsubmitted reservation must not become an uncertain historical claim.
          const retained = {
            ...before,
            steps: before.steps.filter((_step, index) => index !== unsubmitted.step),
            requests: unsubmitted.step !== undefined ? Math.min(before.requests, next.requests) : before.requests,
          };
          const recovery = backgroundRecoveryState({
            ...retained,
            replacement: undefined,
            status: "obsolete",
          });
          if (recovery === "uncertain" || recovery === "recoverable" || retained.closedReview)
            retention = { data: retained, uncertain: recovery === "uncertain" };
        }
      }
      const stamp = new Date().toISOString();
      if (record) {
        const updated = await ports.withCurrentJobWrite(async () => {
          if (!sameCurrentJob(await documents.getById(VILLAGES_PACKAGE_ID, id), record)) return null;
          if (retention) {
            const state = readVillageRoot(await documents.getById(VILLAGES_PACKAGE_ID, "villages-village"));
            const acknowledged =
              !retention.uncertain &&
              next.status === "completed" &&
              next.id === retention.data.id &&
              state?.backgroundReceipts[id] === retention.data.id;
            if (state?.seed === retention.data.seed && !acknowledged)
              await retainBackgroundJob(documents, retention.data);
          }
          return documents.update({
            id,
            packageId: VILLAGES_PACKAGE_ID,
            expectedRevision: record.revision,
            name: next.label,
            description: "Villages background generation checkpoint",
            data,
            updatedAt: stamp,
          });
        });
        if (updated) return next;
      } else {
        try {
          await ports.withCurrentJobWrite(() =>
            documents.create({
              id,
              packageId: VILLAGES_PACKAGE_ID,
              kind: KIND,
              name: next.label,
              description: "Villages background generation checkpoint",
              data,
              createdAt: stamp,
              updatedAt: stamp,
            }),
          );
          return next;
        } catch (error) {
          if (!(await documents.getById(VILLAGES_PACKAGE_ID, id))) throw error;
        }
      }
    }
    throw new Error("Background work kept changing while it was saved.");
  }
  async function persistConnectionPause(
    connectionId: string,
    paused: boolean,
    assertActive = () => {},
    documents = villagesDocuments(),
  ): Promise<void> {
    const id = "villages-background-connection-" + backgroundRevision(connectionId);
    for (let attempt = 0; attempt < 8; attempt++) {
      const current = await documents.getById(VILLAGES_PACKAGE_ID, id);
      if (!paused) {
        if (!current || (await documents.remove(VILLAGES_PACKAGE_ID, id, current.revision))) return;
      } else if (current) {
        assertActive();
        return;
      } else {
        const stamp = new Date().toISOString();
        try {
          assertActive();
          const created = await documents.create({
            id,
            packageId: VILLAGES_PACKAGE_ID,
            kind: "background-connection",
            name: "Paused background connection",
            description: "Connection configuration rejected; explicit successful retry required",
            data: { version: 2, connectionId, kind: "configuration" },
            createdAt: stamp,
            updatedAt: stamp,
          });
          try {
            assertActive();
          } catch (error) {
            await documents.remove(VILLAGES_PACKAGE_ID, id, created.revision);
            throw error;
          }
          return;
        } catch (error) {
          assertActive();
          if (!(await documents.getById(VILLAGES_PACKAGE_ID, id))) throw error;
        }
      }
    }
    throw new Error("Connection recovery could not be saved.");
  }
  async function clearConnectionPause(connectionId: string, documents = villagesDocuments()): Promise<void> {
    await persistConnectionPause(connectionId, false, undefined, documents);
    const records = await documents.list(VILLAGES_PACKAGE_ID, KIND);
    for (const record of records) {
      const other = record.data as Job;
      if (other.connectionId === connectionId && other.connectionPaused)
        await changeJob(
          record.id,
          (current) => {
            if (!current || current.instanceId !== other.instanceId || current.connectionId !== connectionId)
              throw new Obsolete("Connection recovery ownership changed.");
            return { ...current, connectionPaused: false };
          },
          documents,
        );
    }
    pausedConnections.delete(connectionId);
  }
  function fresh(work: BackgroundInput, previous?: Job | null): Job {
    const instanceId = randomUUID();
    const saved =
      work.retryActionId &&
      !work.initialError &&
      previous?.seed === work.seed &&
      previous.kind === work.kind &&
      previous.subjectId === work.subjectId &&
      ["failed", "interrupted", "paused"].includes(previous.status) &&
      (!previous.partialResult || !!previous.steps[0]?.agendaSlots) &&
      !uncertainAttempt(previous) &&
      handlers.get(work.kind)?.canReuseSavedReply?.(previous.input, work.input)
        ? previous.hasResult
          ? { result: previous.result }
          : recoverSavedResult(previous)
        : undefined;
    return {
      ...copyBackgroundWork(work),
      id: jobId(work),
      instanceId,
      status: work.initialError ? "failed" : "queued",
      owner,
      attempt: (previous?.attempt ?? 0) + 1,
      connectionPaused: false,
      completedCount: 0,
      usageComplete: true,
      steps: [],
      hasResult: !!saved,
      ...(saved ? { result: saved.result } : {}),
      requests: 0,
      tokens: null,
      error: work.initialError ?? "",
      failedStep: null,
      retryActions: work.retryActionId ? [backgroundRevision([instanceId, work.retryActionId])] : [],
      retrying: !!work.retryActionId,
      connectionId: "",
      highWaterDate:
        work.repeatWeekId && previous?.seed === work.seed && previous.highWaterDate > (work.automaticDate ?? "")
          ? previous.highWaterDate
          : (work.automaticDate ?? (previous?.seed === work.seed ? previous.highWaterDate : "")),
    };
  }
  async function promoteReplacement(
    id: string,
    job: Job,
    documents: CapabilityDocumentStore,
    runOwner: string,
  ): Promise<Job | undefined> {
    const ready = (current: Job) => {
      if (current.replacement === undefined) return false;
      if (!isBackgroundInput(current.replacement) || slotId(current.replacement) !== id)
        throw new Error("The saved background replacement is invalid. Restore it from a backup.");
      return (
        !stopped &&
        owner === runOwner &&
        !current.connectionPaused &&
        !pausedConnections.has(current.connectionId) &&
        !uncertainAttempt(current)
      );
    };
    if (!ready(job)) return;
    const next = await changeJob(
      id,
      (current) => {
        if (
          !current ||
          current.id !== job.id ||
          current.instanceId !== job.instanceId ||
          current.attempt !== job.attempt
        )
          throw new Obsolete("Background replacement ownership changed.");
        if (!ready(current)) return current;
        return fresh(current.replacement!, current);
      },
      documents,
    );
    if (next.instanceId === job.instanceId) return;
    superseded.delete(job.instanceId);
    return next;
  }
  function hasVillagePresence(): boolean {
    const now = presenceNow();
    for (const [id, expiry] of sessions) if (expiry <= now) sessions.delete(id);
    return sessions.size > 0;
  }
  let resumingPresence: Promise<unknown> | null = null;
  async function villageBackgroundPresence<T = void>(
    sessionId: string,
    visible: boolean,
    options: {
      beforeResume?: () => Promise<T>;
      afterResume?: () => Promise<void>;
      onVisible?: () => Promise<void>;
      onHidden?: () => Promise<void>;
    } = {},
  ): Promise<T | undefined> {
    if (!/^[a-zA-Z0-9-]{1,100}$/.test(sessionId)) throw badRequest("Invalid browser session.");
    if (!visible) {
      hasVillagePresence(); // Expired leases cannot establish a late departure boundary.
      const wasVisible = sessions.delete(sessionId);
      pendingPresence.delete(sessionId);
      if (wasVisible && !hasVillagePresence()) await options.onHidden?.();
      if (wasVisible && !hasVillagePresence()) ports.activityChanged?.();
      return;
    }
    if (hasVillagePresence()) {
      // Live sessions already passed resume catch-up. The deadline scheduler
      // advances ongoing mechanics; a heartbeat only renews spending permission.
      pendingPresence.delete(sessionId);
      sessions.set(sessionId, presenceNow() + 90_000);
      await options.onVisible?.();
      await recoverBackgroundWork();
      await options.afterResume?.();
      return;
    }
    const token = Symbol();
    pendingPresence.set(sessionId, token);
    if (!resumingPresence) {
      const task: Promise<unknown> = Promise.resolve()
        .then(() => options.beforeResume?.())
        .finally(() => {
          if (resumingPresence === task) resumingPresence = null;
        });
      resumingPresence = task;
    }
    const advanced = (await resumingPresence) as T | undefined;
    // A hidden message can overtake a slow catch-up. Never restore that stale permission.
    if (pendingPresence.get(sessionId) !== token) return advanced;
    pendingPresence.delete(sessionId);
    sessions.set(sessionId, presenceNow() + 90_000);
    await options.onVisible?.();
    await recoverBackgroundWork();
    recoveryError = false;
    await options.afterResume?.();
    ports.activityChanged?.();
    return advanced;
  }
  function pump(): void {
    if (dispatching || stopped) return;
    const ticket = tickets.shift();
    if (!ticket) return;
    dispatching = true;
    void ticket.start().finally(() => {
      dispatching = false;
      // FIFO admission lets other jobs run between an agenda's weekdays.
      queueMicrotask(pump);
    });
  }
  function requestTurn<T>(start: () => Promise<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      tickets.push({
        // The previous ticket may pump the queue from its own provider context.
        start: AsyncLocalStorage.bind(async () => {
          try {
            await recoveryReady;
            if (recoveryError)
              throw new Paused("Background recovery could not be read. Open Villages or retry after storage recovers.");
            resolve(await start());
          } catch (error) {
            reject(error);
          }
        }),
        reject,
      });
      pump();
    });
  }
  function catchupBatchId(job: Job): string | undefined {
    if (job.input === null) return undefined;
    const input = asRecord(job.input);
    if (job.kind === "resident-planning") {
      const value = readResidentPlanningInput(job.input);
      return value.catchup?.batchId;
    }
    if (job.kind !== "world-development") return undefined;
    if (asRecord(input.context).catchup !== true) return undefined;
    if (typeof input.catchupBatchId !== "string" || !input.catchupBatchId)
      throw new Obsolete("Catch-up work has no batch identity.");
    return input.catchupBatchId;
  }
  function readForJob(job: Job): Promise<VillageState> {
    const options = {
      memories:
        ["starting-ties", "wish", "agenda", "personal-mail", "resident-planning", "world-development"].includes(
          job.kind,
        ) ||
        (job.kind === "weekly-agenda" && job.finite && !job.automaticDate) ||
        !!catchupBatchId(job),
    };
    if (handlers.get(job.kind)?.authority === "raw" && ports.readVillageAuthority)
      return ports.readVillageAuthority(options);
    return readVillageState(options);
  }
  function mutateForJob(job: Job, update: (state: VillageState) => void): Promise<unknown> {
    const sourceJobs = [
      { slot: slotId(job), id: job.id, instanceId: job.instanceId, attempt: job.attempt, owner: job.owner },
    ];
    return handlers.get(job.kind)?.authority === "raw" && ports.mutateVillageAuthority
      ? ports.mutateVillageAuthority(update, {
          memories: ["wish", "personal-mail", "resident-planning", "world-development"].includes(job.kind)
            ? true
            : undefined,
          sourceJobs,
        })
      : mutateVillageState(update, {
          memories:
            ["wish", "resident-planning", "world-development"].includes(job.kind) ||
            (job.kind === "weekly-agenda" && job.finite && !job.automaticDate)
              ? true
              : undefined,
          sourceJobs,
        });
  }
  function checkCurrent(job: Job, state: VillageState): void {
    if (state.backgroundReceipts[slotId(job)] === job.id) return;
    const batchId = catchupBatchId(job),
      batch = state.returnCatchup?.batch;
    const holding = batch && !["completed", "cancelled"].includes(batch.status);
    if (
      batchId &&
      holding &&
      batch.id === batchId &&
      (!state.returnCatchup?.capture || state.returnCatchup.deferredCaptureDamaged || batch.status === "failed")
    )
      throw new Paused("Saved catch-up work is held for recovery.");
    if (batchId && (!holding || batch.id !== batchId || batch.status !== "running"))
      throw new Obsolete("This catch-up opportunity is no longer active.");
    if (
      holding &&
      !batchId &&
      (!job.finite ||
        job.kind === "resident-planning" ||
        (job.kind === "weekly-agenda" && !!job.automaticDate) ||
        (job.kind === "agenda" && typeof asRecord(job.input).weekActionId === "string"))
    )
      throw new Paused("Waiting for Village catch-up.");
    if (
      superseded.has(job.instanceId) ||
      state.seed !== job.seed ||
      !handlers.get(job.kind)!.valid(state, job.input, {
        activityAttemptId: job.id,
        ...(activityDispatched(job) && job.automaticDate ? { activityDate: job.automaticDate } : {}),
      })
    )
      throw new Obsolete("This work is no longer needed.");
  }
  function launch(id: string, documents = villagesDocuments()): void {
    if (stopped || running.has(id)) return;
    const logger = villagesLogger();
    const task = runJob(id, documents)
      .catch((error) => {
        logger.warn("[villages] background work could not be saved: %s", String(error));
      })
      .finally(() => {
        ports.activityChanged?.();
        if (running.get(id) === task) running.delete(id);
        if (relaunch.delete(id)) launch(id, documents);
      });
    running.set(id, task);
  }
  function queueBackgroundJob(work: BackgroundInput, documents = villagesDocuments()): Promise<void> {
    work = copyBackgroundWork(work);
    const id = slotId(work);
    const existing = reserving.get(id);
    if (existing) return existing.then(() => queueBackgroundJob(work, documents));
    // Reserve before the first read or write: all callers share one admission.
    const task = (async () => {
      if (stopped) {
        if (work.kind === "personal-mail")
          throw new Error("Letter processing is unavailable. Try again when Villages is running.");
        return;
      }
      // A failed storage recovery needs an explicit recovery before a timer can resume a week.
      if (recoveryError && work.kind === "weekly-agenda" && work.automaticDate) return;
      const residentWeek = work.kind === "agenda" && typeof asRecord(work.input).weekActionId === "string";
      const rebuild = work.kind === "weekly-agenda" && typeof asRecord(work.input).rebuildActionId === "string";
      if (residentWeek || rebuild) {
        const prefix = "villages-background-history-" + jobId(work) + "-";
        for (const row of await documents.list(VILLAGES_PACKAGE_ID, "background-history")) {
          if (!row.id.startsWith(prefix)) continue;
          validateBackgroundJobRecord(row);
          if (activityDispatched(row.data as Job)) return;
        }
      }
      await changeJob(
        id,
        (previous) => {
          if (previous?.id === jobId(work)) {
            // A Founding Agenda can lose its reservation before dispatch. An
            // explicit retry may reopen that empty slot, never a pending or saved reply.
            if (
              (work.kind === "wish" ||
                (work.kind === "agenda" &&
                  work.finite &&
                  asRecord(work.input).foundingContract === 1 &&
                  backgroundRecoveryState(previous) === "failed")) &&
              work.retryActionId &&
              previous.retryActionId !== work.retryActionId &&
              previous.status === "obsolete" &&
              !activityDispatched(previous) &&
              !uncertainAttempt(previous) &&
              !previous.steps.length
            )
              return fresh(work, previous);
            if (work.finite && !previous.finite) makeFinite(previous);
            return previous;
          }
          if (
            work.expectedAttempt !== undefined &&
            (work.expectedAttempt !== (previous?.attempt ?? 0) ||
              work.expectedInstanceId !== (previous?.instanceId ?? null))
          )
            throw conflict("Background work changed. Refresh before requesting more resident activity.");
          if (["resident-planning", "world-development"].includes(work.kind) && running.has(id) && previous)
            return previous;
          if (
            work.kind === "personal-mail" &&
            previous?.seed === work.seed &&
            ["queued", "running"].includes(previous.status)
          )
            return previous;
          if (
            ["resident-planning", "world-development"].includes(work.kind) &&
            work.automaticDate &&
            previous?.seed === work.seed &&
            ["failed", "interrupted"].includes(previous.status)
          )
            return previous;
          if (
            work.automaticDate &&
            !["resident-planning", "world-development"].includes(work.kind) &&
            previous?.seed === work.seed &&
            previous?.highWaterDate &&
            !(work.kind === "weekly-agenda" && work.repeatWeekId) &&
            work.automaticDate <= previous.highWaterDate
          )
            return previous;
          if (previous && work.kind === "weekly-agenda" && previous.seed === work.seed) {
            if (
              running.has(id) ||
              (work.automaticDate && !weeklyAgendaDue(previous, work.seed, work.automaticDate, work.repeatWeekId))
            )
              return previous;
            if (uncertainAttempt(previous)) {
              previous.replacement = copyBackgroundWork(work);
              return holdReplacement(previous);
            }
          }
          if (
            previous?.seed === work.seed &&
            residentWeek &&
            (running.has(id) || !["completed", "obsolete"].includes(previous.status) || uncertainAttempt(previous))
          )
            throw conflict("An Agenda request is already saved. Let it finish or retry it.");
          if (running.has(id) && previous) {
            superseded.add(previous.instanceId);
            previous.replacement = copyBackgroundWork(work);
            return previous;
          }
          return fresh(work, previous);
        },
        documents,
      );
      launch(id, documents);
    })().finally(() => reserving.delete(id));
    reserving.set(id, task);
    return task;
  }
  async function runJob(id: string, documents: CapabilityDocumentStore): Promise<void> {
    return withVillageClockWork(() =>
      measurePipeline("background work", { jobId: id }, () => runMeasuredJob(id, documents)),
    );
  }
  async function runMeasuredJob(id: string, documents: CapabilityDocumentStore): Promise<void> {
    const runOwner = owner;
    const responses = backgroundResponseStore(documents);
    let admitted: { id: string; instanceId: string; attempt: number; input: unknown; nativeInput: unknown } | undefined;
    const updateJob = async (update: Parameters<typeof changeJob>[1], unsubmitted?: Unsubmitted) => {
      const expected = job;
      const saved = await changeJob(
        id,
        (current) => {
          if (
            expected &&
            (!current ||
              current.id !== expected.id ||
              current.instanceId !== expected.instanceId ||
              current.attempt !== expected.attempt ||
              (current.owner !== expected.owner && current.owner !== runOwner))
          )
            throw new Obsolete("This job was replaced.");
          return update(current);
        },
        documents,
        unsubmitted,
      );
      return admitted &&
        saved.id === admitted.id &&
        saved.instanceId === admitted.instanceId &&
        saved.attempt === admitted.attempt &&
        saved.input !== null
        ? { ...saved, input: admitted.input }
        : saved;
    };
    let job = await readJob(id, documents);
    if (job) job = (await promoteReplacement(id, job, documents, runOwner)) ?? job;
    if (job?.replacement && uncertainAttempt(job)) {
      await updateJob((current) => {
        if (stopped || owner !== runOwner) return current!;
        if (current?.id !== job!.id || current.attempt !== job!.attempt)
          throw new Obsolete("Background replacement ownership changed.");
        return holdReplacement(current);
      });
      return;
    }
    if (!job || stopped || ["failed", "interrupted", "completed", "obsolete"].includes(job.status)) return;
    const recorded = await readForJob(job);
    const completionId = backgroundCompletionId({ format: 1, seed: job.seed, slotId: id, jobId: job.id });
    const completion =
      recorded.backgroundReceipts[id] === job.id ? null : await documents.getById(VILLAGES_PACKAGE_ID, completionId);
    if (completion) {
      readBackgroundCompletion(completion);
      if (completion.id !== completionId) throw new Error("Background completion proof identity changed.");
    }
    if (recorded.backgroundReceipts[id] === job.id || completion) {
      job = await updateJob((current) => {
        if (current?.id !== job!.id || current.attempt !== job!.attempt)
          throw new Obsolete("Background acknowledgement ownership changed.");
        return completedJob(current);
      });
      if (await promoteReplacement(id, job, documents, runOwner)) relaunch.add(id);
      return;
    }
    if (
      job.owner !== runOwner &&
      job.hasResult &&
      asRecord(job.input).foundingContract === 1 &&
      recorded.foundingPreparation?.status === "ready"
    ) {
      const prior = job;
      await updateJob((current) => {
        if (
          !current ||
          current.instanceId !== prior.instanceId ||
          current.attempt !== prior.attempt ||
          current.owner !== prior.owner ||
          !current.hasResult
        )
          throw new Obsolete("Agenda ownership changed.");
        return { ...current, owner: runOwner, status: "interrupted", error: "Saved preparation is ready to retry." };
      });
      return;
    }
    if (job.owner !== runOwner && job.steps.some((step) => step.status === "running")) {
      const prior = job;
      await updateJob((current) => {
        if (
          stopped ||
          owner !== runOwner ||
          current?.status !== prior.status ||
          current.owner !== prior.owner ||
          !current.steps.some((step) => step.status === "running")
        )
          throw new Obsolete("Pending work changed before recovery.");
        return {
          ...current,
          status: "interrupted",
          error: "Generation was interrupted. This request may already have incurred costs.",
          failure: {
            cause: "unknown_request",
            stage: "recovery",
            message: "Generation was interrupted. This request may already have incurred costs.",
          },
          owner: runOwner,
        };
      });
      return;
    }
    try {
      admitted = {
        id: job.id,
        instanceId: job.instanceId,
        attempt: job.attempt,
        nativeInput: job.input,
        input: readCapturedInput(job.kind, job.input, job.seed),
      };
      job = { ...job, input: admitted.input };
    } catch {
      await updateJob((current) => {
        if (!current || current.id !== job!.id || current.attempt !== job!.attempt)
          throw new Obsolete("Background capture ownership changed.");
        const message = "Saved background context is unavailable. Restore it from a checkpoint.";
        return {
          ...current,
          status: "failed",
          error: message,
          failure: { cause: "storage_application", stage: "recovery", message },
        };
      });
      return;
    }
    if (
      job.status === "paused" &&
      job.automaticDate &&
      !job.retrying &&
      !catchupBatchId(job) &&
      ["resident-planning", "world-development"].includes(job.kind) &&
      !job.hasResult &&
      !job.steps.some((step) => step.response || step.responseRef) &&
      reviewPace(await readForJob(job), job.simulationStep) === "off"
    )
      return;
    if (job.status === "paused" || job.owner !== runOwner) {
      const prior = job;
      try {
        // Village writes accept only active source jobs, including before provider dispatch.
        job = await updateJob((current) => {
          if (
            stopped ||
            owner !== runOwner ||
            superseded.has(prior.instanceId) ||
            current?.status !== prior.status ||
            current.owner !== prior.owner ||
            current.replacement ||
            current.steps.some((step) => step.status === "running")
          )
            throw new Obsolete("Saved work changed before resuming.");
          return { ...current, owner: runOwner, status: current.status === "paused" ? "queued" : current.status };
        });
      } catch (error) {
        if (!(error instanceof Obsolete)) throw error;
        if (stopped || owner !== runOwner) return;
        await reserving.get(id);
        const latest = await readJob(id, documents);
        if (
          latest?.status === prior.status &&
          latest.instanceId === prior.instanceId &&
          latest.attempt === prior.attempt &&
          latest.owner === prior.owner &&
          latest.replacement &&
          (uncertainAttempt(latest) || (await promoteReplacement(id, latest, documents, runOwner)))
        )
          relaunch.add(id);
        return;
      }
    }
    const controller = new AbortController();
    const runJobId = job.id;
    const runInstanceId = job.instanceId;
    const runAttempt = job.attempt;
    controllers.set(id, controller);
    let cursor = 0;
    let lastIndex = -1;
    let invoked = false;
    let replayed = false;
    let stage = "generation";
    let dispatched = false;
    let counted = false;
    const unsubmittedSteps = new Set<string>();
    const complete: BackgroundCompletion = async (model, messages, maxTokens, options) => {
      // Provider and token-limit changes do not invalidate already purchased responses.
      const fingerprint = backgroundRevision(messages);
      const sequential = cursor++;
      const named = options.checkpointId ? job!.steps.findIndex((step) => step.key === options.checkpointId) : -1;
      const index = options.checkpointId ? (named >= 0 ? named : job!.steps.length) : sequential;
      lastIndex = index;
      const saved = job!.steps[index];
      if (saved?.status === "completed") {
        if (saved.fingerprint !== fingerprint)
          throw new Obsolete("The generation inputs changed; saved responses cannot be mixed.");
        runtimeDebug("background completion replay", { jobId: id, step: index, fingerprint });
        replayed = true;
        return saved.response!;
      }
      const queuedAt = Date.now(),
        queuedClock = performance.now();
      return requestTurn(async () => {
        const admittedAt = Date.now(),
          queueMs = Math.max(0, Math.round(performance.now() - queuedClock));
        if (stopped || owner !== runOwner) throw new Paused("Background generation stopped.");
        const dispatchState = await readForJob(job!);
        const continuous = (state: typeof dispatchState) =>
          !!job!.automaticDate &&
          (job!.kind === "weekly-agenda" ||
            (["resident-planning", "world-development"].includes(job!.kind) &&
              (continuousLife(state) || simulationRunsHidden(state, catchupBatchId(job!), job!.simulationStep))));
        if ((!job!.finite || catchupBatchId(job!)) && !hasVillagePresence() && !continuous(dispatchState))
          throw new Paused("Waiting until Villages is visible.");
        if (pausedConnections.has(model.connectionId) && !job!.retrying) {
          job = await updateJob((current) => ({
            ...current!,
            connectionId: model.connectionId,
            connectionPaused: true,
          }));
          throw new Paused("This connection is paused. Retry an affected job to resume it.");
        }
        checkCurrent(job!, dispatchState);
        if (options.beforeBackgroundDispatch) {
          const fittedTokens = await options.beforeBackgroundDispatch();
          if (fittedTokens !== undefined) {
            if (
              typeof fittedTokens !== "number" ||
              !Number.isSafeInteger(fittedTokens) ||
              fittedTokens < 1 ||
              fittedTokens > maxTokens
            )
              throw new Error("Invalid background output-token allowance.");
            maxTokens = fittedTokens;
          }
          if (stopped || owner !== runOwner || controller.signal.aborted)
            throw new Paused("Background generation stopped.");
          if (superseded.has(runInstanceId)) throw new Obsolete("This job was replaced.");
          checkCurrent(job!, await readForJob(job!));
        }
        // Replay has already returned. Measure the complete outgoing request before any paid reservation.
        const resident = job!.kind === "resident-planning" ? readResidentPlanningInput(job!.input) : undefined;
        const opportunity = resident?.context.narration.opportunity;
        const activity = opportunity
          ? opportunity.id.startsWith("initiative-")
            ? "initiative"
            : opportunity.kind === "activity"
              ? "followup"
              : opportunity.kind === "encounter"
                ? "encounter"
                : "routine"
          : job!.kind === "world-development"
            ? "world"
            : (job!.kind === "weekly-agenda" && job!.automaticDate) ||
                (job!.kind === "agenda" && (!job!.finite || asRecord(job!.input).automaticAgenda === true))
              ? "agenda"
              : undefined;
        const run = job!.simulationStep
          ? dispatchState.eventAttempts?.simulation
          : simulationAbsence(dispatchState, catchupBatchId(job!));
        const automatic = activity
          ? measureAutomaticInput(
              model,
              messages,
              maxTokens,
              options.responseFormat,
              dispatchState,
              activity,
              !!resident?.reducedRecall,
              run?.id,
            )
          : undefined;
        if (["resident-planning", "world-development"].includes(job!.kind) && job!.automaticDate) {
          if (job!.requests >= 2 || (!job!.retrying && job!.requests >= 1 + Number(!!job!.automaticRetryUsed)))
            throw new Error("Automatic resident activity exhausted its principal request allowance.");
          let exhausted = false;
          await mutateForJob(job!, (state) => {
            exhausted = false;
            if (stopped || owner !== runOwner || controller.signal.aborted)
              throw new Paused("Background generation stopped.");
            if (superseded.has(runInstanceId)) throw new Obsolete("This job was replaced.");
            if (state.seed !== job!.seed) throw new Obsolete("Village identity changed.");
            if (!catchupBatchId(job!) && reviewPace(state, job!.simulationStep) === "off")
              throw new Paused("Activity is Off. Choose Quiet, Average or Busy to resume updates.");
            const actual = new ZonedDate(
              villageNow().toISOString(),
              state.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone,
            );
            if (!hasVillagePresence() && !continuous(state) && (!job!.finite || catchupBatchId(job!)))
              throw new Paused("Waiting until Villages is visible.");
            const reserved = state.eventAttempts?.attempts.some((row) => row.id === job!.id);
            if (
              (!catchupBatchId(job!) && localDateKey(actual) !== job!.automaticDate) ||
              !lifeRequestAvailable(state, catchupBatchId(job!), job!.simulationStep, job!.automaticDate, job!.id)
            ) {
              // A concurrent reservation can take the last slot. Do not park an unsent job indefinitely.
              if (!job!.steps.length && !uncertainAttempt(job!) && !job!.hasResult && !job!.partialResult) {
                exhausted = true;
                releaseReview(state, job!);
                return;
              }
              throw new Paused("Activity allowance reached.");
            }
            if (!reserved && !activityDispatched(job!) && !(automatic?.blocked && job!.kind === "world-development"))
              handlers.get(job!.kind)!.reserve?.(state, job!.input, job!.id);
            const meeting = resident?.context.bookedMeeting ? resident.context.narration.opportunity.id : undefined;
            if (
              meeting &&
              !reserved &&
              !activityDispatched(job!) &&
              !eventAttemptAvailable(
                state,
                job!.automaticDate!,
                actual.getTime(),
                undefined,
                job!.simulationStep,
                meeting,
              )
            )
              throw new Obsolete("This meeting no longer has an eligible review.");
            // A later month's admission can prune the original ledger row. The
            // same saved job's purchased request remains proof, not a new review.
            if (reserved || !activityDispatched(job!))
              reserveEventAttempt(
                state,
                job!.id,
                job!.automaticDate!,
                actual.getTime(),
                catchupBatchId(job!),
                job!.kind === "world-development"
                  ? asRecord(job!.input).sleepingZone
                    ? "room-arrangement"
                    : "world"
                  : "resident",
                job!.simulationStep,
                meeting,
              );
            // A skipped opportunity advances Pace once. It never spends a request or holds a Room.
            if (!automatic?.blocked)
              reserveLifeRequest(state, job!.id, catchupBatchId(job!), job!.simulationStep, !!reserved);
          });
          if (exhausted) throw new Obsolete("No Activity slot remains for this opportunity.");
          ports.activityChanged?.();
        }
        if (automatic?.blocked) {
          await recordBlockedInput(automatic);
          const empty =
            !job!.steps.length &&
            !job!.replacement &&
            !job!.hasResult &&
            !job!.partialResult &&
            !uncertainAttempt(job!) &&
            !job!.attemptHistory?.some((attempt) =>
              attempt.steps.some((step) => step.status === "running" || step.timing?.outcome === "unknown"),
            );
          if (empty && activity !== "agenda") {
            // A refused retry may already own a Room from a completed, unusable reply.
            // Retain claims for unresolved work and release only this exact attempt.
            if (job!.kind === "world-development" && activityDispatched(job!)) {
              const batch = catchupBatchId(job!);
              await mutateForJob(job!, (state) => {
                if (state.seed === job!.seed && state.narrative?.claims)
                  discardNarrativeClaims(state, (claim) => claim.attemptId === job!.id && claim.batchId === batch);
              });
            }
            if (job!.simulationStep)
              await mutateForJob(job!, (live) => releaseFinishedSimulation(live, job!.simulationStep));
            throw new Obsolete(INPUT_TOO_LARGE);
          }
          throw new WorkFailureError({
            cause: "insufficient_budget",
            stage: empty || job!.steps[0]?.agendaSlots ? "automatic-input" : job!.kind,
            message: INPUT_TOO_LARGE,
          });
        }
        counted = !catchupBatchId(job!);
        job = await updateJob((current) => {
          if (current?.id !== job!.id || superseded.has(current.instanceId))
            throw new Obsolete("This job was replaced.");
          if (current.steps[index]?.status === "running") throw new Paused("This request is already reserved.");
          current.status = "running";
          current.owner = runOwner;
          current.connectionId = model.connectionId;
          current.steps[index] = { key: options.checkpointId, fingerprint, status: "running" };
          current.steps[index].responseClaim = backgroundResponseClaim(current, index);
          unsubmittedSteps.add(current.steps[index].responseClaim.id);
          if (!catchupBatchId(job!)) current.requests++;
          return current;
        });
        const timing = {
          queuedAt: new Date(queuedAt).toISOString(),
          admittedAt: new Date(admittedAt).toISOString(),
          queueMs,
          requestedOutputTokens: maxTokens,
          ...(options.reasoningEffort ? { reasoningRequested: options.reasoningEffort } : {}),
          outcome: "pending" as const,
          firstResponseMs: null,
        };
        job = await updateJob((current) => {
          if (current?.id !== runJobId || current.attempt !== runAttempt || current.owner !== runOwner)
            throw new Obsolete("Request timing ownership changed.");
          current.steps[index]!.timing = timing;
          return current;
        });
        const claimedJob = job;
        const claim = claimedJob.steps[index]?.responseClaim;
        if (!claim) throw new Obsolete("The background request reservation changed before dispatch.");
        const assertActive = () => {
          if (stopped || owner !== runOwner || controller.signal.aborted)
            throw new Paused("Background generation stopped.");
          if (superseded.has(runInstanceId)) throw new Obsolete("This job was replaced.");
        };
        assertActive();
        const hostClock = performance.now();
        const hostTiming = { ...timing, hostStartedAt: new Date().toISOString() };
        let response: Awaited<ReturnType<BackgroundCompletion>>;
        try {
          const beforeDispatch = () => {
            assertActive();
            const batch = catchupBatchId(job!);
            if (batch && pendingCatchupDispatch.get(id) !== batch)
              throw new Obsolete("This catch-up opportunity is no longer active.");
            if ((!job!.finite || catchupBatchId(job!)) && !hasVillagePresence() && !continuous(dispatchState))
              throw new Paused("Waiting until Villages is visible.");
            if (
              job!.kind === "weekly-agenda" &&
              !job!.retrying &&
              !handlers.get(job!.kind)!.valid(dispatchState, job!.input)
            )
              throw new Obsolete("The weekly Agenda window has already started.");
            pendingCatchupDispatch.delete(id);
            if (job!.steps[index]?.responseClaim?.id !== claim.id)
              throw new Obsolete("The background request reservation changed before dispatch.");
            unsubmittedSteps.delete(claim.id);
            invoked = true;
            dispatched = true;
          };
          complete.beforeProviderDispatch = beforeDispatch;
          const startRequest = () =>
            withUsagePurpose(
              options.usagePurpose ?? "background",
              () => {
                if (!ports.tracksProviderDispatch?.(model)) beforeDispatch();
                return model.chatComplete(messages, {
                  ...(typeof options.temperature === "number" ? { temperature: options.temperature } : {}),
                  ...(options.reasoningEffort ? { reasoningEffort: options.reasoningEffort } : {}),
                  ...(options.verbosity ? { verbosity: options.verbosity } : {}),
                  ...(options.responseFormat ? { responseFormat: options.responseFormat } : {}),
                  maxTokens,
                  debugMode: false,
                  signal: options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal,
                });
              },
              automatic,
            );
          const request = catchupBatchId(job!)
            ? (
                await withCatchupAdmission(async () => {
                  const live = await readForJob(job!);
                  checkCurrent(job!, live);
                  assertActive();
                  if (!hasVillagePresence() && !continuous(live))
                    throw new Paused("Waiting until Villages is visible.");
                  job = await updateJob((current) => {
                    if (current?.id !== runJobId || current.attempt !== runAttempt || current.owner !== runOwner)
                      throw new Obsolete("Request admission ownership changed.");
                    current.requests++;
                    return current;
                  });
                  counted = true;
                  pendingCatchupDispatch.set(id, catchupBatchId(job!)!);
                  return { pending: startRequest() };
                })
              ).pending
            : startRequest();
          response = await request;
        } catch (error) {
          if (error instanceof Paused || error instanceof Obsolete) throw error;
          const lateResponses = backgroundResponseStore(documents);
          retainLateProviderResponse(error, (value) =>
            lateResponses.publish(claimedJob, index, value as Awaited<ReturnType<BackgroundCompletion>>).then(() => {}),
          );
          assertActive();
          const connectionIssue = connectionFailureKind(error, !!options.responseFormat);
          const pause = connectionIssue === "configuration";
          await updateJob((current) => {
            if (current?.id !== runJobId || current.attempt !== runAttempt || current.owner !== runOwner)
              throw new Obsolete("Request outcome ownership changed.");
            assertActive();
            current.connectionPaused = pause;
            current.usageComplete = false;
            current.steps[index]!.timing = {
              ...hostTiming,
              hostFinishedAt: new Date().toISOString(),
              hostMs: Math.max(0, Math.round(performance.now() - hostClock)),
              outcome: "unknown",
            };
            return current;
          });
          if (pause) {
            await persistConnectionPause(model.connectionId, true, assertActive, documents);
            assertActive();
            pausedConnections.add(model.connectionId);
          }
          throw new WorkFailureError({
            cause: "provider_exception",
            stage: "dispatch",
            connectionIssue,
            message:
              options.responseFormat &&
              /response[_ ]?format|json[_ ]?(?:object|mode|schema)/iu.test(String(error)) &&
              /unsupported|not support|invalid|unknown|not allowed|unrecognized/iu.test(String(error))
                ? "The selected connection rejected JSON mode. Choose a connection supporting JSON responses, then explicitly retry. No fallback request was made."
                : (error instanceof Error ? error.message : String(error)).slice(0, 300),
            requestedOutputTokens: maxTokens,
          });
        }
        stage = "response-storage";
        const savedResponse = await responses.publish(claimedJob, index, response);
        if (owner !== runOwner || stopped) throw new Paused("Background generation stopped.");
        job = await updateJob((current) => {
          if (
            current?.id !== runJobId ||
            current.owner !== runOwner ||
            current.steps[index]?.responseClaim?.id !== claim.id
          )
            throw new Obsolete("This job was replaced.");
          current.steps[index] = {
            key: options.checkpointId,
            fingerprint,
            status: "completed",
            response: savedResponse.response,
            responseRef: savedResponse.ref,
            responseClaim: claim,
            timing: {
              ...hostTiming,
              hostFinishedAt: new Date().toISOString(),
              hostMs: Math.max(0, Math.round(performance.now() - hostClock)),
              outcome: "complete",
            },
            ...(options.responseFormat ? { responseDiagnostics: responseDiagnostics(model, response, maxTokens) } : {}),
          };
          countResponse(current, response);
          return current;
        });
        dispatched = false;
        stage = "generation";
        if (job!.retrying) {
          try {
            await clearConnectionPause(model.connectionId, documents);
          } catch {
            throw new Paused("The response is saved, but connection recovery could not be saved.");
          }
        }
        return response;
      });
    };
    complete.signal = controller.signal;
    complete.readSavedCheckpoint = (key) => {
      // World development owns one unnamed step for its captured grant.
      if (key === undefined && (job!.kind !== "world-development" || job!.steps.length !== 1)) return;
      const index = job!.steps.findIndex((step) => step.key === key && step.status === "completed");
      const saved = job!.steps[index]?.response;
      if (!saved) return;
      lastIndex = index;
      replayed = true;
      const step = job!.steps[index]!;
      return {
        response: saved,
        requestedOutputTokens: step.timing?.requestedOutputTokens ?? step.responseDiagnostics?.requestedOutputTokens,
      };
    };
    complete.metadata = {
      id: job.id,
      kind: job.kind,
      attempt: job.attempt,
      cause: job.finite ? "Player-requested generation" : "Automatic: village time or resident agenda update",
    };
    try {
      checkCurrent(job, await readForJob(job));
      if (!job.hasResult) {
        const prior = job.retrying ? job.attemptHistory?.at(-1) : undefined;
        const retry = prior && {
          previousFailure: prior.failure,
          previousReasoning: prior.steps.at(-1)?.timing?.reasoningRequested,
        };
        const result = await backgroundCalls.run(complete, () => handlers.get(job!.kind)!.generate(job!.input, retry));
        if (stopped || owner !== runOwner) throw new Paused("Background generation stopped.");
        stage = "storage";
        job = await updateJob((current) => ({ ...current!, result, hasResult: true }));
      }
      if (job.retrying && pausedConnections.has(job.connectionId))
        await clearConnectionPause(job.connectionId, documents);
      stage = "application";
      let partialFailure: WorkFailure | undefined;
      let agendaSlots: AgendaSlots | undefined;
      await mutateForJob(job!, (state) => {
        if (stopped || owner !== runOwner) throw new Paused("Background generation stopped.");
        if (state.backgroundReceipts[id] === job!.id) return;
        checkCurrent(job!, state);
        agendaSlots = canSupplementAgenda(job!) && !pausedConnections.has(job!.connectionId) ? [] : undefined;
        partialFailure =
          handlers.get(job!.kind)!.apply(state, job!.input, job!.result, {
            retrying: job!.retrying,
            agendaSlots,
            simulation: !!job!.simulationStep || !!simulationAbsence(state, catchupBatchId(job!)),
            simulationId: job!.simulationStep
              ? state.eventAttempts?.simulation?.actionId === job!.simulationStep
                ? state.eventAttempts.simulation.id
                : undefined
              : simulationAbsence(state, catchupBatchId(job!))?.id,
          }) || undefined;
        if (!partialFailure) {
          state.backgroundReceipts[id] = job!.id;
          releaseFinishedSimulation(state, job!.simulationStep);
        }
      });
      if (partialFailure) {
        const consumed = lastIndex >= 0 ? lastIndex : job.steps.findLastIndex((step) => step.status === "completed");
        job = await updateJob((current) => {
          if (partialFailure?.stage === AGENDA_COVERAGE_STAGE && agendaSlots && consumed >= 0)
            current!.steps[consumed]!.agendaSlots = agendaSlots;
          return { ...current!, partialResult: true, failedStep: consumed >= 0 ? consumed : null };
        });
        throw new WorkFailureError(partialFailure);
      }
      stage = "acknowledgement";
      const appliedInput = job.input;
      const appliedFinite = job.finite;
      const wasRetry = job.retrying;
      job = await updateJob((current) => completedJob(current!));
      if (wasRetry) await recoverBackgroundWork().catch(() => {});
      await handlers
        .get(job.kind)!
        .afterApply?.(appliedInput, appliedFinite)
        .catch((error) => villagesLogger().warn("[villages] could not queue follow-up work: %s", String(error)));
    } catch (error) {
      if (owner !== runOwner || stopped) return;
      // A stale review can settle without publishing. Keep any saved reply and hold uncertain dispatches.
      const staleReturn =
        error instanceof ReturnOpportunityUnavailable &&
        !!catchupBatchId(job) &&
        (!activityDispatched(job) || (job.hasResult && !uncertainAttempt(job)));
      const obsolete = error instanceof Obsolete || staleReturn;
      const paused = error instanceof Paused;
      const message = (error instanceof Error ? error.message : String(error)).slice(0, 300);
      const failedInput = job.input;
      job = await updateJob(
        (current) => {
          if (
            !current ||
            current.id !== runJobId ||
            current.attempt !== runAttempt ||
            (current.owner !== job!.owner && current.owner !== runOwner) ||
            (current.owner !== runOwner && current.status === "running")
          )
            throw new Obsolete("This job was replaced.");
          // Only this live invocation can prove a saved reservation never reached its provider.
          if (
            (paused || obsolete) &&
            lastIndex >= 0 &&
            current.steps[lastIndex]?.status === "running" &&
            !current.steps[lastIndex].responseRef &&
            unsubmittedSteps.has(current.steps[lastIndex].responseClaim!.id)
          ) {
            current.steps.splice(lastIndex, 1);
            if (counted) current.requests = Math.max(0, current.requests - 1);
          }
          if (obsolete && current.replacement && uncertainAttempt(current)) return holdReplacement(current);
          const discard = obsolete && asRecord(current.input).coverage !== true;
          return {
            ...current!,
            status: discard
              ? "obsolete"
              : paused
                ? current!.steps.some((step) => step.status === "running")
                  ? "interrupted"
                  : "paused"
                : "failed",
            error: message,
            failedAt: obsolete || paused ? current!.failedAt : (current!.failedAt ?? new Date().toISOString()),
            failure:
              error instanceof WorkFailureError
                ? error.failure
                : obsolete || paused
                  ? current!.failure
                  : { cause: dispatched ? "unknown_request" : "storage_application", stage, message },
            failedStep: current!.partialResult
              ? current!.failedStep
              : current!.hasResult
                ? null
                : paused ||
                    obsolete ||
                    (!invoked && !replayed && !current!.steps[lastIndex]?.lateResponse) ||
                    ["storage", "response-storage"].includes(stage)
                  ? current!.failedStep
                  : Math.max(0, lastIndex),
            ...(discard ? { steps: [], input: null, result: undefined, hasResult: false } : {}),
          };
        },
        paused || obsolete
          ? {
              step:
                job.steps[lastIndex]?.responseClaim && unsubmittedSteps.has(job.steps[lastIndex].responseClaim!.id)
                  ? lastIndex
                  : undefined,
            }
          : undefined,
      );
      let automaticallyRetried = false;
      job = await retireExhaustedReview(job, documents);
      if (canAutomaticallyRetryBackgroundJob(job) && !pausedConnections.has(job.connectionId)) {
        try {
          const retryState = await readForJob(job);
          checkCurrent(job, retryState);
          const recovered = recoverSavedResult(job);
          if (
            !recovered &&
            job.automaticDate &&
            ["resident-planning", "world-development"].includes(job.kind) &&
            (!lifeRequestAvailable(retryState, catchupBatchId(job), job.simulationStep, job.automaticDate, job.id) ||
              (!catchupBatchId(job) && activityDate(retryState, villageNow()) !== job.automaticDate))
          )
            throw new Paused("Activity allowance reached.");
          job = await updateJob((current) => {
            automaticallyRetried = false;
            if (
              !current ||
              stopped ||
              owner !== runOwner ||
              controller.signal.aborted ||
              superseded.has(current.instanceId) ||
              pausedConnections.has(current.connectionId) ||
              !canAutomaticallyRetryBackgroundJob(current)
            )
              return current!;
            resetFailedAttempt(current, recovered);
            current.automaticRetryUsed = true;
            current.retrying = false;
            automaticallyRetried = true;
            return current;
          });
          if (automaticallyRetried) relaunch.add(id);
        } catch (retryError) {
          if (!(retryError instanceof Paused || retryError instanceof Obsolete)) throw retryError;
        }
      }
      if (!automaticallyRetried)
        await handlers
          .get(job.kind)
          ?.afterFailure?.(failedInput, job.status === "failed" && !job.replacement ? job.failure : undefined)
          .catch((followup) =>
            villagesLogger().warn("[villages] could not save failed work status: %s", String(followup)),
          );
    } finally {
      pendingCatchupDispatch.delete(id);
      if (controllers.get(id) === controller) controllers.delete(id);
    }
    if (await promoteReplacement(id, job, documents, runOwner)) relaunch.add(id);
  }
  function releaseReview(state: VillageState, job: Job) {
    if (state.seed !== job.seed) return;
    releaseFinishedSimulation(state, job.simulationStep);
    if (job.kind === "world-development" && state.narrative?.claims)
      discardNarrativeClaims(state, (claim) => claim.attemptId === job.id && claim.batchId === catchupBatchId(job));
  }
  // No purchased result to apply. A retry rejected before dispatch can have
  // zero steps, with the original claim already retained in background history.
  function unansweredPlan(job: Job) {
    if (
      job.kind !== "resident-planning" ||
      job.simulationStep ||
      job.replacement ||
      job.partialResult ||
      job.hasResult ||
      job.result !== undefined ||
      job.completedCount ||
      !["failed", "interrupted"].includes(job.status)
    )
      return false;
    if (!job.steps.length) return job.failure?.cause === "storage_application";
    const step = job.steps[0];
    return (
      job.steps.length === 1 &&
      step.status === "running" &&
      step.timing?.outcome === "unknown" &&
      !!step.timing.hostFinishedAt &&
      step.responseClaim?.instanceId === job.instanceId &&
      step.responseClaim.attempt === job.attempt &&
      !step.response &&
      !step.responseRef
    );
  }
  function expiredResidentPlan(job: Job, state: VillageState) {
    if (
      !job.automaticDate ||
      job.simulationStep ||
      job.skipPending ||
      job.seed !== state.seed ||
      state.backgroundReceipts[slotId(job)] === job.id ||
      job.automaticDate >= activityDate(state, villageNow())
    )
      return false;
    const unanswered = unansweredPlan(job);
    if (!unanswered && (!savedResidentApplication(job, "live") || uncertainAttempt(job))) return false;
    const input = readResidentPlanningInput(job.input);
    const capture = input.context.narration;
    if (
      input.catchup ||
      input.dateKey !== job.automaticDate ||
      capture.historical ||
      (!unanswered && state.processedActionIds.includes(capture.opportunity.id)) ||
      (job.steps.length && job.steps[0].key !== "resident-planning:gm:" + capture.opportunity.id) ||
      residentAuthorityMatches(state, capture)
    )
      return false;
    if (unanswered) return true;
    const encounter = asRecord(asRecord(asRecord(job.result).proposal).encounter);
    return capture.opportunity.kind === "encounter" && encounter.opportunityId === capture.opportunity.id;
  }
  // Older versions stored some encounters before checking their transcript. Only
  // the original, fully accounted response can prove this was a content failure.
  function rejectedSavedEncounter(job: Job) {
    if (
      !savedResidentApplication(job, catchupBatchId(job) ? "catchup" : "live") ||
      !asRecord(asRecord(job.result).proposal).encounter
    )
      return false;
    try {
      handlers.get(job.kind)?.recoverSavedResult?.(job.input, job.steps);
    } catch (error) {
      return error instanceof WorkFailureError && error.failure.cause === "invalid_reply";
    }
    return false;
  }
  function rejectedResidentEffects(job: Job) {
    return (
      job.kind === "resident-planning" &&
      job.hasResult &&
      !job.partialResult &&
      !job.replacement &&
      job.failure?.cause === "unsupported_outcome" &&
      job.failure.stage === "resident-effects" &&
      job.steps.length === 1 &&
      job.steps[0].status === "completed" &&
      job.steps[0].timing?.outcome === "complete" &&
      !!job.steps[0].responseRef
    );
  }
  function closeableReview(job: Job, state: VillageState) {
    const batch = catchupBatchId(job);
    if (
      state.seed !== job.seed ||
      state.backgroundReceipts[slotId(job)] === job.id ||
      (batch && state.returnCatchup?.batch?.id !== batch)
    )
      return false;
    const simulation = job.simulationStep || simulationAbsence(state, batch);
    // Closing an unanswered review must fence the opportunity as well as the job.
    if (unansweredPlan(job)) return !running.has(slotId(job)) && expiredResidentPlan(job, state);
    if (rejectedResidentEffects(job)) return true;
    if (!simulation && job.steps.length === 1 && !uncertainAttempt(job)) {
      if (job.hasResult) return job.kind === "resident-planning" && rejectedSavedEncounter(job);
      // A received invalid automatic reply cannot improve by waiting for the next day.
      return rejectedSimulationReply(job) && !recoverSavedResult(job);
    }
    if (!rejectedSimulationReply(job) || recoverSavedResult(job)) return false;
    return (
      !!(
        batch &&
        (state.villageLife || simulation) &&
        job.automaticRetryUsed &&
        canAutomaticallyRetryBackgroundJob({ ...job, automaticRetryUsed: undefined })
      ) ||
      (!batch && activityDate(state, villageNow()) !== job.automaticDate) ||
      !lifeRequestAvailable(state, batch, job.simulationStep, job.automaticDate, job.id)
    );
  }
  async function retireExhaustedReview(job: Job, documents: CapabilityDocumentStore) {
    if (
      (job.status !== "failed" && job.status !== "interrupted") ||
      !job.automaticDate ||
      job.skipPending ||
      job.connectionPaused ||
      !["resident-planning", "world-development"].includes(job.kind) ||
      !(
        unansweredPlan(job) ||
        (job.status === "failed" &&
          (rejectedSimulationReply(job) ||
            rejectedResidentEffects(job) ||
            savedResidentApplication(job, "live") ||
            savedCatchupApplication(job)))
      )
    )
      return job;
    const id = slotId(job);
    return ports.withCurrentJobWrite(async () => {
      const state = await readForJob(job);
      const eligible = (current: Job) =>
        current.id === job.id &&
        current.instanceId === job.instanceId &&
        current.attempt === job.attempt &&
        current.status === job.status &&
        !current.skipPending &&
        !current.connectionPaused &&
        current.steps[0]?.responseRef?.digest === job.steps[0]?.responseRef?.digest &&
        (closeableReview(current, state) ||
          (!unansweredPlan(current) && !running.has(id) && expiredResidentPlan(current, state)));
      const latest = await readJob(id, documents);
      if (!latest || !eligible(latest)) return job;
      if (
        unansweredPlan(latest) &&
        latest.steps.length &&
        (await backgroundResponseStore(documents).pending(latest, 0))
      )
        return latest;
      if (closeableReview(latest, state))
        await (ports.mutateVillageAuthority ?? mutateVillageState)((live) => {
          if (!closeableReview(latest, live)) throw new Obsolete("Review ownership changed.");
          releaseReview(live, latest);
          if (latest.kind === "resident-planning") {
            const { context, catchup } = readResidentPlanningInput(latest.input);
            const { opportunity, actors } = context.narration;
            // A capped, fully received automatic attempt bought no decision.
            // Deduplicate that optional question without inventing a review or
            // consuming another resident's turn, a revised Wish or new evidence.
            const attempt =
              !catchup &&
              !latest.simulationStep &&
              latest.failure?.cause === "output_limit" &&
              rejectedSimulationReply(latest) &&
              context.personal?.reviewAttempt;
            if (attempt && !live.processedActionIds.includes(attempt)) live.processedActionIds.push(attempt);
            const activity = live.residentPlans.activities?.[opportunity.id];
            if (
              opportunity.kind === "activity" &&
              activity?.outcome === "pending" &&
              actors.some(
                (actor) => actor.id === activity.resident.id && actor.incarnation === activity.resident.incarnation,
              )
            )
              activity.outcome = "quiet";
            if (!live.processedActionIds.includes(opportunity.id))
              live.processedActionIds = [...live.processedActionIds, opportunity.id].slice(-256);
          }
        });
      return changeJob(
        id,
        (current) => (current && eligible(current) ? { ...current, status: "obsolete", closedReview: true } : current!),
        documents,
      );
    });
  }
  function recoverSavedResult(job: Job): { result: unknown } | undefined {
    if (job.hasResult || !["failed", "interrupted", "paused"].includes(job.status)) return undefined;
    try {
      const result = handlers.get(job.kind)?.recoverSavedResult?.(job.input, job.steps);
      return result === undefined ? undefined : { result };
    } catch {
      // Keep private contents out of diagnostics; invalid replies use deliberate replacement.
      return undefined;
    }
  }
  function resetFailedAttempt(job: Job, recovered?: { result: unknown }): void {
    job.attemptHistory = [
      ...(job.attemptHistory ?? []),
      {
        attempt: job.attempt,
        requests: job.requests,
        tokens: job.usageComplete ? job.tokens : null,
        failure: job.failure,
        steps: job.steps.map(({ key, status, timing, responseDiagnostics }) => ({
          key,
          status,
          timing,
          responseDiagnostics,
        })),
      },
    ].slice(-8);
    if (recovered) {
      job.result = recovered.result;
      job.hasResult = true;
    } else if (job.failedStep !== null) {
      // A coverage retry keeps the original paid step. A deliberate retry after
      // interrupted settlement can also recover it without buying another reply.
      if (!job.steps[job.failedStep]?.agendaSlots) job.steps.splice(job.failedStep);
    } else if (job.steps.at(-1)?.status === "running") job.steps.pop();
    job.failedStep = null;
    if (job.partialResult) {
      job.hasResult = false;
      job.result = undefined;
      job.partialResult = false;
    }
    job.failure = undefined;
    job.failedAt = undefined;
    job.attempt++;
    job.owner = owner;
    job.status = "queued";
    job.error = "";
  }
  // Never skip a saved result or a running worker. Keep the original spending evidence.
  function skippable(job: Job, state: VillageState) {
    const step = job.steps[0];
    return (
      (job.simulationStep
        ? job.simulationStep === state.eventAttempts?.simulation?.actionId
        : exhaustedProviderFailure(job)) &&
      job.seed === state.seed &&
      (job.kind === "resident-planning" || job.kind === "world-development") &&
      !catchupBatchId(job) &&
      job.status === "failed" &&
      !job.replacement &&
      !job.partialResult &&
      state.backgroundReceipts[slotId(job)] !== job.id &&
      job.steps.length === 1 &&
      ((exhaustedProviderFailure(job) && !recoverSavedResult(job)) ||
        (step.status === "completed" &&
          step.timing?.outcome === "complete" &&
          !!step.responseRef &&
          (rejectedSimulationReply(job) ||
            (job.hasResult &&
              job.failure?.cause === "storage_application" &&
              job.failure.stage === "application" &&
              job.failure.message.startsWith("Memory: ")))))
    );
  }
  // Commit the hold before touching the Village. The normal receipt makes settlement replay-safe.
  async function settleSkip(job: Job, documents: CapabilityDocumentStore) {
    const id = slotId(job);
    if (
      !job.skipPending ||
      (!job.simulationStep && !exhaustedProviderFailure(job)) ||
      job.status !== "failed" ||
      job.partialResult ||
      job.replacement ||
      (uncertainAttempt(job) && !exhaustedProviderFailure(job))
    )
      throw conflict("This decision cannot be skipped.");
    await (ports.mutateVillageAuthority ?? mutateVillageState)((live) => {
      const ledger = live.eventAttempts,
        run = job.simulationStep ? ledger?.simulation : undefined;
      if (live.seed !== job.seed || !ledger || (job.simulationStep && run?.actionId !== job.simulationStep))
        throw conflict("The simulation changed during recovery.");
      if (live.backgroundReceipts[id] === job.id) return;
      if (job.kind === "resident-planning") {
        const opportunity = readResidentPlanningInput(job.input).context.narration.opportunity;
        if (!live.processedActionIds.includes(opportunity.id))
          live.processedActionIds = [...live.processedActionIds, opportunity.id].slice(-256);
      }
      live.backgroundReceipts[id] = job.id;
      if (job.kind === "world-development" && live.narrative?.claims)
        discardNarrativeClaims(live, (claim) => claim.attemptId === job.id && !claim.batchId);
      ledger.decisions = [
        ...(ledger.decisions ?? []),
        {
          ...(run ? { simulationId: run.id } : {}),
          at: new Date(live.clock?.simulationAt ?? villageNow().getTime()).toISOString(),
          kind: run ? "simulation" : "activity",
          people: [],
          result: "skipped",
          updates: 0,
          historical: false,
        },
      ].slice(-256);
      releaseFinishedSimulation(live, job.simulationStep);
    });

    const settled = await changeJob(
      id,
      (current) => {
        if (
          !current ||
          current.id !== job.id ||
          current.instanceId !== job.instanceId ||
          current.attempt !== job.attempt
        )
          throw conflict("The simulation changed during recovery.");
        if (current.status === "obsolete") return current;
        if (!current.skipPending || current.status !== "failed")
          throw conflict("The simulation changed during recovery.");
        delete current.skipPending;
        return { ...current, status: "obsolete", closedReview: true };
      },
      documents,
    );
    ports.activityChanged?.();
    return settled;
  }
  async function reviewHistory(job: Job, review: unknown) {
    const handler = handlers.get("starting-ties");
    const state = await readForJob(job);
    const acknowledged = job.hasResult && state.backgroundReceipts[slotId(job)] === job.id;
    if (!handler || (!acknowledged && !handler.valid(state, job.input)))
      throw conflict("Starting history changed. Refresh before using the saved reply.");
    if (!job.hasResult) return handler.recoverSavedResult?.(job.input, job.steps, review);
    // Preserve the validated result across storage failures, including lost acknowledgements.
    const step = job.steps.at(-1);
    const choice = asRecord(review);
    if (
      !step?.responseRef ||
      step.status !== "completed" ||
      Object.keys(choice).length !== 1 ||
      choice.citedNotesFrom !== step.responseRef.digest
    )
      throw conflict("The saved starting history changed during review.");
    return job.result;
  }
  async function retryBackgroundJob(
    id: string,
    expectedAttempt: number,
    actionId: string,
    expectedInstanceId: string,
    startingHistoryReview?: unknown,
    savedCatchupDigest?: string,
    simulationAction?: "skip" | "recover" | "retry",
    weekChoice?: "routine" | "renew",
  ): Promise<void> {
    const reviewing = startingHistoryReview !== undefined;
    const documents = villagesDocuments();
    if (stopped) throw new Error("Background work is stopped.");
    if (recoveryError) {
      if (reviewing) throw conflict("Background storage needs recovery before starting history can be reviewed.");
      await recoverBackgroundWork(documents);
      recoveryError = false;
    }
    if (
      !/^villages-background-[a-f0-9]{64}$/.test(id) ||
      !/^[a-zA-Z0-9-]{1,100}$/.test(actionId) ||
      !isBackgroundInstance(expectedInstanceId) ||
      !Number.isSafeInteger(expectedAttempt) ||
      expectedAttempt < 1
    )
      throw badRequest("Invalid background retry.");
    const action = backgroundRevision(
      weekChoice
        ? [expectedInstanceId, actionId, weekChoice]
        : simulationAction
          ? [expectedInstanceId, actionId, simulationAction]
          : reviewing
            ? [expectedInstanceId, actionId, startingHistoryReview]
            : [expectedInstanceId, actionId],
    );
    // A newer validator may understand a previously rejected, purchased reply.
    // Recovery is pure and deliberate; an invalid reply still uses the normal retry path.
    const foundPrior = await readJob(id, documents);
    if (
      foundPrior?.skipPending &&
      foundPrior.instanceId === expectedInstanceId &&
      foundPrior.attempt === expectedAttempt
    ) {
      if (simulationAction !== "skip") throw conflict("Finish skipping this decision first.");
      await settleSkip(foundPrior, documents);
      return;
    }
    if (foundPrior?.retryActions.includes(action)) return;
    if (!foundPrior || foundPrior.instanceId !== expectedInstanceId || foundPrior.attempt !== expectedAttempt)
      throw conflict("That job changed. Refresh its status before retrying.");
    if (foundPrior.kind === "starting-ties") {
      const { startingHistory } = await readForJob(foundPrior);
      if (startingHistory.conflicts.length || startingHistory.loreReview)
        throw conflict("Finish the open history review before retrying.");
    }
    let savedPrior = !running.has(id) ? await adoptLateResponses(id, foundPrior, documents) : foundPrior;
    if (weekChoice) {
      const prepare = handlers.get(savedPrior.kind)?.currentWeek;
      if (
        !prepare ||
        !canChooseCurrentWeek(savedPrior) ||
        reviewing ||
        simulationAction ||
        savedCatchupDigest ||
        running.has(id)
      )
        throw conflict("Check the saved Agenda before preparing another week.");
      const routine = weekChoice === "routine";
      await prepare(savedPrior, routine, async (week) => {
        // A reply may have arrived while gathering this week's context.
        const latest = await adoptLateResponses(id, savedPrior, documents);
        if (!canChooseCurrentWeek(latest)) throw conflict("Check the saved Agenda reply before retrying.");
        makeFinite(week);
        await changeJob(
          id,
          (job) => {
            if (job?.retryActions.includes(action)) return job;
            if (
              !job ||
              running.has(id) ||
              slotId(week) !== id ||
              week.seed !== job.seed ||
              backgroundRevision(nativeBackgroundJob(job)) !== backgroundRevision(nativeBackgroundJob(savedPrior))
            )
              throw conflict("The saved Agenda changed. Check the current week.");
            // Keep the old attempt in retention. A local routine is already a complete result.
            const next = fresh(week, job);
            next.retryActions.push(action);
            if (routine) {
              next.result = "basic";
              next.hasResult = true;
            } else next.retrying = true;
            return next;
          },
          documents,
        );
        superseded.delete(savedPrior.instanceId);
        launch(id, documents);
      });
      return;
    }
    if (
      simulationAction &&
      ((!savedPrior.simulationStep && simulationAction !== "skip") ||
        reviewing ||
        savedCatchupDigest ||
        running.has(id))
    )
      throw conflict("Refresh the simulation before continuing.");
    if (simulationAction === "skip") {
      const state = await readForJob(savedPrior);
      const pending = await changeJob(
        id,
        (current) => {
          if (
            !current ||
            current.instanceId !== expectedInstanceId ||
            current.attempt !== expectedAttempt ||
            current.id !== savedPrior.id ||
            running.has(id) ||
            !skippable(current, state) ||
            current.steps[0].responseRef?.digest !== savedPrior.steps[0].responseRef?.digest
          )
            throw conflict("This decision cannot be skipped. Refresh its status.");
          return { ...current, skipPending: true, retryActions: [...current.retryActions, action].slice(-32) };
        },
        documents,
      );
      await settleSkip(pending, documents);
      return;
    }
    let recovered: { result: unknown } | undefined;
    let refreshedInput: unknown;
    const rejectedStep = rejectedResidentSourceStep(savedPrior);
    if (savedCatchupDigest !== undefined) {
      if (savedCatchupApplication(savedPrior)?.savedReply !== savedCatchupDigest)
        throw conflict("That saved catch-up reply changed. Refresh its status.");
      // Parse the purchased bytes using their original capture. An application retry has no provider fallback.
      const result = handlers.get(savedPrior.kind)?.recoverSavedResult?.(savedPrior.input, savedPrior.steps);
      if (result === undefined) throw conflict("The retained catch-up reply could not be read.");
      recovered = { result };
    } else if (reviewing) {
      if (
        savedPrior.kind !== "starting-ties" ||
        !["failed", "interrupted", "paused"].includes(savedPrior.status) ||
        uncertainAttempt(savedPrior) ||
        savedPrior.replacement ||
        savedPrior.partialResult ||
        running.has(id)
      )
        throw conflict("That starting history is unavailable for review.");
      const result = await reviewHistory(savedPrior, startingHistoryReview);
      if (result === undefined) throw badRequest("The saved response could not be reviewed.");
      recovered = { result };
    } else if (
      !running.has(id) &&
      savedPrior.attempt === expectedAttempt &&
      !savedPrior.retryActions.includes(action) &&
      ["failed", "interrupted", "paused"].includes(savedPrior.status)
    ) {
      recovered = recoverSavedResult(savedPrior);
      if (!recovered && (!savedPrior.hasResult || savedPrior.partialResult) && !savedPrior.replacement) {
        const seed = savedPrior.seed;
        refreshedInput = await handlers.get(savedPrior.kind)?.refreshRetryInput?.(
          savedPrior.input,
          async () => {
            const state = await (ports.readVillageAuthority ?? readVillageState)({
              memories: savedPrior.kind === "weekly-agenda" && asRecord(savedPrior.input).coverage === true,
            });
            if (state.seed !== seed) throw conflict("That job belongs to a different Village.");
            return state;
          },
          savedPrior.steps,
        );
        if (refreshedInput !== undefined) {
          // A provider can publish its late reply while we read the new capture data.
          savedPrior = await adoptLateResponses(id, savedPrior, documents);
          recovered = recoverSavedResult(savedPrior);
        }
        if (!recovered && savedPrior.failure)
          await handlers.get(savedPrior.kind)?.beforeRetry?.(refreshedInput ?? savedPrior.input, {
            previousFailure: savedPrior.failure,
            previousReasoning: savedPrior.steps.at(-1)?.timing?.reasoningRequested,
          });
      }
      if (rejectedStep !== undefined && savedPrior.failure)
        await handlers.get(savedPrior.kind)?.beforeRetry?.(savedPrior.input, {
          previousFailure: savedPrior.failure,
          previousReasoning: savedPrior.steps[rejectedStep]?.timing?.reasoningRequested,
        });
    }
    if (
      simulationAction === "recover" &&
      (savedPrior.replacement || savedPrior.partialResult || (!recovered && !savedPrior.hasResult))
    )
      throw conflict("No usable saved reply. Refresh before choosing a paid retry.");
    if (
      !recovered &&
      !savedCatchupDigest &&
      (!savedPrior.hasResult || savedPrior.partialResult || rejectedStep !== undefined) &&
      savedPrior.automaticDate &&
      ["resident-planning", "world-development"].includes(savedPrior.kind) &&
      !lifeRequestAvailable(
        await readForJob(savedPrior),
        catchupBatchId(savedPrior),
        savedPrior.simulationStep,
        savedPrior.automaticDate,
        savedPrior.id,
      )
    )
      throw conflict("Activity allowance reached.");
    // Apply a saved partial response before discarding its bad rows. A lost effect
    // acknowledgement must not cause valid, purchased answers to be regenerated.
    await changeJob(
      id,
      (job) => {
        if (!job) throw new Error("That background job no longer exists.");
        if (job.skipPending) throw conflict("This decision is being skipped.");
        if (job.retryActions.includes(action)) return job;
        if (
          job.instanceId !== expectedInstanceId ||
          job.attempt !== expectedAttempt ||
          !["failed", "interrupted", "paused"].includes(job.status)
        )
          throw conflict("That job changed. Refresh its status before retrying.");
        if (running.has(id)) throw conflict("That job is still finishing.");
        if (
          savedCatchupDigest !== undefined &&
          (savedCatchupApplication(job)?.savedReply !== savedCatchupDigest ||
            backgroundRevision(job.input) !== backgroundRevision(savedPrior.input))
        )
          throw conflict("That saved catch-up reply changed during review.");
        if (reviewing) {
          if (
            job.kind !== "starting-ties" ||
            job.status !== savedPrior.status ||
            job.hasResult !== savedPrior.hasResult ||
            uncertainAttempt(job) ||
            job.partialResult ||
            job.replacement ||
            !recovered ||
            !job.steps.at(-1)?.responseRef ||
            job.steps.at(-1)?.responseRef?.digest !== savedPrior.steps.at(-1)?.responseRef?.digest
          )
            throw conflict("That saved starting history changed during review.");
          job.input = { startingHistoryReview, ...asRecord(job.input) };
        }
        if (
          rejectedStep !== rejectedResidentSourceStep(job) ||
          (rejectedStep !== undefined &&
            (job.id !== savedPrior.id ||
              job.steps[rejectedStep]?.responseRef?.digest !== savedPrior.steps[rejectedStep]?.responseRef?.digest))
        )
          throw conflict("The saved resident reply changed. Refresh its status.");
        if (
          simulationAction === "recover" &&
          (job.replacement ||
            job.partialResult ||
            job.id !== savedPrior.id ||
            (!job.hasResult && !recovered) ||
            job.steps[0]?.responseRef?.digest !== savedPrior.steps[0]?.responseRef?.digest)
        )
          throw conflict("The saved simulation reply changed.");
        if (job.replacement) {
          if (!isBackgroundInput(job.replacement) || slotId(job.replacement) !== id)
            throw new Error("The saved background replacement is invalid. Restore it from a backup.");
          const replacement = copyBackgroundWork(job.replacement);
          makeFinite(replacement);
          const next = fresh({ ...replacement, retryActionId: actionId }, job);
          next.retryActions.push(action);
          return next;
        }
        if (rejectedStep !== undefined) {
          // The application rejected this reply before writing a result. The job update retains its full receipt.
          job.hasResult = false;
          job.result = undefined;
          job.failedStep = rejectedStep;
        }
        if (savedCatchupDigest !== undefined && recovered) {
          // The paid attempt and its response claim stay together across repeated storage failures.
          job.result = recovered.result;
          job.owner = owner;
          job.status = "queued";
          job.failure = undefined;
          job.failedAt = undefined;
          job.error = "";
        } else {
          resetFailedAttempt(
            job,
            recovered && job.id === savedPrior.id && job.instanceId === savedPrior.instanceId ? recovered : undefined,
          );
        }
        if (refreshedInput !== undefined && job.id === savedPrior.id && !job.hasResult && !job.steps.length)
          job.input = refreshedInput;
        // Applying an already-purchased review must not resume other work on this connection.
        job.retrying = !reviewing && savedCatchupDigest === undefined && !(job.simulationStep && job.hasResult);
        makeFinite(job);
        job.retryActions = [...job.retryActions, action].slice(-32);
        return job;
      },
      documents,
    );
    superseded.delete(savedPrior.instanceId);
    launch(id, documents);
  }
  async function recoverBackgroundWork(documents = villagesDocuments()): Promise<void> {
    if (stopped) return;
    const responses = backgroundResponseStore(documents);
    const recoveryOwner = owner;
    const connections = await documents.list(VILLAGES_PACKAGE_ID, "background-connection");
    if (stopped || owner !== recoveryOwner) return;
    for (const record of connections)
      if (typeof (record.data as any)?.connectionId === "string")
        pausedConnections.add((record.data as any).connectionId);
    const records = await documents.list(VILLAGES_PACKAGE_ID, KIND);
    for (const record of records) {
      if (stopped || owner !== recoveryOwner) return;
      if (running.has(record.id)) continue;
      validateBackgroundJobRecord(record);
      const original = await responses.decode(record.data);
      let job = await adoptLateResponses(record.id, original, documents);
      if (stopped || owner !== recoveryOwner) return;
      if (job.connectionPaused) pausedConnections.add(job.connectionId);
      job = job.skipPending ? await settleSkip(job, documents) : await retireExhaustedReview(job, documents);
      const unknownRequest =
        original.owner !== recoveryOwner &&
        job.owner !== recoveryOwner &&
        original.steps.some((step) => step.status === "running") &&
        !(job.status === "failed" && exhaustedProviderFailure(job)) &&
        !["completed", "obsolete"].includes(job.status);
      const interruptedPreparation =
        job.owner !== recoveryOwner &&
        (job.kind === "wish" ||
          asRecord(job.input).foundingContract === 1 ||
          typeof asRecord(job.input).rebuildActionId === "string") &&
        !job.hasResult &&
        ["queued", "paused", "running"].includes(job.status);
      if (unknownRequest || interruptedPreparation) {
        const snapshot = backgroundRevision(nativeBackgroundJob(job));
        const message = unknownRequest
          ? "Generation was interrupted. This request may already have incurred costs."
          : "Preparation interrupted. Retry deliberately.";
        job = await changeJob(
          record.id,
          (current) => {
            if (
              stopped ||
              owner !== recoveryOwner ||
              !current ||
              current.id !== job.id ||
              current.instanceId !== job.instanceId ||
              current.attempt !== job.attempt
            )
              throw new Obsolete("Background recovery ownership changed.");
            if (running.has(record.id) || backgroundRevision(nativeBackgroundJob(current)) !== snapshot) return current;
            return {
              ...current,
              status: "interrupted",
              owner,
              error: message,
              ...(unknownRequest ? { failure: { cause: "unknown_request", stage: "recovery", message } } : {}),
            };
          },
          documents,
        );
      } else if (["queued", "paused", "running"].includes(job.status) || job.replacement) launch(record.id, documents);
      if (
        job.kind === "starting-ties" &&
        job.status === "failed" &&
        !job.replacement &&
        !job.hasResult &&
        job.steps.at(-1)?.status === "completed"
      )
        await handlers.get("starting-ties")?.afterFailure?.(job.input, job.failure, true);
      // A crash may have persisted the failed job before releasing the arrival's basic schedule.
      if (job.kind === "agenda" && !job.replacement && ["failed", "interrupted"].includes(job.status))
        await handlers.get("agenda")?.afterFailure?.(job.input);
    }
  }
  async function pendingStartingHistoryInputs(seed: string) {
    const rows = await villagesDocuments().list(VILLAGES_PACKAGE_ID, KIND);
    return rows.flatMap((row) => {
      const job = row.data as Job;
      if (job?.kind !== "starting-ties" || job.seed !== seed || ["completed", "obsolete"].includes(job.status))
        return [];
      validateBackgroundJobRecord(row);
      return [
        {
          input: job.input,
          failed: job.status === "failed" && !job.hasResult && !job.replacement && !uncertainAttempt(job),
        },
      ];
    });
  }
  async function backgroundWorkSummaries(simulation = false): Promise<BackgroundSummary[]> {
    const settling = simulation ? new Set(running.keys()) : undefined;
    const documents = villagesDocuments();
    const records = await documents.list(VILLAGES_PACKAGE_ID, KIND);
    const state = await (ports.readVillageAuthority ?? readVillageState)();
    const summaries: BackgroundSummary[] = [];
    const discardedReceipts: string[] = [];
    let removed = 0;
    for (const record of records) {
      // Unknown evidence is retained without making every other summary unavailable.
      if (!isBackgroundRecoveryRecord(record.data)) continue;
      try {
        validateBackgroundJobRecord(record);
      } catch {
        continue;
      }
      const job = record.data;
      const oldWorld = job.seed !== state.seed && job.replacement?.seed !== state.seed;
      const retired =
        job?.kind !== "resident-planning" &&
        job?.kind !== "world-development" &&
        job?.kind !== "weekly-agenda" &&
        job?.kind !== "starting-ties" &&
        job?.kind !== "personal-mail" &&
        !state.villagers.some((resident) => resident.characterId === job?.subjectId);
      if (
        !job ||
        retired ||
        oldWorld ||
        (["completed", "obsolete"].includes(job.status) && Date.parse(record.updatedAt) < Date.now() - 30 * 86_400_000)
      ) {
        const recovery = backgroundRecoveryState(job);
        // Explicit Reset ends the prior world's ownership; a removed subject alone does not.
        const disposable =
          oldWorld ||
          (!(job?.closedReview && (job.hasResult || !job.usageComplete)) &&
            ["completed", "failed", "abandoned"].includes(recovery));
        if (disposable && removed++ < 8 && !running.has(record.id))
          if (
            await ports.withCurrentJobWrite(
              async () =>
                sameCurrentJob(await documents.getById(VILLAGES_PACKAGE_ID, record.id), record) &&
                documents.remove(VILLAGES_PACKAGE_ID, record.id, record.revision),
            )
          ) {
            const subjectGone =
              job?.kind !== "resident-planning" &&
              job?.kind !== "world-development" &&
              job?.kind !== "personal-mail" &&
              !state.villagers.some((resident) => resident.characterId === job?.subjectId);
            if (subjectGone || job?.seed !== state.seed) discardedReceipts.push(record.id);
          }
        continue;
      }
      const stopped = ["failed", "interrupted", "paused"].includes(job.status);
      const historyStep =
        job.kind === "starting-ties" &&
        stopped &&
        !uncertainAttempt(job) &&
        !job.partialResult &&
        !job.replacement &&
        !running.has(record.id)
          ? job.steps.at(-1)
          : undefined;
      let savedHistoryDigest =
        historyStep?.status === "completed" &&
        historyStep.key === "starting-ties-v2:" + job.revision &&
        historyStep.responseDiagnostics?.responseLength !== 0 &&
        historyStep.responseDiagnostics?.parseStatus !== "invalid" &&
        !["length", "max_tokens"].includes(historyStep.responseDiagnostics?.finishReason ?? "") &&
        !["empty_output", "output_limit", "invalid_json"].includes(job.failure?.cause ?? "")
          ? historyStep.responseRef?.digest
          : undefined;
      if (savedHistoryDigest) {
        // A readable envelope alone does not mean the saved citations are usable.
        try {
          const saved = await backgroundResponseStore(documents).decode(job);
          if (!(await reviewHistory(saved, { citedNotesFrom: savedHistoryDigest }))) savedHistoryDigest = undefined;
        } catch {
          savedHistoryDigest = undefined;
        }
      }
      const simulation = !!job.simulationStep;
      let saved = !simulation && backgroundRecoveryState(job) === "recoverable";
      let canSkip = !!job.skipPending;
      if (
        (simulation || exhaustedProviderFailure(job)) &&
        stopped &&
        !job.skipPending &&
        !job.partialResult &&
        !job.replacement
      ) {
        try {
          const decoded = await backgroundResponseStore(documents).decode(job);
          saved = job.hasResult || !!recoverSavedResult(decoded);
          canSkip = skippable(decoded, state) && !running.has(record.id);
        } catch {
          // Unreadable evidence must not hide unrelated jobs or advertise a free recovery.
        }
      }
      summaries.push({
        ...(simulation ? { simulation: true as const } : {}),
        ...(saved && (simulation || ["failed", "interrupted"].includes(job.status))
          ? { savedWork: true as const }
          : {}),
        ...(canSkip ? { canSkip: true as const } : {}),
        ...(job.kind === "personal-mail" &&
          stopped &&
          backgroundRecoveryState(job) === "failed" && { canStopMail: true as const }),
        id: record.id,
        instanceId: job.instanceId,
        kind: job.kind,
        subjectId: job.subjectId,
        label: job.label,
        status: settling?.has(record.id) ? "running" : job.status,
        attempt: job.attempt,
        completedSteps:
          job.completedCount ||
          job.steps.filter((step, index) => step.status === "completed" && index !== job.failedStep).length,
        requests: job.requests,
        ...(asRecord(job.input).foundingContract === 1 ? { foundingTask: true as const } : {}),
        ...(job.kind === "starting-ties" && job.input ? { arrivalIds: arrivalIds(job, state) } : {}),
        ...(savedHistoryDigest ? { savedHistoryDigest } : {}),
        tokens: job.usageComplete ? job.tokens : null,
        error: job.error,
        connectionPaused: job.connectionPaused || pausedConnections.has(job.connectionId),
        failure: job.failure,
        updatedAt: record.updatedAt,
        failedAt: job.failedAt,
        ...(["failed", "interrupted"].includes(job.status)
          ? {
              supportDiagnostic: supportWorkDiagnostic(job.failure) ?? {
                code: job.status === "interrupted" ? "WORK_INTERRUPTED" : "WORK_FAILED",
              },
            }
          : {}),
      });
    }
    if (discardedReceipts.length)
      await (ports.mutateVillageAuthority ?? mutateVillageState)((current) => {
        for (const id of discardedReceipts)
          if (current.backgroundReceipts[id] === state.backgroundReceipts[id]) delete current.backgroundReceipts[id];
      });
    return summaries;
  }
  function startBackgroundWork(options: { now?: () => number } = {}): () => void {
    presenceNow = options.now ?? (() => performance.now());
    owner = randomUUID();
    const activation = owner;
    const logger = villagesLogger();
    stopped = false;
    sessions.clear();
    pendingPresence.clear();
    pausedConnections.clear();
    superseded.clear();
    recoveryError = false;
    recoveryReady = recoverBackgroundWork().catch((error) => {
      if (owner !== activation || stopped) return;
      recoveryError = true;
      logger.warn("[villages] could not recover background work: %s", String(error));
    });
    return () => {
      if (activation !== owner) return;
      stopped = true;
      sessions.clear();
      pendingPresence.clear();
      for (const controller of controllers.values()) controller.abort();
      for (const ticket of tickets.splice(0)) ticket.reject(new Paused("Background generation stopped."));
    };
  }
  async function settleBackgroundWork(): Promise<void> {
    while (reserving.size || running.size) await Promise.all([...reserving.values(), ...running.values()]);
  }
  async function previewBackgroundJobs() {
    const documents = villagesDocuments(),
      responses = backgroundResponseStore(documents);
    const records = await documents.list(VILLAGES_PACKAGE_ID, KIND);
    const previews = [];
    for (const record of records) {
      const job = record.data as Job;
      validateBackgroundJobRecord(record);
      const recovered =
        !job.hasResult &&
        ["failed", "interrupted", "paused"].includes(job.status) &&
        handlers.get(job.kind)?.recoverSavedResult
          ? recoverSavedResult(await responses.decode(job))
          : undefined;
      const completedSteps =
        job.completedCount ||
        job.steps.filter((step, i) => step.status === "completed" && (i !== job.failedStep || recovered)).length;
      const planned =
        job.kind === "agenda" ? agendaRequestCount(VILLAGE_WEEKDAYS) : job.kind === "weekly-agenda" ? 1 : null;
      previews.push({
        id: record.id,
        seed: job.seed,
        kind: job.kind,
        subjectId: job.subjectId,
        status: job.status,
        label: job.label,
        input: job.input,
        completedSteps,
        remainingRequests:
          ["completed", "obsolete"].includes(job.status) || job.hasResult || recovered
            ? 0
            : planned === null
              ? null
              : remainingRequests(planned, completedSteps),
        cause: job.finite ? "Player-requested generation" : "Automatic: village time or resident agenda update",
      });
    }
    return previews;
  }
  return {
    cancelReturnCatchup,
    registerBackgroundHandler,
    backgroundJobSnapshot: (kind: BackgroundKind, subjectId: string) => readJob(slotId({ kind, subjectId })),
    async prepareResidentPlanningSlot(subjectId: string, date: string) {
      const id = slotId({ kind: "resident-planning", subjectId });
      const job = await readJob(id);
      if (!job?.automaticDate || job.automaticDate >= date || running.has(id)) return job;
      if (job.status !== "failed" && job.status !== "interrupted") return job;
      return retireExhaustedReview(await adoptLateResponses(id, job), villagesDocuments());
    },
    pendingStartingHistoryInputs,
    decidingAutomaticRetry: (job: Job) => running.has(slotId(job)) && canAutomaticallyRetryBackgroundJob(job),
    backgroundStatus,
    hasVillagePresence,
    villageBackgroundPresence,
    queueBackgroundJob,
    retryBackgroundJob,
    recoverBackgroundWork,
    backgroundWorkSummaries,
    startBackgroundWork,
    settleBackgroundWork,
    previewBackgroundJobs,
  };
}
export type BackgroundWorkService = ReturnType<typeof createBackgroundWork>;
