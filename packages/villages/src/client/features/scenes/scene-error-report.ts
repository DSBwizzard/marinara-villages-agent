import type { RoomOperation } from "../../../shared/contracts/village.js";
import { messageFrom, VillageApiError, villageRequestFailure } from "../../shared/api.js";
import { sceneErrorCategory, sceneErrorCause } from "./scene-error-message.js";
import { reportElapsed, supportReportHeader } from "../../shared/support-report.js";
import {
  readSupportDiagnostic,
  supportProblems,
  type SupportDiagnostic,
} from "../../../shared/contracts/support-diagnostic.js";
import {
  sceneFailureDiagnostic,
  sceneJsonIssues,
  sceneReplyIssues,
  type SceneFailureDiagnostic,
  type SceneFailureMetadata,
} from "../../../shared/contracts/scene-failure-diagnostic.js";

const actions = {
  send: "Send message",
  move: "Move between Zones",
  open: "Open Scene",
  greet: "Generate opening",
  continue: "Continue without opening",
  close: "Conclude Scene",
  retry: "Retry saved request",
  replay: "Replay saved reply",
  notice: "Dismiss Scene notice",
  discard: "Discard Scene",
  read: "Read Scene playback",
  history: "Read Scene history",
  review: "Check saved action",
} as const;
type SceneAction = keyof typeof actions;

type RequestTrace = {
  action: SceneAction;
  /** Client-only identity for matching a transport failure to its saved outcome. */
  submissionId?: string;
  request?: string;
  status?: number;
  code?: string;
  elapsedMs?: number;
  failure?: SceneFailureMetadata;
  supportDiagnostic?: SupportDiagnostic;
};

export type SceneFailure = { message: string; trace: RequestTrace };
export type SceneGreetingFailure = { sessionId: string; message: string; trace?: RequestTrace };

const codes = new Set([
  "AI_CONNECTION_NOT_CONFIGURED",
  "SCENE_MESSAGE_TOO_LONG",
  "SCENE_BUSY",
  "SCENE_STALE",
  "SUBMISSION_MISMATCH",
  "OPERATION_INTERRUPTED",
  "NETWORK_ERROR",
  "RESPONSE_READ_FAILED",
  "INVALID_RESPONSE",
  "TIMEOUT",
  "ABORTED",
  "SCENE_RETRY_UNAVAILABLE",
  "SCENE_RETRY_BUSY",
]);
const causes = new Set([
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
]);
const stages = new Set([
  "admission",
  "scene-layout",
  "scene-response",
  "writing-request",
  "writing-completion",
  "greeting-reply",
  "turn-reply",
  "metadata",
  "complete",
  "interrupted",
  "reply",
]);
const failureStages = new Set([...stages, "reply-validation", "dispatch", "context-fit", "storage"]);
const resultStates = new Set(["running", "interrupted", "complete"]);
const operationLabels: Partial<Record<string, SceneAction>> = {
  turn: "send",
  move: "move",
  greet: "greet",
  close: "close",
};
const routes = new Set([
  "/rooms",
  "/rooms/turn",
  "/rooms/zone",
  "/rooms/leave",
  "/rooms/end",
  "/rooms/greet",
  "/rooms/active",
  "/rooms/continue",
  "/rooms/react",
  "/rooms/retry",
  "/rooms/debug/discard",
  "/rooms/:scene/operation",
  "/rooms/:scene/operations/:request",
  "/rooms/:scene/changes/replay",
  "/rooms/:scene/recovery",
  "/rooms/:scene/playback",
  "/rooms/:scene/history",
  "/rooms/:scene/notices/dismiss",
  "/places/:place",
]);

function requestLabel(method: string, path: string) {
  const route = path
    .replace(/^\/api\/villages/u, "")
    .replace(
      /^\/rooms\/[^/]+\/(operation|changes\/replay|recovery|playback|history|notices\/dismiss)$/u,
      "/rooms/:scene/$1",
    )
    .replace(/^\/rooms\/[^/]+\/operations\/[^/]+$/u, "/rooms/:scene/operations/:request")
    .replace(/^\/places\/[^/]+$/u, "/places/:place");
  return (method === "GET" || method === "POST" || method === "DELETE") && routes.has(route)
    ? method + " /api/villages" + route
    : undefined;
}

export function sceneFailure(
  cause: unknown,
  fallback: string,
  action: SceneAction,
  submissionId?: string,
): SceneFailure {
  const request = villageRequestFailure(cause);
  const api = cause instanceof VillageApiError ? cause : undefined;
  const failure = api?.sceneFailure;
  const code =
    api?.code ??
    (cause instanceof Error
      ? cause.name === "TimeoutError"
        ? "TIMEOUT"
        : cause.name === "AbortError"
          ? "ABORTED"
          : undefined
      : undefined);
  return {
    message: messageFrom(cause, fallback),
    trace: {
      action,
      submissionId,
      request: request && requestLabel(request.method, request.path),
      status: api?.status,
      code: code && codes.has(code) ? code : undefined,
      elapsedMs: request?.elapsedMs,
      supportDiagnostic: api?.supportDiagnostic,
      ...(failure
        ? {
            failure: {
              failureCause: failure.failureCause && causes.has(failure.failureCause) ? failure.failureCause : undefined,
              failureStage:
                failure.failureStage && failureStages.has(failure.failureStage) ? failure.failureStage : undefined,
              diagnostic: sceneFailureDiagnostic(failure.diagnostic),
            },
          }
        : {}),
    },
  };
}

export type SceneErrorReportItem = {
  id: string;
  title: string;
  message: string;
  trace?: RequestTrace;
  operation?: (Pick<RoomOperation, "kind" | "stage" | "status"> & SceneFailureMetadata) | null;
  held?: boolean;
  diagnostic?: SceneFailureDiagnostic;
  publishedWarning?: "expression" | "detail";
  reportedTurn?: { reference: string; outcome: "published" | "partial"; lines: number };
};

export function anonymousSceneErrorReport(items: SceneErrorReportItem[]) {
  const lines = supportReportHeader("Villages Scene error report");
  if (items.some((item) => item.reportedTurn)) {
    const build = lines.findIndex((line) => line.startsWith("Server build:"));
    if (build >= 0) lines[build] = "Current " + lines[build].replace("Server", "server");
    lines.push("Generating build: unavailable in saved turn");
  }
  for (const [index, item] of items.slice(0, 8).entries()) {
    const { trace, operation } = item;
    const support = readSupportDiagnostic(trace?.supportDiagnostic);
    const published = item.publishedWarning === "detail" || item.publishedWarning === "expression";
    const diagnostic = sceneFailureDiagnostic(item.diagnostic ?? operation?.diagnostic ?? trace?.failure?.diagnostic);
    const action =
      trace?.action ??
      (operation && Object.hasOwn(operationLabels, operation.kind) ? operationLabels[operation.kind] : undefined);
    const label = item.reportedTurn
      ? "Publish Scene reply"
      : action && Object.hasOwn(actions, action)
        ? actions[action]
        : published
          ? "Publish Scene reply"
          : item.held
            ? "Apply saved reply"
            : item.id === "reply-recovery"
              ? "Reconcile reply"
              : item.id === "reading"
                ? "Read Scene playback"
                : item.id === "greeting" || item.id === "opening-notice"
                  ? "Open Scene"
                  : "Scene request";
    lines.push("", `${index + 1}. ${label}`);
    if (item.reportedTurn) {
      const { reference, outcome, lines: count } = item.reportedTurn;
      lines.push(outcome === "partial" ? "Outcome: Published with omissions or repairs." : "Outcome: Published.");
      if (/^[a-f0-9]{24}$/u.test(reference)) lines.push(`Turn reference: ${reference}`);
      if (Number.isSafeInteger(count) && count >= 0) lines.push(`Visible reply lines: ${count}`);
    }
    if (published)
      lines.push(
        item.publishedWarning === "expression"
          ? "Outcome: Published the reply. Couldn’t show the expression."
          : "Outcome: Published the reply. Skipped one or more optional updates.",
        item.publishedWarning === "expression" ? "Code: EXPRESSION_UNAVAILABLE" : "Code: OPTIONAL_EFFECT_REJECTED",
      );
    const [method, route] = typeof trace?.request === "string" ? trace.request.split(" ") : [];
    const request = method && route ? requestLabel(method, route) : undefined;
    if (request) lines.push(`Request: ${request}`);
    const result = [
      trace?.status === 0
        ? "No HTTP response"
        : typeof trace?.status === "number" &&
            Number.isInteger(trace.status) &&
            trace.status >= 100 &&
            trace.status <= 599
          ? `HTTP ${trace.status}`
          : "",
      trace?.code && codes.has(trace.code) ? trace.code : "",
      reportElapsed(trace?.elapsedMs),
    ].filter(Boolean);
    if (result.length) lines.push(`Result: ${result.join(", ")}`);
    if (trace?.code === "SCENE_MESSAGE_TOO_LONG")
      lines.push("Cause: A line can be at most 4000 characters.", "Stage: input validation, before model dispatch");
    else {
      const category = sceneErrorCategory(sceneErrorCause(item.message));
      const failureCause = operation?.failureCause ?? trace?.failure?.failureCause;
      const phase = operation?.failureStage ?? trace?.failure?.failureStage;
      if (failureCause && causes.has(failureCause))
        lines.push(`${diagnostic && item.held ? "Operation code" : "Cause"}: ${failureCause}`);
      if (phase && failureStages.has(phase)) lines.push(`Phase: ${phase.replaceAll("-", " ")}`);
      else if ((diagnostic && item.held) || (published && item.publishedWarning === "detail"))
        lines.push("Phase: reply validation");
      if (diagnostic) {
        const routes = diagnostic.residentCrossings;
        if (routes)
          lines.push(
            `Resident routes: ${routes.offered} offered, ${routes.selected} selected, ${routes.committed ?? "unknown"} committed`,
          );
        if (diagnostic.replyIssue)
          lines.push("Reply parser: " + sceneReplyIssues[diagnostic.replyIssue] + " (" + diagnostic.replyIssue + ")");
        if (diagnostic.jsonIssue)
          lines.push(`JSON parser: ${sceneJsonIssues[diagnostic.jsonIssue]} (${diagnostic.jsonIssue})`);
        if (diagnostic.rejected && !diagnostic.checks.length) lines.push("Validator details: unavailable");
        for (const { code, path, expected } of diagnostic.checks)
          lines.push(
            `Validator: ${code}${path.length ? " at " + path.join(".") : ""}${expected ? ` (expected ${expected})` : ""}`,
          );
        if (diagnostic.rejected && diagnostic.rejected <= 256)
          lines.push(`${item.held || published ? "Rejected effects" : "Validation issues"}: ${diagnostic.rejected}`);
        const completion = [
          diagnostic.parseStatus && `parse ${diagnostic.parseStatus}`,
          diagnostic.finishReason && `finish ${diagnostic.finishReason}`,
          diagnostic.requestedOutputTokens !== undefined &&
            diagnostic.requestedOutputTokens <= 65_536 &&
            `${diagnostic.requestedOutputTokens} token output limit`,
          diagnostic.modelAttempts !== undefined &&
            diagnostic.modelAttempts < 100 &&
            `${diagnostic.modelAttempts} recorded model attempts`,
        ].filter(Boolean);
        if (completion.length) lines.push(`Completion: ${completion.join(", ")}`);
      }
      if (category) lines.push(`Detail: ${category}`);
      if (support && !failureCause) {
        const problem: { stage?: string; reason?: string } = supportProblems[support.code];
        lines.push(`Code: ${support.code}`);
        if (problem.stage && !phase) lines.push(`Phase: ${problem.stage}`);
        if (problem.reason && !category) lines.push(`Cause: ${problem.reason}`);
      }
      if (!support && !published && !item.held && !category && !diagnostic && !failureCause && !trace?.code)
        lines.push("Code: UNCLASSIFIED_ERROR", "Cause: Unknown");
    }
    const stage = typeof operation?.stage === "string" ? operation.stage.split(":")[0] : undefined;
    const saved = [
      stage === "draft"
        ? "unpublished, draft restored"
        : item.held
          ? "reply held"
          : operation?.status && resultStates.has(operation.status)
            ? operation.status
            : "",
      stage && stages.has(stage) ? `${item.held && diagnostic ? "last checkpoint" : "stage"} ${stage}` : "",
    ].filter(Boolean);
    if (saved.length) lines.push(`Saved request: ${saved.join(", ")}`);
    if (item.id === "reply-recovery") lines.push("Recovery: checking for a saved reply");
  }
  const report = lines.join("\n");
  return report.length <= 1900 ? report : report.slice(0, report.lastIndexOf("\n", 1880)) + "\n[More omitted]";
}
