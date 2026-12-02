import assert from "node:assert/strict";
import {
  coerceVillageState,
  defaultVillageState,
} from "../packages/villages/src/server/domain/decoding/village-codec.js";
import {
  assertCanAddVillageVenue,
  assertVillageVenueCapacity,
  villageVenueLimit,
} from "../packages/villages/src/server/domain/rules/venue-capacity.js";
import { configureVillagesRuntime } from "../packages/villages/src/server/entry/runtime.js";
import { captureReturnContext } from "../packages/villages/src/server/domain/rules/return-catchup-capture.js";
import { setVillageName } from "../packages/villages/src/server/features/settings/village-settings.js";
import { mutateVillageState, readVillageState } from "../packages/villages/src/server/features/world/village-store.js";
import { resetVillage } from "../packages/villages/src/server/features/world/village.js";
import { venue as currentVenue } from "./fixtures/villages-resident-world.fixture.js";
import { villageFixtureDocuments } from "./helpers/village-storage.fixture.js";

async function main() {
  const venue = (index: number) => ({ ...currentVenue("venue-" + index, "residence"), residentIds: [] });
  const fresh = defaultVillageState();
  fresh.setupAt = fresh.foundedAt = "2026-10-23T12:00:00.000Z";
  assert.equal(villageVenueLimit(fresh), 16);
  fresh.venues = Array.from({ length: 15 }, (_, i) => venue(i));
  assert.doesNotThrow(() => assertCanAddVillageVenue(fresh));
  fresh.venues.push(venue(15));
  assert.throws(() => assertCanAddVillageVenue(fresh), /maximum 16 total/);
  assert.throws(() => assertVillageVenueCapacity(fresh, [...fresh.venues, venue(16)]), /maximum 16/);
  for (const incompatible of [0, 1, 2, 3, 17, undefined])
    assert.throws(
      () => coerceVillageState({ ...defaultVillageState(), ...fresh, version: incompatible }),
      /Unsupported Village format/,
    );
  assert.equal(coerceVillageState(null).version, 20);
  const records = new Map<string, any>();
  const proposedNames = ["Shared room"];
  const documents = {
    async getById(_package: string, id: string) {
      return records.get(id) ?? null;
    },
    async list(_package: string, kind: string) {
      return [...records.values()].filter((row) => row.kind === kind);
    },
    async create(input: any) {
      const row = { ...input, revision: 1 };
      records.set(input.id, row);
      return row;
    },
    async update(input: any) {
      const prior = records.get(input.id);
      if (prior?.revision !== input.expectedRevision) return null;
      const row = { ...prior, ...input, revision: prior.revision + 1 };
      records.set(input.id, row);
      return row;
    },
    async remove(_package: string, id: string) {
      return records.delete(id);
    },
  };
  const release = configureVillagesRuntime({
    persistence: { documents: villageFixtureDocuments(documents) },
    resources: { listCharacters: async () => [], listPersonas: async () => [] },
    getAgentConfig: async () => ({ connectionId: "capacity-fixture" }),
    isDebugAgentsEnabled: () => false,
    languageModels: {
      resolveForRequest: async () => ({
        connectionId: "capacity-fixture",
        model: "fixture",
        maxOutputTokens: 2000,
        fitContext: (messages: unknown[]) => ({ messages, maxTokens: 2000 }),
        chatComplete: async () => ({
          content: JSON.stringify({ venues: proposedNames.map((name) => ({ name })) }),
          finishReason: "stop",
        }),
      }),
    },
    logger: { info() {}, debug() {}, warn() {}, error() {}, debugOverride() {} },
  } as any);

  try {
    const incompatible = { ...fresh, version: 17 };
    records.set("villages-village", {
      id: "villages-village",
      packageId: "villages",
      kind: "village",
      data: incompatible,
      revision: 7,
    });
    await assert.rejects(readVillageState({ memories: true }), /Unsupported Village format/);
    await assert.rejects(setVillageName("Unadmitted edit"), /Unsupported Village format/);
    assert.equal(records.get("villages-village").revision, 7);
    assert.deepEqual(records.get("villages-village").data, incompatible, "rejected data is never rewritten");
    records.delete("villages-village");
    assert.equal((await readVillageState({ memories: true })).version, 20);
    await mutateVillageState(
      (state) => {
        state.seed = "previous-world";
        state.setupAt = state.foundedAt = "2026-10-23T12:00:00.000Z";
        state.returnCatchup = { capture: captureReturnContext(state, new Date(state.setupAt)) };
      },
      { memories: true },
    );
    assert.ok((await readVillageState({ memories: true })).returnCatchup?.capture);
    const reset = await resetVillage();
    assert.equal(reset.settings.maxPlaces, 16);
    await mutateVillageState(
      (state) => {
        state.setupAt = state.foundedAt;
      },
      { memories: true },
    );
    assert.equal((await readVillageState({ memories: true })).returnCatchup, undefined);
  } finally {
    release();
  }
  console.log("Villages current capacity: Venue limits, fresh saves and bootstrap passed");
}
await main();
