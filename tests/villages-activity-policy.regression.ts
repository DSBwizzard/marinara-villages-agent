import { WorkFailureError } from "../packages/villages/src/server/domain/rules/work-failure.js";
import { socialWorldFixture } from "./fixtures/social-world.fixture.js";
import { discoverReturnBatch } from "../packages/villages/src/server/domain/rules/return-catchup-state.js";
import { villageLifeReviews } from "../packages/villages/src/shared/helpers/activity-policy.js";
import assert from "node:assert/strict";
import { createBackgroundContext } from "../packages/villages/src/server/adapters/operations/background-context-service.js";
import { configureVillageClock } from "../packages/villages/src/server/adapters/time/clock-gate.js";
import {
  defaultVillageState,
  coerceVillageState,
} from "../packages/villages/src/server/domain/decoding/village-codec.js";
import {
  advanceSimulation,
  lifeRequestAvailable,
  simulationRunsHidden,
  reserveLifeRequest,
  activityDate,
  eventAttemptAvailable,
  reserveEventAttempt,
} from "../packages/villages/src/server/domain/rules/event-attempts.js";
import { captureReturnContext } from "../packages/villages/src/server/domain/rules/return-catchup-capture.js";
import { createReturnCatchup } from "../packages/villages/src/server/features/background/return-catchup-service.js";
import { createBackgroundWork } from "../packages/villages/src/server/jobs/background-service.js";
import { villageSchedulerDelayMs } from "../packages/villages/src/server/jobs/village-refresh-scheduler.js";
import { residentPlanningInput } from "./fixtures/resident-planning.fixture.js";

const scheduled = defaultVillageState();
scheduled.seed = "activity";
scheduled.setupAt = "2026-10-29T00:00:00Z";
scheduled.timeZone = "UTC";
scheduled.eventAttempts = {
  highWaterDate: "2026-10-29",
  lastAttemptAt: "2026-10-29T10:00:00Z",
  attempts: [{ id: "first", date: "2026-10-29", at: "2026-10-29T10:00:00Z" }],
};
const wakeAt = new Date("2026-10-29T10:20:00Z");
assert.equal(
  villageSchedulerDelayMs(wakeAt, scheduled, Date.parse("2026-10-29T10:50:00Z")),
  10 * 60_000 + 250,
  "An unrelated routine wake cannot postpone a future activity deadline.",
);
assert.equal(
  villageSchedulerDelayMs(wakeAt, scheduled, Number.POSITIVE_INFINITY),
  villageSchedulerDelayMs(wakeAt),
  "Hidden activity contributes no deadline, even before its next admission.",
);
assert.equal(
  villageSchedulerDelayMs(new Date("2026-10-29T10:40:00Z"), scheduled, Date.parse("2026-10-29T11:10:00Z")),
  30 * 60_000 + 250,
  "A due but unrunnable opportunity is deferred without a tight timer loop.",
);

const bounded = structuredClone(scheduled);
bounded.backgroundPace = "lively";
bounded.eventAttempts = undefined;
bounded.returnCatchup = {
  batch: { id: "six", status: "running", budgetDate: "2026-10-29", opportunityLimit: 6, dailyReviewLimit: 6 },
};
for (let index = 0; index < 6; index++)
  reserveEventAttempt(bounded, "six-" + index, "2026-10-29", wakeAt.getTime() + index, "six");
assert.throws(() => reserveEventAttempt(bounded, "seventh", "2026-10-29", wakeAt.getTime() + 7, "six"));
reserveEventAttempt(bounded, "six-0", "2026-10-29", Date.parse("2026-10-30T00:01:00Z"), "six");
assert.equal(bounded.eventAttempts!.attempts.length, 6, "Continuation does not consume another slot.");
const resumed = structuredClone(bounded);
resumed.eventAttempts!.attempts.pop();
resumed.backgroundPace = "quiet";
const later = Date.parse("2026-10-30T00:05:00Z");
assert.equal(
  eventAttemptAvailable(resumed, "2026-10-30", later, "six"),
  false,
  "catch-up cannot borrow the new day's allowance",
);
const legacyQuiet = structuredClone(bounded);
legacyQuiet.returnCatchup!.batch!.opportunityLimit = 2;
legacyQuiet.returnCatchup!.batch!.dailyReviewLimit = 2;
legacyQuiet.eventAttempts!.attempts = [scheduled.eventAttempts.attempts[0]!, bounded.eventAttempts!.attempts[0]!];
const migrated = coerceVillageState({ ...legacyQuiet, backgroundPace: "off" });
assert.equal(migrated.backgroundPace, "off");
const paused = coerceVillageState({ ...scheduled, backgroundPace: "off" });
assert.equal(eventAttemptAvailable(paused, "2026-10-29", later), false);
assert.throws(() => reserveEventAttempt(paused, "paused", "2026-10-29", later));
assert.deepEqual(paused.eventAttempts, scheduled.eventAttempts);
assert.equal(coerceVillageState({ ...scheduled, backgroundPace: undefined }).backgroundPace, "balanced");
assert.deepEqual(migrated.returnCatchup?.batch, legacyQuiet.returnCatchup?.batch);
assert.equal(
  eventAttemptAvailable(migrated, "2026-10-29", later, "six"),
  false,
  "The captured Quiet budget stays exhausted even with an unused batch slot",
);
const oldOff = structuredClone(resumed);
oldOff.backgroundPace = "off";
delete oldOff.returnCatchup!.batch!.dailyReviewLimit;
oldOff.returnCatchup!.batch!.opportunityLimit = 2;
for (const row of oldOff.eventAttempts!.attempts.slice(0, 4)) delete row.batchId;
assert(
  eventAttemptAvailable(oldOff, "2026-10-29", later, "six"),
  "An admitted legacy batch keeps its remaining captured allowance.",
);
reserveEventAttempt(resumed, "six-5", "2026-10-29", later, "six");
assert.equal(
  resumed.eventAttempts!.attempts.at(-1)?.date,
  "2026-10-29",
  "a saved batch can finish from its original allowance",
);

const undated = structuredClone(scheduled);
undated.backgroundPace = "lively";
undated.eventAttempts = undefined;
undated.returnCatchup = { batch: { id: "undated", status: "running" } } as any;
assert.equal(
  eventAttemptAvailable(undated, "2026-10-29", wakeAt.getTime(), "undated"),
  false,
  "Undated batches cannot borrow today's allowance",
);
assert.throws(() => coerceVillageState(undated), /catch-up allowance/);
const unbounded = structuredClone(undated);
unbounded.returnCatchup!.batch!.budgetDate = "2026-10-29";
assert.equal(
  eventAttemptAvailable(unbounded, "2026-10-29", wakeAt.getTime(), "undated"),
  false,
  "A missing batch limit admits no requests",
);
for (const field of ["budgetDate", "opportunityLimit"]) {
  const partial = structuredClone(bounded);
  delete (partial.returnCatchup!.batch! as any)[field];
  assert.throws(() => coerceVillageState(partial), /catch-up allowance/);
}

for (const evidence of [
  "unstarted",
  "hidden-debug",
  "paid",
  "uncertain",
  "retry",
  "limit",
  "limit-retry",
  "held-limit",
  "held-closed",
  "held-uncertain",
] as const) {
  const state = defaultVillageState();
  state.seed = "return";
  state.setupAt = "2026-10-29T00:00:00Z";
  state.timeZone = "Pacific/Auckland";
  const returned = new Date("2026-10-29T10:59:00Z");
  const afterMidnight = new Date("2026-10-29T11:01:00Z");
  const capture = captureReturnContext(state, new Date(returned.getTime() - 2 * 3_600_000));
  const opportunity = {
    id: "return-opportunity",
    kind: "routine" as const,
    startsAt: returned.toISOString(),
    endsAt: returned.toISOString(),
    actorIds: ["a"],
    venueId: "",
    facts: [],
  };
  state.returnCatchup = {
    capture,
    batch: {
      id: "return",
      status: "running",
      from: capture.at,
      until: returned.toISOString(),
      budgetDate: activityDate(state, returned),
      opportunityLimit: 1,
      opportunities: [opportunity],
      records: [
        {
          opportunityId: opportunity.id,
          status: evidence === "unstarted" ? "pending" : "queued",
        },
      ],
    },
  };
  if (evidence === "hidden-debug") {
    state.backgroundPace = "off";
    state.returnCatchup.batch!.simulationPace = "balanced";
    state.returnCatchup.batch!.dailyReviewLimit = 4;
    state.returnCatchup.batch!.records![0]!.status = "pending";
    state.eventAttempts = {
      attempts: [],
      lastAttemptAt: "",
      highWaterDate: "",
      simulation: {
        id: "return",
        actionId: "return",
        steps: 1,
        step: 1,
        pace: "balanced",
        limit: 4,
        used: 0,
        advancedAt: Date.now(),
      },
    };
    assert.equal(simulationRunsHidden(state, "unrelated"), false);
    assert.equal(simulationRunsHidden(state, undefined, "return"), false);
  }
  let queued = 0;
  const job: any =
    evidence === "unstarted" || evidence === "hidden-debug"
      ? null
      : {
          id: "paid-job",
          status: "failed",
          requests: evidence === "paid" ? 1 : 0,
          steps: evidence === "uncertain" ? [{ status: "running" }] : [],
          attemptHistory: evidence === "retry" ? [{ requests: 1 }] : [],
          error: "Saved work needs recovery.",
        };
  if (evidence === "limit" || evidence === "limit-retry") {
    state.villageLife = { mode: "continuous", returnLimit: 1 };
    state.returnCatchup.batch!.dailyReviewLimit = 2;
    state.returnCatchup.batch!.retryIncluded = true;
    if (evidence === "limit-retry") state.returnCatchup.batch!.opportunityLimit = 2;
    reserveEventAttempt(state, job.id, activityDate(state, returned), returned.getTime(), "return");
    reserveLifeRequest(state, job.id, "return");
    if (evidence === "limit-retry") {
      state.villageLife.returnLimit = 2;
      reserveLifeRequest(state, job.id, "return", undefined, true);
      job.automaticRetryUsed = true;
    }
    Object.assign(job, {
      seed: state.seed,
      subjectId: opportunity.id,
      instanceId: "4ea77543-a1bb-4b3f-a104-7b0956154f02",
      hasResult: false,
      kind: "resident-planning",
      requests: 1,
      usageComplete: true,
      failedStep: 0,
      failure: { cause: "invalid_json" },
      steps: [
        { fingerprint: "test", status: "completed", timing: { outcome: "complete" }, response: { content: "?" } },
      ],
    });
  }
  if (evidence.startsWith("held-")) {
    state.villageLife = { mode: "continuous", returnLimit: 8 };
    state.eventAttempts = {
      attempts: [],
      lastAttemptAt: "",
      highWaterDate: "",
      simulation: {
        id: "return",
        actionId: "return",
        steps: 1,
        step: 1,
        limit: 2,
        used: 2,
        advancedAt: Date.now(),
      },
    };
    const batch = state.returnCatchup.batch!;
    batch.opportunityLimit = 2;
    batch.opportunities!.push({ ...opportunity, id: "world", kind: "world" });
    batch.records![0]!.status = "held";
    batch.records!.push({ opportunityId: "world", status: "settled" });
    const uncertain = evidence === "held-uncertain";
    Object.assign(job, {
      seed: state.seed,
      subjectId: opportunity.id,
      instanceId: "4ea77543-a1bb-4b3f-a104-7b0956154f02",
      hasResult: false,
      kind: "resident-planning",
      requests: 1,
      usageComplete: true,
      failedStep: 0,
      failure: { cause: uncertain ? "unknown_request" : "output_limit" },
      steps: uncertain
        ? [{ fingerprint: "test", status: "running" }]
        : [{ fingerprint: "test", status: "completed", timing: { outcome: "complete" }, response: { content: "bad" } }],
    });
  }
  if (evidence === "held-closed") {
    state.returnCatchup.batch!.status = "failed";
    Object.assign(job, { status: "obsolete", closedReview: true, subjectId: "return:return:" + opportunity.id });
  }
  const service = createReturnCatchup({
    readSnapshot: async () => structuredClone(state),
    mutate: async (change: any) => {
      change(state);
      return state;
    },
    queue: async () => {
      queued++;
    },
    job: async () => job,
    retryJob: async () => {},
    hasPresence: () => !evidence.startsWith("limit") && evidence !== "hidden-debug",
    now: () => afterMidnight,
  });
  await service.advance();
  if (evidence === "held-uncertain") {
    assert.equal(state.returnCatchup.batch!.status, "failed");
    assert.equal(state.returnCatchup.batch!.records![0]!.status, "held");
    assert.equal(queued, 0);
  } else if (evidence === "limit") {
    assert.equal(lifeRequestAvailable(state, "return"), false);
    assert.equal(lifeRequestAvailable(state, "return", undefined, state.returnCatchup.batch!.budgetDate, job.id), true);
    assert.equal(state.returnCatchup.batch!.status, "failed", "A retry can still recover the last paid update.");
  } else if (evidence === "limit-retry" || evidence === "held-limit" || evidence === "held-closed") {
    assert.equal(queued, 0);
    assert.equal(state.returnCatchup.batch!.records![0]!.status, "rejected");
    assert.equal(state.returnCatchup.batch!.status, "completed");
  } else if (evidence === "unstarted" || evidence === "hidden-debug") {
    assert.equal(
      queued,
      1,
      evidence === "hidden-debug"
        ? "DEBUG can simulate an absence while hidden"
        : "a due review is still admitted after midnight",
    );
    assert.equal(state.returnCatchup.batch!.records![0]!.status, "queued");
    assert.equal(state.returnCatchup.batch!.status, "running");
  } else {
    assert.equal(state.returnCatchup.batch!.status, "failed", "Purchased or uncertain work requires recovery.");
    assert.equal(state.returnCatchup.batch!.records![0]!.status, "queued");
  }
}

// Exercise actual background dispatch across month retirement, not just the date helper.
let instant = new Date("2026-10-31T23:59:00Z");
let world = defaultVillageState();
world.seed = "month-rollover";
world.setupAt = world.foundedAt = instant.toISOString();
world.timeZone = "UTC";
world = coerceVillageState({
  ...world,
  villagers: [
    {
      characterId: "actor",
      incarnation: "actor-one",
      letterFontId: "caveat",
      addedAt: world.setupAt,
      cardSnapshot: { id: "actor", name: "Actor", capturedAt: world.setupAt, revision: 1, sourceStatus: "available" },
    },
  ],
});
const releaseClock = configureVillageClock({
  now: () => new Date(instant),
  observe: async () => ({}) as any,
  resolve: async () => ({}) as any,
});
const rows = new Map<string, any>();
const context = createBackgroundContext();
let calls = 0;
let scenario = "month";
const model: any = {
  fitContext: (messages: unknown[]) => ({ messages, estimatedTokensBefore: 50 }),
  connectionId: "fixture",
  model: "fixture",
  chatComplete: async () => {
    calls++;
    return { content: "ok", finishReason: "stop" };
  },
};
const service = createBackgroundWork({
  withCurrentJobWrite: (work) => work(),
  villagesDocuments: () =>
    ({
      getById: async (_pkg: string, id: string) => structuredClone(rows.get(id) ?? null),
      list: async (_pkg: string, kind: string) =>
        structuredClone([...rows.values()].filter((row) => row.kind === kind)),
      create: async (input: any) => {
        const row = { ...structuredClone(input), revision: 1 };
        rows.set(row.id, row);
        return row;
      },
      update: async (input: any) => {
        const old = rows.get(input.id);
        if (old.revision !== input.expectedRevision) return null;
        const row = { ...old, ...structuredClone(input), revision: old.revision + 1 };
        rows.set(row.id, row);
        return row;
      },
      remove: async (_pkg: string, id: string) => rows.delete(id),
    }) as any,
  villagesLogger: () => ({ debug() {}, debugOverride() {}, info() {}, warn() {}, error() {} }),
  readVillageState: async () => structuredClone(world),
  mutateVillageState: async (change) => {
    const next = structuredClone(world);
    change(next);
    world = next;
    return world;
  },
  withUsagePurpose: (_purpose, work) => work(),
  measurePipeline: (_name, _tags, work) => work(),
  runtimeDebug() {},
  backgroundCalls: context.backgroundCalls,
  handlers: [
    [
      "resident-planning",
      {
        valid: () => true,
        async generate() {
          const complete = context.backgroundCalls.getStore()!;
          await complete(model, [{ role: "user", content: "first" }], 100, { checkpointId: "first", debugMode: false });
          if (scenario === "success") return {};
          if (scenario !== "month") {
            if (scenario === "midnight") instant = new Date("2026-11-04T00:01:00Z");
            throw new WorkFailureError({
              cause: "invalid_json",
              stage: "resident-planning",
              message: "Unreadable reply",
            });
          }
          instant = new Date("2026-11-01T00:31:00Z");
          reserveEventAttempt(world, "next-month", "2026-11-01", instant.getTime());
          assert.equal(world.eventAttempts!.attempts.length, 1, "The new month retires the old ledger row.");
          await complete(model, [{ role: "user", content: "second" }], 100, {
            checkpointId: "second",
            debugMode: false,
          });
          return {};
        },
        apply() {},
      },
    ],
  ],
});
const stop = service.startBackgroundWork({ now: () => 0 });
try {
  world.villageLife = { mode: "continuous", returnLimit: 2 };
  assert.equal(service.hasVillagePresence(), false);
  await service.queueBackgroundJob({
    kind: "resident-planning",
    subjectId: "village",
    seed: world.seed,
    revision: "october",
    finite: false,
    label: "Activity",
    automaticDate: "2026-10-31",
    input: residentPlanningInput(world, "actor", instant.toISOString(), "october"),
  });
  await service.settleBackgroundWork();
  const outcome = (await service.backgroundWorkSummaries())[0]!;
  assert.equal(outcome.status, "failed");
  assert.match(outcome.error, /principal request allowance/);
  assert.equal(world.eventAttempts?.requests?.length, 1, "Continuous can dispatch without browser presence.");
  assert.equal(calls, 1, "A month rollover cannot grant a second principal request.");
  assert.deepEqual(
    world.eventAttempts!.attempts.map((row) => row.id),
    ["next-month"],
  );
  const send = async (subjectId: string) => {
    await service.queueBackgroundJob({
      kind: "resident-planning",
      subjectId,
      seed: world.seed,
      revision: instant.toISOString(),
      finite: false,
      label: "Activity",
      automaticDate: activityDate(world, instant),
      input: residentPlanningInput(world, "actor", instant.toISOString(), subjectId),
    });
    await service.settleBackgroundWork();
    return service.backgroundJobSnapshot("resident-planning", subjectId);
  };
  world.backgroundPace = "quiet";
  instant = new Date("2026-11-02T10:00:00Z");
  scenario = "last";
  assert.equal((await send("final-slot"))?.status, "obsolete");
  assert.equal(calls, 2, "A received rejection cannot purchase another Quiet update.");
  assert.equal(world.eventAttempts?.attempts.find((row) => row.date === "2026-11-02")?.retries ?? 0, 0);
  assert.equal(world.eventAttempts?.requests?.length, 2, "Both original calls remain in diagnostics.");
  assert(world.processedActionIds.includes("final-slot"));
  world = coerceVillageState(structuredClone(world));
  assert.equal((await send("lost-race"))?.status, "obsolete");
  assert.equal(calls, 2, "Losing the final slot does not park or send a queued request");
  scenario = "midnight";
  world.backgroundPace = "balanced";
  instant = new Date("2026-11-03T23:59:00Z");
  assert.equal((await send("final-slot"))?.status, "obsolete");
  assert.equal(calls, 3, "A retry cannot use yesterday's allowance after midnight");
  instant = new Date("2026-11-04T00:31:00Z");
  scenario = "success";
  const nextDay = await send("final-slot");
  assert.equal(nextDay?.status, "completed", nextDay?.error);
  assert.equal(calls, 4, "An unusable last answer does not block the next day");
} finally {
  stop();
  releaseClock();
}

{
  const world = defaultVillageState();
  world.villageLife = { mode: "continuous", returnLimit: 1 };
  const wall = Date.parse("2026-10-01T01:00:00Z");
  for (const [n, scale] of [
    [1, 1],
    [3, 2],
    [6, 3],
    [9, 4],
    [12, 5],
  ] as const)
    assert.deepEqual(
      (["quiet", "balanced", "lively"] as const).map((pace) => villageLifeReviews(pace, n)),
      [scale, 2 * scale, 4 * scale],
    );
  const three = socialWorldFixture();
  three.villageLife = { mode: "continuous", returnLimit: 8 };
  three.backgroundPace = "balanced";
  const date = activityDate(three, new Date(wall));
  for (const [i, origin] of (["resident", "world"] as const).entries()) {
    const id = "attempt-" + i;
    reserveEventAttempt(three, id, date, wall + i * 3600000, undefined, origin);
    reserveLifeRequest(three, id);
    reserveLifeRequest(three, id, undefined, undefined, true);
  }
  const legacy = structuredClone(three);
  for (const row of legacy.eventAttempts!.attempts) delete row.retryIncluded;
  assert.equal(lifeRequestAvailable(legacy, undefined, undefined, date), false, "Previous charges still count");
  assert.equal(lifeRequestAvailable(three, undefined, undefined, date), true);
  for (const id of ["third", "last"]) {
    reserveEventAttempt(three, id, date, wall + (id === "third" ? 2 : 3) * 3600000, undefined, "world");
    reserveLifeRequest(three, id);
  }
  const reloaded = coerceVillageState(structuredClone(three));
  assert.equal(lifeRequestAvailable(reloaded, undefined, undefined, date, "last"), true);
  reserveLifeRequest(reloaded, "last", undefined, undefined, true);
  assert.throws(() => reserveLifeRequest(reloaded, "last", undefined, undefined, true), /allowance/);
  assert.equal(reloaded.eventAttempts!.requests!.length, 7);
  assert.equal(lifeRequestAvailable(reloaded, undefined, undefined, date), false);
  assert.throws(() => reserveLifeRequest(reloaded, "attempt-1", undefined, undefined, true));
  assert.equal(eventAttemptAvailable(reloaded, date, wall + 7200000), false);
  assert.equal(
    eventAttemptAvailable(reloaded, activityDate(reloaded, new Date(wall + 86400000)), wall + 86400000),
    true,
  );
  assert.throws(() => coerceVillageState({ ...world, villageLife: { ...world.villageLife, requestLimit: -1 } }));
  assert.throws(() => coerceVillageState({ ...world, eventAttempts: { ...world.eventAttempts, requests: [{}] } }));
}

{
  const state = socialWorldFixture();
  state.backgroundPace = "off";
  state.villageLife = { mode: "visible", returnLimit: 0 };
  const wall = Date.now();
  state.eventAttempts = {
    attempts: [],
    lastAttemptAt: "",
    highWaterDate: "",
    requests: Array.from({ length: 12 }, (_, n) => ({ id: "normal-" + n, wallTime: wall })),
  };
  const ordinary = structuredClone(state.eventAttempts!.requests);
  const settings = structuredClone(state.villageLife);
  const action = (step: number, limit?: number) => ({
    worldId: "test",
    revision: step,
    actionId: "test-" + step,
    milliseconds: 1_800_000,
    simulation: {
      pace: "balanced" as const,
      id: "test-1",
      steps: 336,
      step,
      ...(limit === undefined ? {} : { limit }),
    },
  });
  for (const invalid of [-1, 321, 1.5, NaN, 64, 0])
    assert.throws(() => advanceSimulation(state, action(1, invalid), wall));
  let calls = 0;
  for (let step = 1; step <= 336; step++) {
    const request = action(step);
    if (step === 2) {
      assert.throws(() =>
        advanceSimulation(state, { ...action(2), simulation: { ...action(2).simulation, pace: "lively" } }, wall),
      );
      assert.throws(() => advanceSimulation(state, action(2, 120), wall));
      assert.throws(() => advanceSimulation(state, action(3), wall));
    }
    advanceSimulation(state, request, wall);
    if (step === 1) state.eventAttempts!.simulation!.meetings = 1;
    assert.equal(state.eventAttempts!.simulation!.meetings, 1);
    const now = Date.parse("2026-10-25T00:00:00Z") + (step - 1) * 1_800_000;
    const date = activityDate(state, new Date(now));
    assert.equal(eventAttemptAvailable(state, date, now), false);
    assert.equal(lifeRequestAvailable(state, undefined, "test-" + (step - 1)), false);
    if (!eventAttemptAvailable(state, date, now, undefined, request.actionId)) continue;
    reserveEventAttempt(state, request.actionId, date, now, undefined, "resident", request.actionId);
    // A retry still belongs to the original step, even at the final daily and weekly slot.
    for (let attempt = 0; attempt < 2; attempt++) {
      reserveLifeRequest(state, request.actionId, undefined, request.actionId, attempt === 1);
      calls++;
    }
    assert.throws(() => reserveLifeRequest(state, request.actionId, undefined, request.actionId, true), /allowance/);
  }
  assert.equal(calls, 56);
  assert.equal(state.eventAttempts?.simulation?.used, 28, "Four updates per day, each including one retry");
  assert.deepEqual(state.eventAttempts?.requests, ordinary);
  assert.deepEqual(state.villageLife, settings);
  const saved = coerceVillageState(structuredClone(state));
  assert.deepEqual(saved.eventAttempts?.simulation, state.eventAttempts?.simulation);
  assert.equal(saved.eventAttempts!.simulation!.limit, 28);
  assert.equal(saved.eventAttempts!.simulation!.step, 336);
  assert.equal(simulationRunsHidden(saved, undefined, "test-335"), false);
  assert.equal(simulationRunsHidden(saved), false);
  saved.eventAttempts!.simulation!.restored = true;
  assert.equal(simulationRunsHidden(saved, undefined, saved.eventAttempts!.simulation!.actionId), false);
  delete saved.eventAttempts!.simulation!.restored;
  saved.eventAttempts!.simulation!.used = 29;
  assert.throws(() => coerceVillageState(saved), /Activity history/);
  const until = new Date("2026-11-15T12:00:00Z");
  state.returnCatchup = { capture: captureReturnContext(state, new Date(until.getTime() - 604800000)) };
  advanceSimulation(
    state,
    {
      ...action(1),
      actionId: "away",
      milliseconds: 604800000,
      simulation: { pace: "balanced", id: "away", step: 1, steps: 1 },
    },
    wall,
  );
  discoverReturnBatch(state, until, "away");
  assert.equal(state.returnCatchup.batch?.opportunityLimit, 4);
  assert.equal(state.returnCatchup.batch?.dailyReviewLimit, 4);
  assert.equal(state.backgroundPace, "off");
  assert.equal(lifeRequestAvailable(state, "real-batch"), false);
  assert.equal(lifeRequestAvailable(state, undefined, "test-336"), false);
  state.returnCatchup.batch!.status = "running";
  for (const id of ["first", "second", "third", "fourth"]) {
    reserveEventAttempt(state, id, state.returnCatchup.batch!.budgetDate!, until.getTime(), "away");
    reserveLifeRequest(state, id, "away");
    assert.equal(lifeRequestAvailable(state, "away", undefined, state.returnCatchup.batch!.budgetDate, id), true);
    reserveLifeRequest(state, id, "away", undefined, true);
  }
  assert.equal(state.eventAttempts!.simulation!.used, 4);
  assert.equal(lifeRequestAvailable(state, "away"), false);
  assert.throws(() => reserveLifeRequest(state, "second", "away", undefined, true));
  assert.deepEqual(state.eventAttempts?.requests, ordinary);
  assert.deepEqual(state.villageLife, settings);
}
