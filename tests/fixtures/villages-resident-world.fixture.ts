import { sharedVenuesFixture } from "../helpers/venues.fixture.js";
import { defaultVillageFixture as defaultVillageState } from "../helpers/venues.fixture.js";
import { venueFixture } from "../helpers/venues.fixture.js";
import { coerceVillageState } from "../../packages/villages/src/server/domain/decoding/village-codec.js";
import type { VillageState, VillageVenue } from "../../packages/villages/src/server/domain/models/world.js";
import { unwrittenVillageAgenda } from "../../packages/villages/src/server/domain/rules/agenda-plan.js";
import { initializeVenueAccess } from "../../packages/villages/src/server/domain/rules/venue-access.js";
import { defaultVenueSpace } from "../../packages/villages/src/server/domain/rules/venue-model.js";

export function venue(id = "cafe", role: "community" | "residence" = "community"): VillageVenue {
  const entrance = {
    ...defaultVenueSpace(role),
    id: "exterior",
    name: "Entrance",
    kind: "exterior" as const,
    seen: true,
    connectedTo: ["common"],
  };
  const common = {
    ...defaultVenueSpace(role, "A shared room."),
    id: "common",
    name: "Common room",
    purpose: "Meeting",
    kind: role === "residence" ? ("public" as const) : ("public" as const),
    seen: true,
    connectedTo: ["exterior"],
  };
  const result: VillageVenue = venueFixture({
    id,
    name: id,
    layoutVersion: 1,
    zones: [entrance, common],
    spaces: [common],
    privateSpaces: [],
    residentIds: role === "residence" ? ["a"] : [],

    description: "A familiar place.",
    category: "",
    form: "A building",
    occupancy: { playerHome: false, residentCharacterId: null, homeKind: null },
    presentation: { mapId: "map-projects", image: null, x: 0.2, y: 0.2 },
    capabilities: [],
  });
  initializeVenueAccess(result);
  result.access!.managerIds = ["a"];
  return result;
}
export function fixture() {
  let state = defaultVillageState();
  state.seed = "fresh-projects";
  state.setupAt = state.foundedAt = "2026-10-23T12:00:00.000Z";
  state.maps = [
    {
      id: "map-projects",
      name: "Village",
      width: 1440,
      height: 900,
      revision: 1,
      view: { fit: "cover", focusX: 50, focusY: 50, zoom: 1 },
      artwork: { id: "map-art", ref: "global-gallery:map-art", url: "/map.png" },
    },
  ];
  state.venues = [...[venue()], ...sharedVenuesFixture()];
  state.villagers = ["a", "b", "c"].map((id) => ({
    incarnation: "founding-" + id,
    letterFontId: "caveat",
    characterId: id,
    addedAt: state.setupAt,
    wishes: [],
    cardSnapshot: {
      id,
      name: id,
      tags: [],
      summary: "A resident.",
      revision: 1,
      sourceStatus: "available",
      capturedAt: state.setupAt,
    },
    agenda: unwrittenVillageAgenda(),
  })) as VillageState["villagers"];
  const mutate = async (fn: (state: VillageState) => void) => {
    const next = structuredClone(state);
    fn(next);
    state = coerceVillageState(next);
    return state;
  };
  return { state: () => state, mutate };
}
