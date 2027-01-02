import type { BackgroundInput, Job } from "../models/background-model.js";
import { isBackgroundInstance } from "./background-revision.js";
import { memoryHash } from "./memory-integrity.js";
import { AGENDA_COVERAGE_STAGE, isResidentSourceFailure } from "./work-failure.js";

export type WorkRecoveryState = "pending" | "recoverable" | "uncertain" | "completed" | "failed" | "abandoned";

/** Evidence wins over a terminal-looking label. This does not authorize deletion of replay protection. */
export function workRecoveryState(facts: {
  pending: boolean;
  uncertain: boolean;
  savedWork: boolean;
  completed: boolean;
  abandonmentFenced: boolean;
}): WorkRecoveryState {
  if (facts.uncertain) return "uncertain";
  if (facts.pending) return "pending";
  if (facts.savedWork) return "recoverable";
  if (facts.completed) return "completed";
  if (facts.abandonmentFenced) return "abandoned";
  return "failed";
}

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const kinds: Record<Job["kind"], true> = {
  "schedule-influence": true,
  "starting-ties": true,
  "resident-planning": true,
  "world-development": true,
  agenda: true,
  "weekly-agenda": true,
  wish: true,
  "personal-mail": true,
};
export const isBackgroundKind = (value: unknown): value is Job["kind"] =>
  typeof value === "string" && Object.hasOwn(kinds, value);
export function isBackgroundInput(value: unknown): value is BackgroundInput {
  return (
    record(value) &&
    isBackgroundKind(value.kind) &&
    ["seed", "subjectId", "revision", "label"].every((key) => typeof value[key] === "string") &&
    typeof value.finite === "boolean" &&
    Object.hasOwn(value, "input")
  );
}

/** Minimum evidence and identity required to retain and summarize an owned operation. */
export function isBackgroundRecoveryRecord(value: unknown): value is Job {
  if (!record(value)) return false;
  if (value.automaticRetryUsed !== undefined && value.automaticRetryUsed !== true) return false;
  if (
    typeof value.status !== "string" ||
    !["queued", "running", "paused", "failed", "interrupted", "completed", "obsolete"].includes(value.status)
  )
    return false;
  if (!["id", "seed", "kind", "subjectId"].every((key) => typeof value[key] === "string")) return false;
  if (!isBackgroundInstance(value.instanceId)) return false;
  if (!isBackgroundKind(value.kind)) return false;
  if (!Number.isSafeInteger(value.requests) || Number(value.requests) < 0 || typeof value.hasResult !== "boolean")
    return false;
  if (
    !Array.isArray(value.steps) ||
    !value.steps.every(
      (step) =>
        record(step) &&
        typeof step.fingerprint === "string" &&
        typeof step.status === "string" &&
        ["running", "completed"].includes(step.status) &&
        (step.response == null || record(step.response)) &&
        (step.responseRef === undefined || record(step.responseRef)) &&
        (step.timing === undefined ||
          (record(step.timing) &&
            typeof step.timing.outcome === "string" &&
            ["pending", "complete", "unknown"].includes(step.timing.outcome))),
    )
  )
    return false;
  if (value.partialResult !== undefined && typeof value.partialResult !== "boolean") return false;
  if (value.failure !== undefined && (!record(value.failure) || typeof value.failure.cause !== "string")) return false;
  if (value.replacement !== undefined && !isBackgroundInput(value.replacement)) return false;
  return true;
}

/** The last allowed send ended in a provider error. A late reply still needs validation. The provider may still have billed them.
 * Only an explicit skip fences the unapplied effect, retaining the claims and timings. */
export function exhaustedProviderFailure(job: Job) {
  const step = job.steps[0];
  return (
    !!job.automaticDate &&
    (job.kind === "resident-planning" || job.kind === "world-development") &&
    job.requests === 2 &&
    !job.hasResult &&
    job.result === undefined &&
    !job.replacement &&
    !job.partialResult &&
    job.failure?.cause === "provider_exception" &&
    job.failure.stage === "dispatch" &&
    job.steps.length === 1 &&
    !!step.responseClaim &&
    !!step.timing?.hostFinishedAt &&
    ((step.status === "running" && step.timing.outcome === "unknown" && !step.response && !step.responseRef) ||
      (step.status === "completed" &&
        step.timing.outcome === "complete" &&
        step.lateResponse === true &&
        !!step.responseRef))
  );
}

/** Background status alone cannot prove that a saved reply or interrupted request is disposable. */
export function backgroundRecoveryState(value: unknown): WorkRecoveryState {
  if (!isBackgroundRecoveryRecord(value)) return "uncertain";
  const job = value;
  const scheduled = ["queued", "running", "paused"].includes(job.status);
  const steps = job.steps ?? [];
  if (job.status === "obsolete" && job.closedReview === true && exhaustedProviderFailure(job)) return "abandoned";
  const closed =
    job.status === "obsolete" &&
    job.closedReview === true &&
    !job.partialResult &&
    !job.replacement &&
    (job.kind === "resident-planning" || job.kind === "world-development") &&
    steps.length === 1 &&
    steps[0].status === "completed" &&
    steps[0].timing?.outcome === "complete";
  return workRecoveryState({
    pending: scheduled || !!job.replacement,
    uncertain:
      !scheduled &&
      (steps.some(
        (step) =>
          step.status === "running" || (step.timing?.outcome === "unknown" && !step.response && !step.responseRef),
      ) ||
        (job.failure?.cause === "unknown_request" &&
          !job.hasResult &&
          !steps.some((step) => step.response || step.responseRef))),
    savedWork:
      !closed &&
      (!!job.hasResult ||
        !!job.partialResult ||
        job.result !== undefined ||
        steps.some((step) => step.response != null || step.responseRef != null)),
    completed: closed || job.status === "completed",
    // Obsolete is a scheduling label, not proof that every external callback/effect was reconciled.
    abandonmentFenced: false,
  });
}

export function canChooseCurrentWeek(job: Job): boolean {
  return (
    job.kind === "weekly-agenda" &&
    !!job.automaticDate &&
    !job.simulationStep &&
    record(job.input) &&
    job.input.coverage === true &&
    ["failed", "interrupted", "paused"].includes(job.status) &&
    !job.hasResult &&
    !job.partialResult &&
    !job.steps.some((step) => step.response || step.responseRef)
  );
}

export function rejectedResidentSourceStep(job: Job): number | undefined {
  const input = record(job.input) ? job.input : undefined;
  const result = record(job.result) ? job.result : undefined;
  const proposal = record(result?.proposal) ? result.proposal : undefined;
  const step = job.steps[0];
  if (
    job.kind === "resident-planning" &&
    job.status === "failed" &&
    record(input?.catchup) &&
    job.failure?.cause === "storage_application" &&
    job.failure.stage === "application" &&
    isResidentSourceFailure(job.failure) &&
    job.hasResult &&
    job.failedStep === null &&
    !job.partialResult &&
    !job.replacement &&
    proposal &&
    !proposal.encounter &&
    !proposal.reflection &&
    !proposal.mail &&
    Array.isArray(proposal.keep) &&
    proposal.keep.length > 0 &&
    job.steps.length === 1 &&
    step?.status === "completed" &&
    step.timing?.outcome === "complete" &&
    step.responseRef &&
    typeof step.response?.content === "string" &&
    result?.responseDigest === memoryHash(step.response.content) &&
    job.usageComplete
  )
    return 0;
}

/** A finished encounter or reflection may be applied again from its purchased reply, without calling the provider. */
export function savedCatchupApplication(job: Job | null) {
  if (job && record(job.input) && record(job.input.catchup)) return savedResidentApplication(job, "catchup");
}

export function savedResidentApplication(job: Job | null, mode: "catchup" | "live") {
  if (
    !job ||
    job.kind !== "resident-planning" ||
    job.status !== "failed" ||
    job.failure?.cause !== "storage_application" ||
    (job.failure.stage !== "application" && !(mode === "live" && job.failure.stage === "generation")) ||
    !record(job.input) ||
    (mode === "live" && !!job.input.catchup) ||
    !job.hasResult ||
    job.failedStep !== null ||
    job.partialResult ||
    job.replacement ||
    !job.usageComplete ||
    job.steps.length !== 1 ||
    !record(job.result) ||
    !record(job.result.proposal) ||
    (!record(job.result.proposal.encounter) && !record(job.result.proposal.reflection))
  )
    return;
  const step = job.steps[0];
  if (
    step.status !== "completed" ||
    step.timing?.outcome !== "complete" ||
    !step.responseRef ||
    step.responseClaim?.instanceId !== job.instanceId ||
    // A local retry can reuse the same instance's earlier paid response.
    (mode === "live" ? step.responseClaim.attempt > job.attempt : step.responseClaim.attempt !== job.attempt) ||
    step.responseClaim.id !== step.responseRef.id ||
    typeof step.response?.content !== "string" ||
    memoryHash(step.response.content) !== job.result.responseDigest
  )
    return;
  return { instanceId: job.instanceId, attempt: job.attempt, savedReply: step.responseRef.digest };
}

export function catchupGenerationRetry(job: Job | null): { instanceId: string; attempt: number } | undefined {
  if (job?.kind !== "resident-planning" || job.status !== "failed") return;
  const sourceFailure = isResidentSourceFailure(job.failure);
  if (sourceFailure && isResidentSourceFailure(job.attemptHistory?.at(-1)?.failure)) return;
  if (rejectedResidentSourceStep(job) !== undefined) return { instanceId: job.instanceId, attempt: job.attempt };
  if (!sourceFailure && job.failure?.cause !== "output_limit") return;
  const step = job.failedStep == null ? undefined : job.steps[job.failedStep];
  if (
    step?.status === "completed" &&
    step.timing?.outcome === "complete" &&
    step.responseRef &&
    job.usageComplete &&
    !job.hasResult &&
    !job.partialResult &&
    !job.replacement
  )
    return { instanceId: job.instanceId, attempt: job.attempt };
}

/** Only a finished, unusable model response can be retired when the Activity allowance runs out. */
export function rejectedSimulationReply(job: Job): boolean {
  const step = job.failedStep === null ? undefined : job.steps[job.failedStep];
  return (
    job.status === "failed" &&
    !job.replacement &&
    !job.partialResult &&
    !job.hasResult &&
    backgroundRecoveryState(job) !== "uncertain" &&
    step?.status === "completed" &&
    step.timing?.outcome === "complete" &&
    !!(step.response || step.responseRef) &&
    [
      "empty_output",
      "invalid_json",
      "invalid_reply",
      "missing_result",
      "duplicate_result",
      "output_limit",
      "invalid_citation",
      "unsupported_outcome",
    ].includes(job.failure?.cause ?? "")
  );
}

export function canSupplementAgenda(job: Job): boolean {
  const starter =
    job.kind === "agenda" &&
    record(job.input) &&
    record(job.input.weekPlan) &&
    job.input.weekPlan.ideas === true &&
    record(job.input.weekPlan.bootstrap) &&
    !job.input.weekActionId;
  const renewal =
    job.kind === "weekly-agenda" &&
    !!job.automaticDate &&
    record(job.input) &&
    job.input.coverage === true &&
    job.input.retryUnusable === true;
  return !!(
    (starter || renewal) &&
    job.requests === 1 &&
    !job.retrying &&
    !job.automaticRetryUsed &&
    !job.replacement &&
    !job.connectionPaused
  );
}

export function canAutomaticallyRetryBackgroundJob(job: Job): boolean {
  const failed = job.failedStep === null ? undefined : job.steps[job.failedStep];
  const personalAgenda = canSupplementAgenda(job);
  // The coverage check runs against live reservations before the week is committed.
  const supplement =
    personalAgenda &&
    job.failure?.stage === AGENDA_COVERAGE_STAGE &&
    job.failure.cause === "missing_result" &&
    job.partialResult &&
    job.hasResult;
  const guardedCatchupRetry =
    job.kind === "resident-planning" &&
    job.retrying &&
    (job.attemptHistory?.at(-1)?.failure?.cause === "output_limit" ||
      isResidentSourceFailure(job.attemptHistory?.at(-1)?.failure)) &&
    record(job.input) &&
    record(job.input.catchup);
  return (
    job.kind !== "personal-mail" &&
    (job.kind !== "weekly-agenda" || personalAgenda) &&
    job.kind !== "starting-ties" &&
    !(
      job.kind === "agenda" &&
      !personalAgenda &&
      record(job.input) &&
      (typeof job.input.weekActionId === "string" || record(job.input.weekPlan))
    ) &&
    job.status === "failed" &&
    !guardedCatchupRetry &&
    !isResidentSourceFailure(job.failure) &&
    !job.automaticRetryUsed &&
    !job.connectionPaused &&
    !job.replacement &&
    (!!supplement || (!job.hasResult && !job.partialResult)) &&
    (["empty_output", "invalid_json", "missing_result", "duplicate_result"].includes(job.failure?.cause ?? "") ||
      (personalAgenda && job.failure?.cause === "output_limit")) &&
    backgroundRecoveryState(job) !== "uncertain" &&
    failed?.status === "completed" &&
    failed.timing?.outcome === "complete" &&
    !!(failed.response || failed.responseRef)
  );
}
