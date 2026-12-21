import { villageFixtureDocuments } from "./helpers/village-storage.fixture.js";
import assert from "node:assert/strict";
import Fastify from "fastify";
import {
  defaultVillageState,
  coerceVillageState,
} from "../packages/villages/src/server/domain/decoding/village-codec.js";
import type { VillageState, VillageSnapshot } from "../packages/villages/src/server/domain/models/world.js";
import { venueDraftFixture as venueDraft } from "./helpers/venues.fixture.js";
import { createActivationScope } from "../packages/villages/src/server/adapters/engine/activation-scope.js";
import {
  createVillageSettings,
  type VillageSettingsPorts,
} from "../packages/villages/src/server/features/settings/village-settings-service.js";
import {
  configureVillageSettings,
  villageSettings,
  setVillagePlayer,
  setVillageName,
} from "../packages/villages/src/server/features/settings/village-settings.js";
import { configureVillagesRuntime } from "../packages/villages/src/server/entry/runtime.js";
import { registerVillageSettingsRoutes } from "../packages/villages/src/server/features/settings/routes.js";

function deferred() {
  return Promise.withResolvers<void>();
}
const hall = () => venueDraft({ name: "Hall", description: "A public meeting place" }, null);
function fixture(name: string) {
  let state = defaultVillageState();
  state.name = name;
  state.venues = [hall()];
  const events: string[] = [],
    warnings: string[] = [];
  let retry: ((state: VillageState) => void) | undefined;
  let bootstrapFailure = false;
  let personaReads = 0,
    bootstrapCalls = 0;
  const ports: VillageSettingsPorts = {
    async mutateVillageState(update) {
      events.push("mutate");
      update(structuredClone(state));
      retry?.(state);
      retry = undefined;
      const next = structuredClone(state);
      update(next);
      state = next;
      return structuredClone(state);
    },
    async buildVillageSnapshot() {
      events.push("snapshot");
      return {
        village: { name: state.name },
        settings: { sendOnEnter: state.sendOnEnter, backgroundPace: state.backgroundPace },
      } as VillageSnapshot;
    },
    async readLinkedPersona(id) {
      personaReads++;
      events.push("persona");
      if (id !== "same-persona") throw new Error("Choose a Persona");
      return { id: "same-persona", name, identity: `private identity ${name}` };
    },
    async runVillageBootstrap() {
      bootstrapCalls++;
      events.push("bootstrap");
      assert(state.setting.length > 0, "bootstrap follows the saved setting");
      if (bootstrapFailure) throw new Error("provider unavailable");
      return ports.buildVillageSnapshot();
    },
    villagesLogger: () => ({
      warn: (_message, ...args) => {
        warnings.push(String(args[0]));
      },
    }),
  };
  const service = createVillageSettings(ports);
  assert.deepEqual(events, [], "factory construction performs no reads, writes or model calls");
  return {
    ports,
    service,
    events,
    warnings,
    get state() {
      return state;
    },
    get personaReads() {
      return personaReads;
    },
    get bootstrapCalls() {
      return bootstrapCalls;
    },
    retryWith(fn: (state: VillageState) => void) {
      retry = fn;
    },
    failBootstrap() {
      bootstrapFailure = true;
    },
  };
}

async function main() {
  const a = fixture("A"),
    b = fixture("B");
  const paused = fixture("Paused");
  paused.state.returnCatchup = {
    batch: { id: "paused-return", status: "failed", opportunityLimit: 1, budgetDate: "2026-11-12" },
  };
  let schedulerWakes = 0;
  const pace = createVillageSettings({ ...paused.ports, activityChanged: () => schedulerWakes++ });
  await pace.setVillageBackgroundPace("quiet");
  assert.equal(schedulerWakes, 0, "changing Pace while paused does not wake the scheduler");
  paused.retryWith((state) => {
    state.returnCatchup!.batch!.status = "running";
  });
  await assert.rejects(pace.setVillageBackgroundPace("lively"), /Wait for Village catch-up/);
  assert.equal(paused.state.backgroundPace, "quiet", "a concurrent Retry keeps its admitted Pace");
  assert.equal(schedulerWakes, 0);

  await a.service.setVillageName("  New name  ");
  await a.service.setVillageLoreSettings([" book ", "book"], 800);
  await a.service.setVillageBackgroundPace("quiet");
  await a.service.setVillageSendOnEnter(true);
  await a.service.setVillageSpriteCardFlipEnabled(true);
  await a.service.setVillageCharacterSpeechColors(false);
  assert.equal(coerceVillageState(a.state).mapTintEnabled, true);
  await a.service.setMapTintEnabled(false);
  assert.equal(coerceVillageState(JSON.parse(JSON.stringify(a.state))).mapTintEnabled, false);
  assert.equal(coerceVillageState(a.state).lorebookChipsEnabled, true);
  await a.service.setLorebookChipsEnabled(false);
  assert.equal(coerceVillageState(a.state).lorebookChipsEnabled, false);
  await a.service.setLorebookChipsEnabled(true);
  assert.equal(coerceVillageState(a.state).lorebookChipsEnabled, true);
  await assert.rejects(a.service.setLorebookChipsEnabled("false"), /on or off/);
  assert.equal(a.state.lorebookChipsEnabled, true);
  for (const appearance of ["auto", "day", "night"] as const) {
    await a.service.setMenuAppearance(appearance);
    assert.equal(a.state.menuAppearance, appearance);
    assert.equal(coerceVillageState(JSON.parse(JSON.stringify(a.state))).menuAppearance, appearance);
  }
  assert.equal(coerceVillageState({ ...a.state, menuAppearance: undefined }).menuAppearance, "auto");
  await a.service.setVillagePlayer({ personaId: "same-persona" });
  await a.service.setScenerySettings({
    sceneryArtStyle: "watercolor",
    personalizeVenueImagesByDefault: true,
    useVisualLoreByDefault: false,
  });
  assert.equal(a.state.name, "New name");
  assert.deepEqual(a.state.selectedLorebookIds, ["book"]);
  assert.equal(a.state.loreTokenBudget, 800);
  assert.equal(a.state.playerPersonaIdentity, "private identity A");
  assert.equal(a.personaReads, 1, "Persona lookup is not repeated by CAS retry");
  assert.equal(a.state.playerPersonaMissing, false);
  assert.equal(a.state.sceneryArtStyle, "watercolor");
  assert.equal(b.state.name, "B");
  assert.equal(a.bootstrapCalls, 0);
  for (const invalid of [
    () => a.service.setVillageName(""),
    () => a.service.setVillageBackgroundPace("normal"),
    () => a.service.setVillageSendOnEnter("true"),
    () => a.service.setVillageSpriteCardFlipEnabled(1),
    () => a.service.setVillageCharacterSpeechColors(null),
    () => a.service.setMenuAppearance("dusk"),
    () => a.service.setMapTintEnabled("false"),
    () => a.service.setVillageLoreSettings([""], 800),
    () => a.service.setVillageLoreSettings(undefined, -1),
  ]) {
    const before = structuredClone(a.state);
    await assert.rejects(invalid);
    assert.deepEqual(a.state, before);
  }
  await a.service.setVillageLoreSettings(undefined, 0);
  assert.equal(a.state.loreTokenBudget, 0);
  assert.deepEqual(a.state.selectedLorebookIds, ["book"], "zero budget retains the selected books");
  await a.service.setVillageLoreSettings(undefined, 10);
  assert.equal(a.state.loreTokenBudget, 10);
  const originalStyle = a.state.sceneryArtStyle;
  await assert.rejects(() =>
    a.service.setScenerySettings({ sceneryArtStyle: "ink", personalizeVenueImagesByDefault: "invalid" }),
  );
  assert.equal(a.state.sceneryArtStyle, originalStyle, "invalid multi-field mutation publishes no partial state");

  const loreOnly = fixture("Lore only");
  loreOnly.state.venues = [];
  loreOnly.state.setting = "A saved world";
  loreOnly.state.playerPersonaId = "saved-persona";
  loreOnly.state.narrationStyle.tense = "past";
  await loreOnly.service.setVillageLoreSettings(["book"], 800);
  assert.equal(loreOnly.state.setting, "A saved world");
  assert.equal(loreOnly.state.playerPersonaId, "saved-persona");
  assert.equal(loreOnly.state.narrationStyle.tense, "past");
  assert.equal(loreOnly.bootstrapCalls, 0, "saving Lorebooks does not bootstrap an empty world");
  assert.equal(loreOnly.personaReads, 0, "saving Lorebooks does not resolve or replace the Persona");

  const scopeA = createActivationScope(),
    scopeB = createActivationScope();
  const gate = deferred(),
    entered = deferred();
  const originalPersona = a.ports.readLinkedPersona;
  // Factories capture connector functions at construction, so create the paused owner after replacing its port.
  a.ports.readLinkedPersona = async (id) => {
    entered.resolve();
    await gate.promise;
    return originalPersona(id);
  };
  const ownerA = createVillageSettings(a.ports);
  const releaseA = scopeA.run(() => configureVillageSettings(ownerA));
  const releaseB = scopeB.run(() => configureVillageSettings(b.service));

  const pending = scopeA.run(() => setVillagePlayer({ personaId: "same-persona" }));
  await entered.promise;

  await scopeB.run(() => setVillagePlayer({ personaId: "same-persona" }));
  gate.resolve();
  const savedA = await pending;
  assert.equal(savedA.village.name, "New name");
  assert.equal(a.state.playerPersonaIdentity, "private identity A");
  assert.equal(b.state.playerPersonaIdentity, "private identity B");
  scopeB.run(() => releaseA());

  await scopeB.run(() => setVillageName("Current B"));
  assert.equal(b.state.name, "Current B");
  scopeB.run(() => assert.throws(() => scopeA.run(() => setVillageName("released")), /not configured/));
  const missing = createActivationScope();
  scopeB.run(() => assert.throws(() => missing.run(villageSettings), /not configured/));
  scopeB.dispose();
  scopeB.run(() => assert.throws(() => scopeB.run(villageSettings), /not configured/));
  scopeB.run(() => releaseB());

  scopeA.dispose();
  missing.dispose();
  assert.throws(villageSettings, /not configured/);

  // Actual route handler with assembled adapters; provider-free document/resource stubs.
  const routed = fixture("Route"),
    rows = new Map<string, any>();
  const documents = {
    async getById(_package: string, id: string) {
      return structuredClone(rows.get(id) ?? null);
    },
    async list() {
      return [];
    },
    async create(input: any) {
      const row = { ...structuredClone(input), revision: 1 };
      rows.set(input.id, row);
      return structuredClone(row);
    },
    async update(input: any) {
      const row = rows.get(input.id);
      if (row?.revision !== input.expectedRevision) return null;
      const next = { ...row, ...structuredClone(input), revision: row.revision + 1 };
      rows.set(input.id, next);
      return structuredClone(next);
    },
  };
  const releaseRuntime = configureVillagesRuntime({
    persistence: { documents: villageFixtureDocuments(documents) },
    resources: { listCharacters: async () => [] },
    logger: { debug() {}, info() {}, warn() {}, error() {}, debugOverride() {} },
    isDebugAgentsEnabled: () => false,
  } as any);
  const releaseSettings = configureVillageSettings(routed.service);
  const app = Fastify();
  try {
    registerVillageSettingsRoutes(app);
    const response = await app.inject({
      method: "PATCH",
      url: "/settings",
      payload: {
        name: "Routed name",
        backgroundPace: "balanced",
        sendOnEnter: true,
        characterSpeechColors: true,
      },
    });
    assert.equal(response.statusCode, 200, response.body);
    assert.equal(response.json().village.name, "Routed name");
    assert.equal(routed.state.sendOnEnter, true);
    assert.equal(routed.bootstrapCalls, 0);
    assert.deepEqual(
      routed.events.filter((event) => event === "mutate" || event === "snapshot"),
      Array.from({ length: 4 }, () => ["mutate", "snapshot"]).flat(),
    );
    const rejected = await app.inject({ method: "PATCH", url: "/settings", payload: { sendOnEnter: "true" } });
    assert.equal(rejected.statusCode, 400);
  } finally {
    await app.close();
    releaseSettings();
    releaseRuntime();
  }
  console.log(
    "Settings owners retain CAS validation, deliberate bootstrap admission, Persona privacy and route dispatch across activation replacement.",
  );
}
await main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
