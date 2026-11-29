import assert from "node:assert/strict";
import {
  isSceneConnectionError,
  sceneErrorCause,
  sceneErrorMessage,
} from "../packages/villages/src/client/features/scenes/scene-error-message.js";
import {
  anonymousSceneErrorReport,
  sceneFailure,
} from "../packages/villages/src/client/features/scenes/scene-error-report.js";
import { VillageApiError } from "../packages/villages/src/client/shared/api.js";

const cases = [
  ["Invalid request details", "The request contains invalid details."],
  ["History temporarily unavailable", "The game couldn’t load the Scene history."],
  [
    "The reply used an invalid narrated sound. Your draft is preserved.",
    "The AI described a sound the game couldn’t place in the Scene.",
  ],
  [
    "The Scene response was not complete JSON. Your input and purchased response are retained.",
    "The AI returned a reply the game couldn’t read.",
  ],
  ["No language model connection selected", "The game has no usable AI connection."],
  ["The saved narration needs recovery.", "The game couldn’t finish saving an action."],
  ["The Villages package runtime is not configured.", "The server hasn’t started Villages correctly."],
  ["The model request failed.", "The AI service couldn’t complete the request."],
  ["Invalid or missing X-Admin-Secret header", "The server refused admin access."],
  ["The response has insufficient output budget.", "The response length limit leaves too little room for this check."],
  ["The response was truncated.", "The AI stopped before it finished the reply."],
  [
    "The complete character cards and required context do not fit the Narration connection. Increase its context limit or choose a connection with a larger context window. No reply was requested.",
    "The conversation exceeds the AI’s reading limit.",
  ],
  ["The model request outcome is unknown.", "The game couldn’t confirm whether the reply finished."],
  ["The model returned no answer.", "The AI returned an empty reply."],
  ["The saved update could not be applied to storage.", "The game couldn’t save the update."],
  [
    "The alternate reply failed validation. Your reply is kept.",
    "The game kept your original reply because the alternate couldn’t be used.",
  ],
  ["Insufficient credits", "The AI account has run out of credits or reached its usage limit."],
  ["Rate limit exceeded (429)", "The AI service received too many requests."],
  [
    "Saved Scene evidence fingerprint changed; recover saved data before replay.",
    "The conversation changed before the game could check it.",
  ],
  ["Unsupported Scene format. Start a fresh Village.", "This version of the game requires a fresh Village."],
  ["TypeError: Cannot read properties of undefined", "The game hit an internal error."],
  ["This evidence was not witnessed.", "The AI based an update on something a resident didn’t see or hear."],
  [
    "Could not reach the server (POST /api/villages/rooms/greet). Check your connection and reload to see whether the action completed before trying again.",
    "The game couldn’t reach the server.",
  ],
  [
    "The server returned an invalid or empty JSON response (HTTP 200; POST /api/villages/rooms/turn). Reload to check the current state before trying again.",
    "The game couldn’t read the server’s reply.",
  ],
  [
    "The selected connection rejected JSON mode. Choose a connection supporting JSON responses, then explicitly retry. No fallback request was made.",
    "The AI service doesn’t support the reply format the game needs.",
  ],
  ["The Scene changed. Reopen it before continuing.", "The Scene changed during the request."],
  ["This zone needs its controller's invitation.", "This zone needs its controller's invitation."],
] as const;
for (const [original, expected] of cases) {
  const message = sceneErrorMessage(original);
  assert.equal(message, expected, original);
  assert.doesNotMatch(
    message,
    /retry|reload|refresh|recover|transcript|diagnostic|draft|preserved|metadata|JSON|fingerprint|Scene ID|\/api\//iu,
  );
  assert.ok(message.length < 110, original);
}
assert.equal(
  sceneErrorMessage("Reconnecting to check your saved reply…\n\nFailed to fetch\n\nRequest: turn-123"),
  "The game couldn’t confirm whether the reply finished.",
);

const report = anonymousSceneErrorReport([
  {
    id: "operation:private-request-id",
    title: "Private title: Elder Mills",
    message: "The reply used an invalid narrated sound. Exact private dialogue is here.",
    trace: {
      action: "move",
      submissionId: "private-submission-id",
      request: "POST /api/villages/rooms/zone",
      status: 409,
      code: "SCENE_STALE",
      elapsedMs: 42,
    },
    operation: {
      kind: "move",
      status: "interrupted",
      stage: "writing-completion:private-hash",
      failureCause: "missing_result",
    },
  },
  {
    id: "room",
    title: "Private title",
    message: "PRIVATE_CHAT_TEXT at https://private-host.example",
    trace: {
      action: "retry",
      request: "GET /api/villages/rooms/private-scene/operations/private-attempt",
      status: 502,
      code: "SECRET_AUTH_TOKEN",
    },
  },
]);
const connectionError =
  'GM connection is not configured: "private-connection-id".\nLanguage model connection not found';
assert.equal(isSceneConnectionError(connectionError), true);
assert.equal(isSceneConnectionError(`${connectionError}\n401 unauthorized: invalid API key`), true);
assert.equal(sceneErrorMessage(connectionError), 'GM connection is not configured: "private-connection-id".');
assert.equal(sceneErrorCause(`${connectionError} Retry it or continue without an opening.`), connectionError);
assert.equal(isSceneConnectionError("Failed to fetch"), false);
assert.doesNotMatch(
  anonymousSceneErrorReport([{ id: "connection", title: "Scene opening failed", message: connectionError }]),
  /private-connection-id/,
);
assert.doesNotMatch(report, /revision|View:|Draft:/);
assert.match(
  report,
  /Move between Zones\nRequest: POST \/api\/villages\/rooms\/zone\nResult: HTTP 409, SCENE_STALE, under 1 s/,
);
assert.match(report, /Cause: missing_result/);
assert.match(report, /Saved request: interrupted, stage writing-completion/);
assert.match(report, /GET \/api\/villages\/rooms\/:scene\/operations\/:request/);
assert.doesNotMatch(
  report,
  /Elder Mills|private-|SECRET_AUTH_TOKEN|PRIVATE_CHAT_TEXT|Exact private dialogue|What I was trying/iu,
);
const heldReport = anonymousSceneErrorReport([
  {
    id: "held",
    title: "Message failed",
    message: "The game couldn’t apply the AI’s reply.",
    held: true,
    operation: { kind: "turn", status: "interrupted", failureCause: "missing_result" },
    diagnostic: { rejected: 1, checks: [] },
  },
]);
assert.match(heldReport, /Operation code: missing_result\nPhase: reply validation\nValidator details: unavailable/);
const optionalReport = anonymousSceneErrorReport([
  {
    id: "optional",
    title: "Scene detail",
    message: "Private Scene text",
    publishedWarning: "detail",
    diagnostic: { rejected: 1, checks: [{ code: "memory_source_ineligible", path: ["source"] }] },
  },
]);
assert.match(optionalReport, /^Villages Scene notice report/);
assert.match(optionalReport, /Validator: memory_source_ineligible at source/);
assert.doesNotMatch(optionalReport, /Validator details: unavailable|Private Scene text/);
const directFailure = sceneFailure(
  new VillageApiError("Private model text", 502, undefined, {
    failureCause: "invalid_reply",
    failureStage: "reply-validation",
    diagnostic: {
      rejected: 2,
      checks: [
        { code: "invalid_type", path: ["segments", 0, "speakerId"], expected: "string" },
        { code: "unrecognized_keys", path: ["segments", 0, "Private model key"], expected: "Private value" },
      ],
    },
  }),
  "The reply failed.",
  "send",
);
const directReport = anonymousSceneErrorReport([{ id: "room", title: "Message failed", ...directFailure }]);
assert.match(directReport, /Cause: invalid_reply\nPhase: reply validation/);
assert.match(directReport, /invalid_type at segments\.0\.speakerId \(expected string\)/);
assert.match(directReport, /unrecognized_keys at segments\.0\.\?/);
assert.doesNotMatch(directReport, /Private/);
console.log("Scene errors: player messages and actionable anonymous request traces passed.");
