import assert from "node:assert/strict";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { readFile } from "node:fs/promises";
import { runLiveSceneComparison } from "../scripts/scene-cost-live.mjs";

// This server supplies invented usage; no provider credentials or real model requests are involved.
const usage = { promptTokens: 100, completionTokens: 50, cachedPromptTokens: 20, completionReasoningTokens: 30 };
const attempts = [],
  messages = [],
  submissions = new Set();
let generations = 0;
let baselineProblem = "";
let provider = "custom";
let gameUsage = {};
let resetLedger = false;
const server = createServer(async (request, response) => {
  const path = new URL(request.url, "http://localhost").pathname;
  let body = "";
  for await (const chunk of request) body += chunk;
  const input = body ? JSON.parse(body) : null;
  const send = (value) => response.end(JSON.stringify(value));
  response.setHeader("Content-Type", "application/json");
  if (request.method === "GET" && path === "/api/connections/")
    return send([{ id: "model", model: "fixture", provider, profileImportReviewRequired: "false" }]);
  if (path === "/api/chats/game") return send({ mode: "game", connectionId: "model" });
  if (path === "/api/capability-packages/installed")
    return send([{ id: "villages", version: "0.8.1", status: "active" }]);
  if (path === "/api/villages/connections") return send({ narrationConnectionId: "model" });
  if (path === "/api/villages/usage")
    return send({
      requests: resetLedger ? attempts.slice(-1) : attempts,
      running: 0,
      since: resetLedger ? "reset-period" : attempts.length ? "fixture-period" : "unsaved",
      totals: { requests: resetLedger ? 1 : attempts.length },
      ...(baselineProblem === "held-ledger-error" ? { error: "Usage recording is incomplete." } : {}),
    });
  if (path === "/api/villages/rooms/active")
    return send({ session: { id: "scene", sceneRevision: submissions.size + 1 } });
  if (path.startsWith("/api/villages/rooms/scene/operations/")) {
    const id = path.split("/").at(-1);
    assert.equal(id, [...submissions].at(-1));
    const held = baselineProblem.startsWith("held");
    return send({
      operation:
        baselineProblem === "unobserved"
          ? null
          : {
              id,
              status: held ? "interrupted" : "complete",
              acceptance: held ? "held" : "applied",
              committed: !held,
              replyReady: !held,
              ...(held ? { stage: "reply" } : {}),
            },
    });
  }
  if (path === "/api/villages/rooms/scene/changes")
    return send({
      unresolved: [
        { submissionId: "previous-failed", status: "rejected" },
        ...(baselineProblem === "capped"
          ? Array.from({ length: 49 }, (_, index) => ({ submissionId: "older-" + index, status: "failed" }))
          : []),
        ...(baselineProblem === "rejected" ? [{ submissionId: [...submissions].at(-1), status: "rejected" }] : []),
      ],
    });
  if (path === "/api/chats/game/messages") return send(messages);
  if (path === "/api/generate") {
    assert.equal(input.reasoningEffort, undefined);
    assert.equal(input.maxTokens, undefined);
    generations++;
    if (baselineProblem === "game-no-reply") return response.end('data: {"type":"error"}\n\n');
    messages.push({
      id: "game:" + generations,
      role: "assistant",
      content: baselineProblem === "game-blank" ? " \n " : "A reply.",
      extra: {
        ...(baselineProblem === "planning"
          ? { gameToolPlanning: { usage: { promptTokens: 200, completionTokens: 30 } } }
          : {}),
        cachedPrompt: [{ role: "system", content: "Complete authored identity." }],
        generationInfo: {
          model: baselineProblem === "model" ? "unexpected" : "fixture",
          tokensPrompt: 100,
          tokensCompletion: 50,
          tokensCachedPrompt: 20,
          tokensReasoning: 30,
          requestCount: 1,
          ...gameUsage,
        },
      },
    });
    if (baselineProblem === "game-split") messages.push({ ...messages.at(-1), id: "extra:" + generations });
    return response.end(baselineProblem === "game-error" ? 'data: {"type":"error"}\n\n' : 'data: {"type":"done"}\n\n');
  }
  if (path === "/api/villages/rooms/turn") {
    assert.deepEqual(input.composition, [
      { kind: input.submissionId === "explicit-retry" ? "do" : "say", end: input.message.length },
    ]);
    if (input.submissionId === "explicit-retry") assert.equal(input.retryOfAttemptId, "previous-attempt");
    if (!submissions.has(input.submissionId)) {
      submissions.add(input.submissionId);
      if (submissions.size === 2) attempts.push({ id: "uncertain", status: "unknown" });
      attempts.push({
        id: "village:" + submissions.size,
        periodId: baselineProblem === "held-ledger-reset" ? "reset-period" : "initial",
        status: "complete",
        connectionId: "model",
        model: baselineProblem === "village-model" ? "unexpected" : "fixture",
        usage,
      });
      if (baselineProblem === "held-ledger-reset") resetLedger = true;
    }
    if (baselineProblem.startsWith("held") || ["lost-ack", "unobserved"].includes(baselineProblem)) {
      response.statusCode = 500;
      return send({ error: baselineProblem });
    }
    return send({
      session: {
        id: "scene",
        latestTurn: { id: input.submissionId, published: true },
        processingSummary: { failed: 0, pending: 0, rejected: baselineProblem === "rejected" ? 1 : 0 },
      },
    });
  }
  response.statusCode = 404;
  send({ error: path });
});
await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
const previous = process.env.VILLAGES_ENGINE_URL;
process.env.VILLAGES_ENGINE_URL = `http://127.0.0.1:${server.address().port}`;
try {
  const report = await runLiveSceneComparison(
    {
      chatId: "game",
      sessionId: "scene",
      connectionId: "model",
      rate: { input: 0.3, cached: 0.006, output: 1.2, currency: "USD" },
      pairs: [
        { id: "ordinary", message: "Hello." },
        { id: "unknown-attempt", message: "Another turn." },
      ],
    },
    resolve(".build-tmp", `scene-cost-live-test-${randomUUID()}.json`),
  );
  const expected = (80 * 0.3 + 20 * 0.006 + 50 * 1.2) / 1_000_000;
  assert.equal(report.turns[0].ratedCostUsd, expected, "Reasoning is already included in completion");
  assert.equal(report.turns[1].ratedCostUsd, expected);
  assert.equal(report.turns[1].usage.promptTokens, 100);
  assert.equal(report.turns[1].savedOutputCharacters, 8);
  assert.equal(report.turns[0].firstPassPublished, true);
  assert.equal(report.turns[1].firstPassPublished, true);
  assert.equal(report.turns[2].capabilityAttemptCount, 2);
  assert.equal(report.turns[2].additionalAttempts, 1);
  assert.equal(report.turns[2].unknownCostAttempts, 1);
  assert.equal(report.turns[2].ratedCostUsd, null, "Unknown billed attempts cannot be priced as zero");
  assert.equal(report.turns[2].knownRatedSubtotalUsd, expected);
  assert.equal(report.turns[2].published, true);
  assert.equal(report.turns[2].firstPassPublished, null, "multiple observed attempts make first pass ambiguous");
  assert.equal(report.turns[2].replayAttempts.length, 0);
  assert.equal(generations, 2);
  assert.equal(report.actualInvoiceCostUsd, null);
  const compareGameUsage = async (rate = {}) => {
    const result = await runLiveSceneComparison(
      {
        chatId: "game",
        sessionId: "scene",
        connectionId: "model",
        pricingProvider: "custom",
        rate: { input: 1, cached: 0.1, cacheWrite: 1.25, output: 5, ...rate },
        pairs: [{ id: "accounting", message: "Hello." }],
      },
      resolve(".build-tmp", `scene-cost-live-test-${randomUUID()}.json`),
    );
    return result.turns[1];
  };
  provider = "claude_subscription";
  const attemptsBefore = attempts.length;
  await assert.rejects(compareGameUsage(), /subscription input accounting/);
  assert.equal(attempts.length, attemptsBefore);
  assert.equal(generations, 2);
  provider = "anthropic";
  gameUsage = { tokensCacheWritePrompt: 40, tokensLastRequestInput: 160 };
  const native = await compareGameUsage();
  assert.equal(native.generationInfo.tokensPrompt, 100);
  assert.equal(native.usage.promptTokens, 160);
  assert.equal(native.ratedCostUsd, (100 + 2 + 50 + 250) / 1_000_000);
  gameUsage = { tokensCacheWritePrompt: 40, tokensLastRequestInput: 80, requestCount: 2 };
  assert.equal((await compareGameUsage()).usage.promptTokens, 160);
  assert.equal((await compareGameUsage({ perRequest: 0.02 })).ratedCostUsd, 0.04);
  assert.equal((await compareGameUsage({ longContext: { above: 120, input: 2 } })).ratedCostUsd, null);
  gameUsage = { requestCount: null };
  assert.equal((await compareGameUsage({ perRequest: 0.02 })).ratedCostUsd, null);
  provider = "custom";
  gameUsage = { tokensCachedPrompt: null, tokensCacheWritePrompt: 0 };
  const partial = await compareGameUsage();
  assert(!("cachedPromptTokens" in partial.usage));
  assert.equal(partial.usage.cacheWritePromptTokens, 0);
  gameUsage = { tokensLastRequestInput: 120 };
  await assert.rejects(compareGameUsage(), /Inconsistent Game input accounting/);
  gameUsage = { tokensCachedPrompt: 101 };
  await assert.rejects(compareGameUsage(), /cache exceeds/);
  gameUsage = { provider: "different" };
  await assert.rejects(compareGameUsage(), /selected provider/);
  gameUsage = {};
  const retried = await runLiveSceneComparison(
    {
      chatId: "game",
      sessionId: "scene",
      connectionId: "model",
      pairs: [
        {
          id: "retry",
          message: "I wave.",
          composition: [{ kind: "do", end: 7 }],
          submissionId: "explicit-retry",
          retryOfAttemptId: "previous-attempt",
        },
      ],
    },
    resolve(".build-tmp", `scene-cost-live-test-${randomUUID()}.json`),
  );
  assert.equal(retried.turns[0].submissionId, "explicit-retry");
  assert.equal(retried.turns[0].capabilityAttemptCount, 1);
  assert.equal(retried.turns[0].published, true);
  assert.equal(retried.turns[0].firstPassPublished, false);
  assert.equal(retried.turns[0].replayAttempts.length, 0);
  for (const problem of ["rejected", "capped"]) {
    baselineProblem = problem;
    const rejectedOutput = resolve(".build-tmp", `scene-cost-live-test-${randomUUID()}.json`);
    await assert.rejects(
      runLiveSceneComparison(
        {
          chatId: "game",
          sessionId: "scene",
          connectionId: "model",
          pairs: [{ id: problem, message: "A discarded change." }],
        },
        rejectedOutput,
      ),
      /discarded consequence|status is incomplete/,
    );
    const rejected = JSON.parse(await readFile(rejectedOutput, "utf8")).turns[0];
    assert.equal(rejected.status, "failed");
    assert.equal(rejected.firstPassPublished, true, "a disqualified comparison can still have published the reply");
    assert.equal(rejected.failedResponseCosts, null);
    assert.equal(rejected.attempts[0].usage.completionTokens, 50, "A discarded result remains billed");
  }
  for (const [problem, published, error] of [
    ["held", false, /HTTP 500/],
    ["held-ledger-error", false, /HTTP 500/],
    ["held-ledger-reset", false, /HTTP 500/],
    ["lost-ack", true, /HTTP 500/],
    ["unobserved", null, /HTTP 500/],
    ["game-error", true, /generation error/],
    ["game-blank", true, /blank response/],
    ["game-split", true, /multiple new assistant messages/],
    ["game-no-reply", false, /must save a new response/],
  ]) {
    baselineProblem = problem;
    if (problem === "held-ledger-reset") attempts.length = 0;
    const output = resolve(".build-tmp", `scene-cost-live-test-${randomUUID()}.json`);
    await assert.rejects(
      runLiveSceneComparison(
        {
          chatId: "game",
          sessionId: "scene",
          connectionId: "model",
          rate: { input: 0.3, cached: 0.006, output: 1.2, currency: "USD" },
          pairs: [{ id: problem, message: "The submitted exchange." }],
        },
        output,
      ),
      error,
    );
    const failed = JSON.parse(await readFile(output, "utf8")).turns.at(-1);
    assert.equal(failed.status, "failed");
    assert.equal(failed.published, published);
    if (problem === "game-blank") assert.equal(failed.ratedCostUsd, expected);
    if (problem === "game-split") {
      assert.equal(failed.ambiguousGenerationInfo.length, 2);
      assert.equal(failed.ratedCostUsd, null);
    }
    assert.equal(
      failed.firstPassPublished,
      ["game-no-reply", "game-split", "held-ledger-error", "held-ledger-reset"].includes(problem) ? null : published,
    );
    assert.deepEqual(
      failed.failedResponseCosts,
      problem === "game-no-reply"
        ? { observedRequests: null, knownRatedSubtotalUsd: 0, unknownCostAttempts: null }
        : published === false
          ? {
              observedRequests: 1,
              knownRatedSubtotalUsd: expected,
              unknownCostAttempts: problem.startsWith("held-ledger-") ? null : 0,
            }
          : null,
    );
    resetLedger = false;
  }
  for (const problem of ["planning", "model", "village-model"]) {
    baselineProblem = problem;
    const output = resolve(".build-tmp", `scene-cost-live-test-${randomUUID()}.json`);
    await assert.rejects(
      runLiveSceneComparison(
        {
          chatId: "game",
          sessionId: "scene",
          connectionId: "model",
          rate: { input: 0.3, cached: 0.006, output: 1.2, currency: "USD" },
          pairs: [{ id: problem, message: "Another paid result must remain accountable." }],
        },
        output,
      ),
    );
    const failed = JSON.parse(await readFile(output, "utf8")).turns.at(-1);
    assert.equal(failed.status, "failed");
    if (problem === "village-model") {
      assert.equal(failed.attempts[0].usage.completionTokens, 50);
      assert.equal(failed.unknownCostAttempts, 1);
      assert.equal(failed.identityMismatch, true);
    } else {
      assert.equal(failed.usage.completionTokens, 50, "A disqualified purchased baseline retains its available usage");
      assert(failed.promptSha256);
    }
    assert.equal(failed.ratedCostUsd, null);
    if (problem === "planning") assert.equal(failed.gameToolPlanning.usage.promptTokens, 200);
  }
} finally {
  if (previous === undefined) delete process.env.VILLAGES_ENGINE_URL;
  else process.env.VILLAGES_ENGINE_URL = previous;
  await new Promise((done) => server.close(done));
}
console.log(
  "Native comparison accounting retains all attempts, unknown billing and replay checks without double-counting reasoning; mocked HTTP only.",
);
