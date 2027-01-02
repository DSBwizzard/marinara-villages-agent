import { venueFixture } from "./helpers/venues.fixture.js";
import Fastify from "fastify";
import assert from "node:assert/strict";
import {
  readEffectiveVillagerCard,
  readVillagerCard,
} from "../packages/villages/src/server/adapters/engine/catalog.js";
import {
  coerceVillageState,
  defaultVillageState,
} from "../packages/villages/src/server/domain/decoding/village-codec.js";
import { villageWorldScope } from "../packages/villages/src/server/domain/rules/village-identity.js";
import { agendaRevision } from "../packages/villages/src/server/domain/rules/agenda-revision.js";
import { parsePlace } from "../packages/villages/src/server/domain/rules/founding-record.js";
import { readFoundingResidentAdmissions } from "../packages/villages/src/server/domain/rules/resident-admission.js";
import { sceneryImageKey, sceneryPrompt } from "../packages/villages/src/server/domain/rules/scenery-context.js";
import {
  fitVenueWritingMessages,
  venueCardProfile,
} from "../packages/villages/src/server/domain/rules/venue-writing.js";
import { projectVillager } from "../packages/villages/src/server/domain/rules/world-snapshot.js";
import { emptySpriteManager } from "../packages/villages/src/server/domain/rules/sprite-manager-model.js";
import { createResidentCards } from "../packages/villages/src/server/features/residents/resident-card-service.js";
import { createResidentRoster } from "../packages/villages/src/server/features/residents/resident-roster-service.js";
import { registerResidentRoutes } from "../packages/villages/src/server/features/residents/routes.js";
import { capturePrivateInterior } from "../packages/villages/src/server/domain/rules/private-interior.js";
import {
  admissionLoreContext,
  EMPTY_RESIDENT_ADMISSION,
  readResidentAdmission,
  readWorldName,
  renderResidentAdmission,
} from "../packages/villages/src/shared/helpers/resident-admission.js";

assert.deepEqual(readResidentAdmission({ homeworld: " Koront ", startingSituation: " Already living here. " }), {
  homeworld: "Koront",
  startingSituation: "Already living here.",
});
for (const value of [
  null,
  [],
  {},
  { homeworld: 3, startingSituation: "" },
  { homeworld: "x".repeat(121), startingSituation: "" },
  { homeworld: "", startingSituation: false },
  { homeworld: "", startingSituation: "x".repeat(1201) },
])
  assert.equal(readResidentAdmission(value), null);
assert.equal(readWorldName(" Othiras "), "Othiras");
assert.equal(readWorldName(false), null);
assert.equal(readWorldName("x".repeat(121)), null);
assert.deepEqual({ ...readFoundingResidentAdmissions(undefined, ["buster"]).buster }, EMPTY_RESIDENT_ADMISSION);
assert.throws(() => readFoundingResidentAdmissions({ stranger: EMPTY_RESIDENT_ADMISSION }, ["buster"]), /selected/);
assert.throws(() => readFoundingResidentAdmissions({ buster: {} }, ["buster"]), /120/);
assert.equal(
  admissionLoreContext("Othiras", [{ homeworld: "Koront", startingSituation: "PRIVATE-UNRELATED" }]),
  "Othiras\nKoront",
);

const state = defaultVillageState();
state.worldName = "Othiras";
state.playerName = "Player";
let card = readVillagerCard({
  id: "buster",
  data: {
    name: "Buster",
    description: "Buster is best friends with Felix",
    extensions: {
      backstory:
        "Born in Koront. Buster currently inhabits Othiras. He arrived after exploring a Stardust facility, with minor amnesia.",
    },
  },
});
const original = structuredClone(card);
let agendas = 0,
  ties = 0;
const revisions: unknown[] = [];
const expression = { id: "e-adc201ed-e4b1-422b-8c79-4c6b09ba456d", name: "Neutral" };
const service = createResidentRoster({
  readVillageState: async () => structuredClone(state),
  mutateVillageState: async (change) => {
    change(state);
    return structuredClone(state);
  },
  findVillagerCard: async () => structuredClone(card),
  preparedSpriteManager: async (_id, revision) => {
    revisions.push(revision);
    if (revision === 99) throw Error("Sprite revision changed");
    return revision === undefined
      ? {
          ...emptySpriteManager(),
          expressions: [expression],
          assignments: [
            { expressionId: expression.id, view: "front", engineFilename: "full_neutral.png", automatic: true },
          ],
          defaultExpressionId: expression.id,
          defaultView: "front",
        }
      : null;
  },
  queueVillagerAgenda: async () => {
    agendas++;
  },
  queueStartingTies: async () => {
    ties++;
  },
  retireBackgroundResident() {},
});
await assert.rejects(service.addVillager("buster", 1, { homeworld: 3, startingSituation: "" }), /120/);
await assert.rejects(
  service.addVillager("buster", undefined, undefined, { kind: "library", scope: "b".repeat(64) }),
  /Village changed/,
);
state.foundedAt = new Date().toISOString();
await assert.rejects(
  service.addVillager("buster", undefined, undefined, { kind: "library", scope: villageWorldScope(state) }),
  /Village changed/,
);
await assert.rejects(service.addVillager("buster", 99), /Sprite revision/);
assert.equal(state.villagers.length, 0);
await service.addVillager("buster", undefined, { homeworld: " Koront ", startingSituation: " Visiting the Village. " });
assert.deepEqual(state.villagers[0].admission, { homeworld: "Koront", startingSituation: "Visiting the Village." });
assert.equal(state.villagers[0].cardSnapshot.backstory, original.backstory);
assert.deepEqual(card, original, "admission never rewrites source material");
await service.addVillager("buster", 1, { homeworld: "Another world", startingSituation: "Overwrite attempt" });
assert.equal(state.villagers.length, 1);
assert.equal(state.villagers[0].admission.homeworld, "Koront", "duplicate admission never overwrites saved context");
assert.equal(agendas, 1);
assert.equal(ties, 1);
assert.deepEqual(revisions, [99, undefined]);
const reloaded = coerceVillageState(structuredClone(state));
assert.equal(reloaded.worldName, "Othiras");
assert.deepEqual(reloaded.villagers[0].admission, state.villagers[0].admission);
const profile = venueCardProfile(readEffectiveVillagerCard(reloaded.villagers[0]));
assert.ok(profile.includes(original.backstory));
assert.match(profile, /Visiting the Village/);
assert.match(profile, /amnesia/);
assert.throws(
  () => fitVenueWritingMessages({ fitContext: () => ({ messages: [] }) } as any, [{ text: profile }], "Hello", 1000),
  /No reply was requested/,
);
const projected = projectVillager(state.villagers[0], "Buster", "", [], "", "", null);
assert.equal(reloaded.villagers[0].spriteManager?.assignments[0].automatic, true);
assert.ok(!JSON.stringify(projected).includes("Visiting the Village"));
assert.ok(!Object.hasOwn(projected, "admission"));
const before = agendaRevision(state, "buster");
state.worldName = "Othiras revised";
assert.notEqual(agendaRevision(state, "buster"), before);
const contextBefore = agendaRevision(state, "buster");
state.villagers[0].admission.startingSituation = "Settled here.";
assert.notEqual(agendaRevision(state, "buster"), contextBefore);
const venue = parsePlace(
  venueFixture({
    spaces: [{ id: "residence", description: "A doorway", image: null }],
    residentIds: ["buster"].filter((id) => typeof id === "string" && !!id),
    id: "home",
    name: "Home",
    form: "Apartment",
    description: "A doorway",
    layoutVersion: 1,
    layout: "common",
    occupancy: { residentCharacterId: "buster", playerHome: false },
    presentation: { x: 0.5, y: 0.5 },
  }),
  0,
) as any;
const zone = {
  id: "room",
  name: "Private room",
  purpose: "Rest",
  kind: "personal",
  ownerId: "buster",
  controllerIds: ["felix"],
  state: { updatedAt: "now" },
  preparation: { mode: "initial" },
} as any;
const preparationKey = capturePrivateInterior(state, venue, zone, state.setupAt).basis;
assert.ok(!preparationKey.includes("Settled here"), "private recovery keys never embed private notes");
state.villagers[0].admission.startingSituation = "Owner's revised private context.";
assert.notEqual(
  capturePrivateInterior(state, venue, zone, state.setupAt).basis,
  preparationKey,
  "the actual room owner fences generation even with a different controller",
);
const visualKey = sceneryImageKey(state, venue, state.setupAt);
state.worldName = "Another setting";
assert.notEqual(sceneryImageKey(state, venue, state.setupAt), visualKey);
const requiredNote = "START " + "a".repeat(1200) + " END";
assert.ok(
  sceneryPrompt(["A room", "A long description ".repeat(300)], ["optional ".repeat(300)], "", [requiredNote]).includes(
    requiredNote,
  ),
  "starting circumstances survive visual prompt fitting intact",
);
assert.throws(() => sceneryPrompt(["A room"], [], "", ["x".repeat(8001)]), /No image was requested/);
const refresh = createResidentCards({
  readVillageState: async () => structuredClone(state),
  mutateVillageState: async (change) => {
    change(state);
    return structuredClone(state);
  },
  buildVillageSnapshot: async () => ({}) as any,
  listVillagerCards: async () => [card],
  findVillagerCard: async () => card,
  toCatalogEntry: () => ({}) as any,
});
card = { ...card, personality: "Patient" };
await refresh.applyVillagerRefresh("buster");
assert.equal(state.villagers[0].admission.startingSituation, "Owner's revised private context.");
assert.equal(state.villagers[0].cardSnapshot.personality, "Patient");
assert.match(renderResidentAdmission("Buster", EMPTY_RESIDENT_ADMISSION), /Preserve complete source identity/);
const app = Fastify();
registerResidentRoutes(app);
assert.equal((await app.inject({ method: "POST", url: "/villagers", payload: { characterId: "a" } })).statusCode, 400);
assert.equal((await app.inject({ method: "POST", url: "/villagers/background/draft", payload: {} })).statusCode, 404);
await app.close();
console.log(
  "Source-preserving admission: validation, no history rewriting, persistence, required context, private projections, refresh, revisions and directional source relationships passed.",
);
