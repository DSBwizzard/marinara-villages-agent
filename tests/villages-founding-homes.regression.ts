import { returnCatchupOpportunities } from "../packages/villages/src/server/domain/rules/return-catchup-opportunities.js";
import { venueFixture } from "./helpers/venues.fixture.js";
import { arrangeQuickStartVenues } from "../packages/villages/src/client/features/founding/quick-start-placement.js";
import { map } from "./fixtures/maps.js";
import { socialWorldFixture } from "./fixtures/social-world.fixture.js";
import { unwrittenVillageAgenda } from "../packages/villages/src/server/domain/rules/agenda-plan.js";
import { coerceVillageState } from "../packages/villages/src/server/domain/decoding/village-codec.js";
import { captureSceneAttendance } from "../packages/villages/src/server/domain/rules/scene-attendance.js";
import { planningAllowance, planningTurn } from "../packages/villages/src/server/domain/rules/resident-planning.js";
import { manualHomesFixture } from "./helpers/founding-homes.fixture.js";
import assert from "node:assert/strict";
import { newSetupVenue } from "../packages/villages/src/client/features/founding/FoundingPanels.js";
import { addFoundingZone } from "../packages/villages/src/client/features/founding/founding-template.js";
import {
  assignFoundingHome,
  foundingSleepZones,
  reconcileFoundingHome,
  selectFoundingHomes,
} from "../packages/villages/src/client/features/founding/founding-homes.js";
import {
  parsePlace,
  parsePlaces,
  validateFoundingRoster,
} from "../packages/villages/src/server/domain/rules/founding-record.js";

const actors = [
  { id: "player", name: "Your" },
  { id: "a", name: "Ada" },
  { id: "b", name: "Bryn" },
];
let rows = manualHomesFixture(
  [],
  actors,
  actors.map((row) => row.id),
  "community",
);
for (const home of rows.filter((row) => row.occupancy.playerHome || !!row.residentIds?.length)) {
  const owner = home.occupancy.playerHome ? "player" : home.residentIds![0]!;
  assert.equal(home.spaces?.length, 1);
  assert.equal(home.privateSpaces?.length, 1);
  assert.equal(home.privateSpaces![0].ownerId, owner);
  assert.equal(home.privateSpaces![0].access!.mode, "permission-required");
  assert.deepEqual(home.privateSpaces![0].access!.memberIds, [owner]);
  assert.equal(home.destinations![owner].sleep, "private:base");
  assert.deepEqual(
    foundingSleepZones(home, owner).map((zone) => zone.id),
    ["common:base", "private:base"],
  );
}
const communityTemplate = rows.find((row) => row.id === "community")!;
assert.equal(communityTemplate.spaces?.length, 2);
assert.equal(communityTemplate.privateSpaces?.length, 0);
assert.ok(communityTemplate.spaces!.every((zone) => zone.access?.mode === "public" && !zone.ownerId));
// The remaining cases exercise a deliberately customized common-only player home.
rows[0] = reconcileFoundingHome({
  ...rows[0],
  layout: "common",
  spaces: rows[0].spaces!.map((zone) => ({ ...zone, connectedTo: ["exterior"] })),
  privateSpaces: [],
  destinations: { player: { home: "common:base", sleep: "common:base" } },
});
assert.ok(
  rows
    .filter((row) => row.occupancy.playerHome || !!row.residentIds?.length)
    .every((row) => row.destinations && Object.keys(row.destinations).length === 1),
);
rows = assignFoundingHome(rows, "founding-home:player", "a", true);
assert.equal(rows[0].destinations!.a.sleep, rows[0].spaces![0].id);
rows = assignFoundingHome(rows, "founding-home:a", "a", true);
rows[0] = reconcileFoundingHome({ ...rows[0] });
rows = assignFoundingHome(rows, rows[0].id, "a", true);
rows = assignFoundingHome(rows, "founding-home:a", "a", true);
rows[0] = reconcileFoundingHome({ ...rows[0] });
const before = JSON.stringify(rows);
assert.doesNotThrow(() => assignFoundingHome(rows, rows[0].id, "a", true));
assert.equal(JSON.stringify(rows), before, "Preparing a new household leaves the prior draft untouched");
rows[0] = reconcileFoundingHome({ ...rows[0] });
rows = assignFoundingHome(rows, rows[0].id, "a", true);
rows[0] = addFoundingZone(rows[0], true, "ada-room");
rows[0].privateSpaces![0].ownerId = "a";
rows[0].privateSpaces![0].access!.managerIds = ["a"];
rows[0].privateSpaces![0].access!.memberIds = ["a"];
rows[0].destinations!.a.sleep = "ada-room";
assert.equal(rows[0].destinations!.a.sleep, "ada-room");
assert.ok(
  foundingSleepZones(rows[0], "player").some((row) => row.id === "ada-room"),
  "Founding permits people to share a bedroom",
);
assert.equal(rows[0].privateSpaces![0].access!.managerIds![0], "a");
rows[0].privateSpaces![0].description = "Ada's blue quilt";
rows = assignFoundingHome(rows, "founding-home:a", "a", true);
assert.equal(rows[0].privateSpaces![0].description, "Ada's blue quilt");
assert.equal(rows[0].privateSpaces![0].ownerId, "");
assert.ok(
  foundingSleepZones(rows[0], "player").some((row) => row.id === "ada-room"),
  "A vacated bedroom remains an explicit sleeping choice",
);
rows = assignFoundingHome(rows, rows[0].id, "a", true);
assert.equal(rows[0].destinations!.a.sleep, "common:base");
rows[0].privateSpaces![0].ownerId = "a";
rows[0].privateSpaces![0].access = {
  mode: "permission-required",
  managerIds: ["a"],
  memberIds: ["a"],
  memberRoles: [],
  inviterIds: [],
  visitorHours: "always",
  accompanied: false,
};
rows[0].destinations!.a.sleep = "ada-room";
assert.equal(rows[0].destinations!.a.sleep, "ada-room");
const restored = JSON.parse(JSON.stringify(rows));
const placed = restored.map((row: any, index: number) => ({
  ...row,
  presentation: { ...row.presentation, x: 0.1 + index * 0.2, y: 0.5 },
}));
const establishedHome = parsePlace(placed[0]);
assert.equal(establishedHome.destinations!.a.sleep, "ada-room");
assert.equal(establishedHome.destinations!.player.sleep, "common:base");
assert.doesNotThrow(
  () => parsePlaces(placed, new Set(["a", "b"]), true),
  "Shared homes are valid Founding arrangements",
);
const personal = restored[0];
const throughCabin = {
  ...personal,
  presentation: placed[0].presentation,
  spaces: personal.spaces!.map((zone) => ({ ...zone, connectedTo: ["ada-room"] })),
  privateSpaces: personal.privateSpaces!.map((zone) => ({ ...zone, connectedTo: ["exterior", "common:base"] })),
};
assert.deepEqual(
  foundingSleepZones(throughCabin, "player").map((row) => row.id),
  ["ada-room"],
  "An inaccessible intermediate passage still blocks the common room",
);
const saved = restored.map((row: any, index: number) =>
  parsePlace({
    ...row,
    presentation: { ...row.presentation, x: 0.1 + index * 0.2, y: 0.5 },
  }),
);
assert.equal(saved[0].destinations!.a.sleep, "ada-room");
assert.equal("residenceCapacity" in saved[0], false);
assert.equal("foundingCapacity" in saved[0], false, "Setup choices do not leak into the saved-world contract");
for (const venue of saved)
  for (const zone of venue.zones!) {
    assert.equal(zone.observed?.description, zone.description, "Founding preserves every authored Zone appearance");
    assert.deepEqual(zone.observed?.image, zone.image);
    if (zone.kind !== "exterior" && zone.ownerId !== "player") assert.equal(zone.seen, false);
  }
const foundingImage = { id: "founding", ref: "global-gallery:founding", url: "/api/global-gallery/file/founding.png" };
const illustrated = parsePlace({
  ...restored[0],
  spaces: restored[0].spaces.map((zone: any) => ({ ...zone, image: foundingImage })),
});
assert.equal(illustrated.zones!.find((zone) => zone.image)?.observed?.image?.id, "founding");
const vacant = newSetupVenue("vacant", 0.4, 0.4);
const { draftZonePolicy } =
  await import("../packages/villages/src/client/features/founding/villages-founding-zones.js");
vacant.spaces![0].access = { ...draftZonePolicy(vacant, vacant.spaces![0]), mode: "permission-required" };
assert.equal(
  reconcileFoundingHome({ ...vacant, name: "Authored vacant house" }).spaces![0].access!.mode,
  "permission-required",
  "Unrelated edits preserve explicit access in an already-vacant home",
);
// Selecting people never creates places or assignments.
assert.deepEqual(selectFoundingHomes([], [], actors).venues, []);
const beforeCleanup = structuredClone(rows);
const cleaned = selectFoundingHomes(rows, [], [actors[0], actors[2]], ["a"]);
assert.equal(cleaned.venues.length, rows.length);
assert.ok(cleaned.venues.every((row) => !row.residentIds?.includes("a") && !row.workerIds?.includes("a")));
assert.deepEqual(rows, beforeCleanup);
const returning = selectFoundingHomes(cleaned.venues, [], actors);
assert.deepEqual(returning.venues, cleaned.venues, "Returning people require an explicit assignment");

for (const [n, budget] of [
  [3, 4],
  [7, 6],
  [12, 10],
] as const)
  for (const maps of [3, 4]) {
    const day = "2026-11-03",
      at = new Date(day + "T12:00:00Z");
    const people = Array.from({ length: n }, (_, i) => ({ id: "r" + i, name: "Person " + i })),
      ids = people.map((p) => p.id);
    const homes = manualHomesFixture([], [{ id: "player", name: "My" }, ...people], ids, "shared");
    while (homes.length < 1 + n + 2 * maps)
      homes.push({ ...structuredClone(homes.at(-1)!), id: "place-" + homes.length, name: "Place " + homes.length });
    if (n === 7 && maps === 3) {
      let crowded = homes;
      for (const id of ids.slice(1, 6)) crowded = assignFoundingHome(crowded, homes[1]!.id, id, true);
      assert.throws(
        () => parsePlaces(arrangeQuickStartVenues(crowded), new Set(ids), true),
        /sleeping space.*Person 0/,
      );
      crowded = assignFoundingHome(crowded, homes[5]!.id, ids[5]!, true);
      assert.doesNotThrow(() => parsePlaces(arrangeQuickStartVenues(crowded), new Set(ids), true));
    }
    const world = socialWorldFixture();
    world.villageLife = { mode: "continuous", returnLimit: 4 };
    world.maps = Array.from({ length: maps }, (_, i) => map("map-" + i));
    const venues = arrangeQuickStartVenues(homes);
    venues.forEach((v, i) => {
      v.presentation.mapId = world.maps[i <= n ? 0 : (i - n - 1) % maps]!.id;
    });
    const template = world.villagers[0]!;
    world.villagers = people.map(({ id, name }) => ({
      ...structuredClone(template),
      characterId: id,
      incarnation: "i" + id,
      cardSnapshot: { ...template.cardSnapshot, id, name },
      agenda: {
        ...unwrittenVillageAgenda(at),
        activeDay: undefined,
        weeklyFrom: day,
        weeklyThrough: "2026-11-09",
        personalizationPending: false,
        generatedAt: world.foundedAt,
        plannedDays: {
          [day]: [
            {
              startMinute: 0,
              endMinute: 1440,
              activity: "Tending garden",
              venueId: "shared",
              zoneId: "common:base",
              flexible: true,
              purpose: "ordinary",
            },
          ],
        },
      },
    }));
    world.venues = parsePlaces(venues, new Set(ids), true);
    validateFoundingRoster(ids, new Set(ids), new Set(ids));
    const saved = coerceVillageState(JSON.parse(JSON.stringify(world))),
      seats = captureSceneAttendance(saved, "shared", at).occupants;
    assert.equal(saved.venues.length, 1 + n + 2 * maps);
    assert.equal(saved.maps.length, maps);
    assert(saved.maps.every((m) => saved.venues.some((v) => v.presentation.mapId === m.id)));
    assert.equal(new Set(seats.map((person) => person.characterId)).size, n);
    assert.equal(seats.filter((person) => person.zoneId === "common:base").length, Math.min(4, n));
    assert.equal(planningAllowance(saved), budget);
    assert(planningTurn(saved, at, new Set(), new Set()).initiative().choice);
    if (maps === 4) {
      const spread = structuredClone(saved);
      for (const [i, resident] of spread.villagers.entries())
        resident.agenda!.plannedDays![day]![0]!.venueId = spread.venues[1 + n + (i % maps)]!.id;
      const returns = (awayMinutes: number) =>
        returnCatchupOpportunities(
          spread,
          new Date(at.getTime() - awayMinutes * 60000),
          at,
          Math.min(budget, spread.villageLife!.returnLimit),
        ).opportunities;
      assert.equal(returns(30).length, 0);
      const opportunities = returns(180);
      assert.equal(opportunities.length, n === 3 ? 0 : n === 7 ? 3 : 4);
      for (const row of opportunities) {
        const present = captureSceneAttendance(spread, row.venueId!, new Date(row.startsAt)).occupants;
        assert(
          row.actorIds.every((id) =>
            present.some((person) => person.characterId === id && person.zoneId === row.zoneId),
          ),
        );
      }
      for (const person of spread.villagers) person.agenda!.plannedDays![day]![0]!.purpose = "rest";
      assert.equal(returns(180).length, 0);
    }
    if (n === 12) {
      const seen = new Set<string>();
      for (let offset = 0; offset < 12; offset++) {
        const visit = new Date(at.getTime() + offset * 86400000);
        const key = visit.toISOString().slice(0, 10);
        for (const person of saved.villagers) {
          const a = person.agenda!;
          a.weeklyThrough = key;
          a.plannedDays![key] = a.plannedDays![day]!;
        }
        const here = captureSceneAttendance(saved, "shared", visit).occupants;
        assert.deepEqual(captureSceneAttendance(saved, "shared", visit).occupants, here);
        here.filter((row) => row.zoneId === "common:base").forEach((row) => seen.add(row.characterId));
      }
      assert.equal(seen.size, n, "Public overflow should not exclude the same residents every day.");
      const extra = [...ids, "another"];
      assert.throws(() => validateFoundingRoster(extra, new Set(extra), new Set(extra)), /12/);
      if (maps === 4) assert.throws(() => parsePlaces([...venues, venues[0]], new Set(ids), true), /21/);
    }
  }

// Four people can wait at the Entrance. The fifth needs their assigned room.
for (const privateCount of [4, 5]) {
  const world = socialWorldFixture();
  const ids = Array.from("abcdefghi");
  const at = new Date("2026-11-03T12:00:00Z");
  world.villagers = ids.map((id) => ({
    ...structuredClone(world.villagers[0]!),
    characterId: id,
    incarnation: "current-" + id,
    cardSnapshot: { ...world.villagers[0]!.cardSnapshot, id, name: id },
    agenda: null,
  }));
  const beds = ids
    .slice(0, privateCount)
    .map((id) => ({ id: "bed-" + id, ownerId: id, description: "A bed", image: null, connectedTo: ["exterior"] }));
  if (privateCount === 4)
    beds.push({ id: "shared-bed", ownerId: "e", description: "Four beds", image: null, connectedTo: ["exterior"] });
  const house = venueFixture({
    id: "house",
    name: "House",
    form: "A building with a long porch",
    presentation: { x: 0.2, y: 0.2, mapId: "map-0", image: null },
    residentIds: ids,
    category: "public-center",
    spaces: [{ id: "common", name: "Home", description: "A table", image: null, connectedTo: ["exterior"] }],
    privateSpaces: beds,
    destinations: Object.fromEntries(
      ids.map((id, i) => [
        id,
        {
          home: "common",
          sleep: i < privateCount ? "bed-" + id : privateCount === 4 && i < 8 ? "shared-bed" : "common",
        },
      ]),
    ),
  });
  world.venues = [parsePlace({ ...house, layout: "both" })];
  for (let i = 0; i < 9; i++) {
    const visit = new Date(at.getTime() + i * 86400000);
    const date = visit.toISOString().slice(0, 10);
    for (const person of world.villagers.slice(4, 4 + privateCount)) {
      person.agenda = {
        ...unwrittenVillageAgenda(at),
        activeDay: undefined,
        weeklyFrom: date,
        weeklyThrough: date,
        personalizationPending: false,
        generatedAt: world.foundedAt,
        plannedDays: {
          [date]: [
            {
              startMinute: 0,
              endMinute: 1440,
              activity: "Waiting outside",
              purpose: "ordinary",
              flexible: true,
              venueId: house.id,
              zoneId: "exterior",
            },
          ],
        },
      };
    }
    const people = captureSceneAttendance(world, house.id, visit).occupants;
    assert.equal(people.length, 9);
    if (privateCount === 5) {
      assert.equal(people.find((p) => p.characterId === "i")?.zoneId, "common");
      const fixed = new Map(
        ids
          .slice(0, 4)
          .map((id) => [
            id,
            { id: house.id, name: house.name, image: null, kind: "home" as const, zoneId: "common", zoneName: "Home" },
          ]),
      );
      const anchored = captureSceneAttendance(world, house.id, visit, fixed).occupants;
      for (const id of fixed.keys()) assert.equal(anchored.find((p) => p.characterId === id)?.zoneId, "common");
      assert.equal(anchored.find((p) => p.characterId === "e")?.zoneId, "bed-e");
      assert.equal(anchored.find((p) => p.characterId === "i")?.zoneId, "exterior");
      const plan = world.villagers[4]!.agenda!.plannedDays![date]![0]!;
      plan.flexible = false;
      assert.throws(() => captureSceneAttendance(world, house.id, visit, fixed), /No permitted Zone/);
      const withWork = captureSceneAttendance(world, house.id, visit).occupants;
      assert.equal(withWork.find((p) => p.characterId === "e")?.zoneId, "exterior");
    }
    for (const row of people) {
      assert(people.filter((p) => p.zoneId === row.zoneId).length <= 4);
      if (row.zoneId?.startsWith("bed-")) assert.equal(row.zoneId, "bed-" + row.characterId);
    }
  }
}
