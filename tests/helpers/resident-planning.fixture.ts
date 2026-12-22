import { sharedVenuesFixture, defaultVillageFixture, venueFixture } from "./venues.fixture.js";
import { agendaFixture } from "./agenda.fixture.js";
import type { VillageState } from "../../packages/villages/src/server/domain/models/world.js";
import { readVillagerCard } from "../../packages/villages/src/server/adapters/engine/catalog.js";
import { snapshotFromCard } from "../../packages/villages/src/server/domain/rules/resident-card-snapshot.js";
import { retainNativeFact } from "../../packages/villages/src/server/domain/rules/native-continuity.js";

export function residentPlanningFixture(now: Date) {
  const at = now.toISOString(),
    state = defaultVillageFixture();
  Object.assign(state, {
    seed: "native-planner",
    name: "Test village",
    setting: "A shared village",
    setupAt: at,
    foundedAt: new Date(now.getTime() - 86400000).toISOString(),
    simulatedThrough: at,
    timeZone: "UTC",
    backgroundPace: "lively",
  });
  state.venues = [venueFixture({ id: "square", name: "Square", category: "public" }), ...sharedVenuesFixture()];
  const zone = state.venues[0].zones!.find((row) => row.kind !== "exterior")!.id,
    room = { kind: "room" as const, placeId: "square", zoneId: zone };
  state.villagers = ["mara", "leo"].map((id) => ({
    incarnation: "one",
    characterId: id,
    letterFontId: "caveat",
    addedAt: at,
    cardSnapshot: snapshotFromCard(
      readVillagerCard({ id, comment: "", data: { name: id, description: "A distinctive complete character." } }),
      1,
    ),
    agenda: agendaFixture({
      day: [
        { startMinute: 0, endMinute: 1440, activity: "Free time", venueId: "square", zoneId: zone, flexible: true },
      ],
    }),
  })) as VillageState["villagers"];
  retainNativeFact(
    state,
    {
      id: "room",
      kind: "structure",
      targetId: JSON.stringify([room.placeId, room.zoneId]),
      revision: 1,
      text: "A room with a blue cup on the shelf.",
      witnesses: [],
    },
    at,
    { room },
  );
  return { at, state, zone, room };
}
