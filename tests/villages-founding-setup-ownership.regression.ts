import { venueFixture } from "./helpers/venues.fixture.js";
import { EMPTY_RESIDENT_ADMISSION } from "../packages/villages/src/shared/helpers/resident-admission.js";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { registerFoundingRoutes } from "../packages/villages/src/server/features/founding/routes.js";
import {
  createActivationScope,
  activationScope,
} from "../packages/villages/src/server/adapters/engine/activation-scope.js";
import { readVillagerCard } from "../packages/villages/src/server/adapters/engine/catalog.js";
import { defaultVillageState } from "../packages/villages/src/server/domain/decoding/village-codec.js";
import type { VillageSnapshot, VillageState } from "../packages/villages/src/server/domain/models/world.js";
import { DEFAULT_TOWN_MAP_VIEW } from "../packages/villages/src/server/domain/rules/prompt-preset.js";
import { projectZoneDetails } from "../packages/villages/src/server/domain/rules/project-room-edits.js";
import { observableRoomDescription } from "../packages/villages/src/server/domain/rules/zone-picture.js";
import { emptySpriteManager } from "../packages/villages/src/server/domain/rules/sprite-manager-model.js";
import { createFoundingSetup } from "../packages/villages/src/server/features/founding/founding-setup-service.js";
import {
  configureFoundingSetup,
  runVillageSetup,
  draftVenueDescriptions,
} from "../packages/villages/src/server/features/founding/founding-setup.js";

function deferred() {
  return Promise.withResolvers<void>();
}
function input(name: string) {
  return {
    name,
    worldName: "same-world",
    foundingResidentAdmissions: Object.fromEntries(
      ["same"].map((id) => [id, { homeworld: "Othiras", startingSituation: "Already living here." }]),
    ),
    setting: "An observatory village",
    townMapImage: "test-map",
    openingVenueId: "hall",
    worldRules: "",
    circumstances: [],
    playerPersonaId: "player",
    foundingCharacterIds: ["same"],
    venues: ["player", "same", "hall", "garden"].map((id, index) => {
      const venue = venueFixture({
        residentIds: [id === "same" ? id : null].filter((id) => typeof id === "string" && !!id),
        id,
        name: `${name} ${id}`,
        form: "A room",
        description: "A welcoming doorway",
        category: ["hall", "garden"].includes(id) ? "public-center" : "house",
        layoutVersion: 1,
        layout: id === "same" ? "both" : "common",
        spaces: [
          {
            id: "common:base",
            name: "Shared room",
            purpose: "Conversation",
            description: "A table",
            overview: "A place for the household to gather.",
          },
        ],
        privateSpaces:
          id === "same"
            ? [
                {
                  id: "private:same",
                  name: "Private room",
                  purpose: "Rest",
                  description: "A narrow oak bed",
                  overview: "The astronomer’s sleeping quarters.",
                  ownerId: "same",
                },
              ]
            : [],
        occupancy: { playerHome: id === "player", residentCharacterId: id === "same" ? id : null, homeKind: null },
        presentation: { x: 0.2 + index * 0.2, y: 0.5 },
      });
      if (["hall", "garden"].includes(id)) venue.access!.managerIds = [];
      if (id === "hall")
        venue.zones!.find((zone) => zone.id === "exterior")!.overview = "The approach inside the arcade.";
      return venue;
    }),
  };
}
function fixture(name: string) {
  const state = defaultVillageState();
  const card = readVillagerCard({ id: "same", comment: "", data: { name, description: `Private card ${name}` } });
  const calls: string[] = [],
    owners: unknown[] = [],
    attempts: VillageState[] = [],
    contexts: unknown[] = [];
  const entered = deferred(),
    gate = deferred();
  let pause = false,
    retry: ((state: VillageState) => void) | undefined,
    failure: Error | undefined;
  const note = (call: string) => {
    calls.push(call);
    owners.push(activationScope());
  };
  const service = createFoundingSetup({
    async peekVillageAuthority() {
      note("peek");
      if (pause) {
        pause = false;
        entered.resolve();
        await gate.promise;
        owners.push(activationScope());
      }
      return structuredClone(state);
    },
    async readVillageState() {
      note("read");
      return structuredClone(state);
    },
    async mutateVillageState(update) {
      note("mutate");
      const first = structuredClone(state);
      update(first);
      attempts.push(first);
      if (retry) {
        retry(state);
        retry = undefined;
        const second = structuredClone(state);
        update(second);
        attempts.push(second);
        Object.assign(state, second);
      } else Object.assign(state, first);
      return structuredClone(state);
    },
    async buildVillageSnapshot() {
      note("snapshot");
      return { village: { name: state.name, timeZone: state.timeZone } } as VillageSnapshot;
    },
    async prepareVillageMap(value) {
      note("map");
      assert.equal(value.image, "test-map");
      return {
        id: value.id,
        name: value.name,
        artwork: { ref: "global-gallery:map", id: "map", url: "/map.png" },
        width: 1440,
        height: 900,
        view: DEFAULT_TOWN_MAP_VIEW,
        revision: 1,
      };
    },
    async readVillageConnectionSettings() {
      note("connections");
      return {
        systemConnectionId: "talk",
        narrationConnectionId: "talk",
        imageConnectionId: "__villages_image_disabled__",
      };
    },
    async validateVillageSetupConnections() {
      note("validate-connections");
      if (failure) throw failure;
    },
    async readLinkedPersona(id) {
      note("persona:" + id);
      return { id: "player", name: `${name} player`, identity: `Private Persona ${name}` };
    },
    async listVillagerCards() {
      note("cards");
      return [structuredClone(card)];
    },
    async preparedSpriteManager(id, revision) {
      note("sprites:" + id);
      assert(
        !state.villagers.some((resident) => resident.characterId === id),
        "Existing residents retain their sprites.",
      );
      assert.equal(revision, undefined, "Automatic appearance needs no acknowledged draft");
      const expression = { id: "e-adc201ed-e4b1-422b-8c79-4c6b09ba456d", name: "Neutral" };
      return {
        ...emptySpriteManager(),
        expressions: [expression],
        assignments: [
          { expressionId: expression.id, view: "front", engineFilename: "full_neutral.png", automatic: true },
        ],
        defaultExpressionId: expression.id,
        defaultView: "front",
      };
    },
    async prepareFoundedVillage() {
      note("prepare");
      assert.equal(state.villagers.length, 1);
      assert(state.setupAt);
    },
    queueMicrotask(work) {
      note("schedule");
      globalThis.queueMicrotask(work);
    },
    async readVillageLore(...args) {
      note("lore");
      contexts.push(args);
      return [`Private lore ${name}`];
    },
    async draftVillageVenueDescriptions(...args) {
      note("descriptions");
      contexts.push(args);
      return { hall: `${name} description` };
    },
  });
  assert.deepEqual(calls, [], "Setup construction performs no validation, library reads, generation or preparation.");
  return {
    state,
    card,
    service,
    calls,
    owners,
    attempts,
    contexts,
    entered,
    gate,
    pause() {
      pause = true;
    },
    retryWith(change: (state: VillageState) => void) {
      retry = change;
    },
    failWith(error: Error) {
      failure = error;
    },
  };
}

// Exercise the real HTTP entry and setup coordinator with provider-free ports.
for (const invalid of ["missing-purpose", "layout-mismatch"]) {
  const api = fixture(invalid),
    payload = input(invalid);
  if (invalid === "layout-mismatch") payload.venues[0]!.spaces = [];
  if (invalid === "missing-purpose") payload.venues[0]!.spaces[0]!.purpose = "";
  const dispose = configureFoundingSetup(api.service),
    server = Fastify();
  registerFoundingRoutes(server);
  try {
    const response = await server.inject({ method: "POST", url: "/setup", payload });
    assert.equal(response.statusCode, 400, invalid);
    assert.ok(response.json().error, "HTTP validation explains the rejected template");
    assert.ok(
      !api.calls.some((call) => ["mutate", "propose", "names", "descriptions", "prepare", "schedule"].includes(call)),
      "Invalid initial templates cause no model work or world writes",
    );
    assert.equal(api.state.setupAt, "");
  } finally {
    dispose();
    await server.close();
  }
}
// Founding rejects homes without sleeping destinations and a Community without usable common space.
{
  const api = fixture("Entrance-only"),
    server = Fastify();
  const dispose = configureFoundingSetup(api.service);
  registerFoundingRoutes(server);
  try {
    const payload = input("Entrance-only");
    for (const venue of payload.venues) Object.assign(venue, { layout: "exterior", spaces: [], privateSpaces: [] });
    const response = await server.inject({ method: "POST", url: "/setup", payload });
    assert.equal(response.statusCode, 400, response.body);
    assert.equal(api.state.setupAt, "");
    assert.ok(
      !api.calls.some((call) => ["propose", "names", "descriptions"].includes(call)),
      "founding does not regenerate edited templates",
    );
  } finally {
    dispose();
    await server.close();
  }
}
// Exercise timezone selection through the HTTP adapter, including durable first-save semantics.
{
  const api = fixture("Timezone"),
    server = Fastify();
  const dispose = configureFoundingSetup(api.service);
  registerFoundingRoutes(server);
  try {
    const payload = { ...input("Timezone"), timeZone: "Asia/Tokyo" };
    const invalid = await server.inject({
      method: "POST",
      url: "/setup",
      payload: { ...payload, timeZone: "Not/A_Zone" },
    });
    assert.equal(invalid.statusCode, 400);
    assert.equal(api.calls.includes("mutate"), false, "Invalid timezone is rejected before saved-world changes");
    const saved = await server.inject({ method: "POST", url: "/setup", payload });
    assert.equal(saved.statusCode, 200, saved.body);
    assert.equal(saved.json().village.timeZone, "Asia/Tokyo");
    assert.equal(api.state.timeZone, "Asia/Tokyo", "The selected timezone reaches durable setup state");
    const before = structuredClone(api.state);
    const changed = await server.inject({
      method: "POST",
      url: "/setup",
      payload: { ...payload, timeZone: "America/Los_Angeles" },
    });
    assert.equal(changed.statusCode, 409);
    assert.deepEqual(api.state, before, "A second setup cannot change an existing world");
    const { timeZone: _timeZone, foundingResidentAdmissions: _admissions, ...legacyPayload } = payload;
    const legacy = await server.inject({ method: "POST", url: "/setup", payload: legacyPayload });
    assert.equal(legacy.statusCode, 409, legacy.body);
    assert.deepEqual(api.state, before, "Omitting founding fields cannot reopen setup");
  } finally {
    dispose();
    await server.close();
  }
}

{
  const api = fixture("Starting location"),
    server = Fastify();
  const dispose = configureFoundingSetup(api.service);
  registerFoundingRoutes(server);
  try {
    for (const startingLocationName of ["", "  ", "x".repeat(81), 42, null]) {
      const response = await server.inject({
        method: "POST",
        url: "/setup",
        payload: { ...input("Willowmere"), startingLocationName },
      });
      assert.equal(response.statusCode, 400, response.body);
      assert.equal(api.calls.includes("map"), false, "Invalid location names cannot upload artwork");
      assert.equal(api.calls.includes("mutate"), false, "Invalid location names cannot change saved state");
    }
    const missingDescription = await server.inject({
      method: "POST",
      url: "/setup",
      payload: { ...input("Willowmere"), startingLocationName: "Old Harbour", setting: "" },
    });
    assert.equal(missingDescription.statusCode, 400, missingDescription.body);
    assert.equal(api.calls.includes("map"), false);
    assert.equal(api.calls.includes("mutate"), false);
    const response = await server.inject({
      method: "POST",
      url: "/setup",
      payload: { ...input("Willowmere"), startingLocationName: "  Old Harbour  " },
    });
    assert.equal(response.statusCode, 200, response.body);
    assert.equal(api.state.name, "Willowmere");
    assert.equal(api.state.maps[0].name, "Old Harbour");
    assert.ok(api.state.venues.every((venue) => venue.presentation.mapId === api.state.maps[0].id));
  } finally {
    dispose();
    await server.close();
  }
}

const direct = fixture("Direct");
for (const [roll, expected] of [
  [0, "hall"],
  [0.999999, "garden"],
] as const) {
  const automatic = fixture("Automatic opening");
  automatic.state.seed = "opening-selection";
  automatic.retryWith(() => {});
  const originalRandom = Math.random;
  let rolls = 0;
  Math.random = () => {
    rolls++;
    return rolls === 1 ? roll : 1 - roll;
  };
  try {
    await automatic.service.runVillageSetup(input("Automatic opening"));
    assert.equal(automatic.state.opening?.openingVenueId, expected);
    const rollsAfterSetup = rolls;
    assert.equal(automatic.attempts[0]!.opening?.openingVenueId, expected);
    assert.equal(automatic.attempts[1]!.opening?.openingVenueId, expected, "A save retry retains the same host");
    await assert.rejects(automatic.service.runVillageSetup(input("Automatic opening")), /already founded/);
    assert.equal(rolls, rollsAfterSetup, "A replay does not reroll the saved opening");
    assert.equal(automatic.state.opening?.openingVenueId, expected);
  } finally {
    Math.random = originalRandom;
  }
}
for (const setting of ["A farm", "An abandoned farm"]) {
  const everyday = fixture("Everyday");
  const payload = { ...input("Everyday"), setting };
  await everyday.service.runVillageSetup(payload);
  assert.equal(everyday.state.setting, setting);
  assert.equal(Object.hasOwn(everyday.state, "foundingHistory"), false);
  assert.equal(everyday.state.opening?.stage, "gathering", "the tutorial is unchanged");
}
const noChangesFixture = fixture("No changes");
const noChangesInput = { ...input("No changes"), foundingResidentAdmissions: undefined, worldName: undefined };
await noChangesFixture.service.runVillageSetup(noChangesInput);
assert.deepEqual(noChangesFixture.state.villagers[0].admission, EMPTY_RESIDENT_ADMISSION);
const invalid = { ...input("Invalid"), foundingResidentAdmissions: { stranger: EMPTY_RESIDENT_ADMISSION } };
await assert.rejects(direct.service.runVillageSetup(invalid), /selected/);
const result = await direct.service.runVillageSetup(input("Direct"));
assert.equal(result.village.name, "Direct");
assert.equal(direct.state.maps[0].name, "Direct", "Older setup callers retain the original map name");
assert.equal(direct.state.playerPersonaIdentity, "Private Persona Direct");
assert.equal(direct.state.villagers[0]!.cardSnapshot.description, "Private card Direct");
assert.equal(direct.state.villagers[0]!.spriteManager?.assignments[0].automatic, true);
assert.equal(direct.state.villagers[0]!.agenda!.personalizationPending, true);
assert.equal(direct.state.foundingPreparation!.status, "pending");
assert.equal(direct.state.venues.length, 4);
const hall = direct.state.venues.find((venue) => venue.id === "hall")!;
const entrance = hall.zones!.find((zone) => zone.id === "exterior")!;
assert.equal(entrance.overview, undefined);
assert.equal(entrance.observed?.description, "The approach inside the arcade.\n\nA welcoming doorway");
assert.deepEqual(projectZoneDetails(direct.state, hall, entrance.id, direct.state.setupAt).details, [
  "The approach inside the arcade.",
  "A welcoming doorway",
]);
const shared = hall.zones!.find((zone) => zone.id === "common:base")!;
assert.equal(shared.overview, undefined);
assert.equal(shared.observed?.description, "A place for the household to gather.\n\nA table");
assert.deepEqual(projectZoneDetails(direct.state, hall, shared.id, direct.state.setupAt).details, [
  "A place for the household to gather.",
  "A table",
]);
assert.equal(
  direct.state.venues.find((venue) => venue.id === "same")!.zones!.find((zone) => zone.id === "private:same")!
    .description,
  "The astronomer’s sleeping quarters.\n\nA narrow oak bed",
);
assert.equal(
  observableRoomDescription(direct.state, "same", "private:same", direct.state.setupAt),
  "The astronomer’s sleeping quarters.\n\nA narrow oak bed",
);
assert.equal(
  observableRoomDescription(direct.state, "same", "common:base", direct.state.setupAt),
  "A place for the household to gather.\n\nA table",
);
assert(direct.calls.indexOf("validate-connections") < direct.calls.indexOf("persona:player"));
assert(direct.calls.indexOf("cards") < direct.calls.indexOf("mutate"));
assert.equal(direct.calls.filter((call) => call === "mutate").length, 2);
assert.equal(direct.calls.filter((call) => call === "schedule").length, 1);
assert.equal(direct.calls.filter((call) => call === "prepare").length, 1);
assert(!direct.calls.includes("propose"));
const saved = structuredClone(direct.state);
const callsBeforeReopening = direct.calls.length;
await assert.rejects(
  direct.service.runVillageSetup({ ...input("Direct"), worldRules: "Changed standing rules" }),
  /already founded/,
);
assert.deepEqual(direct.state, saved);
await assert.rejects(
  direct.service.runVillageSetup({
    ...input("Direct"),
    foundingResidentAdmissions: undefined,
    foundingSpriteRevisions: { same: -1 },
  }),
  /already founded/,
);
assert.deepEqual(direct.state, saved);
assert.deepEqual(direct.calls.slice(callsBeforeReopening), ["peek", "peek"], "Rejected setup has no side effects");

const suggestions = fixture("Suggestions");
assert.deepEqual(
  await suggestions.service.draftVenueDescriptions({
    setting: "Observatory",
    selectedLorebookIds: ["book"],
    venues: [{ id: "hall", name: "Hall" }],
  }),
  { descriptions: { hall: "Suggestions description" } },
);
assert(!suggestions.calls.includes("mutate"));
assert.equal(suggestions.calls.filter((call) => call === "descriptions").length, 1);
assert(JSON.stringify(suggestions.contexts).includes("Private lore Suggestions"));
const changed = fixture("Changed");
changed.retryWith((state) => {
  state.setupAt = "concurrent-founded";
  state.name = "Concurrent village";
});
await assert.rejects(changed.service.runVillageSetup(input("Changed")), /changed during setup/);
assert(changed.attempts[0]!.setupAt);
assert.equal(changed.state.name, "Concurrent village");
assert.equal(changed.state.villagers.length, 0);
assert(!changed.calls.includes("schedule"));
const failed = fixture("Failed"),
  failure = Error("Connection validation unavailable");
failed.failWith(failure);
await assert.rejects(failed.service.runVillageSetup(input("Failed")), (error) => error === failure);
assert(!failed.calls.includes("persona:player"));
assert(!failed.calls.includes("mutate"));

const a = createActivationScope(),
  b = createActivationScope();
const original = fixture("Original"),
  current = fixture("Current");
const releaseA = a.run(() => configureFoundingSetup(original.service)),
  releaseB = b.run(() => configureFoundingSetup(current.service));

original.pause();
const pending = a.run(() => runVillageSetup(input("Original")));
await original.entered.promise;

await b.run(() => runVillageSetup(input("Current")));
original.gate.resolve();
assert.equal((await pending).village.name, "Original");
assert.equal(original.state.playerPersonaIdentity, "Private Persona Original");
assert.equal(current.state.playerPersonaIdentity, "Private Persona Current");
assert(original.owners.every((owner) => owner === a));
assert(current.owners.every((owner) => owner === b));
assert(original.calls.includes("prepare"));
assert(current.calls.includes("prepare"));
b.run(() => a.run(releaseA));
a.dispose();

await b.run(async () =>
  assert.deepEqual(
    await draftVenueDescriptions({
      setting: "Observatory",
      venues: [{ id: "hall", name: "Hall" }],
    }),
    { descriptions: { hall: "Current description" } },
  ),
);
const missing = createActivationScope();
await b.run(() =>
  assert.rejects(
    missing.run(() => runVillageSetup(input("Missing"))),
    /not configured/,
  ),
);
b.run(() => b.run(releaseB));
b.dispose();

await assert.rejects(
  b.run(() => draftVenueDescriptions({ setting: "Observatory", venues: [{ id: "hall", name: "Hall" }] })),
  /not configured/,
);
console.log(
  "Founding setup ownership: inert explicit connections, first save/preparation order, read-only scoped generation, locks/save retries and originating microtasks passed (mocked storage/library/generation/preparation).",
);
