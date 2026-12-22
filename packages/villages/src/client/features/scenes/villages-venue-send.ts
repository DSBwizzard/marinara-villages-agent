import { createVillagesClientId } from "../../shared/request-id.js";
import {
  sameSceneComposition,
  sceneInputComposition,
  type ScenePartEnd,
} from "../../../shared/helpers/scene-composer.js";

export function shouldSubmitVenueKey(key: string, shiftKey: boolean, composing: boolean, sendOnEnter = false): boolean {
  return sendOnEnter && key === "Enter" && !shiftKey && !composing;
}

type SceneSendInput = {
  zoneId?: string;
  trespass?: true;
  trespassReaction?: string;
  companions?: string[];
  follow?: true;
  message?: string;
  mode?: string;
  targetId?: string;
  rememberFor?: string;
  plan?: import("../../../shared/contracts/agenda.js").ScenePlan;
  moveWithZoneId?: string;
  accessRequest?: import("../../../shared/contracts/village.js").SceneAccessRequest;
  sceneAction?: import("../../../shared/contracts/village.js").SceneAction;
  sayLength?: number;
  composition?: ScenePartEnd[];
  contact?: { kind?: string; boundaryZoneId?: string };
};
type SavedSceneRequest = {
  freshReply?: true;
  recoverable?: boolean;
  id: string;
  status: string;
  kind?: string;
  attemptId?: string;
  error?: string;
  acceptance?: string;
  stage?: string;
  input?: SceneSendInput | null;
};

/** Only a deliberate Send authorizes another provider request. */
export function sceneResend(
  saved: SavedSceneRequest | null,
  input: SceneSendInput,
  submissionId: string,
): { submissionId: string; retryOfAttemptId?: string; replaceOfOperationId?: string } {
  if (saved?.stage === "draft")
    return { submissionId: submissionId === saved.id ? createVillagesClientId() : submissionId };
  if (
    !saved?.input ||
    (saved.kind === "retry" && saved.status === "interrupted") ||
    (saved.status === "complete" && (!saved.error || saved.kind === "greet"))
  )
    return { submissionId };
  if (saved.status === "running") throw new Error("This Scene is still responding. Your draft is preserved.");
  const prior = saved.input;
  const same =
    prior.zoneId === input.zoneId &&
    prior.trespass === input.trespass &&
    prior.follow === input.follow &&
    JSON.stringify([...(prior.companions ?? [])].sort()) === JSON.stringify([...(input.companions ?? [])].sort()) &&
    prior.message === input.message &&
    prior.mode === input.mode &&
    (prior.targetId || "") === (input.targetId || "") &&
    prior.rememberFor === input.rememberFor &&
    JSON.stringify(prior.plan) === JSON.stringify(input.plan) &&
    prior.moveWithZoneId === input.moveWithZoneId &&
    JSON.stringify(prior.accessRequest) === JSON.stringify(input.accessRequest) &&
    JSON.stringify(prior.sceneAction) === JSON.stringify(input.sceneAction) &&
    sameSceneComposition(sceneInputComposition(prior), sceneInputComposition(input)) &&
    prior.contact?.kind === input.contact?.kind &&
    prior.contact?.boundaryZoneId === input.contact?.boundaryZoneId;
  if (saved.kind === "turn" && (saved.recoverable || saved.acceptance === "pending")) {
    if (!same) throw new Error("Recover the saved reply before sending a new message. Your draft is preserved.");
    return { submissionId: saved.id, retryOfAttemptId: saved.attemptId };
  }
  if (saved.kind === "turn" && prior.mode === "chat" && !prior.trespassReaction)
    throw new Error("The previous message is still being checked. Your draft is preserved.");
  if (same && !saved.freshReply && saved.acceptance !== "held" && saved.acceptance !== "abandoned")
    return { submissionId: saved.id, retryOfAttemptId: saved.attemptId };
  if (saved.kind !== "turn")
    throw new Error("Recover the saved request before changing this action. Your edits are preserved.");
  return {
    submissionId: submissionId === saved.id ? createVillagesClientId() : submissionId,
    retryOfAttemptId: saved.attemptId,
    replaceOfOperationId: saved.id,
  };
}
