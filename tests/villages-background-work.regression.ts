import { sharedVenuesFixture } from "./helpers/venues.fixture.js";
import { defaultVillageFixture as defaultVillageState } from "./helpers/venues.fixture.js";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { registerBackgroundRoutes } from "../packages/villages/src/server/features/background/routes.js";
import { agendaFixture } from "./helpers/agenda.fixture.js";
import type { BackgroundInput } from "../packages/villages/src/server/domain/models/background-model.js";
import { connectionFailureKind } from "../packages/villages/src/server/domain/rules/connection-failure.js";
import {
  buildResidentPlanningMessages,
  readResidentPlanningInput,
  localDateKey,
} from "../packages/villages/src/server/domain/rules/resident-planning.js";
import {
  assertResidentNarrationCurrent,
  captureResidentNarration,
} from "../packages/villages/src/server/domain/rules/resident-narration.js";
import { captureContinuityContext } from "../packages/villages/src/server/domain/rules/continuity-context.js";
import { captureReturnContext } from "../packages/villages/src/server/domain/rules/return-catchup-capture.js";
import { returnCaptureRevision } from "../packages/villages/src/server/domain/rules/return-capture-revision.js";
import { ReturnOpportunityUnavailable } from "../packages/villages/src/server/domain/rules/return-catchup-authority.js";
import { admitNarrative, ensureNarrative } from "../packages/villages/src/server/domain/rules/narrative-development.js";
import { configureVillageClock, villageNow } from "../packages/villages/src/server/adapters/time/clock-gate.js";
import { configureVillagesRuntime } from "../packages/villages/src/server/entry/runtime.js";
import { completeWithRoom } from "../packages/villages/src/server/features/generation/model-requests.js";
import {
  mutateVillageMemoryState,
  mutateVillageState,
  readVillageState,
} from "../packages/villages/src/server/features/world/village-store.js";
import {
  backgroundJobSnapshot,
  prepareResidentPlanningSlot,
  backgroundWorkSummaries,
  decidingAutomaticRetry,
  cancelReturnCatchup,
  hasVillagePresence,
  queueBackgroundJob,
  recoverBackgroundWork,
  registerBackgroundHandler,
  retryBackgroundJob,
  settleBackgroundWork,
  startBackgroundWork,
  villageBackgroundPresence,
} from "../packages/villages/src/server/jobs/background-work.js";
import { residentPlanningInput } from "./fixtures/resident-planning.fixture.js";
import {
  backgroundRecoveryState,
  savedCatchupApplication,
} from "../packages/villages/src/server/domain/rules/work-recovery.js";
import { memoryHash } from "../packages/villages/src/server/domain/rules/memory-integrity.js";
import { villageFixtureDocuments } from "./helpers/village-storage.fixture.js";
import { retainAuthoredNote } from "./helpers/continuity.fixture.js";
import { villagesLanguageModels } from "../packages/villages/src/server/adapters/models/language-models.js";
import { readAutomaticReport, readUsageLedger } from "../packages/villages/src/server/adapters/models/usage-ledger.js";
import { venueFixture } from "./helpers/venues.fixture.js";
import { completionFailure, WorkFailureError } from "../packages/villages/src/server/domain/rules/work-failure.js";

import { prepareBackgroundResponse } from "../packages/villages/src/server/adapters/storage/background-responses.js";

const rows = new Map<string, any>();
let writesFail = false;
let conflictingWrites = 0;
let rejectEffectReceipts = false;
let delayClaim = false;
let claimGate: (() => void) | null = null;
let claimWrites = 0;
let holdPendingTiming = false;
let releasePendingTiming: (() => void) | null = null;
let holdUsageClaim = false;
let releaseUsageClaim: (() => void) | null = null;
let holdRequestCount = false;
let releaseRequestCount: (() => void) | null = null;
let holdAutomaticGeneration = false;
let releaseAutomaticGeneration: (() => void) | null = null;
let holdAutomaticDecision = false;
let releaseAutomaticDecision: (() => void) | null = null;
const documents = {
  async list(packageId: string, kind: string) {
    return structuredClone([...rows.values()].filter((row) => row.packageId === packageId && row.kind === kind));
  },
  async getById(_packageId: string, id: string) {
    return structuredClone(rows.get(id) ?? null);
  },
  async create(input: any) {
    if (writesFail) throw new Error("disk unavailable");
    if (delayClaim && input.kind === "background-work") {
      claimWrites++;
      await new Promise<void>((resolve) => {
        claimGate = resolve;
      });
    }
    if (rows.has(input.id)) throw new Error("duplicate document");
    if (holdUsageClaim && input.id === "villages-ai-usage") {
      holdUsageClaim = false;
      await new Promise<void>((resolve) => {
        releaseUsageClaim = resolve;
      });
    }
    const row = { ...structuredClone(input), revision: 1 };
    rows.set(input.id, row);
    return row;
  },
  async update(input: any) {
    if (writesFail) throw new Error("disk unavailable");
    if (holdUsageClaim && input.id === "villages-ai-usage") {
      holdUsageClaim = false;
      await new Promise<void>((resolve) => {
        releaseUsageClaim = resolve;
      });
    }
    if (
      holdRequestCount &&
      input.id.startsWith("villages-background-") &&
      input.data?.requests === 1 &&
      input.data?.steps?.some((step: any) => step.timing?.outcome === "pending" && !step.timing.hostStartedAt)
    ) {
      holdRequestCount = false;
      await new Promise<void>((resolve) => {
        releaseRequestCount = resolve;
      });
    }
    if (
      holdPendingTiming &&
      input.id.startsWith("villages-background-") &&
      input.data?.steps?.some((step: any) => step.timing?.outcome === "pending" && !step.timing.hostStartedAt)
    ) {
      holdPendingTiming = false;
      await new Promise<void>((resolve) => {
        releasePendingTiming = resolve;
      });
    }
    const row = rows.get(input.id);
    if (
      input.id === "villages-village" &&
      rejectEffectReceipts &&
      Object.keys(input.data?.backgroundReceipts ?? {}).length
    )
      return null;
    if (input.id === "villages-village" && conflictingWrites-- > 0) return null;
    if (!row || row.revision !== input.expectedRevision) return null;
    const next = { ...row, ...structuredClone(input), revision: row.revision + 1 };
    rows.set(input.id, next);
    if (holdAutomaticDecision && next.data?.subjectId === "a" && next.data?.status === "failed") {
      holdAutomaticDecision = false;
      await new Promise<void>((resolve) => {
        releaseAutomaticDecision = resolve;
      });
    }
    return next;
  },
  async remove(_packageId: string, id: string, revision: number) {
    if (rows.get(id)?.revision !== revision) return false;
    return rows.delete(id);
  },
};
let calls: string[] = [],
  active = 0,
  maximum = 0;
let failStep = "";
let failure = "401 Invalid API key";
let providerGate: (() => void) | null = null;
let blockStep = "";
const responsePlans = new Map<string, { content: string; finishReason: string; hold?: boolean; noUsage?: boolean }[]>();
const failedEffects: string[] = [];
const model = {
  connectionId: "fixture",
  model: "fixture",
  name: "fixture",
  maxContext: 16000,
  maxOutputTokens: 4096,
  fitContext(messages: any[], options: any) {
    return { messages, maxTokens: options.maxTokens };
  },
  async chatComplete(messages: any[]) {
    const text = messages[0].content;
    calls.push(text);
    active++;
    maximum = Math.max(maximum, active);
    try {
      if (text === blockStep || responsePlans.get(text)?.[0]?.hold)
        await new Promise<void>((resolve) => {
          providerGate = resolve;
        });
      if (text === failStep) throw new Error(failure);
      const plan = responsePlans.get(text);
      if (plan) {
        const response = plan.shift();
        assert.ok(response, "No unplanned provider request is allowed.");
        return {
          content: response.content,
          finishReason: response.finishReason,
          usage: response.noUsage ? undefined : { totalTokens: 11 },
        };
      }
      await new Promise<void>((resolve) => setImmediate(resolve));
      return { content: text, finishReason: "stop", usage: { totalTokens: 11 } };
    } finally {
      active--;
    }
  },
};
const release = configureVillagesRuntime({
  persistence: { documents: villageFixtureDocuments(documents) },
  languageModels: {
    async resolveForRequest() {
      return model;
    },
  },
  async getAgentConfig() {
    return { connectionId: null };
  },
  isDebugAgentsEnabled() {
    return false;
  },
  logger: { debug() {}, info() {}, warn() {}, error() {}, debugOverride() {} },
} as any);
let stop: () => void;
let now = 0;
const effects: string[] = [];
const agendaHandler: Parameters<typeof registerBackgroundHandler>[1] = {
  async generate(input) {
    if (
      holdAutomaticGeneration &&
      [...rows.values()].some(
        (row) => row.kind === "background-work" && row.data.subjectId === input.subject && row.data.automaticRetryUsed,
      )
    ) {
      holdAutomaticGeneration = false;
      await new Promise<void>((resolve) => {
        releaseAutomaticGeneration = resolve;
      });
    }
    const result: string[] = [];
    for (const step of input.steps) {
      const reply = await completeWithRoom(model as any, [{ role: "user", content: step }], 100, {
        temperature: 0,
        debugMode: false,
      });
      const incomplete = completionFailure(reply, "fixture", 100);
      if (incomplete) throw new WorkFailureError(incomplete);
      if (input.failure && reply.content === "bad")
        throw new WorkFailureError({ cause: input.failure, stage: "fixture", message: "Fixture response rejected." });
      if (reply.content === "invalid") throw new Error("invalid response");
      result.push(reply.content!);
    }
    return result;
  },
  valid: (state, input) => state.name === input.expectedName,
  apply(state, input, result) {
    effects.push(input.subject);
    state.setting = result.join("|");
  },
  async afterFailure(input) {
    failedEffects.push(input.subject);
  },
};
registerBackgroundHandler("agenda", agendaHandler);
const work = (subject: string, steps: string[], finite = true): BackgroundInput => ({
  kind: "agenda",
  subjectId: subject,
  seed: "fixture",
  revision: subject,
  finite,
  label: subject,
  input: { subject, steps, expectedName: "Willowbrook" },
});
const capturedAt = "2026-09-01T00:00:00.000Z";
const planningStep = (input: ReturnType<typeof residentPlanningInput>) => input.context.narration.opportunity.id;
async function queueCatchupWork(subjectId: string, followup = false) {
  const state = await readVillageState({ memories: true });
  const at = villageNow().toISOString();
  const capture = captureReturnContext(state, new Date(at));
  const input = residentPlanningInput(state, "a", at, subjectId, {
    batchId: "return-batch",
    captureRevision: returnCaptureRevision(capture),
    until: at,
    world: capture.world,
  });
  if (followup) {
    input.context.activity = { moments: [{ id: "note", text: "An earlier visit." }] };
    input.context.narration = captureResidentNarration(
      state,
      { ...input.context.narration.opportunity, kind: "activity" },
      false,
    );
    delete input.context.catchup;
  }
  await queueBackgroundJob({
    kind: "resident-planning",
    subjectId,
    seed: state.seed,
    revision: subjectId,
    finite: false,
    label: "Catch-up",
    automaticDate: localDateKey(villageNow()),
    input,
  });
}
async function queueWorldWork(subjectId: string, catchup = false, simulationStep?: string, revision = subjectId) {
  const state = await readVillageState({ memories: true });
  const at = villageNow().toISOString(),
    dateKey = localDateKey(villageNow());
  state.venues = [...[venueFixture({ id: "common", name: "Commons", category: "public" })], ...sharedVenuesFixture(20)];
  ensureNarrative(state, at);
  const grant = admitNarrative(state, at, subjectId);
  assert(grant);
  const { venueId, zoneId } = grant.targets[0];
  await queueBackgroundJob({
    kind: "world-development",
    subjectId,
    seed: state.seed,
    revision,
    finite: false,
    label: "World activity",
    automaticDate: dateKey,
    ...(simulationStep ? { simulationStep } : {}),
    input: {
      version: 2,
      grant,
      dateKey,
      ...(catchup
        ? {
            catchupBatchId: "return-batch",
            context: { catchup: true },
            captureRevision: returnCaptureRevision(captureReturnContext(state, new Date(at))),
            returnUntil: at,
            opportunity: {
              id: subjectId,
              kind: "world",
              startsAt: at,
              endsAt: at,
              actorIds: [],
              venueId,
              zoneId,
              facts: [],
            },
          }
        : {}),
    },
  });
}
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
async function until(predicate: () => boolean) {
  for (let attempt = 0; attempt < 200 && !predicate(); attempt++) await tick();
  assert.ok(predicate(), "controlled asynchronous operation started");
}
async function reset() {
  stop?.();
  await settleBackgroundWork();
  rows.clear();
  calls = [];
  responsePlans.clear();
  failedEffects.length = 0;
  effects.length = 0;
  maximum = 0;
  writesFail = false;
  conflictingWrites = 0;
  rejectEffectReceipts = false;
  failStep = "";
  blockStep = "";
  providerGate = null;
  holdPendingTiming = false;
  releasePendingTiming = null;
  holdRequestCount = false;
  releaseRequestCount = null;
  holdAutomaticGeneration = false;
  releaseAutomaticGeneration = null;
  holdAutomaticDecision = false;
  releaseAutomaticDecision = null;
  now = 0;
  await mutateVillageState((state) => {
    Object.assign(state, defaultVillageState());
    state.name = "Willowbrook";
    state.seed = "fixture";
    state.setupAt = state.foundedAt = capturedAt;
    state.villagers = [
      "same",
      "write-race",
      "week",
      "other",
      "a",
      "b",
      "recurring",
      "finite",
      "hide",
      "disk",
      "conflict",
      "reset",
      "shutdown",
      "saved",
      "unapplied",
      "replace",
      "invalid",
      "cycle",
      "rosa",
      "offline",
    ].map(
      (id) =>
        ({
          letterFontId: "caveat",
          characterId: id,
          incarnation: id + "-one",
          cardSnapshot: {
            id,
            revision: 1,
            sourceStatus: "available",
            name: id,
            capturedAt: "2026-09-01T00:00:00.000Z",
          },
          addedAt: "2026-09-01T00:00:00.000Z",
        }) as any,
    );
    state.venues = sharedVenuesFixture(state.villagers.length);
  });
  stop = startBackgroundWork({ now: () => now });
}
async function summary(subject: string) {
  return (await backgroundWorkSummaries()).find((job) => job.subjectId === subject)!;
}
async function main() {
  for (const message of [
    "The selected language model connection has no model.",
    "Language model connection not found: gone",
    "The selected connection has no base URL.",
    "Choose a language model connection before generating content.",
    "No language model connection is available in the random pool.",
  ])
    assert.equal(connectionFailureKind(new Error(message)), "configuration", message);
  for (const message of [
    "429 Too many requests",
    "502 upstream unavailable",
    "Provider request exceeded 30 seconds.",
    "Invalid JSON response",
  ])
    assert.equal(connectionFailureKind(new Error(message), true), "request", message);
  try {
    await reset();
    registerBackgroundHandler("agenda", {
      async generate() {
        const tracked = await villagesLanguageModels().resolveForRequest({ connectionId: model.connectionId });
        await completeWithRoom(tracked, [{ role: "user", content: "guarded-live" }], 100, { checkpointId: "guarded" });
        return {};
      },
      valid: () => true,
      apply() {},
    });
    await villageBackgroundPresence("guarded-live", true);
    const before = (await readUsageLedger(false)).totals.requests;
    holdUsageClaim = true;
    await queueBackgroundJob(work("a", ["unused"], false));
    await until(() => !!releaseUsageClaim);
    await villageBackgroundPresence("guarded-live", false);
    releaseUsageClaim!();
    await settleBackgroundWork();
    assert.equal(calls.length, 0);
    assert.equal((await summary("a")).status, "paused");
    assert.equal((await summary("a")).requests, 0);
    assert.equal((await readUsageLedger(false)).totals.requests, before);
    await villageBackgroundPresence("guarded-live", true);
    await settleBackgroundWork();
    assert.deepEqual(calls, ["guarded-live"]);
    registerBackgroundHandler("agenda", agendaHandler);
    await reset();
    responsePlans.set("automatic", [
      { content: "", finishReason: "stop" },
      { content: "ready", finishReason: "stop", hold: true },
    ]);
    await queueBackgroundJob(work("a", ["automatic"]));
    let settled = false;
    const waiting = settleBackgroundWork().then(() => (settled = true));
    await until(() => !!providerGate);
    assert.equal(settled, false, "Settlement includes the replacement attempt.");
    assert.deepEqual(failedEffects, [], "The first failure is not published as terminal.");
    const retrying = await summary("a");
    assert.equal(retrying.attempt, 2);
    await assert.rejects(retryBackgroundJob(retrying.id, 1, "racing-manual", retrying.instanceId), /changed|finishing/);
    providerGate!();
    await waiting;
    assert.equal((await summary("a")).status, "completed");
    assert.equal((await summary("a")).requests, 2);
    assert.equal((await summary("a")).tokens, 22);
    assert.deepEqual(calls, ["automatic", "automatic"]);
    assert.deepEqual(effects, ["a"]);
    assert.deepEqual(failedEffects, []);
    const completedAuto = [...rows.values()].find((row) => row.kind === "background-work")!;
    assert.equal(completedAuto.data.automaticRetryUsed, true);

    await reset();
    await mutateVillageState((state) => {
      state.villagers.find((resident) => resident.characterId === "a")!.agenda = agendaFixture({
        personalizationPending: true,
      });
    });
    await villageBackgroundPresence("automatic-pause", true);
    responsePlans.set("automatic-pause", [
      { content: "", finishReason: "stop" },
      { content: "must not dispatch", finishReason: "stop" },
    ]);
    holdAutomaticGeneration = true;
    holdAutomaticDecision = true;
    const catchupApp = Fastify();
    registerBackgroundRoutes(catchupApp);
    try {
      await queueBackgroundJob(work("a", ["automatic-pause"], false));
      await until(() => !!releaseAutomaticDecision);
      const failedJob = await backgroundJobSnapshot("agenda", "a");
      assert(
        failedJob && decidingAutomaticRetry(failedJob),
        "A persisted failure still belongs to its live retry decision.",
      );
      releaseAutomaticDecision?.();
      await until(() => !!releaseAutomaticGeneration);
      const showingRetry = await catchupApp.inject("/background/catchup");
      assert.equal(showingRetry.statusCode, 200, showingRetry.body);
      assert.equal(showingRetry.json().agenda.automaticRetryReason, "The planner returned an empty reply.");
      failStep = "configuration-stop";
      failure = "401 Invalid API key";
      await queueBackgroundJob(work("b", [failStep]));
      await until(() => [...rows.values()].some((row) => row.kind === "background-connection"));
    } finally {
      releaseAutomaticDecision?.();
      releaseAutomaticGeneration?.();
    }
    await settleBackgroundWork();
    assert.deepEqual(
      calls,
      ["automatic-pause", "configuration-stop"],
      "Automatic retry cannot bypass a newly paused connection.",
    );
    assert.equal((await summary("a")).status, "paused");
    const pausedAutomatic = [...rows.values()].find(
      (row) => row.kind === "background-work" && row.data.subjectId === "a",
    )!;
    assert.equal(pausedAutomatic.data.finite, false, "Automatic retry does not grant deliberate-run admission.");
    assert.equal(pausedAutomatic.data.retrying, false);
    assert.equal(pausedAutomatic.data.automaticRetryUsed, true);
    try {
      const held = (await catchupApp.inject("/background/catchup")).json().agenda;
      assert.equal(held.automaticRetryReason, undefined, "A paused connection ends the active retry display.");
      assert.equal(held.failure.expectedAttempt, pausedAutomatic.data.attempt);
      assert.equal(held.failure.expectedInstanceId, pausedAutomatic.data.instanceId);
    } finally {
      await catchupApp.close();
    }

    for (const cause of ["invalid_json", "missing_result", "duplicate_result"] as const) {
      await reset();
      responsePlans.set("typed", [
        { content: "bad", finishReason: "stop" },
        { content: "ready", finishReason: "stop" },
      ]);
      const request = work("a", ["typed"]);
      (request.input as any).failure = cause;
      await queueBackgroundJob(request);
      await settleBackgroundWork();
      assert.equal((await summary("a")).status, "completed", cause);
      assert.deepEqual(calls, ["typed", "typed"]);
    }

    await reset();
    responsePlans.set("first", [
      { content: "", finishReason: "stop" },
      { content: "first ready", finishReason: "stop" },
    ]);
    responsePlans.set("second", [
      { content: "", finishReason: "stop" },
      { content: "", finishReason: "stop" },
      { content: "second ready", finishReason: "stop" },
    ]);
    await queueBackgroundJob(work("a", ["first", "second"]));
    await settleBackgroundWork();
    assert.equal((await summary("a")).status, "failed");
    assert.deepEqual(calls, ["first", "first", "second"], "One extra attempt belongs to the whole job.");
    assert.deepEqual(failedEffects, ["a"]);
    stop();
    stop = startBackgroundWork({ now: () => now });
    await recoverBackgroundWork();
    await settleBackgroundWork();
    assert.equal(calls.length, 3, "Restart does not grant another attempt or purchase historical failures.");
    const exhausted = [...rows.values()].find((row) => row.kind === "background-work")!;
    exhausted.data.retryActions = Array.from({ length: 32 }, (_, index) => "old-action-" + index);
    exhausted.revision++;
    const terminal = await summary("a");
    await retryBackgroundJob(terminal.id, terminal.attempt, "manual-after-automatic", terminal.instanceId);
    await settleBackgroundWork();
    assert.equal((await summary("a")).status, "failed");
    assert.deepEqual(
      calls,
      ["first", "first", "second", "second"],
      "Manual retries retain the used allowance and valid earlier steps.",
    );
    const failedAgain = await summary("a");
    await retryBackgroundJob(failedAgain.id, failedAgain.attempt, "manual-repair", failedAgain.instanceId);
    await settleBackgroundWork();
    assert.equal((await summary("a")).status, "completed");
    assert.deepEqual(calls, ["first", "first", "second", "second", "second"]);

    for (const cause of [
      "output_limit",
      "insufficient_budget",
      "invalid_citation",
      "unsupported_outcome",
      "storage_application",
      "unknown_request",
      "provider_exception",
    ] as const) {
      await reset();
      responsePlans.set("held", [{ content: "bad", finishReason: "stop" }]);
      const request = work("a", ["held"]);
      (request.input as any).failure = cause;
      await queueBackgroundJob(request);
      await settleBackgroundWork();
      assert.equal((await summary("a")).status, "failed", cause);
      assert.deepEqual(calls, ["held"], cause);
    }
    await reset();
    const storyWorld = await readVillageState({ memories: true });
    storyWorld.setting = "Fields and trees. ".repeat(50) + "A flood is ongoing.";
    const [opening] = buildResidentPlanningMessages(
      residentPlanningInput(storyWorld, "a", capturedAt, "story").context,
    );
    failStep = "story-followup";
    failure = "503 Service Unavailable";
    await queueBackgroundJob(work("a", [String(opening.content), "story-followup"]));
    await settleBackgroundWork();
    const story = await summary("a");
    assert.equal(calls.length, 2, story.error);
    assert.equal(calls[0].includes(storyWorld.setting), true, "planning keeps complete authored context");
    stop();
    stop = startBackgroundWork({ now: () => now });
    await settleBackgroundWork();
    assert.equal(calls.length, 2, "restart does not retry a failed story");
    failStep = "";
    await retryBackgroundJob(
      story.id,
      (await summary("a")).attempt,
      "resume-saved-steps",
      (await summary("a")).instanceId,
    );
    await settleBackgroundWork();
    assert.equal((await summary("a")).status, "completed");
    assert.equal(calls.length, 3, "the purchased first story response replays without another call");
    assert.deepEqual(effects, ["a"]);
    failure = "401 Invalid API key";

    await reset();
    blockStep = "first";
    await Promise.all([queueBackgroundJob(work("same", ["first"])), queueBackgroundJob(work("same", ["first"]))]);
    await until(() => !!providerGate);
    assert.deepEqual(calls, ["first"], "browser and timer admission spends once before either can commit");
    providerGate!();
    await settleBackgroundWork();
    assert.deepEqual(effects, ["same"]);
    await queueBackgroundJob(work("same", ["first"]));
    await settleBackgroundWork();
    assert.equal(calls.length, 1, "completed job replays without another model request");

    await reset();
    delayClaim = true;
    claimWrites = 0;
    const firstAdmission = queueBackgroundJob(work("write-race", ["write-race"]));
    const secondAdmission = queueBackgroundJob(work("write-race", ["write-race"]));
    await until(() => !!claimGate);
    assert.equal(claimWrites, 1, "ownership is reserved before an awaited document create");
    assert.equal(calls.length, 0, "generation cannot precede claim persistence");
    delayClaim = false;
    claimGate!();
    await Promise.all([firstAdmission, secondAdmission]);
    await settleBackgroundWork();
    assert.deepEqual(calls, ["write-race"]);

    for (const founding of [false, true]) {
      await reset();
      await mutateVillageState((state) => {
        state.foundingPreparation = {
          status: "failed",
          completedIds: [],
          currentId: "",
          error: "Optional Wish failed",
        };
      });
      delayClaim = true;
      claimGate = null;
      const queued = work("same", ["queued-before-restart"]);
      if (founding) queued.input = { ...queued.input, foundingContract: 1 };
      const admission = queueBackgroundJob(queued);
      await until(() => !!claimGate);
      stop();
      delayClaim = false;
      claimGate!();
      await admission;
      assert.deepEqual(calls, [], "The stored request has never been submitted");
      stop = startBackgroundWork({ now: () => now });
      await recoverBackgroundWork();
      await settleBackgroundWork();
      assert.deepEqual(calls, founding ? [] : ["queued-before-restart"]);
      assert.equal((await summary("same")).status, founding ? "interrupted" : "completed");
    }

    await reset();
    failStep = "Wednesday";
    await queueBackgroundJob(work("week", ["routine", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday"]));
    await settleBackgroundWork();
    const failed = await summary("week");
    assert.equal(failed.status, "failed");
    assert.equal(failed.completedSteps, 3);
    await queueBackgroundJob(work("week", ["routine", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday"]));
    await queueBackgroundJob(work("other", ["other"]));
    await settleBackgroundWork();
    assert.deepEqual(
      calls,
      ["routine", "Monday", "Tuesday", "Wednesday"],
      "failed stage and failing connection never auto-retry",
    );
    failStep = "";
    await Promise.all([
      retryBackgroundJob(failed.id, failed.attempt, "retry-one", failed.instanceId),
      retryBackgroundJob(failed.id, failed.attempt, "retry-one", failed.instanceId),
    ]);
    await settleBackgroundWork();
    assert.deepEqual(calls, ["routine", "Monday", "Tuesday", "Wednesday", "Wednesday", "Thursday", "Friday", "other"]);
    assert.equal((await summary("week")).status, "completed");
    await retryBackgroundJob(failed.id, failed.attempt, "retry-one", failed.instanceId);
    await settleBackgroundWork();
    assert.equal(calls.length, 8, "lost retry HTTP response reuses the same action");
    await recoverBackgroundWork();
    await settleBackgroundWork();
    assert.equal(calls.at(-1), "other", "successful explicit retry resumes the connection");

    await reset();
    failure = "Provider request exceeded 30 seconds.";
    failStep = "offline";
    await queueBackgroundJob(work("offline", ["offline"]));
    await settleBackgroundWork();
    const timedOut = await summary("offline");
    assert.equal(timedOut.connectionPaused, false);
    assert.equal(timedOut.failure?.connectionIssue, "request");
    const failedTiming = rows.get(timedOut.id).data.steps[0].timing;
    assert.equal(failedTiming.outcome, "unknown");
    assert.equal(failedTiming.firstResponseMs, null, "public host does not expose first-token timing");
    assert.ok(failedTiming.hostMs >= 0 && failedTiming.queueMs >= 0);
    await queueBackgroundJob(work("other", ["other"]));
    await queueBackgroundJob(work("offline", ["offline"]));
    await settleBackgroundWork();
    assert.deepEqual(calls, ["offline", "other"], "transient failure blocks its own retry, not other work");
    failStep = "";
    await retryBackgroundJob(timedOut.id, timedOut.attempt, "retry-timeout", timedOut.instanceId);
    await settleBackgroundWork();
    const history = rows.get(timedOut.id).data.attemptHistory;
    assert.equal(history.length, 1);
    assert.equal(history[0].steps[0].timing.outcome, "unknown");
    assert.equal(history[0].tokens, null);
    assert.equal(history[0].steps[0].response, undefined);
    await retryBackgroundJob(timedOut.id, timedOut.attempt, "retry-timeout", timedOut.instanceId);
    assert.equal(rows.get(timedOut.id).data.attemptHistory.length, 1, "duplicate retry does not duplicate diagnostics");
    failure = "401 Invalid API key";

    await reset();
    failStep = "offline";
    await queueBackgroundJob(work("offline", ["offline"]));
    await settleBackgroundWork();
    await queueBackgroundJob({ ...work("offline", ["offline"]), revision: "replacement" });
    await settleBackgroundWork();
    assert.equal(calls.length, 1);
    stop();
    stop = startBackgroundWork({ now: () => now });
    await tick();
    await settleBackgroundWork();
    assert.equal(calls.length, 1, "connection pause survives replacement of the failed job and a restart");
    failStep = "";
    const pausedOffline = await summary("offline");
    await retryBackgroundJob(pausedOffline.id, pausedOffline.attempt, "recover-offline", pausedOffline.instanceId);
    await settleBackgroundWork();
    assert.equal(calls.length, 2);

    await reset();
    await Promise.all([queueBackgroundJob(work("a", ["a1", "a2", "a3"])), queueBackgroundJob(work("b", ["b1", "b2"]))]);
    await settleBackgroundWork();
    assert.equal(maximum, 1, "all background requests share one provider admission");
    assert.ok(calls.indexOf("b1") < calls.indexOf("a3"), "large jobs yield to other jobs");

    await reset();
    let catchUpGate: (() => void) | null = null;
    const slowPresence = villageBackgroundPresence("out-of-order-tab", true, {
      beforeResume: () =>
        new Promise<void>((resolve) => {
          catchUpGate = resolve;
        }),
    });
    await until(() => !!catchUpGate);
    await villageBackgroundPresence("out-of-order-tab", false);
    catchUpGate!();
    await slowPresence;
    assert.equal(hasVillagePresence(), false, "a late visible heartbeat cannot overwrite a newer hidden message");

    await reset();
    let confirmedBoundaries = 0;
    const onHidden = async () => {
      confirmedBoundaries++;
    };
    await villageBackgroundPresence("never-visible", false, { onHidden });
    assert.equal(confirmedBoundaries, 0, "A hidden message cannot initialize tracking without confirmed visibility.");
    await villageBackgroundPresence("confirmed-tab", true);
    await villageBackgroundPresence("confirmed-tab", false, { onHidden });
    assert.equal(confirmedBoundaries, 1, "The final confirmed session establishes a departure boundary.");
    await villageBackgroundPresence("expired-tab", true);
    now += 90_001;
    await villageBackgroundPresence("expired-tab", false, { onHidden });
    assert.equal(confirmedBoundaries, 1, "A late hidden message cannot move an expired departure boundary.");

    await reset();
    let finishResume: (() => void) | undefined;
    let pendingBoundary = 0;
    const firstReturn = villageBackgroundPresence("first-return", true, {
      beforeResume: () =>
        new Promise<void>((resolve) => {
          finishResume = resolve;
        }),
      onVisible: async () => {
        await villageBackgroundPresence("first-return", false, {
          onHidden: async () => {
            pendingBoundary++;
          },
        });
        await villageBackgroundPresence("pending-return", false);
      },
    });
    await until(() => !!finishResume);
    const pendingReturn = villageBackgroundPresence("pending-return", true);
    finishResume!();
    await Promise.all([firstReturn, pendingReturn]);
    assert.equal(pendingBoundary, 1, "A pending return cannot erase the last confirmed departure.");
    assert.equal(hasVillagePresence(), false);

    await reset();
    let catchUps = 0;
    const beforeResume = async () => {
      catchUps++;
    };
    await villageBackgroundPresence("renewal-a", true, { beforeResume });
    await villageBackgroundPresence("renewal-a", true, { beforeResume });
    await villageBackgroundPresence("renewal-b", true, { beforeResume });
    assert.equal(catchUps, 1, "Live heartbeat renewal and another visible tab do not repeat full catch-up.");
    now += 90_001;
    await villageBackgroundPresence("renewal-a", true, { beforeResume });
    assert.equal(catchUps, 2, "Expired presence must catch up before admitting recurring work again.");

    await reset();
    await queueBackgroundJob(work("recurring", ["visible1", "visible2"], false));
    await settleBackgroundWork();
    assert.equal(calls.length, 0);
    await villageBackgroundPresence("tab-a", true);
    await villageBackgroundPresence("tab-b", true);
    await villageBackgroundPresence("tab-a", false);
    assert.ok(hasVillagePresence(), "another visible tab retains permission");
    await settleBackgroundWork();
    assert.equal(calls.length, 2);
    now = 90_001;
    assert.equal(hasVillagePresence(), false, "stale browser presence expires");
    await queueBackgroundJob(work("finite", ["finite"]));
    await settleBackgroundWork();
    assert.equal(calls.at(-1), "finite", "finite requested work finishes while away");

    await reset();
    await villageBackgroundPresence("tab", true);
    blockStep = "visible1";
    await queueBackgroundJob(work("hide", ["visible1", "visible2"], false));
    await until(() => !!providerGate);
    await villageBackgroundPresence("tab", false);
    providerGate!();
    await settleBackgroundWork();
    assert.equal((await summary("hide")).status, "paused");
    assert.deepEqual(calls, ["visible1"], "visibility ends between paid stages");
    blockStep = "";
    await villageBackgroundPresence("tab", true);
    await settleBackgroundWork();
    assert.deepEqual(calls, ["visible1", "visible2"], "visibility resumes saved progress without repetition");

    await reset();
    writesFail = true;
    await assert.rejects(queueBackgroundJob(work("disk", ["disk"])), /disk unavailable/);
    assert.equal(calls.length, 0, "reservation persistence failure spends nothing");
    writesFail = false;
    conflictingWrites = 2;
    await queueBackgroundJob(work("conflict", ["conflict"]));
    await settleBackgroundWork();
    assert.deepEqual(calls, ["conflict"], "local commit conflicts never regenerate");

    await reset();
    blockStep = "late";
    await queueBackgroundJob(work("reset", ["late"]));
    await until(() => !!providerGate);
    await mutateVillageState((state) => {
      state.seed = "replacement";
      state.name = "New village";
    });
    providerGate!();
    await settleBackgroundWork();
    assert.equal((await readVillageState({ memories: true })).setting, "");
    assert.equal((await summary("reset"))?.status, undefined, "old village work is hidden and cleaned");

    await reset();
    blockStep = "shutdown";
    await queueBackgroundJob(work("shutdown", ["shutdown"]));
    await until(() => !!providerGate);
    stop();
    providerGate!();
    await settleBackgroundWork();
    assert.equal((await readVillageState({ memories: true })).setting, "");
    blockStep = "";
    stop = startBackgroundWork({ now: () => now });
    await tick();
    await settleBackgroundWork();
    assert.equal((await summary("shutdown")).status, "interrupted");
    assert.deepEqual(calls, ["shutdown"], "teardown/restart never automatically repeats a dispatched request");
    const interrupted = await summary("shutdown");
    await retryBackgroundJob(interrupted.id, interrupted.attempt, "retry-shutdown", interrupted.instanceId);
    await settleBackgroundWork();
    assert.equal(calls.length, 1, "deliberate recovery reuses the reply saved after shutdown");

    await reset();
    await queueBackgroundJob(work("saved", ["saved"]));
    await settleBackgroundWork();
    const saved = await summary("saved"),
      row = rows.get(saved.id);
    row.data.status = "running";
    row.data.owner = "old-runtime";
    row.data.input = { subject: "saved", steps: ["saved"], expectedName: "Willowbrook" };
    row.data.hasResult = true;
    row.data.result = ["saved"];
    row.data.steps = [];
    stop();
    stop = startBackgroundWork({ now: () => now });
    await tick();
    await settleBackgroundWork();
    assert.equal(calls.length, 1);
    assert.deepEqual(effects, ["saved"], "saved commit receipt repairs completion without generation or effects");

    await reset();
    rejectEffectReceipts = true;
    await queueBackgroundJob(work("unapplied", ["unapplied"]));
    await settleBackgroundWork();
    const unapplied = rows.get((await summary("unapplied")).id);
    rejectEffectReceipts = false;
    const notApplied = await readVillageState({ memories: true });
    assert.equal(notApplied.backgroundReceipts[unapplied.id], undefined, "the fixture never committed its effects");
    assert.equal(notApplied.setting, "");
    unapplied.data.status = "running";
    unapplied.data.owner = "old-runtime";
    unapplied.data.input = { subject: "unapplied", steps: ["unapplied"], expectedName: "Willowbrook" };
    unapplied.data.hasResult = true;
    unapplied.data.result = ["recovered-local-result"];
    effects.length = 0;
    stop();
    stop = startBackgroundWork({ now: () => now });
    await tick();
    await settleBackgroundWork();
    assert.deepEqual(calls, ["unapplied"]);
    assert.deepEqual(effects, ["unapplied"], "persisted generation is applied without another paid request");
    assert.equal((await readVillageState({ memories: true })).setting, "recovered-local-result");

    await reset();
    blockStep = "old-input";
    await queueBackgroundJob(work("replace", ["old-input", "old-second-stage"]));
    await until(() => !!providerGate);
    await queueBackgroundJob({ ...work("replace", ["new-input"]), revision: "new" });
    providerGate!();
    await settleBackgroundWork();
    assert.deepEqual(calls, ["old-input", "new-input"], "replacement drops remaining obsolete paid stages");
    assert.deepEqual(effects, ["replace"]);
    assert.equal((await readVillageState({ memories: true })).setting, "new-input");

    await reset();
    blockStep = "paid-first";
    await queueBackgroundJob(work("replace", ["paid-first", "unsubmitted-second"]));
    await until(() => !!providerGate);
    holdPendingTiming = true;
    providerGate!();
    await until(() => !!releasePendingTiming);
    const reservedReplacement = queueBackgroundJob({
      ...work("replace", ["replacement-after-reservation"]),
      revision: "new",
    });
    // Let replacement admission reach the blocked save before releasing the reservation.
    await tick();
    releasePendingTiming!();
    await reservedReplacement;
    await settleBackgroundWork();
    assert.deepEqual(calls, ["paid-first", "replacement-after-reservation"]);
    const retainedPaid = [...rows.values()].filter((row) => row.kind === "background-history");
    assert.equal(retainedPaid.length, 1, "The earlier purchased reply remains retained after supersession.");
    assert.equal(
      retainedPaid[0].data.steps.length,
      1,
      "The unsubmitted sibling cannot become an uncertain historical claim.",
    );
    assert.equal(retainedPaid[0].data.steps[0].status, "completed");
    assert.equal(retainedPaid[0].data.requests, 1, "Only actual old request progress is retained.");

    for (const status of ["completed", "running", "obsolete"] as const) {
      await reset();
      await queueBackgroundJob(work("replace", ["original-before-restart"]));
      await settleBackgroundWork();
      stop();
      const parent = rows.get((await summary("replace")).id);
      parent.data.status = status;
      parent.data.owner = "former-activation";
      parent.data.replacement = { ...work("replace", ["replacement-after-restart"]), revision: "new" };
      if (status === "obsolete")
        await mutateVillageState((state) => {
          delete state.backgroundReceipts[parent.id];
        });
      stop = startBackgroundWork({ now: () => now });
      await recoverBackgroundWork();
      await settleBackgroundWork();
      await recoverBackgroundWork();
      await settleBackgroundWork();
      assert.deepEqual(calls, ["original-before-restart", "replacement-after-restart"], status);
      assert.deepEqual(effects, ["replace", "replace"], "An accepted replacement applies exactly once after restart.");
      assert.equal(rows.get(parent.id).data.replacement, undefined);
      assert.equal((await readVillageState()).setting, "replacement-after-restart");
    }

    await reset();
    failStep = "held-original";
    failure = "401 Invalid API key";
    await queueBackgroundJob(work("replace", ["held-original"]));
    await settleBackgroundWork();
    stop();
    const heldParent = rows.get((await summary("replace")).id);
    heldParent.data.replacement = { ...work("replace", ["held-replacement"]), revision: "next" };
    stop = startBackgroundWork({ now: () => now });
    await recoverBackgroundWork();
    await settleBackgroundWork();
    assert.deepEqual(calls, ["held-original"], "A queued replacement cannot bypass a saved connection hold.");
    assert.equal(rows.get(heldParent.id).data.replacement.revision, "next");

    {
      await reset();
      blockStep = failStep = "uncertain-original";
      failure = "Request outcome unavailable";
      const original = work("replace", ["uncertain-original"]);
      await queueBackgroundJob(original);
      await until(() => !!providerGate);
      await queueBackgroundJob({ ...work("replace", ["replacement-must-wait"]), revision: "next" });
      providerGate!();
      await settleBackgroundWork();
      const held = rows.get((await summary("replace")).id);
      assert.equal(held.data.status, "interrupted", "Supersession preserves the uncertain original request.");
      assert.equal(held.data.replacement.revision, "next");
      assert.equal(held.data.steps[0].status, "running");
      const expectedCalls = ["uncertain-original"];
      assert.deepEqual(calls, expectedCalls, "A replacement cannot dispatch while the original remains uncertain.");
      stop();
      stop = startBackgroundWork({ now: () => now });
      await recoverBackgroundWork();
      await settleBackgroundWork();
      assert.deepEqual(calls, expectedCalls, "Restart preserves the original uncertainty hold.");
      const interrupted = await summary("replace");
      await retryBackgroundJob(interrupted.id, interrupted.attempt, "retry-held-replacement", interrupted.instanceId);
      await settleBackgroundWork();
      await retryBackgroundJob(interrupted.id, interrupted.attempt, "retry-held-replacement", interrupted.instanceId);
      await settleBackgroundWork();
      assert.deepEqual(
        calls,
        [...expectedCalls, "replacement-must-wait"],
        "Explicit Retry admits the replacement once.",
      );
      const retained = [...rows.values()].find(
        (row) => row.kind === "background-history" && row.data.id === held.data.id,
      );
      assert.ok(retained, "Replacement Retry retains the original uncertain request and its captured source.");
      assert.equal(retained.data.steps[0].status, "running");
    }

    for (const replacement of [{}, { ...work("other", ["wrong-slot"]), revision: "foreign" }]) {
      await reset();
      await queueBackgroundJob(work("replace", ["valid-parent"]));
      await settleBackgroundWork();
      stop();
      const parent = rows.get((await summary("replace")).id);
      parent.data.replacement = replacement;
      const before = structuredClone([...rows.entries()]);
      stop = startBackgroundWork({ now: () => now });
      if (!("kind" in replacement)) await assert.rejects(recoverBackgroundWork(), /invalid replacement capture scope/);
      else await recoverBackgroundWork();
      await settleBackgroundWork();
      assert.deepEqual(
        [...rows.entries()],
        before,
        "Invalid or foreign-slot replacement cannot write over its parent.",
      );
      assert.deepEqual(calls, ["valid-parent"]);
    }

    await reset();
    await queueBackgroundJob(work("invalid", ["invalid"]));
    await settleBackgroundWork();
    await queueBackgroundJob(work("invalid", ["invalid"]));
    await settleBackgroundWork();
    assert.deepEqual(calls, ["invalid"], "invalid output blocks only its own stage");
    for (let iteration = 0; iteration < 40; iteration++) {
      await queueBackgroundJob({ ...work("cycle", ["cycle-" + iteration]), revision: String(iteration) });
      await settleBackgroundWork();
    }
    assert.equal(
      [...rows.values()].filter((row) => row.kind === "background-work").length,
      2,
      "job slots and payloads stay bounded",
    );
    const current = rows.get((await summary("cycle")).id).data;
    assert.equal(current.input, null);
    assert.deepEqual(current.steps, []);
    await mutateVillageState((state) => {
      state.villagers = [
        {
          letterFontId: "caveat",
          characterId: "cycle",
          incarnation: "cycle-one",
          cardSnapshot: {
            id: "cycle",
            revision: 1,
            sourceStatus: "available",
            name: "Cycle",
            capturedAt: new Date().toISOString(),
          },
          addedAt: capturedAt,
        } as any,
      ];
    });
    rows.get((await summary("cycle")).id).updatedAt = "2000-01-01T00:00:00.000Z";
    const beforePrune = calls.length;
    await backgroundWorkSummaries();
    await queueBackgroundJob({ ...work("cycle", ["cycle-39"]), revision: "39" });
    await settleBackgroundWork();
    assert.equal(calls.length, beforePrune, "compact receipt protects a live subject after payload record pruning");
    const messageState = await readVillageState({ memories: true });
    const text = "Could we talk tomorrow?";
    const capture = captureContinuityContext(messageState, ["player", "cycle"], text, capturedAt);
    const [from, to] = capture.actors;
    for (const kind of ["personal-mail", "resident-planning"] as const) {
      registerBackgroundHandler(kind, {
        valid: () => true,
        generate: async () => {
          throw Error("Retained activity failure");
        },
        apply: () => {},
      });
      await queueBackgroundJob({
        kind,
        subjectId: kind + ":message-source",
        seed: messageState.seed,
        revision: "source",
        finite: true,
        label: "Retained activity",
        input:
          kind === "personal-mail"
            ? {
                seed: messageState.seed,
                setupAt: messageState.setupAt,
                residentId: to.id,
                incarnation: to.incarnation,
                residentName: "Cycle",
                identity: "Cycle's captured card",
                incoming: { id: "personal-mail:message-source", requestId: "request", at: capturedAt, from, to, text },
                capture,
              }
            : residentPlanningInput(messageState, "cycle", capturedAt, "resident-source"),
      });
      await settleBackgroundWork();
      for (let read = 0; read < 2; read++) {
        const retained = (await backgroundWorkSummaries()).find((job) => job.kind === kind);
        assert.equal(retained?.status, "failed", "Polling preserves failed activity keyed by its source");
        assert(rows.has(retained!.id), "Inspect polling preserves failed work for deliberate recovery");
      }
    }
    await reset();
    await mutateVillageMemoryState((state) => {
      state.backgroundPace = "balanced";
      state.eventAttempts = undefined;
      state.returnCatchup = {
        capture: captureReturnContext(state, villageNow()),
        batch: {
          budgetDate: localDateKey(villageNow()),
          opportunityLimit: 6,
          id: "return-batch",
          status: "running",
        },
      };
    });
    await villageBackgroundPresence("return-session", true);
    await queueBackgroundJob(work("recurring", ["ordinary-during-return"], false));
    await settleBackgroundWork();
    assert.equal(calls.includes("ordinary-during-return"), false, "The active return holds unrelated recurring work.");
    registerBackgroundHandler("resident-planning", {
      async generate(input) {
        const reply = await completeWithRoom(model as any, [{ role: "user", content: planningStep(input) }], 100, {
          debugMode: false,
        });
        if (planningStep(input).startsWith("simulation-") || planningStep(input) === "initiative-capped-private") {
          const failure = completionFailure(reply, "resident-planning", 100);
          if (failure) throw new WorkFailureError(failure);
        }
        return {};
      },
      valid: () => true,
      apply(_state, input) {
        effects.push(planningStep(input));
      },
    });
    registerBackgroundHandler("world-development", {
      authority: "raw",
      async generate(input) {
        const reply = await completeWithRoom(model as any, [{ role: "user", content: "world-gm" }], 100, {});
        const failure = completionFailure(reply, "world-development", 100);
        if (failure) throw new WorkFailureError(failure);
        if (reply.content === "malformed-room")
          throw new WorkFailureError({
            cause: "invalid_reply",
            stage: "world-development",
            message: "Invalid arrangement.",
          });
        if (input.grant.id === "principal-cap")
          await completeWithRoom(model as any, [{ role: "user", content: "extra-world-request" }], 100, {});
        return {};
      },
      valid: () => true,
      apply() {},
    });
    await reset();
    const departure = captureReturnContext(await readVillageState({ memories: true }), villageNow());
    await mutateVillageState((state) => {
      state.backgroundPace = "balanced";
      state.returnCatchup = {
        batch: { id: "return-batch", status: "running", opportunityLimit: 6, budgetDate: localDateKey(villageNow()) },
      };
    });
    await villageBackgroundPresence("damaged-return", true);
    await queueWorldWork("damaged-departure", true);
    await settleBackgroundWork();
    const parked = await summary("damaged-departure");
    assert.equal(parked.status, "paused");
    assert.equal(parked.requests, 0);
    await mutateVillageState((state) => {
      state.returnCatchup!.capture = departure;
    });
    await recoverBackgroundWork();
    await settleBackgroundWork();
    const resumed = await summary("damaged-departure");
    assert.equal(resumed.status, "completed");
    assert.equal(resumed.instanceId, parked.instanceId, "Departure recovery keeps the saved request identity.");
    assert.equal(resumed.requests, 1);

    await reset();
    await mutateVillageState((state) => {
      state.backgroundPace = "balanced";
      delete state.returnCatchup;
    });
    await villageBackgroundPresence("bad-review", true);
    {
      const state = await readVillageState({ memories: true });
      const id = "initiative-capped-private";
      const input = residentPlanningInput(state, "a", villageNow().toISOString(), id);
      const reviewAttempt = "reflection-" + memoryHash(id);
      input.context.personal = { choices: [], intentions: [], reviewAttempt };
      responsePlans.set(id, [{ content: "", finishReason: "length" }]);
      await queueBackgroundJob({
        kind: "resident-planning",
        subjectId: id,
        seed: state.seed,
        revision: id,
        finite: false,
        label: "Planning",
        automaticDate: input.dateKey,
        input,
      });
      await settleBackgroundWork();
      const capped = await backgroundJobSnapshot("resident-planning", id);
      assert.equal(capped?.failure?.cause, "output_limit");
      assert.equal(capped?.closedReview, true);
      assert(capped?.steps[0].responseRef);
      await recoverBackgroundWork();
      const after = await readVillageState();
      assert.deepEqual(
        after.processedActionIds.filter((key) => key === id || key === reviewAttempt),
        [reviewAttempt, id],
      );
      assert.equal(calls.filter((call) => call === id).length, 1);
      assert(!effects.includes(id));
    }
    await reset();
    await mutateVillageState((state) => {
      state.backgroundPace = "balanced";
      delete state.returnCatchup;
    });
    await villageBackgroundPresence("bad-review", true);
    responsePlans.set("world-gm", [
      { content: "malformed-room", finishReason: "stop" },
      { content: "ready", finishReason: "stop" },
    ]);
    await queueWorldWork("ordinary-review");
    await settleBackgroundWork();
    const rejectedRoom = await backgroundJobSnapshot("world-development", "ordinary-review");
    assert.equal(rejectedRoom?.status, "obsolete");
    assert.equal(rejectedRoom?.closedReview, true);
    assert.equal(rejectedRoom?.tokens, 11);
    assert.ok(rejectedRoom?.steps[0]?.responseRef);
    assert.deepEqual(calls, ["world-gm"]);
    const restoreReviewTime = configureVillageClock({
      now: () => new Date(Date.now() + 3600000),
      observe: async () => null,
    });
    try {
      await queueWorldWork("ordinary-review", false, undefined, "next-review");
      await settleBackgroundWork();
      const following = await summary("ordinary-review");
      assert.equal(following.status, "completed", JSON.stringify(following));
      assert.equal(calls.length, 2);
      const history = [...rows.values()].find(
        (row) => row.kind === "background-history" && row.data.instanceId === rejectedRoom!.instanceId,
      );
      assert.equal(history?.data.failure.cause, "invalid_reply");
      assert.equal(history?.data.tokens, 11);
      assert.equal(history?.data.steps[0].responseRef.id, rejectedRoom!.steps[0].responseRef!.id);
    } finally {
      restoreReviewTime();
    }
    for (const response of [
      { content: "", finishReason: "stop" },
      { content: "clipped", finishReason: "length" },
      { content: "malformed-room", finishReason: "stop", noUsage: true },
    ]) {
      await reset();
      await mutateVillageMemoryState((state) => {
        state.backgroundPace = "balanced";
        state.returnCatchup = {
          capture: captureReturnContext(state, villageNow()),
          batch: { budgetDate: localDateKey(villageNow()), opportunityLimit: 6, id: "return-batch", status: "running" },
        };
      });
      await villageBackgroundPresence("world-rejection", true);
      responsePlans.set("world-gm", [response]);
      await queueWorldWork("world-rejection", true);
      await settleBackgroundWork();
      const rejected = await backgroundJobSnapshot("world-development", "world-rejection");
      assert.equal(rejected?.status, "obsolete");
      assert.equal(rejected?.usageComplete, !response.noUsage);
      assert.ok(rejected?.steps[0].responseRef);
      assert.equal((await readVillageState()).eventAttempts!.attempts.length, 1);
      stop();
      stop = startBackgroundWork({ now: () => now });
      await recoverBackgroundWork();
      await settleBackgroundWork();
      assert.deepEqual(
        calls,
        ["world-gm"],
        "A rejected optional review cannot purchase a replacement, even on restart.",
      );
    }
    await reset();
    await mutateVillageState((state) => {
      state.backgroundPace = "balanced";
    });
    await mutateVillageMemoryState((state) => {
      state.returnCatchup = {
        capture: captureReturnContext(state, villageNow()),
        batch: {
          budgetDate: localDateKey(villageNow()),
          opportunityLimit: 1,
          dailyReviewLimit: 1,
          id: "return-batch",
          status: "running",
          simulationPace: "balanced",
        },
      };
      state.eventAttempts = {
        attempts: [],
        highWaterDate: "",
        lastAttemptAt: "",
        simulation: {
          id: "return-batch",
          actionId: "return-batch",
          step: 1,
          steps: 1,
          used: 0,
          advancedAt: Date.now(),
          limit: 1,
          pace: "balanced",
        },
      };
    });
    await villageBackgroundPresence("return-final", true);
    await villageBackgroundPresence("return-final", false);
    assert.equal(hasVillagePresence(), false, "DEBUG absence can dispatch a world update while hidden");
    responsePlans.set("world-gm", [{ content: "", finishReason: "stop" }]);
    await queueWorldWork("return-final", true);
    await settleBackgroundWork();
    const rejected = await backgroundJobSnapshot("world-development", "return-final");
    assert.equal(rejected?.status, "obsolete");
    assert.equal(backgroundRecoveryState(rejected), "completed", "Conclusive rejections cannot strand Restore.");
    assert.equal(calls.length, 1);
    await reset();
    await mutateVillageState((state) => {
      state.backgroundPace = "balanced";
    });
    await villageBackgroundPresence("one-principal-request", true);
    // The principal cap also applies outside a simulation.
    await queueWorldWork("principal-cap");
    await settleBackgroundWork();
    assert.equal((await summary("principal-cap")).status, "failed");
    assert.equal((await summary("principal-cap")).requests, 1);
    assert.deepEqual(calls, ["world-gm"], "A second principal request cannot be purchased");

    for (const retry of [false, true]) {
      await reset();
      await mutateVillageState((state) => {
        state.backgroundPace = "off";
        state.eventAttempts = {
          highWaterDate: "",
          lastAttemptAt: "",
          attempts: [],
          simulation: {
            pace: "balanced",
            id: "sim",
            actionId: "sim",
            steps: 336,
            step: 1,
            limit: 4,
            used: 0,
            advancedAt: Date.now(),
          },
        };
      });
      await villageBackgroundPresence("debug-oversize", true);
      const fit = model.fitContext;
      model.fitContext = (messages: any[], options: any) => ({
        ...fit(messages, options),
        estimatedTokensBefore: retry && !calls.length ? 500 : 16001,
      });
      try {
        if (retry) responsePlans.set("world-gm", [{ content: "", finishReason: "stop" }]);
        await queueWorldWork("too-large", false, "sim");
        await settleBackgroundWork();
        const saved = await readVillageState();
        assert.equal(calls.length, Number(retry), "No paid attempt for an oversized prompt");
        assert.equal(saved.eventAttempts?.simulation?.used, Number(retry));
        assert.equal(saved.eventAttempts?.attempts.length, 1, "A skipped prompt still advances review cadence");
        assert.equal((await summary("too-large")).status, "obsolete");
        assert.equal((await readAutomaticReport(saved)).simulation.totals.blocked, 1);
      } finally {
        model.fitContext = fit;
      }
    }
    for (const kind of ["world-development", "resident-planning"] as const) {
      for (const [limit, included] of [
        [1, false],
        [1, true],
        [2, true],
        [3, true],
      ] as const) {
        await reset();
        await mutateVillageState((state) => {
          state.backgroundPace = "off";
          delete state.villageLife;
          state.eventAttempts = {
            highWaterDate: "",
            lastAttemptAt: "",
            attempts: [],
            requests: [{ id: "live", wallTime: Date.now() }],
            simulation: {
              pace: "balanced",
              id: "sim",
              actionId: "sim",
              steps: 336,
              step: 1,
              ...(included ? { retryIncluded: true as const } : {}),
              limit,
              used: 0,
              advancedAt: Date.now(),
            },
          };
        });
        await villageBackgroundPresence("debug-only", true);
        if (included && limit < 3) {
          await villageBackgroundPresence("debug-only", false);
          assert.equal(hasVillagePresence(), false, "A hidden DEBUG step must still run with normal Activity Off");
        }
        const subject = "simulation-" + kind;
        responsePlans.set(kind === "world-development" ? "world-gm" : subject, [
          { content: "", finishReason: limit === 3 ? "length" : "stop" },
          { content: "ready", finishReason: "stop" },
        ]);
        if (kind === "world-development") await queueWorldWork(subject, false, "sim");
        else {
          const state = await readVillageState({ memories: true });
          await queueBackgroundJob({
            kind,
            subjectId: subject,
            seed: state.seed,
            revision: subject,
            finite: false,
            label: "Residents",
            automaticDate: localDateKey(villageNow()),
            simulationStep: "sim",
            input: residentPlanningInput(state, "a", villageNow().toISOString(), subject),
          });
        }
        await settleBackgroundWork();
        if (limit === 3) {
          const held = await summary(subject);
          assert.equal(held.status, "failed");
          assert.equal(held.savedWork, undefined);
          assert(held.simulation && held.canSkip);
          const run = (action: "skip" | "recover") =>
            retryBackgroundJob(
              held.id,
              held.attempt,
              "explicit-" + action,
              held.instanceId,
              undefined,
              undefined,
              action,
            );
          await assert.rejects(run("recover"), /usable saved reply/);
          conflictingWrites = 100;
          await assert.rejects(run("skip"));
          conflictingWrites = 0;
          await assert.rejects(run("recover"), /skipping/);
          await run("skip");
          await run("skip");
          const after = await readVillageState();
          assert.equal(after.eventAttempts?.simulation?.used, 1);
          assert.equal(after.eventAttempts?.decisions?.filter((row) => row.result === "skipped").length, 1);
          assert.equal((await summary(subject)).status, "obsolete");
          assert.equal(
            backgroundRecoveryState(await backgroundJobSnapshot(kind, subject)),
            "completed",
            "Explicitly skipped reviews retain evidence without blocking restore",
          );
          assert.equal(calls.length, 1);
          continue;
        }
        const saved = await readVillageState();
        assert.equal(calls.length, included ? 2 : 1, kind);
        assert.equal(saved.eventAttempts?.simulation?.used, 1, kind);
        assert.equal(saved.eventAttempts?.attempts[0]?.retries, included ? 1 : undefined);
        assert.equal(saved.backgroundPace, "off");
        assert.equal(saved.villageLife, undefined);
        assert.equal(saved.eventAttempts?.requests?.length, 1);
        assert.equal(saved.eventAttempts?.attempts.length, 1);
        assert.equal((await summary(subject)).status, included ? "completed" : "obsolete", kind);
      }
    }
    for (const debug of [true, false]) {
      await reset();
      const subject = "exhausted-update";
      await mutateVillageState((state) => {
        state.backgroundPace = debug ? "off" : "balanced";
        state.eventAttempts = {
          attempts: [],
          lastAttemptAt: "",
          highWaterDate: "",
          ...(debug
            ? {
                simulation: {
                  id: "sim",
                  actionId: "sim",
                  step: 1,
                  steps: 336,
                  pace: "balanced" as const,
                  retryIncluded: true as const,
                  limit: 1,
                  used: 0,
                  advancedAt: Date.now(),
                },
              }
            : {}),
        };
      });
      await villageBackgroundPresence("exhausted-activity", true);
      failure = "Provider request exceeded 30 seconds.";
      failStep = "world-gm";
      await queueWorldWork(subject, false, debug ? "sim" : undefined);
      await settleBackgroundWork();
      const first = await summary(subject);
      assert.equal(first.status, "failed");
      assert.equal(first.canSkip, undefined);
      await retryBackgroundJob(
        first.id,
        first.attempt,
        "use-only-retry",
        first.instanceId,
        undefined,
        undefined,
        debug ? "retry" : undefined,
      );
      await settleBackgroundWork();
      const restart = async () => {
        stop();
        stop = startBackgroundWork({ now: () => now });
        await recoverBackgroundWork();
        await settleBackgroundWork();
      };
      await restart();
      const last = await summary(subject);
      assert.equal(last.requests, 2);
      assert.equal(last.canSkip, true);
      assert.equal(backgroundRecoveryState(await backgroundJobSnapshot("world-development", subject)), "uncertain");
      await assert.rejects(retryBackgroundJob(last.id, last.attempt, "blocked-third", last.instanceId), /allowance/);
      const skip = () =>
        retryBackgroundJob(last.id, last.attempt, "skip-unanswered", last.instanceId, undefined, undefined, "skip");
      if (debug) {
        conflictingWrites = 100;
        await assert.rejects(skip());
        conflictingWrites = 0;
      }
      const raw = rows.get(last.id).data;
      const { ref, data } = prepareBackgroundResponse(raw, 0, {
        content: "unusable late response",
        finishReason: "stop",
      });
      await documents.create({ id: ref.id, packageId: "villages", kind: "generation-response", data });
      await restart();
      if (!debug) {
        assert.equal((await summary(subject)).canSkip, true);
        await skip();
      }
      await restart();
      const closed = await backgroundJobSnapshot("world-development", subject);
      assert.equal(closed?.status, "obsolete");
      assert.equal(closed?.steps[0].timing?.outcome, debug ? "unknown" : "complete");
      assert.equal(backgroundRecoveryState(closed), "abandoned");
      assert.equal(calls.length, 2);
      const exhausted = await readVillageState();
      assert.equal(exhausted.eventAttempts?.attempts[0]?.retries, 1);
      assert.equal(exhausted.eventAttempts?.simulation?.used, debug ? 1 : undefined);
      assert.equal(exhausted.eventAttempts?.decisions?.at(-1)?.result, "skipped");
    }
    await mutateVillageState((state) => {
      delete state.villageLife;
      delete state.eventAttempts;
    });
    await reset();
    await mutateVillageMemoryState((state) => {
      state.backgroundPace = "balanced";
      state.returnCatchup = {
        capture: captureReturnContext(state, villageNow()),
        batch: {
          budgetDate: localDateKey(villageNow()),
          opportunityLimit: 6,
          id: "return-batch",
          status: "running",
        },
      };
    });
    await villageBackgroundPresence("return-session", true);
    await queueCatchupWork("return-one");
    await settleBackgroundWork();
    assert.ok(effects.includes("return-one"), "Catch-up can run while ordinary work is held.");
    blockStep = "return-late";
    await queueCatchupWork("return-late");
    await until(() => providerGate !== null);
    await cancelReturnCatchup("return-batch");
    providerGate!();
    await settleBackgroundWork();
    assert.equal(effects.includes("return-late"), false, "A late response cannot apply after cancellation.");
    assert.equal((await readVillageState()).eventAttempts!.attempts.length, 2, "Cancelled dispatch remains charged.");
    await reset();
    await mutateVillageMemoryState((state) => {
      state.backgroundPace = "quiet";
      state.returnCatchup = {
        capture: captureReturnContext(state, villageNow()),
        batch: {
          budgetDate: localDateKey(villageNow()),
          opportunityLimit: 6,
          id: "return-batch",
          status: "running",
        },
      };
    });
    await queueCatchupWork("retry-before-dispatch");
    await settleBackgroundWork();
    let pending = await summary("retry-before-dispatch");
    assert.equal(pending.status, "paused");
    await retryBackgroundJob(pending.id, pending.attempt, "retry-before-visible", pending.instanceId);
    await settleBackgroundWork();
    assert.equal(calls.includes("retry-before-dispatch"), false, "An explicit retry cannot dispatch while hidden.");
    await villageBackgroundPresence("retry-session", true);
    await settleBackgroundWork();
    assert.ok(calls.includes("retry-before-dispatch"), JSON.stringify(await summary("retry-before-dispatch")));
    assert.equal(
      (await readVillageState()).eventAttempts!.attempts.length,
      1,
      "The first retried dispatch reserves its allowance.",
    );
    await villageBackgroundPresence("retry-session", false);
    await villageBackgroundPresence("retry-session", true);
    await queueCatchupWork("quiet-second");
    await settleBackgroundWork();
    assert.ok(calls.includes("quiet-second"), "Quiet permits a second review in its shared daily allowance.");
    await villageBackgroundPresence("retry-session", false);
    await queueCatchupWork("retry-over-budget");
    await settleBackgroundWork();
    pending = await summary("retry-over-budget");
    await assert.rejects(
      retryBackgroundJob(pending.id, pending.attempt, "retry-without-allowance", pending.instanceId),
      /Activity allowance reached/,
    );
    await settleBackgroundWork();
    await villageBackgroundPresence("retry-session", true);
    await settleBackgroundWork();
    assert.equal(calls.includes("retry-over-budget"), false, "A retry cannot bypass an exhausted daily allowance.");
    await reset();
    await mutateVillageMemoryState((state) => {
      state.backgroundPace = "quiet";
      state.returnCatchup = {
        capture: captureReturnContext(state, villageNow()),
        batch: {
          budgetDate: localDateKey(villageNow()),
          opportunityLimit: 6,
          id: "return-batch",
          status: "running",
        },
      };
    });
    await villageBackgroundPresence("admission-session", true);
    holdPendingTiming = true;
    await queueCatchupWork("cancel-before-dispatch");
    await until(() => releasePendingTiming !== null);
    const cancelAdmission = cancelReturnCatchup("return-batch");
    await tick();
    releasePendingTiming!();
    await cancelAdmission;
    await settleBackgroundWork();
    assert.equal(
      calls.includes("cancel-before-dispatch"),
      false,
      "Cancellation before admission prevents a paid request.",
    );
    assert.equal(
      (await summary("cancel-before-dispatch")).requests,
      0,
      "No request is counted before provider dispatch.",
    );
    const cancelledRecord = rows.get((await summary("cancel-before-dispatch")).id).data;
    assert.equal(cancelledRecord.status, "obsolete");
    assert.deepEqual(
      cancelledRecord.steps,
      [],
      "Cancelled undispatched work cannot leave a running-step restore hold.",
    );
    assert.equal(
      [...rows.values()].some(
        (row) => row.kind === "background-history" && row.data.subjectId === "cancel-before-dispatch",
      ),
      false,
      "An explicitly undispatched cancellation needs no recovery history.",
    );
    await reset();
    await mutateVillageMemoryState((state) => {
      state.backgroundPace = "quiet";
      state.returnCatchup = {
        capture: captureReturnContext(state, villageNow()),
        batch: {
          budgetDate: localDateKey(villageNow()),
          opportunityLimit: 6,
          id: "return-batch",
          status: "running",
        },
      };
    });
    await villageBackgroundPresence("hide-before-admission", true);
    holdPendingTiming = true;
    await queueCatchupWork("hidden-before-dispatch");
    await until(() => releasePendingTiming !== null);
    const hideAdmission = villageBackgroundPresence("hide-before-admission", false);
    await tick();
    releasePendingTiming!();
    await hideAdmission;
    await settleBackgroundWork();
    const hidden = await summary("hidden-before-dispatch");
    assert.equal(hidden.status, "paused", "No request began, so hiding is a pause rather than an interruption.");
    assert.equal(hidden.requests, 0);
    assert.deepEqual(rows.get(hidden.id).data.steps, []);
    assert.equal(
      [...rows.values()].some(
        (row) => row.kind === "background-history" && row.data.subjectId === "hidden-before-dispatch",
      ),
      false,
    );
    await villageBackgroundPresence("hide-before-admission", true);
    await settleBackgroundWork();
    assert.ok(
      calls.includes("hidden-before-dispatch"),
      "Visibility resumes the unstarted request without explicit retry.",
    );
    await reset();
    await mutateVillageMemoryState((state) => {
      state.backgroundPace = "quiet";
      state.returnCatchup = {
        capture: captureReturnContext(state, villageNow()),
        batch: {
          budgetDate: localDateKey(villageNow()),
          opportunityLimit: 6,
          id: "return-batch",
          status: "running",
        },
      };
    });
    await villageBackgroundPresence("hide-during-count", true);
    holdRequestCount = true;
    await queueCatchupWork("hidden-during-count");
    await until(() => releaseRequestCount !== null);
    await villageBackgroundPresence("hide-during-count", false);
    releaseRequestCount!();
    await settleBackgroundWork();
    const countPaused = await summary("hidden-during-count");
    assert.equal(countPaused.status, "paused");
    assert.equal(countPaused.requests, 0, "A pre-dispatch hide does not count a provider request.");
    assert.equal(calls.includes("hidden-during-count"), false);
    assert.equal(
      [...rows.values()].some(
        (row) => row.kind === "background-history" && row.data.subjectId === "hidden-during-count",
      ),
      false,
    );
    await villageBackgroundPresence("hide-during-count", true);
    await settleBackgroundWork();
    assert.ok(calls.includes("hidden-during-count"), "The unstarted request resumes after visibility returns.");
    await reset();
    await mutateVillageMemoryState((state) => {
      state.backgroundPace = "quiet";
      state.returnCatchup = {
        capture: captureReturnContext(state, villageNow()),
        batch: {
          budgetDate: localDateKey(villageNow()),
          opportunityLimit: 6,
          id: "return-batch",
          status: "running",
        },
      };
    });
    await villageBackgroundPresence("stale-saved-response", true);
    registerBackgroundHandler("resident-planning", {
      async generate(input) {
        await completeWithRoom(model as any, [{ role: "user", content: planningStep(input) }], 100, {
          debugMode: false,
        });
        await mutateVillageState((state) => {
          state.setting = "Source changed after response storage";
        });
        return {};
      },
      valid(state) {
        if (state.setting === "Source changed after response storage")
          throw new ReturnOpportunityUnavailable("The captured source changed.");
        return true;
      },
      apply() {
        throw new Error("An obsolete source cannot apply");
      },
    });
    await queueCatchupWork("stale-after-response");
    await settleBackgroundWork();
    assert.equal(calls.filter((step) => step === "stale-after-response").length, 1);
    assert.equal(
      (await summary("stale-after-response")).status,
      "obsolete",
      "A saved reply is already dispatched work",
    );
    const staleAttempt = [...rows.values()].find(
      (row) => row.kind === "background-history" && row.data.subjectId === "stale-after-response",
    );
    assert.equal(staleAttempt.data.steps[0].status, "completed");
    assert.ok(staleAttempt.data.steps[0].responseRef);
    assert.equal(staleAttempt.data.hasResult, true, "The paid result remains owned after its source becomes obsolete");
    await reset();
    await mutateVillageMemoryState((state) => {
      state.backgroundPace = "balanced";
      state.returnCatchup = {
        capture: captureReturnContext(state, villageNow()),
        batch: { budgetDate: localDateKey(villageNow()), opportunityLimit: 6, id: "return-batch", status: "running" },
      };
    });
    let validSource = false;
    registerBackgroundHandler("resident-planning", {
      async generate(input) {
        const answer = await completeWithRoom(model as any, [{ role: "user", content: planningStep(input) }], 100, {
          debugMode: false,
        });
        return {
          proposal: validSource ? { reflection: true } : { keep: [{ source: ["older-episode"] }] },
          responseDigest: memoryHash(answer.content),
        };
      },
      valid: () => true,
      apply(_state, input, result) {
        if (!result.proposal.reflection)
          throw new Error("Memory: lasting resident meaning needs its actual encounter or reflection");
        effects.push(planningStep(input));
      },
    });
    await villageBackgroundPresence("repair-saved-source", true);
    await queueCatchupWork("missing-source");
    await settleBackgroundWork();
    const rejectedSource = await summary("missing-source");
    assert.equal(rejectedSource.status, "failed");
    assert.equal(calls.filter((step) => step === "missing-source").length, 1);
    validSource = true;
    await retryBackgroundJob(rejectedSource.id, rejectedSource.attempt, "retry-source", rejectedSource.instanceId);
    await settleBackgroundWork();
    assert.equal((await summary("missing-source")).status, "completed");
    assert.equal(calls.filter((step) => step === "missing-source").length, 2);
    assert.equal(effects.filter((step) => step === "missing-source").length, 1);
    const originalSource = [...rows.values()].find(
      (row) => row.kind === "background-history" && row.data.subjectId === "missing-source",
    );
    assert.ok(originalSource?.data.steps[0].responseRef, "a deliberately replaced source keeps its original receipt");

    assert.equal(
      (await readVillageState()).eventAttempts?.attempts[0]?.retries,
      1,
      "Replacing an invalid paid source uses the original update’s one retry.",
    );
    let applySaved = false;
    const readActivity = (content: string) => ({
      proposal:
        content === "local-reflection"
          ? { reflection: { actorId: "a", text: content } }
          : { encounter: { lines: [content] } },
      responseDigest: memoryHash(content),
    });
    registerBackgroundHandler("resident-planning", {
      async generate(input) {
        const response = await completeWithRoom(model as any, [{ role: "user", content: planningStep(input) }], 100, {
          debugMode: false,
        });
        return readActivity(response.content);
      },
      recoverSavedResult(_input, steps) {
        return readActivity(steps[0].response!.content);
      },
      valid: () => true,
      apply(_world, input, result) {
        if (!applySaved) throw new Error("Cannot write the Episode");
        if (planningStep(input) === "local-reflection")
          assert.equal(result.proposal.reflection.text, "local-reflection");
        else assert.deepEqual(result.proposal.encounter.lines, ["local-settlement"]);
        effects.push(planningStep(input));
      },
    });
    await queueCatchupWork("local-settlement");
    await settleBackgroundWork();
    const original = (await backgroundJobSnapshot("resident-planning", "local-settlement"))!;
    const slot = (await summary("local-settlement")).id;
    const handle = savedCatchupApplication(original);
    assert(handle);
    for (const changed of [
      { partialResult: true },
      { usageComplete: false },
      { failedStep: 0 },
      { replacement: {} },
      { instanceId: "other" },
    ])
      assert.equal(savedCatchupApplication({ ...original, ...changed } as typeof original), undefined);
    await assert.rejects(
      retryBackgroundJob(slot, handle.attempt, "wrong-receipt", handle.instanceId, undefined, "different"),
    );
    await retryBackgroundJob(slot, handle.attempt, "first-local", handle.instanceId, undefined, handle.savedReply);
    await settleBackgroundWork();
    assert.deepEqual(
      savedCatchupApplication(await backgroundJobSnapshot("resident-planning", "local-settlement")),
      handle,
    );
    const rawJob = rows.get(slot)!;
    rawJob.data.result.proposal.encounter.lines = ["A different result"];
    rawJob.revision++;
    applySaved = true;
    await retryBackgroundJob(slot, handle.attempt, "second-local", handle.instanceId, undefined, handle.savedReply);
    await settleBackgroundWork();
    await retryBackgroundJob(slot, handle.attempt, "second-local", handle.instanceId, undefined, handle.savedReply);
    assert.equal((await summary("local-settlement")).status, "completed");
    assert.equal(calls.filter((step) => step === "local-settlement").length, 1);
    assert.equal(effects.filter((step) => step === "local-settlement").length, 1);
    applySaved = false;
    await mutateVillageState((state) => {
      state.backgroundPace = "off";
      state.returnCatchup!.batch!.opportunityLimit = 4;
      state.returnCatchup!.batch!.dailyReviewLimit = 4;
      state.returnCatchup!.batch!.simulationPace = "balanced";
      state.eventAttempts!.simulation = {
        pace: "balanced",
        id: "return-batch",
        actionId: "return-batch",
        steps: 1,
        step: 1,
        limit: 1,
        used: 0,
        advancedAt: Date.now(),
      };
    });
    await villageBackgroundPresence("repair-saved-source", false);
    assert.equal(hasVillagePresence(), false, "DEBUG absence can dispatch a resident update while hidden");
    await queueCatchupWork("local-reflection");
    await settleBackgroundWork();
    const thought = await backgroundJobSnapshot("resident-planning", "local-reflection");
    const held = savedCatchupApplication(thought);
    assert(held, "The held reflection must qualify for receipt-bound application");
    assert.equal((await readVillageState()).eventAttempts?.simulation?.used, 1);
    applySaved = true;
    await retryBackgroundJob(
      (await summary("local-reflection")).id,
      held.attempt,
      "apply-thought",
      held.instanceId,
      undefined,
      held.savedReply,
    );
    await settleBackgroundWork();
    assert.equal((await summary("local-reflection")).status, "completed");
    assert.equal(calls.filter((step) => step === "local-reflection").length, 1);
    assert.equal(effects.filter((step) => step === "local-reflection").length, 1);
    assert.equal((await readVillageState()).eventAttempts?.simulation?.used, 1);
    await reset();
    await mutateVillageMemoryState((state) => {
      state.backgroundPace = "balanced";
      const actor = state.villagers.find((v) => v.characterId === "a")!;
      state.residentPlans.activities = {
        followup: {
          id: "followup",
          sceneId: "visit",
          endedAt: villageNow().toISOString(),
          resident: { id: "a", incarnation: actor.incarnation },
          playerIncarnation: "persona",
          outcome: "pending",
        },
      };
      state.returnCatchup = {
        capture: captureReturnContext(state, villageNow()),
        batch: {
          budgetDate: localDateKey(villageNow()),
          opportunityLimit: 6,
          id: "return-batch",
          status: "running",
        },
      };
    });
    let currentParser = false;
    registerBackgroundHandler("resident-planning", {
      async generate(input) {
        const subject = planningStep(input);
        const response = await completeWithRoom(model as any, [{ role: "user", content: subject }], 100, {
          debugMode: false,
        });
        if (subject === "followup")
          throw new WorkFailureError({
            cause: "invalid_reply",
            stage: "resident-planning",
            message: "Invalid follow-up.",
          });
        return readActivity(response.content);
      },
      recoverSavedResult(_input, steps) {
        const content = steps[0].response!.content;
        if (currentParser || content === "followup")
          throw new WorkFailureError({
            cause: "invalid_reply",
            stage: "resident-planning",
            message: "Invalid transcript.",
          });
        return readActivity(content);
      },
      valid: () => true,
      apply() {
        throw new Error("Cannot apply legacy transcript");
      },
    });
    await villageBackgroundPresence("review-upgrade", true);
    await queueCatchupWork("legacy");
    await settleBackgroundWork();
    assert.equal((await summary("legacy")).status, "failed", "An ordinary apply failure must remain recoverable.");
    currentParser = true;
    await recoverBackgroundWork();
    assert.equal(
      (await summary("legacy")).status,
      "obsolete",
      "The same paid reply now fails deterministic validation.",
    );
    await queueCatchupWork("followup", true);
    await settleBackgroundWork();
    const afterFollowup = await readVillageState();
    assert.equal(afterFollowup.residentPlans.activities?.followup?.outcome, "quiet");
    assert(afterFollowup.processedActionIds.includes("followup"));
    await recoverBackgroundWork();
    assert.deepEqual(calls, ["legacy", "followup"]);
    await reset();
    await mutateVillageState((state) => {
      state.backgroundPace = "lively";
      const venueId = state.venues[0].id;
      const zoneId = state.venues[0].zones!.find((zone) => zone.kind === "public")!.id;
      for (const resident of state.villagers.filter((v) => ["a", "b"].includes(v.characterId))) {
        resident.agenda = agendaFixture({
          day: [{ startMinute: 0, endMinute: 1440, venueId, zoneId, activity: "Free time", flexible: true }],
        });
      }
    });
    await villageBackgroundPresence("live-encounter", true);
    registerBackgroundHandler("resident-planning", {
      async generate(input) {
        const id = planningStep(input);
        const response = await completeWithRoom(model as any, [{ role: "user", content: id }], 100, {
          debugMode: false,
          checkpointId: "resident-planning:gm:" + id,
        });
        return { proposal: { encounter: { opportunityId: id } }, responseDigest: memoryHash(response.content) };
      },
      valid(state, raw) {
        const { narration } = readResidentPlanningInput(raw).context;
        if (narration.opportunity.id === "lost-retry") assertResidentNarrationCurrent(state, narration);
        return true;
      },
      apply() {
        throw new Error("Cannot write the Episode");
      },
    });
    const liveReview = async (id: string, subjectId = "live") => {
      const state = await readVillageState({ memories: true });
      const input = residentPlanningInput(state, "a", villageNow().toISOString(), id);
      input.context.residents.push(
        ...residentPlanningInput(state, "b", villageNow().toISOString(), id).context.residents,
      );
      input.context.narration = captureResidentNarration(state, {
        ...input.context.narration.opportunity,
        kind: "encounter",
        actorIds: ["a", "b"],
        venueId: state.venues[0].id,
        zoneId: state.venues[0].zones!.find((zone) => zone.kind === "public")!.id,
      });
      await queueBackgroundJob({
        kind: "resident-planning",
        subjectId,
        seed: state.seed,
        revision: id,
        finite: false,
        label: "Meeting",
        automaticDate: input.dateKey,
        input,
      });
      await settleBackgroundWork();
    };
    await liveReview("first-live");
    const liveSlot = (await summary("live")).id;
    const liveRecord = rows.get(liveSlot)!;
    assert.equal(liveRecord.data.status, "failed");
    const receipt = structuredClone(liveRecord.data.steps[0].responseRef);
    assert(receipt);
    const today = villageNow();
    let instant = new Date(today.getTime() + 2 * 86400000);
    const restoreClock = configureVillageClock({ now: () => instant, observe: async () => null });
    try {
      await recoverBackgroundWork();
      assert.equal((await summary("live")).status, "failed", "An older applicable reply remains usable");
      await mutateVillageState((state) => {
        state.villagers.find((v) => v.characterId === "a")!.cardSnapshot!.revision++;
      });
      instant = today;
      await recoverBackgroundWork();
      assert.equal((await summary("live")).status, "failed", "Same-day failure stays open");
      instant = new Date(today.getTime() + 2 * 86400000);
      for (const override of [
        { automaticDate: "2000-01-01" },
        { usageComplete: false },
        { failedStep: 0 },
        { result: { ...liveRecord.data.result, responseDigest: "0".repeat(64) } },
      ]) {
        const original = liveRecord.data;
        liveRecord.data = { ...original, ...override };
        liveRecord.revision++;
        await recoverBackgroundWork();
        assert.equal((await summary("live")).status, "failed");
        liveRecord.data = original;
        liveRecord.revision++;
      }
      await recoverBackgroundWork();
      assert.equal((await summary("live")).status, "obsolete");
      rows.get(liveSlot)!.updatedAt = "2000-01-01T00:00:00.000Z";
      await backgroundWorkSummaries();
      assert(rows.has(liveSlot), "Cleanup preserves the only response claim");
      await liveReview("next-live");
      const retainedLive = [...rows.values()].find(
        (row) => row.kind === "background-history" && row.data.subjectId === "live",
      );
      assert.deepEqual(retainedLive?.data.steps[0].responseRef, receipt);
      assert.equal(calls.filter((step) => step === "first-live").length, 1);
      assert.equal(calls.filter((step) => step === "next-live").length, 1);

      // A host timeout leaves a claim, but no reply. Retry can fail the authority
      // check before sending, leaving an empty attempt in the only planning slot.
      instant = new Date(instant.getTime() + 3600000);
      await mutateVillageState((state) => {
        state.villageLife = { mode: "continuous", returnLimit: 8 };
      });
      const timeout = "lost-plan";
      failStep = timeout;
      failure = "Provider request exceeded 30 seconds.";
      await liveReview(timeout, "village");
      const lost = await summary("village");
      assert.equal(lost.status, "failed");
      assert.equal(lost.requests, 1, rows.get(lost.id)!.data.error);
      const claimed = rows.get(lost.id)!.data.steps[0].responseClaim;
      assert(claimed);
      await mutateVillageState((state) => {
        state.villagers.find((v) => v.characterId === "a")!.cardSnapshot!.revision++;
      });
      await recoverBackgroundWork();
      assert.equal((await summary("village")).status, "failed", "Same-day recovery remains available");
      stop();
      stop = startBackgroundWork({ now: () => now });
      await recoverBackgroundWork();
      await settleBackgroundWork();
      assert.equal((await summary("village")).status, "interrupted");
      instant = new Date(instant.getTime() + 86400000);
      await recoverBackgroundWork();
      const expired = rows.get(lost.id)!.data;
      assert.equal(expired.status, "obsolete", "Yesterday's stale planning request cannot hold the village");
      assert.deepEqual(expired.steps[0].responseClaim, claimed);
      assert.equal(backgroundRecoveryState(expired), "uncertain");
      assert((await readVillageState()).processedActionIds.includes(timeout));
      assert.equal(calls.filter((step) => step === timeout).length, 1);
      failStep = "";
      await liveReview("after-timeout", "village");
      assert.equal(calls.filter((step) => step === "after-timeout").length, 1);
      assert(
        [...rows.values()].some(
          (row) => row.kind === "background-history" && row.data.steps[0]?.responseClaim?.id === claimed.id,
        ),
      );

      instant = new Date(instant.getTime() + 3600000);
      failStep = "lost-retry";
      await liveReview(failStep, "retry");
      const interrupted = await summary("retry");
      const originalClaim = rows.get(interrupted.id)!.data.steps[0].responseClaim;
      await mutateVillageState((state) => {
        state.villagers.find((v) => v.characterId === "a")!.cardSnapshot!.revision++;
      });
      await retryBackgroundJob(interrupted.id, interrupted.attempt, "try-once", interrupted.instanceId);
      await settleBackgroundWork();
      const retried = rows.get(interrupted.id)!.data;
      assert.equal(retried.status, "failed");
      assert.equal(retried.failure.cause, "storage_application");
      assert.equal(retried.steps.length, 0);
      assert.equal(calls.filter((step) => step === "lost-retry").length, 1);
      assert(
        [...rows.values()].some(
          (row) => row.kind === "background-history" && row.data.steps[0]?.responseClaim?.id === originalClaim.id,
        ),
      );
      instant = new Date(instant.getTime() + 86400000);
      const attempts = structuredClone((await readVillageState()).eventAttempts);
      assert.equal((await prepareResidentPlanningSlot("retry", localDateKey(instant)))?.status, "obsolete");
      assert.deepEqual((await readVillageState()).eventAttempts, attempts, "Retirement cannot refund an admission");
      assert.equal(calls.filter((step) => step === "lost-retry").length, 1);

      failStep = "late-plan";
      await liveReview(failStep, "late");
      const late = await summary("late");
      const raw = rows.get(late.id)!.data;
      const { ref, data } = prepareBackgroundResponse(raw, 0, { content: "late receipt", finishReason: "stop" });
      await documents.create({ id: ref.id, packageId: "villages", kind: "generation-response", data });
      await mutateVillageState((state) => {
        state.villagers.find((v) => v.characterId === "a")!.cardSnapshot!.revision++;
      });
      instant = new Date(instant.getTime() + 86400000);
      const adopted = await prepareResidentPlanningSlot("late", localDateKey(instant));
      assert.equal(adopted?.status, "failed", "An unvalidated late reply remains available");
      assert.deepEqual(adopted?.steps[0].responseRef, ref);
      assert.equal(calls.filter((step) => step === "late-plan").length, 1);
    } finally {
      restoreClock();
    }
    await reset();
    await mutateVillageMemoryState((state) => {
      state.backgroundPace = "quiet";
      state.returnCatchup = {
        capture: captureReturnContext(state, villageNow()),
        batch: {
          budgetDate: localDateKey(villageNow()),
          opportunityLimit: 6,
          id: "return-batch",
          status: "running",
        },
      };
      retainAuthoredNote(state, "before-return", "A kept the original map.", ["a"], capturedAt);
    });
    registerBackgroundHandler("resident-planning", {
      async generate(input) {
        await completeWithRoom(model as any, [{ role: "user", content: planningStep(input) }], 100, {
          debugMode: false,
        });
        return {};
      },
      valid: (state) => state.continuity.revision > 0,
      apply(state, input) {
        assert(state.continuity.versions.some((version) => version.text === "A kept the original map."));
        effects.push(planningStep(input));
      },
    });
    await villageBackgroundPresence("memory-session", true);
    await queueCatchupWork("loaded-memory");
    await settleBackgroundWork();
    assert.ok(effects.includes("loaded-memory"), "Catch-up validates and applies with a real persisted Memory head.");
    await mutateVillageMemoryState((state) => {
      const instant = villageNow().toISOString();
      state.returnCatchup = {
        capture: captureReturnContext(state, new Date(instant)),
        batch: {
          budgetDate: localDateKey(villageNow()),
          opportunityLimit: 6,
          id: "return-batch",
          status: "running",
          from: instant,
          until: instant,
          opportunities: ["loaded-memory", "unfinished"].map((id) => ({
            id,
            kind: "routine",
            startsAt: instant,
            endsAt: instant,
            actorIds: ["a"],
            venueId: "",
            facts: [],
          })),
          records: [
            { opportunityId: "loaded-memory", status: "settled", outcome: {} },
            { opportunityId: "unfinished", status: "queued" },
          ],
        },
      };
    });
    const beforeCancel = await readVillageState({ memories: true });
    await cancelReturnCatchup("return-batch");
    const skipped = await readVillageState({ memories: true });
    assert.equal(skipped.returnCatchup?.batch?.status, "cancelled");
    assert.equal(skipped.returnCatchup?.capture, undefined);
    assert.deepEqual(skipped.returnCatchup?.batch?.records?.[0], beforeCancel.returnCatchup?.batch?.records?.[0]);
    assert.equal(skipped.returnCatchup?.batch?.records?.[1]?.status, "rejected");
    assert.deepEqual(skipped.continuity, beforeCancel.continuity);
    assert.deepEqual(skipped.episodes, beforeCancel.episodes);
    console.log(
      "villages-background-work: concurrency, checkpoint retry, fairness, presence, recovery, stale results, bounded storage ok",
    );
  } finally {
    releaseAutomaticGeneration?.();
    stop?.();
    await settleBackgroundWork();
    release();
  }
}
await main();
