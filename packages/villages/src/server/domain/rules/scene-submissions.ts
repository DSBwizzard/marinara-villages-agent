import type { VenueScene, VenueSubmission } from "../models/scene-model.js";
import type { VenueOperation } from "../models/operation-model.js";
import { immutableMemoryValue, memoryRequire } from "./memory-integrity.js";

const canonical = new WeakSet<object>();
export const isImmutableSceneSubmission = (value: VenueSubmission) => canonical.has(value);
export function reuseSceneSubmission(value: unknown, cast: ReadonlySet<string>): VenueSubmission | undefined {
  if (!value || typeof value !== "object" || !canonical.has(value)) return undefined;
  const row = value as VenueSubmission;
  return row.activeIdsAfterTurn?.some((id) => !cast.has(id)) ? undefined : row;
}
export function freezeSceneSubmissions(scene: Pick<VenueScene, "submissions">): VenueSubmission[] {
  return scene.submissions.map((row) => {
    const value = immutableMemoryValue(row);
    canonical.add(value);
    return value;
  });
}
export function assertSceneSubmissionCast(scene: Pick<VenueScene, "submissions" | "participants">) {
  const cast = new Set(scene.participants.map((person) => person.characterId));
  memoryRequire(
    scene.submissions.every((row) => !canonical.has(row) || reuseSceneSubmission(row, cast)),
    "captured Scene submission participant identity was removed",
  );
}
/** A mutation detaches only its selected immutable turn, including nested recovery and proposal state. */
export function mutableSceneSubmission(scene: Pick<VenueScene, "submissions">, id: string) {
  const index = scene.submissions.findIndex((row) => row.id === id);
  if (index < 0) return undefined;
  const row = scene.submissions[index];
  if (!canonical.has(row)) return row;
  return (scene.submissions[index] = structuredClone(row));
}

export function narrationBlocker(scene: Pick<VenueScene, "submissions">): string | null {
  return scene.submissions.some((turn) => turn.acceptance.status === "pending" || turn.acceptance.status === "held")
    ? "Recover the saved reply before continuing this Scene."
    : null;
}

/** A rejected writer response with no submission has nothing to apply on startup. */
export function isRejectedSceneDraft(operation: VenueOperation, submissions: readonly Pick<VenueSubmission, "id">[]) {
  const stage = operation.stage;
  if (
    operation.kind !== "turn" ||
    !operation.freshReply ||
    operation.status !== "interrupted" ||
    operation.input.mode !== "chat" ||
    operation.failure?.cause !== "invalid_reply" ||
    operation.failure.stage !== "scene-response" ||
    !stage.startsWith("writing-completion:") ||
    Object.keys(operation.checkpointClaims ?? {}).length ||
    submissions.some((turn) => turn.id === operation.id)
  )
    return false;
  const checkpoints = Object.keys(operation.checkpoints);
  const attempts = Object.entries(operation.attempts);
  return (
    checkpoints.length === 1 &&
    checkpoints[0] === "writing-request:" + stage.slice("writing-completion:".length) &&
    attempts.length === 1 &&
    attempts[0][0].startsWith(stage + ":") &&
    attempts[0][1].status === "rejected"
  );
}
