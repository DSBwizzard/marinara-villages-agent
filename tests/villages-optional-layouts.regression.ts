import { sharedVenuesFixture } from "./helpers/venues.fixture.js";
import { defaultVillageFixture as defaultVillageState } from "./helpers/venues.fixture.js";
import { unwrittenVillageAgenda } from "../packages/villages/src/server/domain/rules/agenda-plan.js";
import assert from "node:assert/strict";
import { coerceVillageState } from "../packages/villages/src/server/domain/decoding/village-codec.js";
import { parsePlace } from "../packages/villages/src/server/domain/rules/founding-record.js";
import { initializeVenueAccess } from "../packages/villages/src/server/domain/rules/venue-access.js";
import {
  assertResidencePrivateDestination,
  readBaseVenueLayout,
} from "../packages/villages/src/server/domain/rules/venue-layout.js";
import { defaultVenueSpace } from "../packages/villages/src/server/domain/rules/venue-model.js";
import {
  canOccupyZone,
  chooseAgendaZone,
  defaultVenueZoneId,
  synchronizeVenueZones,
} from "../packages/villages/src/server/domain/rules/venue-zones.js";
import { removeVillager } from "../packages/villages/src/server/features/residents/resident-roster.js";
import { completeVillageResidence } from "../packages/villages/src/server/features/venues/residences.js";
import { mutateVillageState, readVillageState } from "../packages/villages/src/server/features/world/village-store.js";
import { villageFixtureDocuments } from "./helpers/village-storage.fixture.js";

import type { VillageVenue } from "../packages/villages/src/server/domain/models/world.js";
import { configureVillagesRuntime } from "../packages/villages/src/server/entry/runtime.js";
import {
  requestResidenceMove,
  decideResidenceMove,
} from "../packages/villages/src/server/domain/rules/residence-move.js";

function draft(layout: string, role = "residence", owner = "a") {
  return {
    residentIds: [role !== "residence" || layout === "exterior" || owner === "player" ? null : owner || null].filter(
      (id) => typeof id === "string" && !!id,
    ),

    id: "venue:" + layout + ":" + role + ":" + owner,
    layoutVersion: 1,
    layout,
    name: "Venue " + layout,
    form: "A tent or sleeping mat under a tree",
    description: "An approachable spot under a tree.",
    presentation: { image: null, x: 0.2, y: 0.3 },
    occupancy: {
      playerHome: role === "residence" && layout !== "exterior" && owner === "player",
      residentCharacterId: owner === "player" ? null : owner || null,
      homeKind: null,
    },
    spaces:
      layout === "common" || layout === "both"
        ? [
            {
              ...defaultVenueSpace(role as "residence", "An unfurnished Common Space."),
              name: "Common Space",
              purpose: "Everyday activities",
            },
          ]
        : [],
    privateSpaces:
      layout === "private" || layout === "both"
        ? [
            {
              ...defaultVenueSpace(role as "residence"),
              id: "personal",
              ownerId: owner,
              name: "Private Space",
              purpose: "A sleeping chamber occupying the selected interior",
              controllerIds: role === "other" || role === "community" ? ["a"] : [],
              description: "A private interior.",
            },
          ]
        : [],
  };
}
function place(layout: string, role = "residence", owner = "a"): VillageVenue {
  const source = draft(layout, role, owner);
  const zones = readBaseVenueLayout(source, owner, () => null);
  const parsed = { ...parsePlace(source, false), zones };
  initializeVenueAccess(parsed);
  return coerceVillageState({ ...defaultVillageState(), venues: [...[parsed], ...sharedVenuesFixture()] }).venues[0]!;
}
for (const layout of ["exterior", "common", "private", "both"]) {
  for (const role of ["residence", "workplace", "community", "other"]) {
    const venue = place(layout, role, role === "residence" ? "a" : "");
    const expected =
      1 + Number(layout === "common" || layout === "both") + Number(layout === "private" || layout === "both");
    assert.equal(venue.zones!.length, expected, `${role} ${layout} creates only selected Zones`);
    let saved = coerceVillageState({ ...defaultVillageState(), venues: [...[venue], ...sharedVenuesFixture()] });
    for (let pass = 0; pass < 3; pass++) {
      const before = structuredClone(saved);
      saved = coerceVillageState(saved);
      assert.deepEqual(saved.venues, before.venues, "explicit absence survives repeated loading");
      synchronizeVenueZones(saved.venues[0]!, structuredClone(saved.venues[0]!));
      assert.equal(saved.venues[0]!.zones!.length, expected);
    }
  }
}
assert.throws(() => parsePlace({ ...draft("common"), layout: undefined }, true), /venue layout|explicit Venue layout/);
assert.throws(
  () => parsePlace({ ...draft("exterior"), layoutVersion: undefined }, true),
  /venue layout|explicit Venue layout/,
);
assert.throws(() => parsePlace({ ...draft("both"), spaces: [] }, true), /matching its selected layout/);
assert.throws(
  () =>
    parsePlace(
      { ...draft("common"), spaces: [{ ...defaultVenueSpace("residence"), name: "Room", purpose: "Meals" }] },
      true,
    ),
  /visible Zone/,
);
assert.throws(
  () =>
    parsePlace(
      { ...draft("private"), privateSpaces: [...draft("private").privateSpaces, ...draft("private").privateSpaces] },
      true,
    ),
  /distinct ID/,
);
const privateOnly = place("private");
assert.equal(chooseAgendaZone(privateOnly, "a", { activity: "Recharge", purpose: "rest" }).id, "personal");
assert.equal(defaultVenueZoneId(privateOnly, "private", "a"), "personal");
const selectionDraft = structuredClone(privateOnly);
delete selectionDraft.access;
const personal = selectionDraft.zones!.find((zone) => zone.id === "personal")!;
selectionDraft.zones!.push({ ...structuredClone(personal), id: "a" }, { ...structuredClone(personal), id: "assigned" });
selectionDraft.destinations = { a: { sleep: "assigned" } };
assert.equal(
  defaultVenueZoneId(selectionDraft, "private", "a"),
  "assigned",
  "Draft selection follows its assigned Zone, never an owner-ID alias",
);
selectionDraft.destinations = {};
assert.equal(
  defaultVenueZoneId(selectionDraft, "private", "a"),
  "",
  "Ambiguous personal destinations never guess a Zone",
);
assert.equal(
  defaultVenueZoneId(place("exterior"), "shared"),
  "exterior",
  "A Visit without an interior uses the Entrance",
);
assert.equal(
  canOccupyZone(
    privateOnly,
    privateOnly.zones!.find((zone) => zone.id === "personal")!,
    "b",
  ),
  false,
);
assert.equal(chooseAgendaZone(place("exterior"), "a", { activity: "Sleep" }).id, "exterior");
assert.equal(chooseAgendaZone(place("common"), "a", { activity: "Sleep" }).kind, "public");
const vacant = place("private", "residence", "");
assert.equal(
  vacant.zones!.find((zone) => zone.kind === "personal")!.preparation?.status,
  "pending",
  "vacant rooms prepare neutral interiors",
);
assert.equal(canOccupyZone(vacant, vacant.zones![1]!, "a"), false);
const initial = defaultVillageState();
initial.foundedAt = initial.setupAt = new Date().toISOString();
initial.maps = [
  {
    id: "map-house",
    name: "QA Village",
    artwork: { id: "map-art", ref: "global-gallery:map-art", url: "/map.png" },
    width: 1500,
    height: 1000,
    view: { fit: "cover", focusX: 50, focusY: 50, zoom: 1 },
    revision: 1,
  },
];
initial.venues = [...[privateOnly, place("exterior", "residence", "b"), vacant], ...sharedVenuesFixture()];
initial.venues[0]!.zones![1]!.description =
  "A secret journal, personal hammock and old furnishings. Fixed hammock hooks remain anchored to the beams.";
initial.villagers = coerceVillageState({
  ...defaultVillageState(),

  villagers: [
    {
      letterFontId: "caveat",
      characterId: "a",
      incarnation: "one",
      agenda: unwrittenVillageAgenda(),
      cardSnapshot: {
        id: "a",
        name: "Ada",
        revision: 1,
        sourceStatus: "available",
        capturedAt: new Date().toISOString(),
      },
    },
    {
      letterFontId: "caveat",
      characterId: "b",
      incarnation: "one",
      agenda: unwrittenVillageAgenda(),
      cardSnapshot: {
        id: "b",
        name: "Bram",
        revision: 1,
        sourceStatus: "available",
        capturedAt: new Date().toISOString(),
      },
    },
  ],
}).villagers;
// Neutral preparation is a separate model job; this fixture completes it before testing moves.
assert.throws(() => assertResidencePrivateDestination(initial, vacant, "b", "personal"), /no longer vacant/);
vacant.zones!.find((zone) => zone.id === "personal")!.preparation!.status = "ready";
const state = coerceVillageState(initial);
assertResidencePrivateDestination(state, vacant, "b", "personal");
assert.throws(() => assertResidencePrivateDestination(state, privateOnly, "b", "personal"), /no longer vacant/);
const legacy = structuredClone(privateOnly);
delete legacy.layoutVersion;
assert.throws(
  () => coerceVillageState({ ...defaultVillageState(), venues: [...[legacy], ...sharedVenuesFixture()] }),
  /fresh-format/,
  "Incomplete old layouts are rejected without repair",
);
const records = new Map<string, any>();
records.set("villages-village", {
  id: "villages-village",
  packageId: "villages",
  kind: "village",
  data: state,
  revision: 1,
});
const release = configureVillagesRuntime({
  projectId: "layout-fixture",
  logger: { debug() {}, info() {}, warn() {}, error() {}, debugOverride() {} },
  getAgentConfig: async () => ({ connectionId: "fixture" }),
  resources: {
    async listCharacters() {
      return [];
    },
  },
  persistence: {
    documents: villageFixtureDocuments({
      async getById(_p: string, id: string) {
        return records.get(id) ?? null;
      },
      async list(_p: string, kind: string) {
        return [...records.values()].filter((row) => row.kind === kind);
      },
      async create(input: any) {
        const row = { ...input, revision: 1 };
        records.set(input.id, row);
        return row;
      },
      async update(input: any) {
        const old = records.get(input.id);
        if (!old || old.revision !== input.expectedRevision) return null;
        const row = { ...old, ...input, revision: old.revision + 1 };
        records.set(input.id, row);
        return row;
      },
    }),
  },
} as Parameters<typeof configureVillagesRuntime>[0]);
const propose = (id: string, venue: string, room: string) =>
  mutateVillageState((state) =>
    requestResidenceMove(state, id, venue, "player", room, "layout-" + id + "-" + venue, new Date()),
  );
async function residentAcceptsMove(characterId: string) {
  await mutateVillageState(
    (state) => {
      const move = state.residences.find((move) => move.characterId === characterId)!;
      decideResidenceMove(state, characterId, true, "villager", undefined, move.agreement!.scope, new Date());
    },
    { memories: true },
  );
}
async function main() {
  try {
    await propose("b", vacant.id, "personal");
    await residentAcceptsMove("b");
    await completeVillageResidence("b", true, new Date());
    let current = await readVillageState({ memories: true });
    const destination = current.venues.find((venue) => venue.id === vacant.id)!;
    assert.equal(destination.zones!.find((zone) => zone.id === "personal")!.ownerId, "b");
    assert.equal(destination.zones!.length, 2, "move assigns the existing physical area without adding rooms");
    // Move to an exterior-only home; archive personal history while leaving its room vacant.
    const outside = current.venues.find((venue) => venue.id === initial.venues[1]!.id)!;
    await assert.rejects(propose("a", outside.id, ""), /sleeping Zone/);
    const nextHome = place("common", "residence", "");
    nextHome.id = "new-home";
    await mutateVillageState((state) => state.venues.push(nextHome));
    await propose("a", nextHome.id, "");
    await residentAcceptsMove("a");
    await completeVillageResidence("a", true, new Date());
    current = await readVillageState({ memories: true });
    const old = current.venues.find((venue) => venue.id === privateOnly.id)!;
    assert.equal(old.zones!.find((zone) => zone.id === "personal")!.ownerId, undefined);
    assert.match(old.zones!.find((zone) => zone.id === "personal")!.description, /personal hammock/);
    assert.match(old.zones!.find((zone) => zone.id === "personal")!.description, /Fixed hammock hooks/);
    assert.match(old.archivedPrivateSpaces![0]!.space.description, /secret journal/);
    assert.deepEqual(
      current.venues.find((venue) => venue.id === outside.id)!.zones!.map((zone) => zone.kind),
      ["exterior"],
    );
    await removeVillager("b");
    current = await readVillageState({ memories: true });
    const departedHome = current.venues.find((venue) => venue.id === vacant.id)!;
    assert.equal(departedHome.occupancy.residentCharacterId, null);
    assert.equal(departedHome.zones!.find((zone) => zone.id === "personal")!.ownerId, undefined);
    assert.equal(departedHome.zones!.find((zone) => zone.id === "personal")!.preparation?.status, "ready");
    assert.ok(departedHome.archivedPrivateSpaces!.some((entry) => entry.ownerId === "b"));
    console.log(
      "Villages optional layouts: founding, repeat loading, role access, capacity, moves and privacy passed.",
    );
  } finally {
    release();
  }
}
await main();
