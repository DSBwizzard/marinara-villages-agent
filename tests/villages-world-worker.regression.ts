import { sharedVenuesFixture } from "./helpers/venues.fixture.js";
import { defaultVillageFixture as defaultVillageState } from "./helpers/venues.fixture.js";
import assert from "node:assert/strict";
import { createBackgroundContext } from "../packages/villages/src/server/adapters/operations/background-context-service.js";
import { configureVillageClock } from "../packages/villages/src/server/adapters/time/clock-gate.js";
import { returnCatchupOpportunities } from "../packages/villages/src/server/domain/rules/return-catchup-opportunities.js";
import { planningView, reserveEventAttempt } from "../packages/villages/src/server/domain/rules/event-attempts.js";
import {
  admitDueWorldDevelopment,
  latestWorldReview,
  ensureNarrative,
} from "../packages/villages/src/server/domain/rules/narrative-development.js";
import { initialOpening } from "./helpers/venues.fixture.js";
import { createNarrative } from "../packages/villages/src/server/features/narrative/narrative-service.js";
import { createBackgroundWork } from "../packages/villages/src/server/jobs/background-service.js";
import { venueDraftFixture as venueDraft } from "./helpers/venues.fixture.js";
import { synchronizeVenueZones } from "../packages/villages/src/server/domain/rules/venue-zones.js";
import { worldRepairRecords } from "../packages/villages/src/server/domain/rules/repair-records.js";
import { createRepairGate } from "../packages/villages/src/server/adapters/storage/repair-gate.js";
import { createVillageRepository } from "../packages/villages/src/server/adapters/storage/village-repository.js";
import { createRepairService } from "../packages/villages/src/server/features/repair/repair-service.js";
import { retainNativeFact } from "../packages/villages/src/server/domain/rules/native-continuity.js";
import { continuityHolderKey } from "../packages/villages/src/server/domain/rules/continuity.js";
import { currentRoomViews } from "../packages/villages/src/server/domain/rules/continuity-retrieval.js";

let now = new Date("2026-10-29T10:00:00.000Z"),
  state = defaultVillageState();
Object.assign(state, {
  seed: "world-worker",
  name: "Harbor",
  timeZone: "UTC",
  foundedAt: now.toISOString(),
  setupAt: now.toISOString(),
});
const venue = venueDraft(
  { id: "hall", name: "Hall", description: "A hall with wooden benches.", category: "public" },
  null,
);
synchronizeVenueZones(venue);
state.venues = [...[venue], ...sharedVenuesFixture()];
ensureNarrative(state, now.toISOString());
function addCircumstance(id: string) {
  state.narrative!.situations.push({
    id,
    revision: 1,
    scope: "zone",
    title: "Wet paving",
    summary: "A window has let rain onto the paving.",
    status: "active",
    targets: [{ venueId: venue.id, zoneId: "exterior" }],
    updatedAt: now.toISOString(),
  });
}
const releaseClock = configureVillageClock({
  now: () => new Date(now),
  observe: async () => ({}) as any,
  resolve: async () => ({}) as any,
});
const rows = new Map<string, any>(),
  context = createBackgroundContext();
let requests = 0,
  proposal: any,
  prompt: any,
  chosen: { venueId: string; zoneId: string },
  failApply = false,
  quiet = false;
const mutate = async (update: (world: typeof state) => void) => {
  const next = structuredClone(state);
  update(next);
  state = next;
};
const model: any = {
  connectionId: "fixture",
  model: "fixture",
  maxOutputTokens: 3000,
  fitContext: (messages: any, options: any) => ({ messages, maxTokens: options.maxTokens }),
  chatComplete: async (messages: any[]) => {
    requests++;
    prompt = JSON.parse(messages.at(-1).content);
    if (quiet) return { content: JSON.stringify({ quiet: true }), finishReason: "stop" };
    if (failApply) state.narrativeConsequence = "gentle";
    return { content: JSON.stringify({ quiet: false, development: proposal }), finishReason: "stop" };
  },
};
let documents: any;
const narrative = createNarrative({
  read: async () => structuredClone(state),
  mutate,
  socialSnapshot: async () => {
    throw new Error("unrelated social read failed");
  },
  resident: async () => {
    throw new Error("unrelated resident job failed");
  },
  queue: async (work) => {
    const target = (work.input as any).grant.targets[0];
    chosen = { venueId: target.venueId, zoneId: target.zoneId };
    proposal = {
      severity: failApply ? "moderate" : "gentle",
      occurrence: "Drizzle collects beneath a window.",
      situation: {
        scope: "zone",
        id: null,
        expectedRevision: 0,
        title: "Drizzle",
        summary: "Wet paving beneath a window.",
        status: "active",
      },
      room: [{ text: "Drizzle beads on the sill.", ...(requests < 2 && { expiresInMinutes: 15 }) }],
      conditions: [
        {
          id: null,
          expectedRevision: 0,
          venueId: target.venueId,
          zoneId: target.zoneId,
          observation: "Rain dots the paving.",
          restriction: "none",
          remedy: "",
          endsAt: requests < 2 ? new Date(now.getTime() + 60_000).toISOString() : null,
          clear: false,
        },
      ],
      weather: null,
    };
    await background.queueBackgroundJob(work);
  },
  job: (...args) => background.backgroundJobSnapshot(...args),
  models: () => ({ resolveForRequest: async () => model }) as any,
  connection: async () => "fixture",
  complete: (m, messages, tokens, options) => context.backgroundCalls.getStore()!(m, messages, tokens, options),
  now: () => new Date(now),
  afterCatchup: async () => {},
});
const background = createBackgroundWork({
  withCurrentJobWrite: (work) => work(),
  villagesDocuments: () =>
    (documents ??= {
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
    } as any),
  villagesLogger: () => ({ debug() {}, debugOverride() {}, info() {}, warn() {}, error() {} }),
  readVillageState: async () => {
    throw new Error("unrelated social outbox failure");
  },
  mutateVillageState: async () => {
    throw new Error("unrelated relationship mutation unavailable");
  },
  readVillageAuthority: async () => structuredClone(state),
  mutateVillageAuthority: mutate,
  withUsagePurpose: (_purpose, work) => work(),
  measurePipeline: (_name, _tags, work) => work(),
  runtimeDebug() {},
  backgroundCalls: context.backgroundCalls,
  handlers: [["world-development", narrative.handler]],
});
const stop = background.startBackgroundWork({ now: () => 0 });
try {
  await background.villageBackgroundPresence("world", true);
  await narrative.reconcile(now);
  assert.equal(requests, 0, "A quiet world needs no purchase");
  addCircumstance("first-circumstance");
  state.opening = initialOpening([], venue.id, "opening");
  // A saved opening marker cannot defer an otherwise eligible event.
  await narrative.reconcile(now);
  await background.settleBackgroundWork();
  assert.equal((await background.backgroundWorkSummaries())[0]!.status, "completed");
  assert.equal(requests, 1);
  assert.equal(prompt.target.zoneId, chosen!.zoneId);
  assert.equal(
    prompt.target.roomBasis,
    undefined,
    "The provider receives the scoped Room view without its authority digest.",
  );
  assert.equal(prompt.target.controllers, undefined);
  assert.deepEqual(
    currentRoomViews(
      state.continuity,
      state.episodes,
      { kind: "room", placeId: chosen!.venueId, zoneId: chosen!.zoneId },
      now.toISOString(),
    ).map((row) => row.version.text),
    ["Drizzle beads on the sill."],
  );
  assert.equal(state.episodes.records.filter((episode) => episode.room?.zoneId === chosen!.zoneId).length, 2);
  assert.equal(state.eventAttempts!.attempts.length, 1);
  assert.equal(state.eventAttempts!.attempts[0]!.origin, "world");
  assert.equal(state.narrative!.conditions.length, 1);
  assert.equal(state.narrative!.claims!.length, 0);
  failApply = true;
  state.narrativeConsequence = "moderate";
  now = new Date(now.getTime() + 31 * 60_000);
  addCircumstance("second-circumstance");
  await narrative.reconcile(now);
  await background.settleBackgroundWork();
  const held = (await background.backgroundWorkSummaries())[0]!;
  assert.equal(held.status, "failed", held.error);
  assert.equal(
    state.narrative!.conditions.length,
    1,
    "A lowered Consequence cannot publish a stronger purchased result.",
  );
  assert.equal(state.narrative!.claims!.length, 1);
  assert.equal(state.eventAttempts!.attempts.length, 2);
  const record = worldRepairRecords(state, false).find((row) => row.id.includes("narrative-claim"))!;
  const gate = createRepairGate(documents),
    repository = createVillageRepository(() => gate.documents);
  await repository.mutateAuthority(
    (world) => {
      Object.assign(world, structuredClone(state));
    },
    { memories: true },
  );
  const repair = createRepairService({
    gate,
    repository,

    replaySaved: async () => {},
    continueSaved: async () => {},
  });
  const selected = await repair.inspect(record.id);
  const review = await repair.prepare({
    operationId: "reject",
    recordId: record.id,
    action: "reject",
    values: {},
    knowers: [],
    expectedRecord: selected.token,
  } as any);
  await repair.apply(review.id, review.token);
  state = await repository.readAuthority({ memories: true });
  assert.equal(state.narrative!.claims!.length, 0);
  const undo = await repair.undo("reject", "undo-reject");
  await repair.apply(undo.id, undo.token);
  state = await repository.readAuthority({ memories: true });
  assert.equal(state.narrative!.claims!.length, 1, "Undo restores the held claim with its saved job.");
  assert.equal((await background.backgroundWorkSummaries())[0]!.status, "failed");
  const again = await repair.inspect(record.id);
  const againReview = await repair.prepare({
    operationId: "reject-again",
    recordId: record.id,
    action: "reject",
    values: {},
    knowers: [],
    expectedRecord: again.token,
  } as any);
  await repair.apply(againReview.id, againReview.token);
  state = await repository.readAuthority({ memories: true });
  failApply = false;
  now = new Date(now.getTime() + 31 * 60_000);
  addCircumstance("third-circumstance");
  await narrative.reconcile(now);
  await background.settleBackgroundWork();
  assert.equal((await background.backgroundWorkSummaries())[0]!.status, "completed");
  assert.equal(
    state.eventAttempts!.attempts.length,
    3,
    "Replacement after explicit rejection reserves a new normal opportunity.",
  );
  assert.equal(requests, 3);
  const week = 7 * 24 * 60 * 60_000;
  const due = new Date(now.getTime() + week);
  const replay = structuredClone(state);
  const firstStep = Date.parse("2026-10-30T10:00:00.000Z");
  replay.eventAttempts!.simulation = {
    id: "repeat",
    repeatOf: "original",
    pace: "balanced",
    steps: 336,
    step: 2,
    used: 0,
    limit: 14,
    advancedAt: firstStep,
    actionId: "step",
  };
  replay.clock = {
    revision: 1,
    trustedAt: now.toISOString(),
    replayUntilDate: "",
    simulationAt: firstStep,
    lastAdvance: { actionId: "step", milliseconds: 1800000 },
  };
  replay.villagers = [{ characterId: "mara" } as (typeof replay.villagers)[number]];
  reserveEventAttempt(replay, "repeat-world", "2026-10-30", firstStep, undefined, "world", "step");
  reserveEventAttempt(
    replay,
    "repeat-resident",
    "2026-11-01",
    Date.parse("2026-11-01T10:00:00.000Z"),
    undefined,
    "resident",
    "step",
  );
  assert.equal(latestWorldReview(planningView(replay, "balanced")), new Date(firstStep).toISOString());
  assert.equal(admitDueWorldDevelopment(planningView(replay, "balanced"), due.toISOString(), "repeat-again"), null);
  delete replay.eventAttempts!.simulation;
  reserveEventAttempt(replay, "ordinary-resident", "2026-11-01", Date.parse("2026-11-01T12:00:00.000Z"));
  assert.equal(
    latestWorldReview(replay),
    new Date(firstStep).toISOString(),
    "Ending the repeat preserves the last review",
  );
  // A different activity in the next month must not reset the world review clock.
  reserveEventAttempt(state, "new-month", "2026-11-01", Date.parse("2026-11-01T10:00:00.000Z"));
  assert.equal(latestWorldReview(state), now.toISOString());
  assert.equal(admitDueWorldDevelopment(state, new Date(due.getTime() - 1).toISOString(), "too-soon"), null);
  const later = () => admitDueWorldDevelopment(state, due.toISOString(), "later");
  assert(later()?.targets[0].room.some((v) => v.text === "Drizzle beads on the sill."));
  const replaced = structuredClone(state);
  const room = { kind: "room" as const, placeId: chosen.venueId, zoneId: chosen.zoneId };
  const views = () => currentRoomViews(replaced.continuity, replaced.episodes, room, due.toISOString());
  const original = views().find((v) => v.version.text === "Drizzle beads on the sill.")!;
  for (const [index, text] of ["A brass lamp hangs beside the door.", "The sill is dry."].entries()) {
    retainNativeFact(
      replaced,
      {
        id: "local-" + index,
        kind: "room",
        targetId: JSON.stringify([room.placeId, room.zoneId]),
        revision: index + 1,
        text,
        witnesses: [],
      },
      due.toISOString(),
      {
        room,
        roomChange: index
          ? {
              target: {
                id: original.id,
                recordRevision: original.recordRevision,
                heads: { [continuityHolderKey(room)]: original.headRevision },
              },
            }
          : {},
      },
    );
    assert.equal(
      !!admitDueWorldDevelopment(replaced, due.toISOString(), "same-room"),
      !index,
      "Only the unchanged Room evidence qualifies",
    );
  }
  assert(views().some((v) => v.id === original.id && v.version.text === "The sill is dry."));
  assert(views().some((v) => v.version.text.includes("lamp")));
  const condition = state.narrative!.conditions.at(-1)!;
  const situation = state.narrative!.situations.find((row) => row.id === condition.situationId)!;
  condition.endsAt = due.toISOString();
  assert.equal(later(), null, "Expired conditions cannot drive a new review");
  condition.endsAt = null;
  condition.clearedAt = due.toISOString();
  assert.equal(later(), null, "Cleared conditions cannot drive a new review");
  condition.clearedAt = null;
  situation.status = "resolved";
  assert.equal(later(), null, "A resolved circumstance stays quiet");
  situation.status = "active";
  const departure = structuredClone(state);
  now = due;
  quiet = true;
  const pace = state.backgroundPace;
  state.backgroundPace = "off";
  await narrative.reconcile(now);
  await background.settleBackgroundWork();
  assert.equal(requests, 3);
  state.backgroundPace = pace;
  await narrative.reconcile(now);
  await background.settleBackgroundWork();
  assert.equal(requests, 4);
  const catchup = (through: string) =>
    returnCatchupOpportunities(
      departure,
      new Date(due.getTime() - 3600000),
      new Date(due.getTime() + 3 * 3600000),
      1,
      false,
      undefined,
      through,
    ).opportunities;
  assert.equal(catchup("")[0]?.kind, "world");
  assert.deepEqual(catchup(latestWorldReview(state)), [], "The live quiet review supersedes the deferred capture");
  assert.equal(prompt.target.zoneId, condition.zoneId);
  assert(prompt.conditions.some((row: { id: string }) => row.id === condition.id));
  assert.equal(state.eventAttempts!.attempts.at(-1)?.origin, "world");
  assert.equal(
    admitDueWorldDevelopment(structuredClone(state), new Date(now.getTime() + week - 1).toISOString(), "again"),
    null,
    "Quiet still spends the weekly opportunity",
  );
  assert.ok(
    [...rows.values()].some((row) => row.kind === "background-history" && row.data.hasResult),
    "The rejected paid result and source survive in existing background history.",
  );
  assert.equal(state.narrative!.conditions.length, 2);
} finally {
  stop();
  releaseClock();
}
