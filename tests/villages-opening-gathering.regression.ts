import { coerceVillageState } from "../packages/villages/src/server/domain/decoding/village-codec.js";
import { foundingHistoryReady } from "../packages/villages/src/server/domain/rules/starting-history.js";
import { foundingActivityReady } from "../packages/villages/src/server/domain/rules/founding-tasks.js";
import assert from "node:assert/strict";
import { fixture } from "./fixtures/villages-resident-world.fixture.js";
import { agendaFixture } from "./helpers/agenda.fixture.js";
import { coerceSession } from "../packages/villages/src/server/domain/decoding/scene-codec.js";
import { projectLiveAttendance } from "../packages/villages/src/server/domain/rules/scene-attendance.js";
import { captureSceneContinuity } from "../packages/villages/src/server/domain/rules/scene-continuity.js";
import { initialOpening } from "./helpers/venues.fixture.js";
import { readOpening } from "../packages/villages/src/server/domain/rules/opening-gathering.js";
{
  const world = fixture().state();
  const [a, b] = world.villagers;
  world.founderIncarnations = [a.incarnation, b.incarnation];
  world.startingHistory.reviewed = { [b.characterId]: b.incarnation };
  assert.equal(foundingActivityReady(world), false, "New automatic work waits for initial history");
  a.incarnation = "returning-card";
  assert.equal(foundingHistoryReady(world), true, "A returning founder does not block another resident");
  assert.equal(foundingActivityReady(world), true);
}
{
  const world = fixture().state();
  assert.throws(() => readOpening({ version: 2 }), /Unsupported/);
  const at = world.setupAt;
  world.timeZone = "UTC";
  world.opening = initialOpening(["a", "b"], "cafe", "opening");
  world.opening.gatheringSceneId = "gathering";
  const migrated = coerceVillageState(world);
  for (const resident of migrated.villagers)
    migrated.startingHistory.reviewed[resident.characterId] = resident.incarnation;
  migrated.villagers[0]!.incarnation = "replacement";
  assert(foundingHistoryReady(coerceVillageState(migrated)), "A retired gathering cannot reclaim a returning card");
  const venue = world.venues[0]!;
  const resident = world.villagers[0]!;
  const blocks = [
    { startMinute: 0, endMinute: 721, activity: "Rest", venueId: venue.id, zoneId: "exterior" },
    { startMinute: 721, endMinute: 1440, activity: "Work", venueId: world.venues[1]!.id, zoneId: "exterior" },
  ];
  resident.agenda = agendaFixture({
    day: blocks,
    generatedAt: at,
    activeDay: { dateKey: at.slice(0, 10), weekday: "Friday", blocks, scheduleInformed: false },
  });
  const participants = ["a", "b"].map((characterId) => ({ characterId, name: characterId, doing: "Gathering" }));
  const scene = coerceSession({
    version: 5,
    id: "gathering",
    openingGatheringId: "opening",
    status: "active",
    placeId: venue.id,
    placeName: venue.name,
    zoneId: "common",
    area: "public",
    villageSeed: world.seed,
    startedAt: at,
    lastActivityAt: at,
    participants,
    activeIds: ["a", "b"],
    accompanying: [{ characterId: "a", zoneId: "exterior" }],
    sceneAttendance: { capturedAt: at, occupants: participants.map((person) => ({ ...person, zoneId: "common" })) },
  });
  scene.continuity = captureSceneContinuity(world, scene, Date.parse(at));
  const sameMoment = projectLiveAttendance(world, scene, venue, new Date(at));
  delete world.opening;
  assert.deepEqual(
    sameMoment.attendance,
    projectLiveAttendance(world, scene, venue, new Date(at)).attendance,
    "A previous gathering cannot override the Agenda",
  );
  scene.status = "opening";
  const ordinary = projectLiveAttendance(world, scene, venue, new Date(at));
  world.opening = { ...initialOpening(["a", "b"], "cafe", "opening"), gatheringSceneId: scene.id };
  assert.deepEqual(projectLiveAttendance(world, scene, venue, new Date(at)).attendance, ordinary.attendance);
}
console.log("Legacy gatherings no longer change attendance.");
