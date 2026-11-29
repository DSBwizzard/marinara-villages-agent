import type { BackgroundInput, Job } from "../models/background-model.js";
import { isBackgroundInstance } from "./background-revision.js";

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

/** Background status alone cannot prove that a saved reply or interrupted request is disposable. */
export function backgroundRecoveryState(value: unknown): WorkRecoveryState {
  if (!isBackgroundRecoveryRecord(value)) return "uncertain";
  const job = value;
  const scheduled = ["queued", "running", "paused"].includes(job.status);
  const steps = job.steps ?? [];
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
      !!job.hasResult ||
      !!job.partialResult ||
      job.result !== undefined ||
      steps.some((step) => step.response != null || step.responseRef != null),
    completed: job.status === "completed",
    // Obsolete is a scheduling label, not proof that every external callback/effect was reconciled.
    abandonmentFenced: false,
  });
}

export function rejectedBackgroundStep(job: Job): number | null {
  if (job.failedStep !== null) return job.failedStep;
  const index = job.steps.length - 1;
  const step = job.steps[index];
  // Older Agenda jobs could save a rejected reply without marking its step.
  return job.kind === "agenda" &&
    job.status === "failed" &&
    !job.hasResult &&
    !job.partialResult &&
    job.usageComplete &&
    job.steps.length === 1 &&
    job.failure?.cause === "missing_result" &&
    job.failure.stage === "metadata" &&
    step?.key === "founding-routine-v2" &&
    step.status === "completed" &&
    step.timing?.outcome === "complete"
    ? index
    : null;
}

export function initialAgendaPersonalization(job: Job): boolean {
  if (job.kind !== "agenda" || !record(job.input)) return false;
  const { characterId, foundingContract, weekActionId, weekPlan } = job.input;
  if (characterId !== job.subjectId || foundingContract === 1 || typeof weekActionId === "string") return false;
  return (
    weekPlan === undefined ||
    (record(weekPlan) &&
      record(weekPlan.bootstrap) &&
      Array.isArray(weekPlan.residents) &&
      weekPlan.residents.length === 1 &&
      record(weekPlan.residents[0]) &&
      weekPlan.residents[0].id === characterId)
  );
}

export function canAutomaticallyRetryBackgroundJob(job: Job): boolean {
  const rejected = rejectedBackgroundStep(job);
  const failed = rejected === null ? undefined : job.steps[rejected];
  return (
    job.kind !== "personal-mail" &&
    job.kind !== "weekly-agenda" &&
    !(
      job.kind === "agenda" &&
      record(job.input) &&
      (typeof job.input.weekActionId === "string" ||
        (record(job.input.weekPlan) && !initialAgendaPersonalization(job)) ||
        job.retrying)
    ) &&
    job.status === "failed" &&
    !job.automaticRetryUsed &&
    !job.connectionPaused &&
    !job.replacement &&
    !job.hasResult &&
    !job.partialResult &&
    ["empty_output", "invalid_json", "missing_result", "duplicate_result"].includes(job.failure?.cause ?? "") &&
    backgroundRecoveryState(job) !== "uncertain" &&
    failed?.status === "completed" &&
    failed.timing?.outcome === "complete" &&
    !!(failed.response || failed.responseRef)
  );
}
