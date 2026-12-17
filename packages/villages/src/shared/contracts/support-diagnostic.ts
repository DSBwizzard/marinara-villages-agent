export const supportProblems = {
  UNCLASSIFIED_ERROR: {},
  UNEXPECTED_SERVER_ERROR: { reason: "The server encountered an unexpected error." },
  UNEXPECTED_CLIENT_ERROR: { stage: "Browser rendering" },
  NETWORK_ERROR: { stage: "Wait for the server response", reason: "No HTTP response received." },
  RESPONSE_READ_FAILED: { stage: "Read the server response" },
  TIMEOUT: { stage: "Wait for the server response", reason: "The request timed out." },
  INVALID_RESPONSE: { stage: "Read the server response", reason: "The response was empty or invalid JSON." },
  AI_CONNECTION_NOT_CONFIGURED: { stage: "Check AI connection", reason: "Set up the required AI connection." },
  VILLAGE_FORMAT_UNSUPPORTED: { stage: "Check save format", reason: "This build can’t read the saved Village format." },
  SCENE_FORMAT_UNSUPPORTED: { stage: "Check save format", reason: "This build can’t read the saved Scene format." },
  STORAGE_SETTLING: { stage: "Check saved work", reason: "Earlier Village work is still settling." },
  IMAGE_DISABLED: {
    stage: "Check image connection",
    reason: "Image generation is off. Enable images in AI connections or upload an image.",
    provider: "Did not start.",
  },
  IMAGE_CONNECTION_MISSING: {
    stage: "Check image connection",
    reason: "Set up an image connection in Engine settings or upload an image.",
    provider: "Did not start.",
  },
  IMAGE_REFERENCE_LIMIT: {
    stage: "Check reference images",
    reason: "Engine accepts up to four reference images. Use fewer Lorebook images and try again.",
    provider: "Did not start.",
  },
  IMAGE_REFERENCES_UNSUPPORTED: {
    stage: "Check image connection",
    reason: "The image connection or its fallback can’t use these reference images.",
    provider: "Did not start.",
  },
  IMAGE_REFERENCES_UNAVAILABLE: {
    stage: "Load reference images",
    reason: "Couldn’t load the Lorebook reference images.",
    provider: "Did not start.",
  },
  IMAGE_CONNECTION_CHANGED: {
    stage: "Load reference images",
    reason: "The image connection changed while loading reference images.",
    provider: "Did not start.",
  },
  IMAGE_ENGINE_REFUSAL: { stage: "Receive Engine image response" },
  IMAGE_RESPONSE_INVALID: { stage: "Read generated image", reason: "Engine returned an unusable image." },
  ARTWORK_INTERRUPTED: { stage: "Recover artwork attempt" },
  UNCLASSIFIED_IMAGE_FAILURE: {},
  MAIL_PROCESSING_NOT_CONFIRMED: {
    stage: "Queue letter processing",
    reason: "Couldn’t confirm whether letter processing started.",
  },
  MAIL_PROCESSING_FAILED: { stage: "Process letter" },
  WORK_INTERRUPTED: { stage: "Recover saved work" },
  WORK_APPLICATION_FAILED: { stage: "Apply saved work", reason: "Villages could not apply the saved result." },
  WORK_FAILED: { stage: "Run saved work" },
  WORK_PROVIDER_OUTCOME_UNKNOWN: {
    stage: "Recover provider response",
    reason: "Couldn’t confirm whether the provider request finished.",
  },
  WORK_REPLY_EMPTY: { stage: "Validate provider reply", reason: "The model returned an empty reply." },
  WORK_REPLY_TRUNCATED: { stage: "Validate provider reply", reason: "The model’s reply reached its output limit." },
  WORK_REPLY_INVALID: { stage: "Validate provider reply", reason: "The model’s reply failed validation." },
  WORK_CONTEXT_TOO_LARGE: {
    stage: "Prepare model request",
    reason: "The required context exceeded the available space.",
  },
  WORK_PREPARATION_FAILED: { stage: "Prepare background work" },
  CATCHUP_CHECKPOINT_UNMATCHED: {
    stage: "Recover saved departure",
    reason: "No checkpoint matches the saved catch-up work.",
  },
  CATCHUP_DEPARTURE_RECOVERY_FAILED: {
    stage: "Recover saved departure",
    reason: "Villages couldn’t restore the saved departure.",
  },
  WORLD_ACTION_BLOCKED: {
    stage: "Check current Village state",
    reason: "The current Village state blocks this action.",
  },
} satisfies Record<string, { stage?: string; reason?: string; provider?: string }>;

export type SupportCode = keyof typeof supportProblems;
export type SupportDiagnostic = { code: SupportCode; engineStatus?: number };

export function supportHttpStatus(value: unknown) {
  return typeof value === "number" && Number.isInteger(value) && value >= 100 && value <= 599 ? value : undefined;
}

export function readSupportCode(value: unknown): SupportCode | undefined {
  return typeof value === "string" && Object.hasOwn(supportProblems, value) ? (value as SupportCode) : undefined;
}

export function readSupportDiagnostic(value: unknown): SupportDiagnostic | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const row = value as { code?: unknown; engineStatus?: unknown };
  const code = Object.hasOwn(row, "code") && readSupportCode(row.code);
  if (!code) return;
  const engineStatus =
    code === "IMAGE_ENGINE_REFUSAL" && Object.hasOwn(row, "engineStatus") && supportHttpStatus(row.engineStatus);
  return { code, ...(engineStatus ? { engineStatus } : {}) };
}
