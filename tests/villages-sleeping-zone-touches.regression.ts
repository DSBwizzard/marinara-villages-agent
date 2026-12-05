import assert from "node:assert/strict";
import { createVillageRepository } from "../packages/villages/src/server/adapters/storage/village-repository.js";
import type { VillageState } from "../packages/villages/src/server/domain/models/world.js";
import {
  initializeRoomContinuity,
  retainNativeFact,
} from "../packages/villages/src/server/domain/rules/native-continuity.js";
import { continuityHolderKey } from "../packages/villages/src/server/domain/rules/continuity.js";
import { currentRoomViews } from "../packages/villages/src/server/domain/rules/continuity-retrieval.js";
import {
  completeResidenceMove,
  decideResidenceMove,
  requestResidenceMove,
} from "../packages/villages/src/server/domain/rules/residence-move.js";
import { assignSleepingZoneTouches } from "../packages/villages/src/server/domain/rules/sleeping-zone-touches.js";
import { initializeVenueAccess } from "../packages/villages/src/server/domain/rules/venue-access.js";
import { villageSettings } from "../packages/villages/src/server/domain/rules/world-snapshot.js";
import { observableRoomDescription } from "../packages/villages/src/server/domain/rules/zone-picture.js";
import { createModelCompletions } from "../packages/villages/src/server/features/generation/completion-service.js";
import { createUsagePreview } from "../packages/villages/src/server/features/settings/usage-preview-service.js";
import { createNarrative } from "../packages/villages/src/server/features/narrative/narrative-service.js";
import { readWorldNarrativeInput } from "../packages/villages/src/server/domain/decoding/narrative-codec.js";
import { captureReturnContext } from "../packages/villages/src/server/domain/rules/return-catchup-capture.js";
import { discoverReturnBatch } from "../packages/villages/src/server/domain/rules/return-catchup-state.js";
import {
  admitDueWorldDevelopment,
  admitNarrative,
  ensureNarrative,
} from "../packages/villages/src/server/domain/rules/narrative-development.js";
import { reserveEventAttempt } from "../packages/villages/src/server/domain/rules/event-attempts.js";
import { createPrivateSpacePreparation } from "../packages/villages/src/server/jobs/private-space-service.js";
import { fixture, venue } from "./fixtures/villages-resident-world.fixture.js";
import { sceneHistoryFixture } from "./helpers/scene-history-store.fixture.js";

const storage = sceneHistoryFixture();
const at = "2026-10-24T12:00:00.000Z";
const world = fixture().state();
const café = venue("cafe");
const loft = venue("loft");
const counter = café.zones![1];
const upstairs = loft.zones![1];
const cabinet = [
  "An oak counter and a queue rope.",
  "A wide arch opens onto the front of the shop.",
  "The floor is pine.",
  "The ceiling is whitewashed.",
  "An iron bracket sits beside the door.",
  "Two oil lamps hang overhead.",
  "The door has a brass handle.",
  "The plaster has faint ridges.",
  "The entrance mat is coarse.",
  "There is a shuttered window.",
  "The trim is unpainted.",
  "Two stools stand by the counter.",
].join("\n\n");
const railing = "A low railing around the stairs.";
const grouped = (...details: string[]) => details.join("\n");
const aside = (item: string) => "A " + item + " is tucked out of the way.";
const rope = grouped(
  "A knotted cord sampler is set at one end of the counter.",
  aside("folded cloth"),
  aside("lidded wooden box"),
);
const clay = grouped(aside("small clay bird"), aside("small bowl"), aside("strip of embroidery"));
const twine = grouped(
  "A coil of twine in muted blue is tucked out of the way.",
  aside("woven mat"),
  aside("cloth pincushion"),
);
const pebble = grouped(aside("painted pebble"), aside("soft cushion"), aside("small lap desk"));
café.residentIds = ["a", "b"];
café.destinations = { a: { sleep: counter.id }, b: { sleep: counter.id } };
café.knownSleepDestinations = { a: counter.id, b: counter.id };
café.access!.managerIds = ["b"];
loft.access!.managerIds = ["b"];
counter.description = cabinet;
counter.purpose = "Serve coffee";
upstairs.description = railing;
world.venues = [café, loft];
const [sailor, potter, third] = world.villagers;
sailor.cardSnapshot.name = "Maren Tide";
sailor.cardSnapshot.personality = "Maren Tide is a patient sailor who likes knotwork.";
potter.cardSnapshot.name = "Aule Clay";
potter.cardSnapshot.personality = "An attentive potter.";
third.cardSnapshot.name = "Orla Green";
initializeVenueAccess(café);
initializeVenueAccess(loft);
initializeRoomContinuity(world, café.id, counter.id, cabinet, "founding", at);
initializeRoomContinuity(world, loft.id, upstairs.id, railing, "founding", at);
assignSleepingZoneTouches(world, sailor, café, counter.id, "founding", true);
assignSleepingZoneTouches(world, potter, café, counter.id, "founding", true);
const originalTask = structuredClone(sailor.sleepingZoneTouches);
assignSleepingZoneTouches(world, sailor, café, counter.id, "another-pass", true);
assert.deepEqual(sailor.sleepingZoneTouches, originalTask);

const choice = (item: string, accent = "", placement = "aside") => ({ item, accent, placement });
const replies = [
  { details: [choice("knotted cord sampler", "", "counter"), choice("folded cloth"), choice("lidded wooden box")] },
  { details: [choice("small clay bird"), choice("small bowl"), choice("strip of embroidery")] },
  {
    details: [choice("folded cloth"), choice("small bowl"), choice("folded tool wrap")],
    text: "The apothecary spends every night here.",
  },
  { details: [choice("coil of twine", "muted blue"), choice("woven mat"), choice("cloth pincushion")] },
  { details: [choice("braided ribbon", "rust red"), choice("folded cloth"), choice("lidded wooden box")] },
  { details: [choice("painted pebble"), choice("soft cushion"), choice("small lap desk")] },
  { details: [choice("woven coaster"), choice("folded tool wrap"), choice("small landscape sketch")] },
];
const prompts: string[] = [];
const reads = () => createVillageRepository(() => storage.gate.documents).readAuthority({ memories: true });
const writer = createVillageRepository(() => storage.gate.documents);
const logger = () => ({ debug() {}, warn() {} });
let beforeReply = async () => {};
let beforeResolve = async () => {};

function worker(failPublication = false) {
  const model = {
    model: "synthetic",
    connectionId: "synthetic",
    fitContext: (messages: unknown[]) => ({ messages, maxTokens: 384 }),
    chatComplete: async (messages: { content: string }[]) => {
      prompts.push(messages[1].content);
      await beforeReply();
      return { content: JSON.stringify(replies[prompts.length - 1]), finishReason: "stop" };
    },
  };
  const { completeWithRoom } = createModelCompletions({
    mutateDocument: storage.mutateDocument,
    readRuntimeDebug: async () => {},
    runtimeDebug() {},
    backgroundCalls: { getStore: () => undefined },
    coordinatedCompletion: async (_key, work, check) => {
      await check?.();
      return work();
    },
    withUsagePurpose: async (_purpose, work) => work(),
    inferredPurpose: () => "background",
    villagesLogger: logger,
    bindCallback: (callback) => callback,
  });
  const repo = createVillageRepository(() => storage.gate.documents);
  return createPrivateSpacePreparation({
    mutateDocument: storage.mutateDocument,
    villagesLogger: logger,
    villagesLanguageModels: () => ({
      resolveForRequest: async () => {
        await beforeResolve();
        return model;
      },
    }),
    completeWithRoom,
    villagesConnectionIdFor: async () => "synthetic",
    readVillageState: repo.readAuthority,
    mutateVillageState: (update: (state: VillageState) => void, options: { memories?: true } | undefined) =>
      repo.mutateAuthority((state) => {
        const before = failPublication && options?.memories ? state.continuity.revision : undefined;
        update(state);
        if (before !== undefined && state.continuity.revision !== before) throw new Error("synthetic failure");
      }, options),
  } as Parameters<typeof createPrivateSpacePreparation>[0]);
}

function startMove(
  state: VillageState,
  id: string,
  destination: string,
  key: string,
  requestedBy: "player" | "villager",
) {
  requestResidenceMove(state, id, destination, requestedBy, "common", key, new Date(at));
  const agreement = state.residences.find((row) => row.characterId === id)!.agreement!;
  for (const approver of agreement.requiredIds)
    decideResidenceMove(
      state,
      id,
      true,
      approver === "player" ? "player" : "villager",
      approver,
      agreement.scope,
      new Date(at),
    );
}

const description = (state: VillageState, place: string) => observableRoomDescription(state, place, "common", at);
const settings = (state: VillageState) =>
  villageSettings(state, { name: "Player", description: "", personaId: "", missing: false }, null);

try {
  const founding = structuredClone(world);
  founding.foundingPreparation = {
    status: "pending",
    completedIds: founding.villagers.map(({ characterId }) => characterId),
    currentId: "",
    error: "",
  };
  const usage = createUsagePreview({
    readVillageAuthority: async () => founding,
    villagesLanguageModels: () => ({
      resolveForRequest: async () => {
        throw new Error("No provider");
      },
    }),
    previewBackgroundJobs: async () => [],
    villagesConnectionIdFor: async () => "synthetic",
  } as Parameters<typeof createUsagePreview>[0]);
  assert.equal((await usage.previewVillageBurst({ action: "founding" })).requests, 2);
  await writer.mutateAuthority((state) => Object.assign(state, world), { memories: true });
  const preparation = worker();
  await Promise.all([preparation.preparePrivateSpaces(), preparation.preparePrivateSpaces()]);
  let saved = await reads();
  assert.deepEqual(prompts.length, 2);
  assert.match(prompts[0], /patient sailor/);
  assert.match(prompts[0], /Serve coffee/);
  assert.doesNotMatch(prompts[0], /Maren|Tide|sleep/i);
  assert(!JSON.parse(prompts[1]).choices.items.includes("knotted cord sampler"));
  assert.equal(description(saved, "cafe"), [cabinet, rope, clay].join("\n\n"));
  assert.equal(saved.venues[0].zones![1].purpose, "Serve coffee");
  assert.equal(saved.venues[0].zones![1].kind, "public");
  assert.equal(saved.venues[0].zones![1].ownerId, undefined);
  assert.deepEqual(saved.venues[0].zones![1].access, counter.access);
  assert.deepEqual(saved.venues[0].knownSleepDestinations, café.knownSleepDestinations);
  assert(!JSON.stringify(settings(saved)).includes(originalTask!.id));

  await writer.mutateAuthority((state) => startMove(state, "a", "loft", "first-move", "villager"), { memories: true });
  await worker().preparePrivateSpaces();
  assert.equal(prompts.length, 2, "A proposal and its approvals do not prepare the destination.");
  await writer.mutateAuthority(
    (state) => {
      assert.equal(completeResidenceMove(state, "a", false, new Date(at)), false);
      assert.equal(completeResidenceMove(state, "a", true, new Date(at)), true);
    },
    { memories: true },
  );
  saved = await reads();
  assert.equal(description(saved, "cafe"), [cabinet, clay].join("\n\n"));
  assert.equal(description(saved, "loft"), railing);
  assert.equal(saved.venues[1].knownSleepDestinations?.a, undefined);
  assert.equal(settings(saved).venues[1].destinations?.a, undefined);
  await worker().preparePrivateSpaces();
  await worker().retryPrivateSpaces();
  saved = await reads();
  assert.equal(prompts.length, 3, "A failed hidden assignment cannot be retried from the player's Room controls.");
  assert.equal(description(saved, "loft"), railing);
  assert.equal(saved.villagers[0].sleepingZoneTouches?.status, "failed");
  assert.equal(settings(saved).venues[1].zones![1].preparation, undefined);

  await writer.mutateAuthority((state) => startMove(state, "a", "cafe", "second-move", "player"), { memories: true });
  await writer.mutateAuthority(
    (state) => {
      completeResidenceMove(state, "a", true, new Date(at));
    },
    { memories: true },
  );
  await worker(true).preparePrivateSpaces();
  assert.equal(prompts.length, 4);
  saved = await reads();
  assert.equal(saved.villagers[0].sleepingZoneTouches?.status, "failed");
  assert.equal(settings(saved).venues[0].zones![1].preparation?.status, "failed");
  const token = settings(saved).venues[0].zones![1].preparation?.touchesRetryToken;
  assert(token);
  await worker().preparePrivateSpaces();
  await worker().retryPrivateSpaces(token);
  await worker().retryPrivateSpaces(token);
  await worker().preparePrivateSpaces();
  assert.equal(prompts.length, 4, "A deliberate retry replays the retained text without another model call.");
  saved = await reads();
  assert.equal(description(saved, "cafe"), [cabinet, clay, twine].join("\n\n"));
  assert.equal(saved.villagers[0].sleepingZoneTouches?.status, "ready");

  await writer.mutateAuthority(
    (state) => {
      startMove(state, "c", "loft", "third-move", "player");
      completeResidenceMove(state, "c", true, new Date(at));
    },
    { memories: true },
  );
  beforeReply = async () => {
    await writer.mutateAuthority(
      (state) => {
        startMove(state, "c", "cafe", "fourth-move", "player");
        completeResidenceMove(state, "c", true, new Date(at));
      },
      { memories: true },
    );
  };
  await worker().preparePrivateSpaces();
  saved = await reads();
  assert.equal(prompts.length, 5);
  assert.equal(description(saved, "loft"), railing, "An in-flight reply cannot publish after the sleeper leaves.");
  assert.equal(saved.villagers[2].sleepingZoneTouches?.status, "pending");
  beforeReply = async () => {};

  await writer.mutateAuthority(
    (state) => {
      const room = { kind: "room" as const, placeId: "cafe", zoneId: "common" };
      const key = continuityHolderKey(room);
      const entry = currentRoomViews(state.continuity, state.episodes, room, at).find(
        ({ version }) => version.text === twine,
      )!;
      retainNativeFact(
        state,
        {
          id: "replace-with-independent-detail",
          kind: "room",
          targetId: JSON.stringify(["cafe", "common"]),
          revision: 1,
          text: "A new brass wall hook.",
          witnesses: [],
        },
        at,
        {
          room,
          roomChange: {
            target: { id: entry.id, recordRevision: entry.recordRevision, heads: { [key]: entry.headRevision } },
          },
        },
      );
      startMove(state, "a", "loft", "fifth-move", "villager");
      completeResidenceMove(state, "a", true, new Date(at));
    },
    { memories: true },
  );
  await worker(true).preparePrivateSpaces();
  assert.equal(prompts.length, 7);
  await writer.mutateAuthority((state) => {
    // Simulate a stop after the saved provider replies but before the worker marked its interrupted writes.
    assert.equal(state.villagers[0].sleepingZoneTouches?.status, "failed");
    state.villagers[0].sleepingZoneTouches!.status = "running";
  });
  await worker().preparePrivateSpaces();
  saved = await reads();
  assert.equal(prompts.length, 7, "Restart recovers the retained reply without retrying a hidden assignment.");
  assert.equal(description(saved, "loft"), railing + "\n\n" + pebble);
  assert.match(description(saved, "cafe"), /A new brass wall hook/);
  assert.equal(settings(saved).venues[1].destinations?.a, undefined);

  const reviewWorld = structuredClone(saved);
  const from = new Date("2026-11-07T12:00:00.000Z");
  const until = new Date("2026-11-09T12:00:00.000Z");
  const recent = "Maren spent the evening learning to mend torn canvas.";
  reviewWorld.timeZone = "UTC";
  reviewWorld.backgroundPace = "quiet";
  reviewWorld.villagers[0].sleepingZoneTouches!.reviewedAt = "2026-11-07T10:00:00.000Z";
  reviewWorld.villagers[1].sleepingZoneTouches!.reviewedAt = "2026-11-07T11:00:00.000Z";
  ensureNarrative(reviewWorld, at);
  retainNativeFact(
    reviewWorld,
    {
      id: "mending-experience",
      kind: "initialization",
      targetId: "a",
      revision: 1,
      text: recent,
      witnesses: ["a"],
    },
    "2026-11-06T12:00:00.000Z",
  );
  reviewWorld.returnCatchup = { capture: captureReturnContext(reviewWorld, from) };
  discoverReturnBatch(reviewWorld, until, "room-review");
  const batch = reviewWorld.returnCatchup.batch!;
  const opportunity = batch.opportunities!.find((row) => row.sleepingZoneResidentId === "a")!;
  assert(opportunity, "Catch-Up can consider an arrangement reviewed less than a week ago.");
  assert.equal(batch.opportunityLimit, 2);
  batch.status = "running";
  const record = batch.records!.find(({ opportunityId }) => opportunityId === opportunity.id)!;
  record.status = "queued";
  const jobs: { automaticDate: string; input: unknown; subjectId: string }[] = [];
  const ordinary = structuredClone(reviewWorld);
  delete ordinary.returnCatchup;
  let authority = ordinary;
  const review = createNarrative({
    read: async () => structuredClone(authority),
    mutate: async (update) => {
      update(authority);
    },
    socialSnapshot: async () => authority,
    resident: async () => false,
    queue: async (job) => {
      jobs.push({ input: job.input, automaticDate: job.automaticDate!, subjectId: job.subjectId });
    },
    job: async () => undefined,
    now: () => until,
    afterCatchup: async () => {},
  } as Parameters<typeof createNarrative>[0]);
  await review.reconcile(until);
  const ordinaryJob = jobs.pop()!;
  assert.equal(ordinaryJob.automaticDate, batch.budgetDate);
  assert.match(ordinaryJob.subjectId, /^room-arrangement-[a-f0-9]{32}$/);
  const ordinaryInput = readWorldNarrativeInput(ordinaryJob.input, ordinary.seed);
  assert.equal(ordinaryInput.sleepingZone?.residentId, "a");
  assert.match(ordinaryInput.grant.id, /^room-arrangement:/);
  reserveEventAttempt(
    ordinary,
    "used-one",
    ordinaryJob.automaticDate,
    until.getTime() - 4 * 60 * 60_000,
    undefined,
    "resident",
  );
  reserveEventAttempt(
    ordinary,
    "used-two",
    ordinaryJob.automaticDate,
    until.getTime() - 2 * 60 * 60_000,
    undefined,
    "resident",
  );
  await review.reconcile(until);
  assert.equal(jobs.length, 0, "A room review cannot exceed Quiet's shared daily allowance.");
  authority = reviewWorld;
  await review.queueReturnOpportunity(batch.id, opportunity, reviewWorld.returnCatchup.capture!);
  const job = jobs.pop()!;
  const reviewInput = readWorldNarrativeInput(job.input, reviewWorld.seed);
  assert.equal(job.automaticDate, batch.budgetDate);
  assert.match(reviewInput.sleepingZone!.packet.recent.join(" "), /learning to mend torn canvas/);
  assert.doesNotMatch(reviewInput.sleepingZone!.packet.recent.join(" "), /Maren/);
  assert.equal(review.handler.valid(structuredClone(reviewWorld), reviewInput), true);
  const changed = structuredClone(reviewWorld);
  delete changed.venues[1].destinations!.a;
  assert.throws(() => review.handler.valid(changed, reviewInput), /arrangement|assignment|target changed/);
  review.handler.reserve!(reviewWorld, reviewInput, "room-review-attempt");
  await assert.rejects(
    review.queueReturnOpportunity(batch.id, opportunity, reviewWorld.returnCatchup.capture!),
    /saved room arrangement changed/,
    "A held assignment cannot be purchased again in another Catch-Up slot.",
  );
  assert(
    admitNarrative(reviewWorld, until.toISOString(), "other-room-use", "world", { venueId: "loft", zoneId: "common" }),
    "A retained cosmetic claim does not close the Zone to World work.",
  );
  reserveEventAttempt(
    reviewWorld,
    "room-review-attempt",
    job.automaticDate,
    until.getTime(),
    batch.id,
    "room-arrangement",
  );
  await review.handler.apply(reviewWorld, reviewInput, { keep: [0, 1], details: [choice("lidded mending basket")] });
  assert.equal(record.status, "settled");
  assert.match(description(reviewWorld, "loft"), /lidded mending basket/);
  assert.doesNotMatch(description(reviewWorld, "loft"), /small lap desk/);
  assert.match(description(reviewWorld, "cafe"), /small clay bird/);
  assert.equal(settings(reviewWorld).venues[1].destinations?.a, undefined);
  assert.equal(reviewWorld.eventAttempts?.attempts.length, 1);
  batch.status = "completed";
  await review.reconcile(until);
  assert.equal(jobs.length, 0, "An immediately repeated review respects ordinary cadence.");
  const nextCheck = new Date(until.getTime() + 60 * 60_000);
  reviewWorld.villagers[1].sleepingZoneTouches!.reviewedAt = until.toISOString();
  await review.reconcile(nextCheck);
  const nextJob = jobs.pop();
  assert(nextJob, "The next Quiet check can select the same assignment with one daily slot left.");
  assert.equal(readWorldNarrativeInput(nextJob.input, reviewWorld.seed).sleepingZone?.residentId, "a");
  reviewWorld.narrative!.situations.push({
    scope: "zone",
    id: "leaking-roof",
    revision: 1,
    title: "Leak",
    summary: "Water drips from the loft roof.",
    status: "active",
    targets: [{ venueId: "loft", zoneId: "common" }],
    updatedAt: from.toISOString(),
  });
  assert(
    admitDueWorldDevelopment(reviewWorld, until.toISOString(), "review-existing-leak"),
    "A later Home review does not count as a review of the existing circumstance.",
  );

  beforeResolve = async () => {
    await writer.mutateAuthority(
      (state) => {
        startMove(state, "c", "loft", "sixth-move", "player");
        completeResidenceMove(state, "c", true, new Date(at));
      },
      { memories: true },
    );
  };
  await writer.mutateAuthority((state) => {
    state.villagers[2].cardSnapshot.personality = "An enthusiastic sailor.";
  });
  const staleToken = settings(saved).venues[0].zones![1].preparation?.touchesRetryToken;
  assert(staleToken);
  await worker().retryPrivateSpaces(staleToken);
  assert.equal(prompts.length, 7, "A move during model resolution invalidates the old assignment before admission.");
  assert.equal((await reads()).villagers[2].sleepingZoneTouches?.placeId, "loft");
} finally {
  storage.release();
  storage.gate.dispose();
}
