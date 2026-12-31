import { agendaFixture } from "./helpers/agenda.fixture.js";
import { venueFixture } from "./helpers/venues.fixture.js";
import assert from "node:assert/strict";
import { configureVillageClock } from "../packages/villages/src/server/adapters/time/clock-gate.js";
import { coerceSession } from "../packages/villages/src/server/domain/decoding/scene-codec.js";
import {
  coerceVillageState,
  defaultVillageState,
} from "../packages/villages/src/server/domain/decoding/village-codec.js";
import {
  captureSceneAttendance,
  liveSceneEncounterConflicts,
} from "../packages/villages/src/server/domain/rules/scene-attendance.js";
import { refreshAgendaReservations } from "../packages/villages/src/server/domain/rules/agenda-reservations.js";
import { activityIdentity } from "../packages/villages/src/server/domain/rules/agenda-week.js";
import { residentPlanningOpportunity } from "../packages/villages/src/server/domain/rules/resident-planning.js";
import { deriveVillageMoment } from "../packages/villages/src/server/domain/rules/village-clock.js";
import {
  captureSceneContinuity,
  sceneContinuityView,
} from "../packages/villages/src/server/domain/rules/scene-continuity.js";
import { applySceneMutation } from "../packages/villages/src/server/domain/rules/scene-mutation.js";
import { publicSceneAuthority } from "../packages/villages/src/server/domain/rules/scene-public.js";
import { createLiveScenes } from "../packages/villages/src/server/features/scenes/live-session-service.js";
import { initializeVenueAccess } from "../packages/villages/src/server/domain/rules/venue-access.js";
import { evaluateZoneAccess } from "../packages/villages/src/server/domain/rules/venue-access.js";
import { sceneAccessContext } from "../packages/villages/src/server/domain/rules/venue-contact.js";
import { capturedSceneCalendar } from "../packages/villages/src/server/domain/rules/scene-calendar.js";
import { ZonedDate } from "../packages/villages/src/shared/helpers/zoned-date.js";
import { settleVisitorTrip, visitingCharacters } from "../packages/villages/src/server/domain/rules/visitors.js";
import { automaticVisitorSprites } from "../packages/villages/src/server/domain/rules/visitor-sprites.js";

let now = new Date("2026-11-02T09:50:00Z");
const releaseClock = configureVillageClock({
  now: () => new Date(now),
  observe: async () => ({ paused: false }) as any,
  resolve: async () => {
    throw Error("No clock administration in this test");
  },
});
function fixture(initializeCharacterSprites?: Parameters<typeof createLiveScenes>[0]["initializeCharacterSprites"]) {
  const world = coerceVillageState({
    ...defaultVillageState(),
    seed: "live-time",
    foundedAt: "2026-11-01T00:00:00Z",
    timeZone: "UTC",
    venues: [
      venueFixture({
        spaces: [{ id: "community", description: "Garden benches", image: null }],
        residentIds: [null].filter((id) => typeof id === "string" && !!id),
        id: "garden",
        name: "Garden",
        description: "Garden benches",
      }),
      venueFixture({
        spaces: [{ id: "workplace", description: "A café", image: null }],
        residentIds: [null].filter((id) => typeof id === "string" && !!id),
        id: "work",
        name: "Café",
        description: "A café",
      }),
    ],
    villagers: ["Maya", "Jimmy"].map((name) => ({
      letterFontId: "caveat",
      characterId: name.toLowerCase(),
      incarnation: "one",
      addedAt: now.toISOString(),
      cardSnapshot: {
        id: name.toLowerCase(),
        name,
        capturedAt: now.toISOString(),
        revision: 1,
        sourceStatus: "available",
      },
    })),
  });
  world.villagers[0]!.agenda = agendaFixture({
    routineSummary: "Work at ten",
    source: "village",
    generatedAt: "",
    day: [
      { startMinute: 0, endMinute: 600, venueId: "garden", zoneId: "community", activity: "Gardening" },
      { startMinute: 600, endMinute: 1440, venueId: "work", zoneId: "workplace", activity: "Working" },
    ],
  });
  world.villagers[1]!.agenda = agendaFixture({
    routineSummary: "A garden visit",
    source: "village",
    generatedAt: "",
    day: [
      { startMinute: 0, endMinute: 690, venueId: "work", zoneId: "workplace", activity: "Working" },
      { startMinute: 690, endMinute: 750, venueId: "garden", zoneId: "community", activity: "Reading" },
      { startMinute: 750, endMinute: 1440, venueId: "work", zoneId: "workplace", activity: "Working" },
    ],
  });
  let scene = coerceSession({
    version: 5,
    id: "visit",
    villageSeed: world.seed,
    placeId: "garden",
    placeName: "Garden",
    status: "active",
    zoneId: "community",
    area: "public",
    startedAt: now.toISOString(),
    lastActivityAt: now.toISOString(),
    sceneAttendance: captureSceneAttendance(world, "garden", now),
    activeIds: ["maya"],
    participants: [{ characterId: "maya", name: "Maya", doing: "Gardening" }],
    lines: [
      {
        id: "invitation",
        role: "assistant",
        speakerId: "maya",
        name: "Maya",
        kind: "dialogue",
        content: "Dinner tomorrow?",
        at: now.toISOString(),
        heardBy: ["maya"],
        zoneId: "community",
      },
    ],
  });
  scene.continuity = captureSceneContinuity(world, scene, now.getTime());
  let busy = false;
  const service = createLiveScenes({
    withSceneWork: (_id, work) => work(),
    withIdleSceneWork: (_id, observe) => observe(),
    initializeCharacterSprites,
    settleVisitorAttendance: (_state, at) => {
      settleVisitorTrip(world, at);
      return structuredClone(world);
    },
    readActive: async () => ({ sessionId: scene.id, placeId: scene.placeId }),
    readSession: async () => structuredClone(scene),
    changeSession: async (_id, change) => {
      applySceneMutation(scene, scene.id, change);
      return structuredClone(scene);
    },
    clearActivePointer: async () => {
      throw Error("Presence must not end the player's Venue visit");
    },
    hasVenueOperation: () => busy,
    readVillageState: async () => structuredClone(world),
    mutateVillageState: async (change) => {
      await change(world);
      return structuredClone(world);
    },
  });
  return {
    world,
    service,
    get scene() {
      return scene;
    },
    restart() {
      scene = coerceSession(JSON.parse(JSON.stringify(scene)));
    },
    setBusy(value: boolean) {
      busy = value;
    },
  };
}
try {
  // The last witnessed position carries over an unprepared day only while the resident is free.
  now = new Date("2026-11-02T23:58:00Z");
  const overnight = fixture();
  const freeResident = overnight.world.villagers[0]!;
  freeResident.agenda = agendaFixture({ calendarVersion: 1, starterWeekThrough: "2000-01-01" });
  overnight.scene.sceneAttendance!.occupants = [
    { characterId: "maya", name: "Maya", doing: "Visiting", zoneId: "community" },
  ];
  overnight.scene.continuity = captureSceneContinuity(overnight.world, overnight.scene, now.getTime());
  now = new Date("2026-11-03T00:03:00Z");
  await overnight.service.activeVenueSession();
  assert(
    overnight.scene.activeIds.includes("maya"),
    "the witnessed resident remains available across midnight in free time",
  );
  for (const interruption of ["none", "left and returned", "new incarnation"]) {
    now = new Date("2026-11-02T09:50:00Z");
    const conversation = fixture();
    const resident = conversation.world.villagers[0]!;
    resident.agenda = agendaFixture({
      day: [
        { startMinute: 0, endMinute: 600, venueId: "garden", zoneId: "community", activity: "Sorting bulbs" },
        {
          startMinute: 600,
          endMinute: 615,
          venueId: interruption === "left and returned" ? "work" : "garden",
          zoneId: interruption === "left and returned" ? "workplace" : "community",
          activity: "Taking a break",
        },
        { startMinute: 615, endMinute: 1440, venueId: "garden", zoneId: "community", activity: "Planting bulbs" },
      ],
    });
    conversation.scene.zoneId = "exterior";
    conversation.scene.activeIds = [];
    conversation.scene.sceneAttendance = captureSceneAttendance(conversation.world, "garden", now);
    conversation.scene.continuity = captureSceneContinuity(conversation.world, conversation.scene, now.getTime());
    conversation.scene.doorwayContacts = [
      { characterId: "maya", playerZoneId: "exterior", characterZoneId: "community", delivery: "voice" },
    ];
    if (interruption === "new incarnation") resident.incarnation = "replacement";
    now = new Date("2026-11-02T10:20:00Z");
    await conversation.service.activeVenueSession();
    assert.equal(conversation.scene.doorwayContacts?.length, interruption === "none" ? 1 : 0, interruption);
  }
  now = new Date("2026-11-02T09:50:00Z");
  // Another resident continued an Agenda activity before this unrelated Scene.
  const linked = fixture();
  const dateKey = "2026-11-01";
  const key = activityIdentity(dateKey, linked.world.villagers[1]!.agenda!.day[1]!);
  linked.world.residentPlans.selectedDate = dateKey;
  linked.world.residentPlans.plans.push({
    id: "read-in-garden",
    dateKey,
    actors: [{ id: "jimmy", incarnation: "one" }],
    venueId: "garden",
    zoneId: "community",
    startMinute: 690,
    endMinute: 750,
    revisions: { jimmy: "a".repeat(64) },
    kind: "avoidance",
    status: "completed",
    followThrough: true,
    personal: true,
    continuation: { owner: "jimmy", key },
  });
  refreshAgendaReservations(linked.world);
  linked.scene.continuity = captureSceneContinuity(linked.world, linked.scene, now.getTime());
  linked.restart();
  const reservation = sceneContinuityView(linked.world, linked.scene).villagers[1]!.agenda!.reservations![0]!;
  assert.equal(reservation.continues, key);
  for (const invalid of [{ continues: "invalid" }, { source: "work" }, { unknown: true }]) {
    const corrupted = JSON.parse(JSON.stringify(linked.scene));
    Object.assign(corrupted.continuity.facts.villagers[1].agenda.reservations[0], invalid);
    assert.throws(() => coerceSession(corrupted), /invalid saved Agenda reservations/);
  }
  const f = fixture();
  const nativeCapture = structuredClone(f.scene.continuity),
    liveBefore = structuredClone(f.world);
  const projected = sceneContinuityView(f.world, f.scene);
  assert.deepEqual(f.scene.continuity, nativeCapture, "projecting native facts leaves the saved capture unchanged");
  projected.venues[0]!.zones![0].description = "A change only to the returned native projection.";
  assert.deepEqual(f.scene.continuity, nativeCapture, "mutating returned native facts cannot change the saved capture");
  assert.deepEqual(f.world, liveBefore, "native presentation cannot mutate live write authority");
  const unsupported = JSON.parse(JSON.stringify(f.scene));
  unsupported.continuity.version = 99;
  assert.throws(() => coerceSession(unsupported), /captured context/);
  now = new Date("2026-11-02T09:57:00Z");
  await f.service.activeVenueSession();
  f.scene.submissions.push({
    id: "garden-talk",
    message: "Good morning",
    mode: "chat",
    targetId: "",
    at: now.toISOString(),
    requestFingerprint: "a".repeat(64),
    acceptance: { status: "applied", rejected: [] },
    episodeId: "garden-exchange",
    progressProcessedAt: now.toISOString(),
  });
  const swap = fixture();
  await swap.service.activeVenueSession();
  swap.scene.submissions.push(structuredClone(f.scene.submissions.at(-1)!));
  const admitted = structuredClone(f.scene);
  const expected = f.scene.sceneRevision;
  f.setBusy(true);
  now = new Date("2026-11-02T10:05:00Z");
  await f.service.activeVenueSession();
  assert.deepEqual(f.scene.activeIds, ["maya"], "admitted exchange keeps original attendance until it settles");
  f.setBusy(false);
  await f.service.activeVenueSession();
  assert.deepEqual(f.scene.activeIds, [], "Maya leaves without requiring another player message");
  assert.equal(f.scene.conversationThrough, "garden-exchange");
  assert.equal(f.scene.lines.at(-1)!.presenceChange, true);
  assert.equal(f.scene.zoneId, "community", "the player remains in the garden");
  assert(f.scene.sceneRevision > expected, "a stale send cannot use its old audience revision");
  assert.deepEqual(admitted.activeIds, ["maya"]);
  assert.equal(admitted.continuity!.capturedAt, "2026-11-02T09:57:00.000Z");
  now = new Date("2026-11-02T11:57:00Z");
  await swap.service.activeVenueSession();
  assert.deepEqual(swap.scene.activeIds, ["jimmy"]);
  assert.equal(
    swap.scene.conversationThrough,
    "garden-exchange",
    "A different person taking the same spot starts a fresh conversation.",
  );
  f.restart();
  assert.equal(f.scene.conversationThrough, "garden-exchange", "A restart keeps the conversation boundary.");
  assert.equal(f.scene.lines.at(-1)!.presenceChange, true, "attendance notice survives saved-world decoding");
  await f.service.activeVenueSession();
  assert.deepEqual(f.scene.activeIds, ["jimmy"]);
  assert.deepEqual(f.scene.lines[0]!.heardBy, ["maya"], "Jimmy never becomes an earlier witness");
  assert.match(String(publicSceneAuthority(f.scene).currentTime), /11:57/);
  assert.equal(f.scene.status, "active");
  assert(!f.scene.lines.some((line) => line.role === "user"), "time advancement invents no player participation");
  const count = f.scene.lines.length;
  await f.service.activeVenueSession();
  assert.equal(f.scene.lines.length, count, "a repeated read cannot duplicate transitions");
  now = new Date("2026-11-02T12:31:00Z");
  await f.service.activeVenueSession();
  assert.deepEqual(f.scene.activeIds, [], "Jimmy also leaves on schedule");
  const original = f.scene.lines[0];
  now = new Date("2026-11-03T09:51:00Z");
  await f.service.activeVenueSession();
  assert.deepEqual(f.scene.activeIds, ["maya"]);
  assert.deepEqual(f.scene.lines[0], original, "next-day continuation preserves accepted earlier history");
  f.world.venues[0]!.zones!.find((zone) => zone.id === "community")!.description = "A newly built pergola";
  await f.service.activeVenueSession();
  assert.equal(
    sceneContinuityView(f.world, f.scene).venues[0]!.zones!.find((zone) => zone.id === "community")!.description,
    "A newly built pergola",
  );

  now = new Date("2026-11-02T09:50:00Z");
  const interrupted = fixture();
  interrupted.scene.operation = {
    id: "pending",
    kind: "turn",
    status: "interrupted",
    error: "Interrupted",
    sceneRevision: interrupted.scene.sceneRevision,
  } as any;
  now = new Date("2026-11-02T11:57:00Z");
  interrupted.restart();
  const saved = JSON.stringify(interrupted.scene);
  await interrupted.service.activeVenueSession();
  assert.equal(JSON.stringify(interrupted.scene), saved, "restart cannot strand admitted work by advancing its Scene");

  now = new Date("2026-11-02T09:50:00Z");
  const completing = fixture();
  completing.scene.operation = {
    id: "accepted-move",
    kind: "turn",
    status: "running",
    error: "",
    checkpoints: {},
    attempts: {},
    input: {},
    snapshot: null,
  } as any;
  completing.scene.accompanying = [{ characterId: "maya", zoneId: "exterior" }];
  completing.setBusy(true);
  now = new Date("2026-11-02T11:57:00Z");
  await completing.service.refreshZoneParticipants(completing.scene, true);
  assert.deepEqual(completing.scene.activeIds, [], "completion publishes evidenced resident movement immediately");
  assert.equal(
    completing.scene.sceneAttendance!.capturedAt,
    "2026-11-02T09:50:00.000Z",
    "completion does not resynchronize the admitted request with later schedules",
  );

  now = new Date("2026-11-02T09:50:00Z");
  const incomplete = fixture();
  incomplete.scene.sceneAttendance = undefined;
  now = new Date("2026-11-02T11:57:00Z");
  const incompleteSource = structuredClone(incomplete.scene);
  await assert.rejects(incomplete.service.activeVenueSession(), /no current live admission/);
  assert.deepEqual(incomplete.scene, incompleteSource);

  now = new Date("2026-11-02T09:50:00Z");
  const crowded = fixture();
  crowded.scene.zoneId = "exterior";
  crowded.scene.area = "outside";
  crowded.scene.accompanying = [{ characterId: "maya", zoneId: "exterior" }];
  for (let i = 0; i < 4; i++) {
    const person = structuredClone(crowded.world.villagers[1]!);
    person.characterId = `guest-${i}`;
    person.cardSnapshot.id = person.characterId;
    person.cardSnapshot.name = `Guest ${i}`;
    person.agenda = agendaFixture({
      day: [{ startMinute: 0, endMinute: 1440, venueId: "garden", zoneId: "exterior", activity: "Visiting" }],
    });
    crowded.world.villagers.push(person);
  }
  now = new Date("2026-11-02T09:57:00Z");
  await crowded.service.requireLiveVenueSession(crowded.scene.id);
  assert.equal(crowded.scene.activeIds.length, 4, "scheduled arrivals respect occupied Scene positions");
  assert(crowded.scene.activeIds.includes("maya"), "a present companion is not displaced by a scheduled arrival");
  assert.equal(crowded.scene.sceneAttendance!.occupants.filter((person) => person.zoneId === "exterior").length, 4);
  await crowded.service.requireLiveVenueSession(crowded.scene.id);
  assert.equal(crowded.scene.activeIds.length, 4, "capacity resolution keeps refresh and navigation usable");
  const displaced = crowded.scene.sceneAttendance!.occupants.find(
    (person) => person.characterId.startsWith("guest-") && person.zoneId !== "exterior",
  )!;
  assert(displaced, "one scheduled arrival uses the existing fallback placement");
  assert(
    liveSceneEncounterConflicts(crowded.world, crowded.scene, now).has(displaced.characterId),
    "capacity-displaced residents cannot encounter someone at their old scheduled position",
  );

  now = new Date("2026-11-02T09:50:00Z");
  const spatial = fixture();
  spatial.world.villagers[1]!.agenda = agendaFixture({
    day: [{ startMinute: 0, endMinute: 1440, venueId: "garden", zoneId: "community", activity: "Reading" }],
  });
  spatial.scene.accompanying = [{ characterId: "maya", zoneId: "exterior" }];
  await spatial.service.activeVenueSession();
  const conflicts = liveSceneEncounterConflicts(spatial.world, spatial.scene, now);
  assert.deepEqual([...conflicts], ["maya"]);
  const currentMoment = deriveVillageMoment({
    foundedAt: spatial.world.foundedAt,
    seed: spatial.world.seed,
    timeZone: "UTC",
    now,
  });
  assert.equal(residentPlanningOpportunity(spatial.world, currentMoment, now.toISOString())!.kind, "encounter");
  const opportunity = residentPlanningOpportunity(spatial.world, currentMoment, now.toISOString(), conflicts);
  assert.equal(opportunity, null, "a moved resident cannot also trigger an encounter in the old scheduled Zone");
  assert.equal(
    liveSceneEncounterConflicts(spatial.world, { ...spatial.scene, status: "closed" }, now).size,
    0,
    "closed Scenes do not constrain current background attendance",
  );
  assert.equal(
    liveSceneEncounterConflicts(spatial.world, spatial.scene, new Date("2026-11-02T10:01:00Z")).size,
    0,
    "routine transitions release the spatial restriction even while an old request awaits recovery",
  );

  now = new Date("2026-11-02T09:50:00Z");
  const physical = fixture();
  const garden = physical.world.venues[0]!;
  initializeVenueAccess(garden);
  garden.zones!.find((zone) => zone.id === "community")!.access = {
    mode: "public",
    managerIds: [],
    memberIds: [],
    memberRoles: [],
    inviterIds: [],
    accompanied: false,
    visitorHours: [{ days: ["Monday"], start: "11:00", end: "12:00" }],
  };
  now = new Date("2026-11-02T11:57:00Z");
  await physical.service.activeVenueSession();
  const calendar = capturedSceneCalendar(physical.scene, physical.world.timeZone),
    zone = garden.zones!.find((zone) => zone.id === "community")!;
  assert.equal(calendar.time, "11:57");
  assert.equal(
    evaluateZoneAccess(garden, zone, "player", {
      ...sceneAccessContext(physical.scene),
      at: new ZonedDate(calendar.instant, calendar.timeZone),
    }).allowed,
    true,
    "Native visitor hours use the admitted current calendar",
  );
  assert.equal(
    evaluateZoneAccess(garden, zone, "player", {
      ...sceneAccessContext(physical.scene),
      at: new ZonedDate(physical.scene.startedAt, calendar.timeZone),
    }).allowed,
    false,
    "The original Scene start cannot substitute for a later admitted instant",
  );
  const lighting = fixture();
  lighting.scene.continuity = structuredClone(lighting.scene.continuity);
  const captured = lighting.scene.continuity!;
  captured.capturedAt = "2026-11-05T04:00:00Z";
  captured.facts.timeZone = "America/Los_Angeles";
  assert.equal(
    publicSceneAuthority(lighting.scene).lighting,
    "night",
    "Scene lighting follows the admitted instant and timezone",
  );
  captured.facts.timeZone = "Asia/Tokyo";
  assert.equal(publicSceneAuthority(lighting.scene).lighting, "day");

  const initialized: string[] = [];
  const visitorScene = fixture(async (_scope, character) => {
    initialized.push(character.characterId);
    return automaticVisitorSprites([{ filename: "untitled.png", url: "", label: "neutral" }], []);
  });
  const source = visitorScene.world.villagers.pop()!;
  visitorScene.world.visitors = [{ ...source, spriteManager: null, visitsEnabled: true, visitsRevision: "visits" }];
  visitorScene.world.communityVenueId = "garden";
  const nextVisit = Array.from({ length: 24 }, (_, day) => new Date(Date.UTC(2026, 10, 3 + day, 9))).find((at) => {
    const probe = structuredClone(visitorScene.world);
    settleVisitorTrip(probe, at);
    return visitingCharacters(probe, at)[0];
  });
  assert(nextVisit);
  now = nextVisit;
  visitorScene.setBusy(true);
  await visitorScene.service.activeVenueSession();
  assert.deepEqual(initialized, [], "Admitted Scene work keeps its original appearance.");
  visitorScene.setBusy(false);
  await visitorScene.service.activeVenueSession();
  assert.deepEqual(initialized.sort(), ["jimmy", "maya"]);
  assert.equal(visitorScene.scene.continuity?.facts.visitors?.[0]?.sprite?.expressions[0]?.filename, "untitled.png");
  assert.equal(visitorScene.scene.continuity?.facts.villagers[0]?.sprite?.expressions[0]?.filename, "untitled.png");
} finally {
  releaseClock();
}
console.log("PASS native Scene schedules, absence, historical witnesses, request holds and captured calendars");
