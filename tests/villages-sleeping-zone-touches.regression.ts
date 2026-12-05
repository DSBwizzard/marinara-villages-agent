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
const rope = "A knotted cord sampler is set at one end of the counter.";
const clay = "A small clay bird is tucked out of the way.";
const twine = "A coil of twine in muted blue is tucked out of the way.";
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

const replies = [
  { item: "knotted cord sampler", accent: "", placement: "counter" },
  { item: "small clay bird", accent: "", placement: "aside" },
  { item: "folded cloth", accent: "", placement: "aside", text: "The apothecary spends every night here." },
  { item: "coil of twine", accent: "muted blue", placement: "aside" },
  { item: "braided ribbon", accent: "rust red", placement: "aside" },
  { item: "painted pebble", accent: "", placement: "aside" },
  { item: "woven coaster", accent: "", placement: "aside" },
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
  assert.equal(description(saved, "loft"), railing + "\n\nA painted pebble is tucked out of the way.");
  assert.match(description(saved, "cafe"), /A new brass wall hook/);
  assert.equal(settings(saved).venues[1].destinations?.a, undefined);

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
