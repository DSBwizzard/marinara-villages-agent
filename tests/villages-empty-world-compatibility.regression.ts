import assert from "node:assert/strict";
import { createVillageRepository } from "../packages/villages/src/server/adapters/storage/village-repository.js";
import {
  coerceVillageState,
  defaultVillageState,
} from "../packages/villages/src/server/domain/decoding/village-codec.js";

// Reject unsupported storage even when the Village has no progress.
const unsupportedFormats = [
  ...[0, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19].map((version) => ({ version })),
  { version: 20, projects: [{ id: "old-project" }] },
  { version: 20, projects: null },
  { version: 20, projects: [], pendingDecisions: [{ id: "old-request" }] },
  { version: 20, projects: [], venues: [{ id: "legacy-worksite", constructionStatus: "worksite" }] },
  { version: 20, projects: [], backgroundPace: "off" },
];
for (const format of unsupportedFormats) {
  for (const played of [false, true]) {
    const state = {
      ...defaultVillageState(),
      ...format,
      name: "Saved draft",
      seed: "original",
      selectedLorebookIds: ["test-book"],
      setupAt: played ? "2026-10-26T12:00:00Z" : "",
    };
    const before = structuredClone(state);
    assert.throws(() => coerceVillageState(state), /Unsupported Village format/);
    assert.deepEqual(state, before);
    const { continuity: _continuity, episodes: _episodes, mailbox: _mailbox, worldPlaces: _places, ...root } = state;
    const record = {
      id: "villages-village",
      packageId: "villages",
      kind: "village",
      revision: 7,
      data: { ...root, memoryHead: null },
    };
    const saved = structuredClone(record);
    let writes = 0;
    const repository = createVillageRepository(
      () =>
        ({
          getById: async () => structuredClone(record),
          update: async () => {
            writes++;
            throw Error("Must not rewrite incompatible data");
          },
        }) as any,
    );
    await assert.rejects(() => repository.readAuthority(), /Unsupported Village format/);
    await assert.rejects(() => repository.mutateAuthority(() => {}), /Unsupported Village format/);
    assert.equal(writes, 0);
    assert.deepEqual(record, saved);
  }
}
assert.equal(coerceVillageState(undefined).version, 20);
const fresh = coerceVillageState(defaultVillageState());
assert.deepEqual(coerceVillageState(JSON.parse(JSON.stringify(fresh))), fresh);
console.log("Fresh worlds reload; incompatible setup and played worlds remain untouched.");
