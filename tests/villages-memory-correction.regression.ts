import { defaultVillageFixture as defaultVillageState } from "./helpers/venues.fixture.js";
// Test cases: memory-correction/scope, memory-correction/guards, memory-correction/concurrency, memory-correction/runtime
import assert from "node:assert/strict";
import Fastify from "fastify";
import { runCase } from "../scripts/test-cases.mjs";
import { sceneHistoryFixture } from "./helpers/scene-history-store.fixture.js";
import { retainAuthoredNote } from "./helpers/continuity.fixture.js";
import { createVillageRepository } from "../packages/villages/src/server/adapters/storage/village-repository.js";
import { coerceVillageState } from "../packages/villages/src/server/domain/decoding/village-codec.js";
import type { VillageState } from "../packages/villages/src/server/domain/models/world.js";
import { continuityHolderKey } from "../packages/villages/src/server/domain/rules/continuity.js";
import { continuityActor } from "../packages/villages/src/server/domain/rules/continuity-actors.js";
import {
  continuityMemoryLibrary,
  changeContinuityMemory,
  inspectContinuityMemory,
} from "../packages/villages/src/server/domain/rules/continuity-library.js";
import { createWorldCoordination } from "../packages/villages/src/server/features/world/village-service.js";
import { configureWorldCoordination } from "../packages/villages/src/server/features/world/village.js";
import { registerHistoryRoutes } from "../packages/villages/src/server/features/world/routes.js";
import { configureVillagesRuntime } from "../packages/villages/src/server/entry/runtime.js";
import { villagesRoutes } from "../packages/villages/src/server/entry/routes.js";

const at = "2026-11-11T00:00:00.000Z";
const originalText = "Aqua offered to lend the telescope and promised to polish it.";
const correctedText = "Aqua offered to lend the telescope, with no commitment to polish it.";
const visible = (state: VillageState, id: string) =>
  continuityMemoryLibrary(state, { inspection: id !== "player", characterId: id }, at).entries;
function request(state: VillageState, id: string, operationId: string, knowers = ["player"]) {
  const inspection = inspectContinuityMemory(state, id, "player", true, at);
  return { seed: state.seed, target: inspection.target!, operationId, knowers };
}
function unchangedNative(state: VillageState) {
  const { continuity: _continuity, ...native } = state;
  return native;
}

async function fixture() {
  const storage = sceneHistoryFixture();
  const repository = () => createVillageRepository(() => storage.gate.documents);
  const repo = repository();
  const initial = coerceVillageState({
    ...defaultVillageState(),
    seed: "correction-world",
    setupAt: at,
    foundedAt: at,
    villagers: ["aqua", "ella"].map((id) => ({
      characterId: id,
      incarnation: id + "-one",
      letterFontId: "caveat",
      addedAt: at,
      cardSnapshot: { id, name: id, revision: 1, sourceStatus: "available", capturedAt: at },
    })),
  });
  const id = retainAuthoredNote(initial, "original", originalText, ["aqua", "player"], at);
  retainAuthoredNote(initial, "private", "Ella privately prefers plum tea.", ["aqua", "ella"], at);
  await repo.mutateAuthority((state) => Object.assign(state, initial), { memories: true });
  const api = createWorldCoordination({
    readVillageAuthority: () => repo.readAuthority({ memories: true }),
  } as any);
  const release = configureWorldCoordination(api),
    app = Fastify();
  registerHistoryRoutes(app);
  const update = storage.documents.update;
  let beforeRoot: (() => Promise<unknown>) | undefined;
  storage.documents.update = async (input: any) => {
    if (input.id === "villages-village" && beforeRoot) {
      const hook = beforeRoot;
      beforeRoot = undefined;
      await hook();
    }
    return update(input);
  };
  const input = { ...request(initial, id, "correct-player"), text: correctedText };
  return {
    id,
    input,
    initial,
    api,
    app,
    repo,
    repository,
    storage,
    read: () => repo.readAuthority({ memories: true }),
    edit: (payload: unknown = input, action: "repair" | "forget" = "repair") =>
      repo.mutateAuthority(
        (state) => {
          state.continuity = changeContinuityMemory(
            state,
            id,
            payload as Parameters<typeof changeContinuityMemory>[2],
            action,
            at,
          );
        },
        { memories: true },
      ),
    beforeRoot: (hook: () => Promise<unknown>) => {
      beforeRoot = hook;
    },
    close: async () => {
      await app.close();
      release();
      storage.release();
      storage.gate.dispose();
    },
  };
}

await runCase("memory-correction/scope", async () => {
  const f = await fixture();
  try {
    const original = await f.read();
    await f.edit();
    let current = await f.read();
    assert.equal(visible(current, "player")[0].text, correctedText);
    assert.equal(visible(current, "aqua").find((row) => row.id === f.id)?.text, originalText);
    assert.deepEqual(visible(current, "ella"), visible(original, "ella"));
    assert.deepEqual(
      unchangedNative(current),
      unchangedNative(original),
      "Manual correction keeps native state and accepted episodes intact",
    );
    const ordinary = (await f.app.inject({ url: `/memories/${f.id}/evidence` })).json();
    assert.deepEqual(
      ordinary.knowers.map((row: any) => row.person.id),
      ["player"],
    );
    assert.deepEqual(ordinary.knowers[0].support, []);
    assert(!JSON.stringify(ordinary).includes(originalText));
    const inspection = await f.api.readVillageMemoryEvidence(f.id, true);
    assert.equal(inspection.knowers.find((row) => row.person.id === "player")?.text, correctedText);
    assert(inspection.knowers.find((row) => row.person.id === "player")?.playerCorrection);
    assert.equal(inspection.knowers.find((row) => row.person.id === "aqua")?.support[0].excerpt, originalText);
    assert.equal((await f.api.buildVillageMemories({ query: "lend the telescope" })).total, 1);
    assert.equal((await f.api.buildVillageMemories({ query: "promised to polish" })).total, 0);
    assert.deepEqual(await f.repository().readAuthority({ memories: true }), current);
    await f.edit();
    assert.deepEqual(await f.read(), current);
    await f.edit(request(current, f.id, "forget-corrected"), "forget");
    current = await f.read();
    await assert.rejects(() =>
      f.edit({ ...request(current, f.id, "restore-forgotten"), text: "A further correction." }),
    );
    assert.deepEqual(visible(await f.read(), "player"), []);
    assert.deepEqual((await f.api.buildVillageMemories({ inspection: true, characterId: "player" })).entries, []);
    await assert.rejects(() => f.api.readVillageMemoryEvidence(f.id, true), /unavailable/);
    assert(inspectContinuityMemory(current, f.id, "player", true, at).entry.forgotten);
  } finally {
    await f.close();
  }
});

await runCase("memory-correction/guards", async () => {
  const f = await fixture();
  try {
    const original = await f.read();
    const key = continuityHolderKey(continuityActor(original, "player")!);
    for (const patch of [
      { seed: "another-world" },
      { expectedCollectionRevision: 0 },
      { target: { ...f.input.target, heads: { ...f.input.target.heads, [key]: 99 } } },
      { target: { ...f.input.target, recordRevision: 99 } },
      { target: { ...f.input.target, id: "different" } },
      ...[["ella"], ["player", "ella"], ["player", "player"], ["constructor"], []].map((knowers) => ({ knowers })),
      ...[" ", "é".repeat(1201), 1, undefined].map((text) => ({ text })),
      { operationId: "" },
    ]) {
      await assert.rejects(() => f.edit({ ...f.input, ...patch }), undefined, JSON.stringify(patch));
      assert.deepEqual(await f.read(), original, "Rejected correction is atomic");
    }
    const text = "é".repeat(1200);
    await f.edit({ ...f.input, knowers: ["aqua", "player"], text });
    const state = await f.read();
    assert.equal(visible(state, "player")[0].text, text);
    assert.equal(visible(state, "aqua").find((row) => row.id === f.id)?.text, text);
    await assert.rejects(() => f.edit({ ...f.input, text: "Reused identity with different contents." }));
    assert.deepEqual(await f.read(), state);
  } finally {
    await f.close();
  }
});

await runCase("memory-correction/concurrency", async () => {
  const f = await fixture();
  try {
    f.beforeRoot(() =>
      f.repository().mutateAuthority((state) => {
        state.name = "Concurrent native edit";
      }),
    );
    await f.edit();
    const latest = await f.read();
    assert.equal(latest.name, "Concurrent native edit");
    const correction = { ...request(latest, f.id, "stale-correction"), text: "Uncommitted edit." };
    f.beforeRoot(() =>
      f.repository().mutateAuthority(
        (state) => {
          state.continuity = changeContinuityMemory(state, f.id, request(state, f.id, "racing-forget"), "forget", at);
        },
        { memories: true },
      ),
    );
    await assert.rejects(() => f.edit(correction));
    const final = await f.read();
    assert.deepEqual(visible(final, "player"), []);
    assert.equal(
      final.continuity.versions.some((row) => row.text === correction.text),
      false,
    );
    assert.equal(
      final.continuity.versions.some((row) => row.text === correctedText),
      true,
    );
    assert.deepEqual(final.episodes, f.initial.episodes);
  } finally {
    await f.close();
  }
});

await runCase("memory-correction/runtime", async () => {
  const f = await fixture();
  await f.repo.mutateAuthority((state) => {
    state.clock = { revision: 1, trustedAt: at, recovery: null, replayUntilDate: "", advanceMs: 86400000 };
    state.timeZone = "UTC";
  });
  const original = await f.read();
  const release = configureVillagesRuntime({
    persistence: { documents: f.storage.documents },
    resources: {},
    languageModels: { resolveForRequest: () => assert.fail("Manual edits cannot request a model") },
    logger: { debug() {}, info() {}, warn() {}, error() {}, debugOverride() {} },
    isDebugAgentsEnabled: () => false,
    getAgentConfig: async () => ({ connectionId: "" }),
  } as any);
  const app = Fastify();
  try {
    await villagesRoutes(app);
    for (const action of ["correct", "forget"]) {
      const response = await app.inject({ method: "POST", url: "/memories/" + f.id + "/" + action, payload: f.input });
      assert.equal(response.statusCode, 404, response.body);
    }
    assert.deepEqual(await f.read(), original);
    const evidence = await app.inject({ url: "/memories/inspect/" + f.id + "?characterId=aqua" });
    assert.equal(evidence.statusCode, 200, evidence.body);
    assert.equal(evidence.json().entry.text, originalText);
  } finally {
    await app.close();
    release();
    await f.close();
  }
});
