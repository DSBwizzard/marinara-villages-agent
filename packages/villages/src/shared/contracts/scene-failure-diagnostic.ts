const validationCodes = new Set([
  "invalid_type",
  "required_field_missing",
  "invalid_format",
  "invalid_value",
  "invalid_union",
  "unrecognized_keys",
  "too_small",
  "too_big",
  "custom",
  "missing_required_effect",
  "invalid_effect_dependency",
  "unwitnessed_requested_memory",
  "invalid_movement_route",
  "access_zone_not_offered",
  "entrance_must_stay_open",
  "continuity_evidence_not_witnessed",
  "player_confirmation_required",
  "invalid_sprite_cue",
  "action_outcome_not_observed",
  "private_input_not_evidence",
  "continuity_actor_not_admitted",
  "scene_actor_changed",
  "room_target_in_actor_memory",
  "room_outcome_unverified",
  "missing_continuity_text",
  "missing_private_state_evidence",
  "missing_relationship_event",
  "invalid_relationship_record",
  "ineligible_relationship_actor",
  "unwitnessed_relationship_interaction",
  "unknown_spoken_line",
  "unknown_scene_line",
  "scene_action_out_of_view",
  "scene_capacity",
  "invalid_scene_speaker",
  "invalid_visitor_introduction",
  "invalid_scene_invitation",
  "no_perceived_scene_lines",
  "past_scene_appointment",
  "speaker_has_no_agenda",
  "informal_npc_offer",
]);
const schemaFields = new Set([
  "segment",
  "segments",
  "source",
  "for",
  "keep",
  "effects",
  "commands",
  "at",
  "id",
  "kind",
  "type",
  "requires",
  "independent",
  "perceive",
  "ground",
  "input",
  "text",
  "to",
  "who",
  "by",
  "visitor",
  "venue",
  "zone",
  "agenda",
  "time",
  "venueId",
  "actorId",
  "speakerId",
  "place",
  "when",
  "date",
  "minute",
  "decision",
  "outcome",
  "conditions",
  "roomKeeps",
  "holders",
  "target",
  "name",
  "label",
  "localKey",
  "existingId",
  "targetId",
  "arrivalId",
  "delivery",
  "presentation",
  "visit",
  "option",
  "escort",
  "class",
  "owner",
  "about",
  "relationship",
  "profile",
]);
const schemaTypes = new Set(["string", "number", "int", "boolean", "object", "array", "null"]);
const finishReasons = new Set([
  "stop",
  "length",
  "max_tokens",
  "content_filter",
  "tool_calls",
  "end_turn",
  "stop_sequence",
]);
const parseStatuses = new Set(["complete", "salvaged", "invalid"]);

export const sceneJsonIssues = {
  missing_object: "no JSON object found",
  incomplete_json: "incomplete JSON object or string",
  unexpected_envelope: "unexpected content around the JSON object",
  duplicate_key: "duplicate object key",
  invalid_syntax: "invalid JSON syntax",
  parser_limits: "response exceeded parser limits",
  unsupported_finish: "completion ended in a mode the parser cannot use",
} as const;

export type SceneJsonIssue = keyof typeof sceneJsonIssues;

export function readSceneJsonIssue(value: unknown): SceneJsonIssue | undefined {
  return typeof value === "string" && Object.hasOwn(sceneJsonIssues, value) ? (value as SceneJsonIssue) : undefined;
}

export const sceneReplyIssues = {
  no_playable_lines: "no usable narration or dialogue",
  missing_proposal_answer: "the resident’s response could not be linked to an available proposal",
  missing_encounter_response: "the trespass encounter needs one observable response or a quiet outcome",
  fenced_reply: "the reply starts with a code fence",
  structured_reply: "the reply contains unrecognized markup or structured data",
  unknown_speaker: "dialogue uses a speaker the Scene did not admit",
  missing_spoken_part: "a resident beat was missing its speaker or a clearly identified part",
  extra_beat_field: "the GM added a field outside the resident’s speech, action or impression",
  invalid_dialogue_tag: "a dialogue tag or recipient was invalid",
  missing_entrance_viewpoint: "the reply did not identify the viewpoint of narration at the entrance",
  invalid_action_option: "a Scene action was unavailable or used an invalid header",
  invalid_private_record: "a private record was malformed",
  unknown_update_kind: "the GM proposed an unknown kind of Scene update",
  reply_limits: "the reply exceeded parser limits",
} as const;

export type SceneReplyIssue = keyof typeof sceneReplyIssues;
export function readSceneReplyIssue(value: unknown): SceneReplyIssue | undefined {
  return typeof value === "string" && Object.hasOwn(sceneReplyIssues, value) ? (value as SceneReplyIssue) : undefined;
}

export type SceneFailureDiagnostic = {
  checks: { code: string; path: (string | number)[]; expected?: string }[];
  rejected: number;
  parseStatus?: string;
  jsonIssue?: SceneJsonIssue;
  replyIssue?: SceneReplyIssue;
  finishReason?: string;
  responseLength?: number;
  requestedOutputTokens?: number;
  modelAttempts?: number;
  residentCrossings?: ReturnType<typeof readResidentCrossingCounts>;
};

export type PublishedSceneTurnReport = {
  reference: string;
  outcome: "published" | "partial";
  lines: number;
  diagnostic?: SceneFailureDiagnostic;
};

export function readResidentCrossingCounts(value: unknown) {
  if (!value || typeof value !== "object") return;
  const row = value as { offered?: unknown; selected?: unknown; committed?: unknown };
  const count = (number: unknown) =>
    typeof number === "number" && Number.isSafeInteger(number) && number >= 0 && number <= 256 ? number : undefined;
  const offered = count(row.offered),
    selected = count(row.selected),
    committed = count(row.committed);
  if (
    offered === undefined ||
    selected === undefined ||
    selected > offered ||
    (committed !== undefined && committed > selected)
  )
    return;
  return { offered, selected, ...(committed !== undefined && { committed }) };
}

export type SceneFailureMetadata = {
  failureCause?: string;
  failureStage?: string;
  diagnostic?: SceneFailureDiagnostic;
};

/** Admit only known codes and schema fields at both the HTTP and clipboard boundaries. */
export function sceneFailureDiagnostic(value: unknown): SceneFailureDiagnostic | undefined {
  if (!value || typeof value !== "object") return;
  const row = value as Partial<SceneFailureDiagnostic>;
  const count = (value: unknown) =>
    typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
  const rejected = count(row.rejected);
  if (rejected === undefined) return;
  const checks: SceneFailureDiagnostic["checks"] = [];
  for (const check of Array.isArray(row.checks) ? row.checks.slice(0, 12) : []) {
    if (!check || !validationCodes.has(check.code) || !Array.isArray(check.path)) continue;
    const path = check.path
      .slice(0, 6)
      .map((field) =>
        typeof field === "string" && schemaFields.has(field)
          ? field
          : typeof field === "number" && Number.isInteger(field) && field >= 0 && field < 256
            ? field
            : "?",
      );
    if (checks.some((prior) => prior.code === check.code && prior.path.join(".") === path.join("."))) continue;
    checks.push({
      code: check.code,
      path,
      ...(check.expected && schemaTypes.has(check.expected) ? { expected: check.expected } : {}),
    });
    if (checks.length === 3) break;
  }
  const residentCrossings = readResidentCrossingCounts(row.residentCrossings);
  return {
    rejected,
    checks,
    parseStatus: row.parseStatus && parseStatuses.has(row.parseStatus) ? row.parseStatus : undefined,
    ...(row.parseStatus === "invalid" ? { jsonIssue: readSceneJsonIssue(row.jsonIssue) } : {}),
    ...(row.parseStatus === "invalid" || row.parseStatus === "salvaged"
      ? { replyIssue: readSceneReplyIssue(row.replyIssue) }
      : {}),
    finishReason: row.finishReason && finishReasons.has(row.finishReason) ? row.finishReason : undefined,
    responseLength: count(row.responseLength),
    requestedOutputTokens: count(row.requestedOutputTokens),
    modelAttempts: count(row.modelAttempts),
    ...(residentCrossings && { residentCrossings }),
  };
}
