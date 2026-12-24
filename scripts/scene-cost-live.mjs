import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { usageDollars } from "../packages/villages/src/server/adapters/models/usage-accounting.ts";

/** Deliberately paid, opt-in integration measurement; preparation never changes saved model settings. */
export async function runLiveSceneComparison(config, output) {
  const base = new URL(process.env.VILLAGES_ENGINE_URL);
  assert(
    ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname) && base.port !== "8500",
    "Use an isolated loopback Engine, never 8500",
  );
  assert(config.chatId && config.sessionId && config.connectionId && config.pairs?.length);
  if (config.rate) {
    for (const key of ["input", "output"])
      assert(
        Number.isFinite(config.rate[key]) && config.rate[key] >= 0,
        "Provide current nonnegative rates per million tokens",
      );
  }
  const headers = {
    "Content-Type": "application/json",
    Origin: base.origin,
    "x-marinara-csrf": "1",
    ...(process.env.VILLAGES_ENGINE_ADMIN_SECRET ? { "X-Admin-Secret": process.env.VILLAGES_ENGINE_ADMIN_SECRET } : {}),
  };
  const request = async (path, method = "GET", body) => {
    const response = await fetch(new URL(path, base), {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(600_000),
    });
    const text = await response.text();
    if (!response.ok) throw Error(`${method} ${path}: HTTP ${response.status}: ${text.slice(0, 500)}`);
    return text;
  };
  const call = async (...args) => JSON.parse(await request(...args));
  const listed = await call("/api/connections/");
  const connection = listed.find((row) => row.id === config.connectionId);
  assert(
    connection && connection.profileImportReviewRequired === "false",
    "Prepare the copied connection normally before measurement",
  );
  const chat = await call(`/api/chats/${config.chatId}`);
  assert.notEqual(
    connection.provider,
    "claude_subscription",
    "The Scene ledger and Game Mode use different subscription input accounting. Use a comparable API connection.",
  );
  assert.equal(chat.mode, "game");
  assert.equal(chat.connectionId, config.connectionId);
  assert.equal((await call("/api/villages/connections")).narrationConnectionId, config.connectionId);
  const report = {
    format: 2,
    measurement: "live-engine-usage",
    startedAt: new Date().toISOString(),
    declaredRuntimeIdentity: config.runtimeIdentity ?? null,
    installed: await call("/api/capability-packages/installed"),
    model: connection.model,
    provider: connection.provider,
    providedRate: config.rate ?? null,
    actualInvoiceCostUsd: null,
    reasoningAccounting:
      "Reported reasoning is a subset of completion for OpenAI-compatible providers; zero is not proof of no reasoning.",
    requestAccounting:
      "All observed attempts are retained. Failed-response costs cover observed calls on turns confirmed unpublished. Null denotes unknown publication or attribution. Provider-internal retries are unobservable.",
    turns: [],
  };
  await mkdir(dirname(output), { recursive: true });
  const save = () => writeFile(output, JSON.stringify(report, null, 2) + "\n");
  const rows = (value) => (Array.isArray(value) ? value : value.messages);
  const price = (usage) => usageDollars(usage, config.rate ?? null, config.pricingProvider ?? connection.provider);
  const intendedAttempt = (row) => row.connectionId === config.connectionId && row.model === connection.model;
  const append = async (mode, pair) => {
    const turn = {
      mode,
      caseId: pair.id,
      message: pair.message,
      submissionId: mode === "villages" ? (pair.submissionId ?? randomUUID()) : randomUUID(),
      startedAt: new Date().toISOString(),
      status: "running",
      published: null,
      firstPassPublished: null,
      failedResponseCosts: null,
      actualInvoiceCostUsd: null,
      ratedCostUsd: null,
      reportedRequestCount: null,
    };
    report.turns.push(turn);
    await save();
    const started = performance.now();
    let beforeUsage, primaryAttempts;
    let submitted = false,
      preexisting = false;
    try {
      if (mode === "game") {
        const before = rows(await call(`/api/chats/${config.chatId}/messages`));
        const text = await request("/api/generate", "POST", {
          chatId: config.chatId,
          connectionId: config.connectionId,
          userMessage: pair.message,
          submissionId: turn.submissionId,
          streaming: true,
        });
        const events = text
          .split(/\r?\n/u)
          .filter((line) => line.startsWith("data: "))
          .flatMap((line) => {
            try {
              return [JSON.parse(line.slice(6))];
            } catch {
              return [];
            }
          });
        turn.errors = events.filter((event) => /error/iu.test(event.type ?? ""));
        const after = rows(await call(`/api/chats/${config.chatId}/messages`));
        const replies = after.filter((row) => row.role === "assistant" && !before.some((old) => old.id === row.id));
        turn.published = replies.length > 0;
        assert(turn.published, "Game Mode must save a new response");
        if (replies.length > 1) {
          turn.ambiguousGenerationInfo = replies.map(
            ({ extra }) => (typeof extra === "string" ? JSON.parse(extra) : extra)?.generationInfo ?? null,
          );
          assert.fail("Cannot attribute usage across multiple new assistant messages");
        }
        const [message] = replies;
        const extra = (typeof message.extra === "string" ? JSON.parse(message.extra) : message.extra) ?? {};
        const info = extra.generationInfo ?? {};
        turn.gameToolPlanning = extra.gameToolPlanning ?? null;
        turn.generationInfo = info;
        turn.usage = Object.fromEntries(
          Object.entries({
            promptTokens: info.tokensPrompt,
            completionTokens: info.tokensCompletion,
            cachedPromptTokens: info.tokensCachedPrompt,
            cacheWritePromptTokens: info.tokensCacheWritePrompt,
            completionReasoningTokens: info.tokensReasoning,
          }).filter(([, value]) => typeof value === "number"),
        );
        turn.reportedRequestCount = info.requestCount ?? null;
        turn.promptCharacters = extra.cachedPrompt?.reduce((sum, row) => sum + row.content.length, 0) ?? null;
        turn.promptSha256 = extra.cachedPrompt
          ? createHash("sha256").update(JSON.stringify(extra.cachedPrompt)).digest("hex")
          : null;
        const saved = message.content ?? "";
        turn.savedOutputCharacters = saved.length;
        assert(
          !turn.gameToolPlanning,
          "Use a controlled Game baseline without a separate tool-planning request; its usage is retained for inspection",
        );
        assert.equal(info.model, connection.model, "The comparison must retain the selected model");
        const provider = info.provider ?? connection.provider;
        assert.equal(provider, connection.provider, "The comparison must retain the selected provider");
        // Engine stores native Claude prompt tokens net of reads and writes.
        // The last request alone cannot represent a multi-request turn.
        const usage = turn.usage;
        assert(
          Object.values(usage).every((n) => Number.isSafeInteger(n) && n >= 0),
          "Invalid Game token count",
        );
        const cache = (usage.cachedPromptTokens ?? 0) + (usage.cacheWritePromptTokens ?? 0);
        if (usage.promptTokens !== undefined) {
          if (provider === "anthropic") usage.promptTokens += cache;
          assert(cache <= usage.promptTokens, "Game cache exceeds total input");
          if (turn.reportedRequestCount === 1 && info.tokensLastRequestInput != null)
            assert.equal(usage.promptTokens, info.tokensLastRequestInput, "Inconsistent Game input accounting");
        }
        // Aggregate token counts cannot establish a per-call tier or an unknown call count.
        const perRequest = config.rate?.perRequest !== undefined;
        if (perRequest) {
          const count = turn.reportedRequestCount;
          const unit = price(usage);
          if (unit !== null && Number.isSafeInteger(count) && count > 0) turn.ratedCostUsd = count * unit;
        } else if (!config.rate?.longContext || turn.reportedRequestCount === 1) turn.ratedCostUsd = price(usage);
        assert.equal(turn.errors.length, 0, "Game Mode reported a generation error");
        assert(saved.trim(), "Game Mode saved a blank response");
      } else {
        beforeUsage = await call("/api/villages/usage?details=1");
        assert.equal(beforeUsage.running, 0, "Use a quiet isolated world");
        const active = await call("/api/villages/rooms/active");
        preexisting =
          active.session?.latestTurn?.id === turn.submissionId || active.session?.operation?.id === turn.submissionId;
        const payload = {
          sessionId: config.sessionId,
          submissionId: turn.submissionId,
          message: pair.message,
          composition: pair.composition ?? [{ kind: "say", end: pair.message.length }],
          mode: "chat",
          targetId: "",
          expectedSceneRevision: active.session.sceneRevision,
          ...(pair.retryOfAttemptId ? { retryOfAttemptId: pair.retryOfAttemptId } : {}),
        };
        submitted = true;
        const result = await call("/api/villages/rooms/turn", "POST", payload);
        if (
          result.session?.id === config.sessionId &&
          result.session.latestTurn?.id === turn.submissionId &&
          typeof result.session.latestTurn.published === "boolean"
        )
          turn.published = result.session.latestTurn.published;
        assert.equal(turn.published, true, "Scene must publish the submitted turn");
        turn.processingSummary = result.session?.processingSummary;
        const changes = await call(`/api/villages/rooms/${encodeURIComponent(config.sessionId)}/changes`);
        assert(Array.isArray(changes.unresolved), "Native consequence status must be available");
        assert(changes.unresolved.length < 50, "Native consequence status is incomplete; inspect the exact turn");
        turn.unresolvedConsequences = changes.unresolved.filter((row) => row.submissionId === turn.submissionId);
        assert.equal(
          turn.unresolvedConsequences.length,
          0,
          "A failed, pending or discarded consequence invalidates this comparison",
        );
        const after = await call("/api/villages/usage?details=1");
        primaryAttempts = after.requests.filter((row) => !beforeUsage.requests.some((old) => old.id === row.id));
        turn.attempts = primaryAttempts;
        assert(
          turn.attempts.every((row) => row.status !== "complete" || intendedAttempt(row)),
          "Unrelated or changed-model usage invalidates a controlled comparison",
        );
        await call("/api/villages/rooms/turn", "POST", payload);
        const replay = await call("/api/villages/usage?details=1");
        turn.replayAttempts = replay.requests.filter((row) => !after.requests.some((old) => old.id === row.id));
        assert.equal(turn.replayAttempts.length, 0, "Replay purchased another response");
      }
      turn.status = "complete";
    } catch (error) {
      turn.status = "failed";
      turn.error = String(error);
      if (submitted && turn.published === null) {
        try {
          const { operation } = await call(
            `/api/villages/rooms/${encodeURIComponent(config.sessionId)}/operations/${encodeURIComponent(turn.submissionId)}`,
          );
          if (operation?.id === turn.submissionId) {
            if (operation.committed === true && operation.replyReady === true) turn.published = true;
            else if (operation.acceptance === "held" || (!operation.terminal && operation.status === "interrupted")) {
              turn.published = false;
              turn.failureStage = operation.stage ?? null;
            }
          }
        } catch (readError) {
          turn.publicationReadError = String(readError);
        }
      }
      throw error;
    } finally {
      if (beforeUsage) {
        try {
          const after = await call("/api/villages/usage?details=1");
          turn.attempts = after.requests.filter((row) => !beforeUsage.requests.some((old) => old.id === row.id));
          // The first saved request establishes the initial ledger's start time.
          const initialized =
            beforeUsage.totals?.requests === 0 &&
            beforeUsage.requests.length === 0 &&
            after.requests[0]?.periodId === "initial";
          const completeUsage =
            !beforeUsage.error && !after.error && (beforeUsage.since === after.since || initialized);
          if (!completeUsage) turn.usageAttributionIncomplete = true;
          if (primaryAttempts)
            turn.replayAttempts = turn.attempts.filter((row) => !primaryAttempts.some((old) => old.id === row.id));
          turn.capabilityAttemptCount = turn.attempts.length;
          turn.additionalAttempts = Math.max(0, turn.attempts.length - 1);
          turn.identityMismatch = turn.attempts.some((row) => row.status === "complete" && !intendedAttempt(row));
          if (turn.identityMismatch) {
            turn.status = "failed";
            turn.error = "Unrelated or changed-model usage invalidates a controlled comparison";
          }
          const rateAttempt = (row) => (row.status === "complete" && intendedAttempt(row) ? price(row.usage) : null);
          const costs = turn.attempts.map(rateAttempt);
          turn.knownRatedSubtotalUsd = costs.reduce((sum, value) => sum + (value ?? 0), 0);
          turn.unknownCostAttempts = costs.filter((value) => value === null).length;
          turn.ratedCostUsd =
            completeUsage && turn.attempts.length && !turn.unknownCostAttempts ? turn.knownRatedSubtotalUsd : null;
          const initial = primaryAttempts ?? turn.attempts;
          if (completeUsage && initial.length === 1 && intendedAttempt(initial[0])) {
            if (pair.retryOfAttemptId) turn.firstPassPublished = false;
            else if (!preexisting) turn.firstPassPublished = turn.published;
          }
          if (turn.published === false) {
            const failed = initial.map(rateAttempt);
            turn.failedResponseCosts = {
              observedRequests: failed.length,
              knownRatedSubtotalUsd: failed.reduce((sum, value) => sum + (value ?? 0), 0),
              unknownCostAttempts: completeUsage ? failed.filter((value) => value === null).length : null,
            };
          }
        } catch (error) {
          turn.usageReadError = String(error);
        }
      } else if (mode === "game") {
        if (turn.reportedRequestCount === 1) turn.firstPassPublished = turn.published;
        if (turn.published === false) {
          turn.failedResponseCosts = {
            observedRequests: turn.reportedRequestCount,
            knownRatedSubtotalUsd: turn.ratedCostUsd ?? 0,
            unknownCostAttempts:
              turn.reportedRequestCount === null ? null : turn.ratedCostUsd === null ? turn.reportedRequestCount : 0,
          };
        }
      }
      turn.latencyMs = Math.round(performance.now() - started);
      await save();
      assert(!turn.identityMismatch, turn.error);
    }
  };
  try {
    for (const pair of config.pairs) {
      assert(typeof pair.id === "string" && typeof pair.message === "string");
      if (pair.retryOfAttemptId)
        assert(typeof pair.retryOfAttemptId === "string" && typeof pair.submissionId === "string" && pair.submissionId);
      await append("villages", pair);
      await append("game", pair);
    }
    report.finishedAt = new Date().toISOString();
    return report;
  } finally {
    await save();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  assert(
    process.argv.length === 3 || process.argv.length === 4,
    "Use npm run bench:scene:live -- config.json [report.json]; this purchases provider requests",
  );
  const config = JSON.parse(await readFile(process.argv[2], "utf8"));
  const report = await runLiveSceneComparison(config, resolve(process.argv[3] ?? ".build-tmp/scene-cost/live.json"));
  console.log(
    `${report.turns.length} native comparison turns recorded; inspect usage, unknown costs and accepted consequences in the report.`,
  );
}
