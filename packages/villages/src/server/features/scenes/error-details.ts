import type { VenueScene, VenueSubmission } from "../../domain/models/scene-model.js";
import { memoryHash } from "../../domain/rules/memory-integrity.js";
import { INFORMAL_NPC_OFFER, NO_RESIDENT_AGENDA } from "../../domain/rules/agenda-overview.js";
import { privateRejectedText } from "../../domain/rules/rejected-response.js";
import { sceneFailureDiagnostic } from "../../../shared/contracts/scene-failure-diagnostic.js";
import { asRecord } from "../../domain/rules/coerce.js";
import {
  MISSING_PRIVATE_STATE_EVIDENCE,
  MISSING_RELATIONSHIP_EVENT,
  INVALID_RELATIONSHIP_RECORD,
  INELIGIBLE_RELATIONSHIP_ACTOR,
  UNWITNESSED_ROMANTIC_INTERACTION,
  ROOM_OUTCOME_UNVERIFIED,
  UNWITNESSED_CONTINUITY_SUPPORT,
} from "../../domain/rules/continuity.js";
import { ACTOR_MEMORY_TARGETS_ROOM, SCENE_REPLY_NOT_PERCEIVED } from "../../domain/rules/narration-acceptance.js";
import { MISSING_CONTINUITY_TEXT } from "../../domain/rules/narration-contract.js";
import {
  SCENE_ATTEMPT_NOT_OBSERVED,
  SCENE_PRIVATE_INPUT_NOT_EVIDENCE,
  SCENE_IMPRESSION_NOT_EVIDENCE,
  UNKNOWN_SCENE_LINE,
  UNKNOWN_SPOKEN_LINE,
} from "../../domain/rules/narration-sources.js";
import { badGateway } from "../../domain/rules/errors.js";
import { SCENE_EXPRESSION_REJECTION } from "../../domain/rules/sprite-expressions.js";
import { sceneFailureMetadata, type WorkFailure } from "../../domain/rules/work-failure.js";

import { UNSUPPLIED_ACCESS_ZONE } from "../../domain/rules/narration-access.js";
import { UNRESTRICTED_ENTRANCE } from "../../domain/rules/venue-access.js";

const ruleChecks = new Map([
  [
    "Mari's introduction needs a greeting and a final spoken farewell.",
    { code: "invalid_visitor_introduction", path: ["segments"] },
  ],
  [
    "Mari's introduction can only contain her opening greeting; no commands or lasting changes.",
    { code: "invalid_visitor_introduction", path: ["commands"] },
  ],
  [UNSUPPLIED_ACCESS_ZONE, { code: "access_zone_not_offered", path: ["zone"] }],
  [UNRESTRICTED_ENTRANCE, { code: "entrance_must_stay_open", path: ["zone"] }],
  ["separate Room entries need distinct witnessed outcomes", { code: "room_outcome_unverified", path: ["source"] }],
  [SCENE_EXPRESSION_REJECTION, { code: "invalid_sprite_cue", path: [] }],
  [
    "a player offer decision requires player confirmation",
    { code: "player_confirmation_required", path: ["decision"] },
  ],
  [
    "a perspective about another person needs their witnessed contribution",
    { code: "unwitnessed_relationship_interaction", path: ["source"] },
  ],
  ["a Memory needs exact observed evidence", { code: "continuity_evidence_not_witnessed", path: ["source"] }],
  [
    "a private perspective cannot establish shared knowledge",
    { code: "continuity_evidence_not_witnessed", path: ["source"] },
  ],
  [
    "self belongs only to an admitted non-player's private perspective",
    { code: "missing_private_state_evidence", path: ["source"] },
  ],
  [SCENE_IMPRESSION_NOT_EVIDENCE, { code: "continuity_evidence_not_witnessed", path: ["source"] }],
  [UNWITNESSED_CONTINUITY_SUPPORT, { code: "continuity_evidence_not_witnessed", path: ["source"] }],
  ["narration actor incarnation changed", { code: "scene_actor_changed", path: ["source"] }],
  ["continuity actor was not admitted", { code: "continuity_actor_not_admitted", path: ["for"] }],
  [ACTOR_MEMORY_TARGETS_ROOM, { code: "room_target_in_actor_memory", path: ["for"] }],
  [MISSING_CONTINUITY_TEXT, { code: "missing_continuity_text", path: ["text"] }],
  [SCENE_ATTEMPT_NOT_OBSERVED, { code: "action_outcome_not_observed", path: ["source"] }],
  [SCENE_PRIVATE_INPUT_NOT_EVIDENCE, { code: "private_input_not_evidence", path: ["source"] }],
  [MISSING_PRIVATE_STATE_EVIDENCE, { code: "missing_private_state_evidence", path: ["source"] }],
  [MISSING_RELATIONSHIP_EVENT, { code: "missing_relationship_event", path: ["source"] }],
  [INVALID_RELATIONSHIP_RECORD, { code: "invalid_relationship_record", path: ["relationship"] }],
  [INELIGIBLE_RELATIONSHIP_ACTOR, { code: "ineligible_relationship_actor", path: ["relationship"] }],
  [UNWITNESSED_ROMANTIC_INTERACTION, { code: "unwitnessed_relationship_interaction", path: ["source"] }],
  [UNKNOWN_SPOKEN_LINE, { code: "unknown_spoken_line", path: ["source"] }],
  [UNKNOWN_SCENE_LINE, { code: "unknown_scene_line", path: ["source"] }],
  [ROOM_OUTCOME_UNVERIFIED, { code: "room_outcome_unverified", path: ["source"] }],
  [SCENE_REPLY_NOT_PERCEIVED, { code: "no_perceived_scene_lines", path: ["segments"] }],
  [
    "Scene cannot invent a player or an actor's words",
    { code: "invalid_scene_speaker", path: ["segments", "speakerId"] },
  ],
  ["The invitation needs a listed option and its spoken line.", { code: "invalid_scene_invitation", path: ["visit"] }],
  [
    "The Scene describes an action outside the player's view. Your draft is preserved.",
    { code: "scene_action_out_of_view", path: ["segments"] },
  ],
  ["The reply would overcrowd a Zone. Your draft is preserved.", { code: "scene_capacity", path: [] }],
  ["an appointment cannot be in the past of its admitted Scene", { code: "past_scene_appointment", path: ["when"] }],
  [NO_RESIDENT_AGENDA, { code: "speaker_has_no_agenda", path: ["agenda", "actorId"] }],
  [INFORMAL_NPC_OFFER, { code: "informal_npc_offer", path: ["keep"] }],
]);

function schemaChecks(value: unknown, depth = 0, parent: unknown[] = []): unknown[] {
  if (!Array.isArray(value)) return [];
  const primary: unknown[] = [],
    alternatives: unknown[] = [];
  for (const entry of value.slice(0, 4)) {
    const issue = asRecord(entry);
    const path = [...parent, ...(Array.isArray(issue.path) ? issue.path.slice(0, 6) : [])].slice(0, 6);
    const check = { code: issue.code, path, expected: issue.expected };
    if (depth < 2 && issue.code === "invalid_union" && Array.isArray(issue.errors)) {
      const nested = issue.errors.slice(0, 4).flatMap((branch) => schemaChecks(branch, depth + 1, path));
      const missing = nested.find((entry) => {
        const row = asRecord(entry);
        return row.code === "required_field_missing" && Array.isArray(row.path) && row.path.length === path.length;
      });
      primary.push(missing ?? check);
      if (!missing) alternatives.push(...nested);
    } else if (issue.code === "unrecognized_keys") {
      primary.push({ ...check, path: [...path, "?"] });
    } else if (
      issue.code === "invalid_type" &&
      typeof issue.expected === "string" &&
      issue.message === `Invalid input: expected ${issue.expected}, received undefined`
    ) {
      primary.push({ code: "required_field_missing", path });
    } else {
      primary.push(check);
    }
  }
  return [...primary, ...alternatives];
}

function rejectionChecks(reason: string): unknown[] {
  if (typeof reason !== "string" || reason.length > 2000) return [];
  const ruleCheck = ruleChecks.get(reason.replace(/^(?:(?:VillagesRequestError|Error):\s*)?(?:Memory:\s*)?/u, ""));
  if (ruleCheck) return [ruleCheck];
  if (reason.startsWith("Tentative movement routing failed:")) return [{ code: "invalid_movement_route", path: [] }];
  if (reason === "The required effect is missing.") return [{ code: "missing_required_effect", path: [] }];
  if (/^Required effect .+ did not validate\.$/u.test(reason)) return [{ code: "invalid_effect_dependency", path: [] }];
  if (reason === "The requested memory needs a saved entry with the resident's witnessed player words.")
    return [{ code: "unwitnessed_requested_memory", path: [] }];
  try {
    const value: unknown = JSON.parse(reason.replace(/^(?:ZodError|Error):\s*/u, ""));
    return schemaChecks(value);
  } catch {
    return [];
  }
}

export function describeSceneReplyValidation(turn: VenueSubmission) {
  // Older saves already contain the fallback validator receipts as strings.
  return describeReplyFailure(
    turn,
    turn.acceptance.rejected.slice(0, 12).flatMap(({ reason }) => rejectionChecks(reason)),
    turn.acceptance.rejected.length,
  );
}

function describeReplyFailure(turn: VenueSubmission, checks: unknown[], rejected: number) {
  return sceneFailureDiagnostic({
    checks,
    rejected,
    parseStatus: turn.responseDiagnostics?.parseStatus,
    replyIssue: turn.responseDiagnostics?.replyIssue,
    jsonIssue: turn.responseDiagnostics?.jsonIssue,
    finishReason: turn.responseDiagnostics?.finishReason,
    requestedOutputTokens: turn.responseDiagnostics?.requestedOutputTokens,
    modelAttempts: turn.requestMetrics?.length,
    residentCrossings: turn.responseDiagnostics?.residentCrossings,
  });
}

export function sceneReplyFailure(
  turn: VenueSubmission,
  message: string,
  details: { issues: readonly unknown[] } | { reasons: readonly string[] },
) {
  const diagnostic = describeReplyFailure(
    turn,
    "issues" in details ? schemaChecks(details.issues) : details.reasons.slice(0, 12).flatMap(rejectionChecks),
    "issues" in details ? details.issues.length : details.reasons.length,
  );
  const failure: WorkFailure = { cause: "invalid_reply", stage: "reply-validation", message, diagnostic };
  return Object.assign(badGateway(message), { failure });
}

export const sceneChangeDiagnosticId = (turn: VenueSubmission) => turn.id + ":narration:" + memoryHash(turn.acceptance);
/** Explicit saved diagnostics omit prompts, fitted private knowledge and connection configuration. */
export function sceneErrorDetails(scene: VenueScene) {
  const errors: { id: string; details: string }[] = [];
  let remaining = 24_000;
  const add = (id: string, details: unknown) => {
    if (!remaining) return false;
    const text = privateRejectedText(JSON.stringify(details, null, 2)),
      limit = Math.min(6000, remaining);
    const suffix = "\n[truncated]".slice(0, limit);
    const body = text.length <= limit ? text : text.slice(0, limit - suffix.length) + suffix;
    errors.push({ id, details: body });
    remaining -= body.length;
    return true;
  };
  const operation =
    scene.operation?.stage === "draft"
      ? scene.abandonedOperations?.find(
          (row) => row.id === scene.operation!.id && row.attemptId === scene.operation!.attemptId,
        )
      : scene.operation;
  if (operation && (operation.error || operation.status === "interrupted"))
    add("operation:" + operation.id + ":" + operation.attemptId, {
      id: operation.id,
      attemptId: operation.attemptId,
      kind: operation.kind,
      stage: operation.stage,
      status: operation.status,
      startedAt: operation.startedAt,
      sceneRevision: operation.sceneRevision,
      cause: operation.failure?.cause,
      failureStage: operation.failure?.stage,
      diagnostic: sceneFailureMetadata(operation.failure)?.diagnostic,
    });
  const rejected = scene.submissions.filter(
    (turn) => turn.acceptance.status === "held" || turn.acceptance.rejected.length,
  );
  let shown = 0;
  for (const turn of rejected.toReversed().slice(0, 50)) {
    if (
      !add(sceneChangeDiagnosticId(turn), {
        submissionId: turn.id,
        at: turn.at,
        status: turn.acceptance.status,
        diagnostic: describeSceneReplyValidation(turn),
        episodeId: turn.episodeId,
        responseDigest: turn.narration?.responseDigest,
      })
    )
      break;
    shown++;
  }
  return { errors, omittedErrors: Math.max(0, rejected.length - shown) };
}
