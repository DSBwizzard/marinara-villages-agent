import { VillageApiError, villageRequestFailure } from "./api.js";
import {
  readSupportDiagnostic,
  supportHttpStatus,
  supportProblems,
} from "../../shared/contracts/support-diagnostic.js";

declare const VILLAGES_REPORT_VERSION: string;
declare const VILLAGES_REPORT_SERVER_BUILD: string;

const actions = {
  open: "Open Villages",
  render: "Display screen",
  founding: "Set up Village",
  draftVenue: "Draft Founding Venue",
  foundingArt: "Generate Founding Entrance artwork",
  preparation: "Prepare Village",
  scene: "Read Scene",
  person: "Open or edit People",
  appearance: "Edit Appearance",
  memory: "Read Memories",
  correctMemory: "Correct memory",
  project: "Update Project",
  projectDesign: "Save Project design",
  createProject: "Create Project",
  startProject: "Start Project work",
  navigate: "Open location",
  venue: "Update Venue",
  artwork: "Manage artwork",
  mailbox: "Read Mailbox",
  sendLetter: "Send letter",
  processLetter: "Process letter",
  settings: "Manage settings",
  connection: "Manage AI connections",
  localDraft: "Save browser draft",
  work: "Check saved work",
  catchup: "Catch up with Village life",
  agenda: "Prepare Agenda",
  repair: "Review or apply a repair",
  lore: "Read Lorebooks",
} as const;

const outcomes = {
  rejected: "Stopped before applying changes.",
  draftKept: "Kept the Venue draft. No artwork saved.",
  letterKept: "Saved the letter in Sent.",
  saved: "Saved changes. Couldn’t refresh the display.",
  readFailed: "Couldn’t read the requested information.",
  renderFailed: "The screen stopped rendering.",
  held: "Saved work needs review.",
  unknown: "Couldn’t confirm the outcome.",
} as const;

export type SupportAction = keyof typeof actions;
export type SupportOutcome = keyof typeof outcomes;

export function supportReportHeader(title = "Villages error report") {
  const version =
    typeof VILLAGES_REPORT_VERSION === "string" && /^\d+\.\d+\.\d+$/u.test(VILLAGES_REPORT_VERSION)
      ? VILLAGES_REPORT_VERSION
      : "development";
  const lines = [`${title} | ${version}`];
  if (typeof VILLAGES_REPORT_SERVER_BUILD === "string" && /^[0-9a-f]{16}$/u.test(VILLAGES_REPORT_SERVER_BUILD))
    lines.push(`Server build: ${VILLAGES_REPORT_SERVER_BUILD}`);
  return lines;
}

export type SupportNotice = {
  message: string;
  action: SupportAction;
  outcome?: SupportOutcome;
  diagnostic?: unknown;
  httpStatus?: number;
  elapsedMs?: number;
  attempts?: number;
};

export function requestNotice(cause: unknown, action: SupportAction, message: string): SupportNotice {
  const request = villageRequestFailure(cause);
  const error = cause instanceof VillageApiError ? cause : undefined;
  const transportCode =
    error?.code && ["NETWORK_ERROR", "RESPONSE_READ_FAILED", "INVALID_RESPONSE"].includes(error.code)
      ? error.code
      : undefined;
  return {
    action,
    message,
    outcome: request?.method === "GET" || request?.method === "HEAD" ? "readFailed" : undefined,
    diagnostic: error?.supportDiagnostic ?? readSupportDiagnostic({ code: transportCode }),
    httpStatus: error?.status,
    elapsedMs: request?.elapsedMs,
  };
}

export function supportReason(value: unknown): string | undefined {
  const code = readSupportDiagnostic(value)?.code;
  return code ? (supportProblems[code] as { reason?: string }).reason : undefined;
}

export function reportElapsed(elapsedMs: unknown) {
  if (typeof elapsedMs !== "number" || !Number.isSafeInteger(elapsedMs) || elapsedMs < 0) return;
  if (elapsedMs < 1000) return "under 1 s";
  if (elapsedMs < 10_000) return "1–10 s";
  if (elapsedMs < 60_000) return "10–60 s";
  return "60 s or more";
}

export function formatSupportReport(notice: SupportNotice) {
  const { code, engineStatus } = readSupportDiagnostic(notice.diagnostic) ?? { code: "UNCLASSIFIED_ERROR" as const };
  const { stage, reason, provider } = supportProblems[code] as { stage?: string; reason?: string; provider?: string };
  const { action, outcome, elapsedMs, attempts } = notice;
  const label = Object.hasOwn(actions, action) ? actions[action] : "Unknown action";
  const result = outcome && Object.hasOwn(outcomes, outcome) ? outcomes[outcome] : outcomes.unknown;
  const status = supportHttpStatus(notice.httpStatus);
  const imageRequest = action === "foundingArt" || action === "artwork";
  const duration = reportElapsed(elapsedMs);
  return [
    ...supportReportHeader(),
    `Action: ${label}`,
    `Outcome: ${result}`,
    `Stage: ${stage ?? "Unknown"}`,
    `Code: ${code}`,
    `Cause: ${reason ?? "Unknown"}`,
    status && `HTTP: ${status}`,
    engineStatus && `Engine response: HTTP ${engineStatus}`,
    (provider || imageRequest) && `Provider request: ${provider ?? "Couldn’t confirm whether it started."}`,
    duration && `Elapsed: ${duration}`,
    typeof attempts === "number" &&
      Number.isInteger(attempts) &&
      attempts >= 0 &&
      attempts < 100 &&
      `Recorded attempts: ${attempts}`,
  ]
    .filter(Boolean)
    .join("\n");
}
