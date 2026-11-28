import assert from "node:assert/strict";
import { defaultVillageState } from "../packages/villages/src/server/domain/decoding/village-codec.js";
import type { VillageSnapshot } from "../packages/villages/src/server/domain/models/world.js";
import { initializeVenueAccess } from "../packages/villages/src/server/domain/rules/venue-access.js";
import { venueDraftFixture as venueDraft } from "./helpers/venues.fixture.js";
import { defaultVenueSpace } from "../packages/villages/src/server/domain/rules/venue-model.js";
import {
  createVenueCommands,
  type VenueCommandPorts,
} from "../packages/villages/src/server/features/venues/venue-service.js";
import { configureVenueCommands, venueCommands } from "../packages/villages/src/server/features/venues/services.js";
import { createSceneNavigation } from "../packages/villages/src/server/features/scenes/scene-work-service.js";
import type { VenueScene } from "../packages/villages/src/server/domain/models/scene-model.js";
import { resolveZoneLayout, zoneLayoutKey } from "../packages/villages/src/shared/helpers/zone-layout.js";
import { materializeConnections } from "../packages/villages/src/shared/helpers/zone-contact.js";
import { venueZones } from "../packages/villages/src/server/domain/rules/venue-zones.js";
import {
  captureZoneObservation,
  observedPictureKey,
  observedZone,
} from "../packages/villages/src/server/domain/rules/zone-observation.js";

// Synthetic independent stores; no Engine runtime, host bindings or providers.
function fixture(name: string) {
  const state = defaultVillageState();
  const venue = venueDraft({ name, description: "A quiet meeting place." }, null);
  venue.id = "venue";
  initializeVenueAccess(venue);
  state.venues = [venue];
  const events: string[] = [];
  const result = { name } as VillageSnapshot;
  const ports: VenueCommandPorts = {
    withSceneNavigation: (operation) => operation(),
    async readVillageState() {
      events.push("read");
      return structuredClone(state);
    },
    async mutateVillageState(update) {
      events.push("mutate");
      update(state);
      return state;
    },
    async buildVillageSnapshot() {
      events.push("snapshot");
      return result;
    },
    sceneQueries() {
      events.push("queries");
      return {
        async activeVenueSession() {
          events.push("scene");
          return null;
        },
      };
    },
  };
  return { state, events, result, ports };
}

async function main() {
  {
    const f = fixture("Layout Scene lock");
    const navigation = createSceneNavigation();
    f.ports.withSceneNavigation = navigation.serializeNavigation;
    let scene: Pick<VenueScene, "id" | "placeId" | "zoneId"> | null = null;
    f.ports.sceneQueries = () => ({ activeVenueSession: async () => scene });
    const venue = f.state.venues[0];
    const common = venue.zones!.find((zone) => zone.id !== "exterior")!;
    venue.zones!.push({ ...structuredClone(common), id: "annex", name: "Annex", connectedTo: ["exterior"] });
    venue.zones!.find((zone) => zone.id === "exterior")!.connectedTo!.push("annex");
    const zones = materializeConnections(venueZones(venue));
    const cosmetic = {
      base: zoneLayoutKey(zones, venue.zoneLayout),
      positions: resolveZoneLayout(zones.map((z) => z.id)),
      connections: zones.map((z) => ({ id: z.id, connectedTo: z.connectedTo! })),
    };
    const commands = createVenueCommands(f.ports);
    scene = { id: "scene", placeId: "another-venue", zoneId: "exterior" };
    cosmetic.positions.exterior.x = 2;
    const beforeArrangement = JSON.stringify(venue);
    await assert.rejects(commands.updateVenueZoneLayout(venue.id, cosmetic), /End the active Scene/);
    assert.equal(JSON.stringify(venue), beforeArrangement, "An active Scene blocks even cosmetic layout changes");
    scene = null;
    await commands.updateVenueZoneLayout(venue.id, cosmetic);
    assert.equal(venue.zoneLayout!.exterior.x, 2, "Box arrangement resumes after the Scene ends");
    scene = { id: "scene", placeId: "another-venue", zoneId: "exterior" };
    assert.deepEqual(
      venue.zones!.map((zone) => zone.connectedTo),
      zones.map((zone) => zone.connectedTo),
      "Arranging boxes never changes passages",
    );
    const change = {
      ...cosmetic,
      base: zoneLayoutKey(venue.zones!, venue.zoneLayout),
      connections: cosmetic.connections.map((zone) => ({ ...zone, connectedTo: [...zone.connectedTo] })),
    };
    change.connections.find((zone) => zone.id === common.id)!.connectedTo.push("annex");
    change.connections.find((zone) => zone.id === "annex")!.connectedTo.push(common.id);
    const before = JSON.stringify(venue);
    await assert.rejects(commands.updateVenueZoneLayout(venue.id, change), /End the active Scene/);
    assert.equal(JSON.stringify(venue), before, "Scene anywhere blocks passage changes");
    scene = null;
    let release!: () => void;
    const entry = navigation.serializeNavigation(async () => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      scene = { id: "new-scene", placeId: venue.id, zoneId: "exterior" };
    });
    await Promise.resolve();
    const save = commands.updateVenueZoneLayout(venue.id, change);
    release();
    await entry;
    await assert.rejects(save, /End the active Scene/);
    assert.equal(JSON.stringify(venue), before, "Scene entry admitted first blocks an already queued layout save");
    scene = null;
    await commands.updateVenueZoneLayout(venue.id, change);
    assert.deepEqual(venue.zoneLayout, change.positions, "editing resumes after the Scene ends");
  }
  const first = fixture("First"),
    second = fixture("Second");
  let resume!: () => void;
  let entered!: () => void;
  const paused = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const entry = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const firstMutate = first.ports.mutateVillageState;
  first.ports.mutateVillageState = async (update) => {
    entered();
    await paused;
    return firstMutate(update);
  };
  const firstCommands = createVenueCommands(first.ports);
  const secondCommands = createVenueCommands(second.ports);
  assert.deepEqual(first.events, [], "Constructing Venue commands does not resolve image targets.");
  await assert.rejects(firstCommands.assertVenueImageAccess("missing", "common"), /no longer here/);
  await assert.rejects(firstCommands.assertVenueImageAccess("venue", "missing"), /no longer exists/);
  first.events.length = 0;
  second.events.length = 0;
  const pending = firstCommands.updateVillageVenue("venue", { name: "First revised" });
  await entry;
  assert.equal(await secondCommands.updateVillageVenue("venue", { name: "Second revised" }), second.result);
  assert.equal(first.state.venues[0].name, "First");
  resume();
  assert.equal(await pending, first.result);
  assert.equal(first.state.venues[0].name, "First revised");
  assert.equal(second.state.venues[0].name, "Second revised", "overlapping commands retain their constructor ports");

  const releaseFirst = configureVenueCommands(firstCommands);
  const releaseSecond = configureVenueCommands(secondCommands);
  const boundSecond = venueCommands();
  releaseFirst();
  assert.equal(venueCommands(), boundSecond, "an older binding cannot clear its replacement");
  releaseSecond();
  assert.throws(venueCommands, /not configured/);

  const access = fixture("Access");
  const accessCommands = createVenueCommands(access.ports);
  await accessCommands.changeVenueAccess("venue", {
    action: "destinations",
    operationId: "destinations",
    expectedRevision: 0,
    zoneId: null,
    visitorId: "player",
  });
  assert.deepEqual(
    access.events,
    ["queries", "scene", "mutate", "scene", "snapshot"],
    "effectful Scene reconciliation stays before and after the write",
  );
  assert.equal(access.state.venues[0].access!.revision, 1);

  const deletion = fixture("Deletion");
  deletion.ports.sceneQueries = () => ({
    activeVenueSession: async () => {
      deletion.events.push("scene");
      return { id: "scene", placeId: "venue" };
    },
  });
  await assert.rejects(
    () => createVenueCommands(deletion.ports).deleteVillageVenue("venue", true),
    /End the active Scene/,
  );
  assert.deepEqual(
    deletion.events,
    ["read", "scene"],
    "preview retains read ordering and active-Scene rejection performs no write",
  );
  assert.equal(deletion.state.venues.length, 1);

  const retry = fixture("Retry");
  const newImage = { id: "new", ref: "new", url: "new" };
  retry.state.venues[0].presentation.image = newImage;

  await assert.rejects(
    () => createVenueCommands(retry.ports).setVillageVenueImage("venue", "exterior", null, false, "stale-context"),
    /scenery changed/,
  );
  assert.deepEqual(retry.state.venues[0].presentation.image, newImage);
  const edits = fixture("Edits");
  const editVenue = edits.state.venues[0];
  editVenue.layoutVersion = 1;
  editVenue.workerIds = ["resident"];
  editVenue.access = undefined; // Legacy access still requires the recorded controller grant.
  editVenue.zones = [
    {
      ...defaultVenueSpace("community", "Original workspace."),
      id: "restricted",
      kind: "restricted",
      name: "Workroom",
      controllerIds: ["resident"],
      seen: true,
      image: newImage,
    },
  ];
  const commands = createVenueCommands(edits.ports);
  const beforeRename = structuredClone(editVenue.zones[0]);
  editVenue.zones[0].seen = false;
  await commands.renameVillageZone("venue", "restricted", { name: " Studio " });
  assert.equal(editVenue.zones[0].name, "Studio");
  assert.equal(editVenue.zones[0].seen, false, "renaming does not discover an interior");
  assert.deepEqual(editVenue.zones[0].state, beforeRename.state);
  assert.deepEqual(editVenue.zones[0].image, beforeRename.image);
  assert.equal(editVenue.zones[0].description, beforeRename.description);
  await assert.rejects(() =>
    commands.renameVillageZone("venue", "restricted", { name: "", description: "replacement" }),
  );
  await assert.rejects(() =>
    commands.renameVillageZone("venue", "restricted", { name: "Studio", description: "replacement" }),
  );
  await assert.rejects(() => commands.updateVillageVenue("venue", { description: "replacement" }), /Project/);
  const zone = editVenue.zones[0];
  initializeVenueAccess(editVenue);
  zone.access!.managerIds = ["resident"];
  zone.observed = captureZoneObservation(editVenue, zone, zone.description);
  const overview = { overview: "A workshop in a covered arcade.", expectedOverview: "" };
  await assert.rejects(commands.describeVillageZone("venue", "restricted", overview), /do not manage this Zone/);
  zone.access!.managerIds = ["player"];
  const pictureKey = observedPictureKey(edits.state, zone);
  await commands.describeVillageZone("venue", "restricted", overview);
  assert.equal(zone.description, beforeRename.description);
  assert.equal(observedZone(zone, false).overview, overview.overview);
  assert.equal(observedZone({ ...zone, observed: undefined }, false).overview, undefined);
  assert.equal(observedPictureKey(edits.state, zone), pictureKey);
  await assert.rejects(
    commands.describeVillageZone("venue", "restricted", { ...overview, overview: "A stale overview." }),
    /description changed/,
  );
  assert.equal(zone.overview, overview.overview);
  await commands.describeVillageZone("venue", "restricted", overview);
  assert.equal(zone.overview, overview.overview);
  editVenue.zones.push({ ...structuredClone(beforeRename), id: "exterior", kind: "exterior", name: "Exterior" });
  await commands.renameVillageZone("venue", "exterior", { name: "Front door" });
  assert.equal(
    editVenue.zones.find((zone) => zone.id === "exterior")!.name,
    "Front door",
    "Entrance uses the same editable Zone heading",
  );
  console.log(
    "Venue service ports, overlapping independent stores, binding ownership, Scene timing and retry fences passed.",
  );
}
await main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
