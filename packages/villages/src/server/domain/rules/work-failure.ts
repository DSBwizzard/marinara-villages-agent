import { asRecord, asTrimmedString } from "./coerce.js";
import type { SupportDiagnostic, SupportCode } from "../../../shared/contracts/support-diagnostic.js";
import { coerceResponseDiagnostics, type ResponseDiagnostics } from "./response-diagnostics.js";
import {
  sceneFailureDiagnostic,
  type SceneFailureDiagnostic,
  type SceneFailureMetadata,
} from "../../../shared/contracts/scene-failure-diagnostic.js";

/** The captured opportunity ended. Background work can retire without retrying. */
export class ObsoleteBackgroundWork extends Error {}

export const AGENDA_COVERAGE_STAGE = "agenda-coverage";
export const RESIDENT_SOURCE_REQUIRED = "lasting resident meaning needs its actual encounter or reflection";
export const RESIDENT_SOURCE_STAGE = "resident-planning-source";

/** Technical failures are distinct from a valid negative or uncertain interpretation. */
export type WorkFailure = {
  /** Exact bounded parser cause, available only in explicit owner diagnostics. */
  detail?: string;
  model?: string;
  connectionId?: string;
  cause:
    | "empty_output"
    | "output_limit"
    | "invalid_json"
    | "invalid_reply"
    | "missing_result"
    | "duplicate_result"
    | "unsupported_outcome"
    | "invalid_citation"
    | "provider_exception"
    | "unknown_request"
    | "storage_application"
    | "insufficient_budget";
  connectionIssue?: import("./connection-failure.js").ConnectionFailureKind;
  stage: string;
  message: string;
  finishReason?: string;
  requestedOutputTokens?: number;
  checkIds?: string[];
  responseDiagnostics?: ResponseDiagnostics;
  diagnostic?: SceneFailureDiagnostic;
};
export class WorkFailureError extends Error {
  constructor(public readonly failure: WorkFailure) {
    super(failure.message);
  }
}

export function isResidentSourceFailure(failure?: WorkFailure): boolean {
  return (
    (failure?.cause === "missing_result" && failure.stage === RESIDENT_SOURCE_STAGE) ||
    (failure?.cause === "storage_application" &&
      failure.stage === "application" &&
      failure.message === "Memory: " + RESIDENT_SOURCE_REQUIRED)
  );
}

const workProblemCodes: Partial<Record<WorkFailure["cause"], SupportCode>> = {
  unknown_request: "WORK_PROVIDER_OUTCOME_UNKNOWN",
  empty_output: "WORK_REPLY_EMPTY",
  output_limit: "WORK_REPLY_TRUNCATED",
  invalid_json: "WORK_REPLY_INVALID",
  invalid_reply: "WORK_REPLY_INVALID",
  insufficient_budget: "WORK_CONTEXT_TOO_LARGE",
};

export function supportWorkDiagnostic(failure?: WorkFailure): SupportDiagnostic | undefined {
  if (failure?.cause === "storage_application" && failure.stage === "application")
    return { code: "WORK_APPLICATION_FAILED" };
  const code = failure && workProblemCodes[failure.cause];
  return code ? { code } : undefined;
}

export function completionFailure(
  answer: { content: string | null; finishReason?: string },
  stage: string,
  requestedOutputTokens?: number,
): WorkFailure | undefined {
  const metadata = { stage, finishReason: answer.finishReason, requestedOutputTokens };
  if (["length", "max_tokens"].includes(answer.finishReason ?? ""))
    return {
      ...metadata,
      cause: "output_limit",
      message: "Response reached the output limit; explicit retry required.",
    };
  if (!(answer.content ?? "").trim())
    return { ...metadata, cause: "empty_output", message: "The model returned no answer; explicit retry required." };
}

export function metadataFailure(message: string, diagnostics?: ResponseDiagnostics): WorkFailure {
  return {
    cause: ["length", "max_tokens"].includes(diagnostics?.finishReason ?? "") ? "output_limit" : "missing_result",
    stage: "metadata",
    message,
    ...(diagnostics
      ? {
          finishReason: diagnostics.finishReason,
          requestedOutputTokens: diagnostics.requestedOutputTokens,
          responseDiagnostics: diagnostics,
        }
      : {}),
  };
}
export function coerceWorkFailure(value: unknown): WorkFailure | undefined {
  const raw = asRecord(value);
  const causes = [
    "empty_output",
    "output_limit",
    "invalid_json",
    "invalid_reply",
    "missing_result",
    "duplicate_result",
    "unsupported_outcome",
    "invalid_citation",
    "provider_exception",
    "unknown_request",
    "storage_application",
    "insufficient_budget",
  ];
  if (!causes.includes(String(raw.cause))) return undefined;
  const diagnostics = coerceResponseDiagnostics(raw.responseDiagnostics);
  const diagnostic = sceneFailureDiagnostic(raw.diagnostic);
  return {
    cause: raw.cause as WorkFailure["cause"],
    ...(["configuration", "request"].includes(String(raw.connectionIssue))
      ? { connectionIssue: raw.connectionIssue as WorkFailure["connectionIssue"] }
      : {}),
    stage: asTrimmedString(raw.stage).slice(0, 80),
    message: asTrimmedString(raw.message).slice(0, 500),
    ...(typeof raw.detail === "string" ? { detail: raw.detail.slice(0, 2000) } : {}),
    ...(typeof raw.model === "string" ? { model: raw.model.slice(0, 160) } : {}),
    ...(typeof raw.connectionId === "string" ? { connectionId: raw.connectionId.slice(0, 160) } : {}),
    ...(typeof raw.finishReason === "string" ? { finishReason: raw.finishReason.slice(0, 80) } : {}),
    ...(Number.isFinite(raw.requestedOutputTokens) ? { requestedOutputTokens: Number(raw.requestedOutputTokens) } : {}),
    ...(Array.isArray(raw.checkIds)
      ? {
          checkIds: raw.checkIds
            .filter((id): id is string => typeof id === "string")
            .slice(0, 64)
            .map((id) => id.slice(0, 160)),
        }
      : {}),
    ...(diagnostics ? { responseDiagnostics: diagnostics } : {}),
    ...(diagnostic ? { diagnostic } : {}),
  };
}

export function sceneFailureMetadata(failure?: WorkFailure): SceneFailureMetadata | undefined {
  if (!failure) return;
  const diagnostic =
    failure.diagnostic ||
    failure.responseDiagnostics ||
    failure.finishReason ||
    failure.requestedOutputTokens !== undefined
      ? sceneFailureDiagnostic({
          checks: [],
          rejected: 0,
          finishReason: failure.finishReason,
          requestedOutputTokens: failure.requestedOutputTokens,
          ...failure.responseDiagnostics,
          ...failure.diagnostic,
        })
      : undefined;
  return { failureCause: failure.cause, failureStage: failure.stage, ...(diagnostic ? { diagnostic } : {}) };
}
