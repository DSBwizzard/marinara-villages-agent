// Test cases: weekly-agenda/visibility, weekly-agenda/agreement, weekly-agenda/shared-scene, weekly-agenda/opening-offer-echo, weekly-agenda/scene-scheduling, weekly-agenda/compact-context, weekly-agenda/coverage, weekly-agenda/pending-dates, weekly-agenda/return-refresh, weekly-agenda/trespass-authorization, weekly-agenda/captured-trespass-slots, weekly-agenda/rebuild-and-zone-outings, weekly-agenda/dated-rest, weekly-agenda/continuous-rest
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mock } from "node:test";
import { runCase } from "../scripts/test-cases.mjs";
import { ZonedDate } from "../packages/villages/src/shared/helpers/zoned-date.js";
import { starterAgendaBase } from "../packages/villages/src/server/domain/rules/compact-founding-rules.js";
import { packagedSceneServer } from "./fixtures/packaged-scene-server.fixture.js";
import { createWeeklyAgenda } from "../packages/villages/src/server/features/residents/weekly-agenda-service.js";
import { venueFixture } from "./helpers/venues.fixture.js";
import { defaultVenueSpace } from "../packages/villages/src/server/domain/rules/venue-model.js";
import { accessibleVenueRoute } from "../packages/villages/src/server/domain/rules/venue-path.js";
import { scheduledTrespassDestination } from "../packages/villages/src/server/domain/rules/owned-routine.js";
import { villagePresence } from "../packages/villages/src/server/domain/rules/village-projections.js";
import { captureSceneAttendance } from "../packages/villages/src/server/domain/rules/scene-attendance.js";
import { agendaFixture } from "./helpers/agenda.fixture.js";
import { fixtureVillageState } from "./helpers/village-storage.fixture.js";
import {
  defaultVillageState,
  coerceVillageState,
} from "../packages/villages/src/server/domain/decoding/village-codec.js";
import {
  cancelAgendaAppointment,
  confirmAgendaAppointment,
  sceneAgendaContext,
  agendaWeek,
  repairSceneAppointment,
  applySceneAppointment,
} from "../packages/villages/src/server/domain/rules/agenda-overview.js";
import { arrangementRepairRecords } from "../packages/villages/src/server/domain/rules/repair-arrangements.js";
import { agendaRepairRecords, applyAgendaRepair } from "../packages/villages/src/server/domain/rules/repair-agenda.js";
import {
  activityMoments,
  keepsakeAvailable,
  recordSceneFollowup,
} from "../packages/villages/src/server/domain/rules/activity-followup.js";
import {
  agendaChangeSources,
  recordAgendaChanges,
} from "../packages/villages/src/server/domain/rules/agenda-changes.js";
import {
  activeAgendaSleep,
  agendaBlocksFor,
  agendaDateKey,
} from "../packages/villages/src/server/domain/rules/agenda-week.js";
import { captureSceneLayout } from "../packages/villages/src/server/domain/rules/scene-layout.js";
import { coerceSession } from "../packages/villages/src/server/domain/decoding/scene-codec.js";
import {
  fittedNarrationReadset,
  narrationContinuityContext,
} from "../packages/villages/src/server/domain/rules/narration-context.js";
import { acceptNarration } from "../packages/villages/src/server/domain/rules/narration-native.js";
import { memoryHash } from "../packages/villages/src/server/domain/rules/memory-integrity.js";
import { zoneEventScene } from "../packages/villages/src/server/domain/rules/zone-events.js";
import { continuityActor } from "../packages/villages/src/server/domain/rules/continuity-actors.js";
import { planRoutineDays } from "../packages/villages/src/server/domain/rules/resident-agenda.js";
import {
  agendaCalendar,
  agendaCoverage,
  agendaPlanningStart,
  shiftAgendaDate,
  applyWeeklyAgenda,
  assertTodayAgendas,
  weeklyAgendaSlots,
  weeklyRestPlans,
  weeklyTrespassFits,
  weeklyVenueFits,
} from "../packages/villages/src/server/domain/rules/weekly-agenda.js";

const at = "2026-11-10T08:00:00.000Z";
const later = "2026-11-10T08:01:00.000Z";
const tomorrow = "2026-11-11";
const when = new Date(at);
const time = { date: tomorrow, startMinute: 720, endMinute: 780, venueId: "mill", zoneId: "exterior" };

function fixture({ oldCompactCapture = false } = {}) {
  const world = { ...defaultVillageState(), seed: "agenda", setupAt: at, foundedAt: at, timeZone: "UTC" };
  const venue = venueFixture({ id: "mill", name: "The Mill", category: "public" });
  world.venues.push(venue);
  const resident = {
    characterId: "mara",
    incarnation: "mara-one",
    letterFontId: "caveat",
    addedAt: at,
    cardSnapshot: {
      id: "mara",
      name: "Mara",
      revision: 1 as const,
      capturedAt: at,
      sourceStatus: "available" as const,
      tags: [],
    },
    wishes: [],
    agenda: agendaFixture({
      day: [
        { startMinute: 0, endMinute: 360, venueId: "", activity: "Sleep", essential: true },
        { startMinute: 540, endMinute: 660, venueId: venue.id, zoneId: "exterior", activity: "Sort maps" },
      ],
    }),
  };
  world.villagers.push(resident);
  const scene = zoneEventScene(
    coerceSession({
      version: 5,
      id: "scene",
      placeId: venue.id,
      placeName: venue.name,
      zoneId: "exterior",
      villageSeed: world.seed,
      sceneRevision: 1,
      startedAt: at,
      lastActivityAt: at,
      status: "active",
      activeIds: ["mara"],
      participants: [{ characterId: "mara", name: "Mara", doing: "Talking" }],
      sceneAttendance: {
        capturedAt: at,
        layout: captureSceneLayout(venue),
        occupants: [{ characterId: "mara", name: "Mara", doing: "Talking", zoneId: "exterior" }],
      },
    }),
    venue,
  );
  function publish(
    raw: Record<string, unknown>,
    operation: string,
    input: string,
    authority = world,
    source = scene,
    instant = at,
    captured = authority,
  ) {
    const context = narrationContinuityContext(captured, source, venue, operation, input, instant);
    const readset = fittedNarrationReadset(
      captured,
      context,
      context.parts.flatMap(({ block }) => (block.evidenceId ? [block.evidenceId] : [])),
    );
    return acceptNarration(
      authority,
      {
        raw,
        responseDigest: memoryHash(raw),
        readset: {
          ...readset,
          ...(oldCompactCapture ? { compactSceneDecisions: true as const } : {}),
          agendaOptions: sceneAgendaContext(
            world,
            [{ characterId: "mara", doing: "Talking" }],
            new Date(instant),
            venue.id,
            [{ id: venue.id, zones: [{ id: "exterior" }] }],
          ).agendaOptions,
          agendaVenues: [{ id: venue.id, zones: ["exterior"] }],
        },
      },
      operation,
      instant === at ? later : instant,
    );
  }
  return { world, resident, publish, scene };
}

await runCase("weekly-agenda/coverage", () => {
  const { world, resident } = fixture();
  world.timeZone = "America/Los_Angeles";
  resident.agenda.calendarVersion = 1;
  resident.agenda.starterWeekThrough = "2026-11-10";
  resident.agenda.manualWeek = { actionId: "tomorrow", from: "2026-11-12", through: "2026-11-18" };
  const before = new Date("2026-11-11T07:59:59Z");
  const after = new Date("2026-11-11T08:00:00Z");
  assert.equal(agendaCoverage(world, before).ready.length, 1);
  assert.doesNotThrow(() => assertTodayAgendas(world, before));
  assert.throws(() => assertTodayAgendas(world, after), /today’s Agendas/);
  resident.agenda.weeklyFrom = "2026-11-11";
  resident.agenda.weeklyThrough = "2026-11-17";
  const restored = coerceVillageState(world);
  assert.doesNotThrow(() => assertTodayAgendas(restored, after));
});

await runCase("weekly-agenda/trespass-authorization", () => {
  const { world, resident } = fixture();
  const venue = (world.venues[0] = venueFixture({
    ...world.venues[0],
    zones: [
      {
        ...defaultVenueSpace("other"),
        id: "hall",
        name: "Staff Hall",
        kind: "restricted",
        connectedTo: ["exterior", "room"],
      },
      { ...defaultVenueSpace("other"), id: "room", name: "Room 3", kind: "restricted", connectedTo: ["hall"] },
    ],
  }));
  const hall = venue.zones!.find(({ id }) => id === "hall")!;
  const room = venue.zones!.find(({ id }) => id === "room")!;
  const date = new Date(tomorrow + "T12:00:00Z");
  const slot = { date: tomorrow, part: 2, startMinute: 720, endMinute: 780 };
  const old = { startMinute: 720, endMinute: 780, venueId: "", activity: "Read at home", flexible: true };
  resident.agenda = agendaFixture({ day: [old], plannedDays: { [tomorrow]: [old] } });
  const choice = {
    activity: "Check for a hidden keepsake",
    venueId: venue.id,
    zoneId: room.id,
    trespass: true as const,
  };
  const fits = () => weeklyTrespassFits(world, resident.characterId, date, { ...choice, ...slot });
  assert.equal(fits(), true, "Both restricted Zones can be crossed for this scheduled endpoint.");
  assert.equal(accessibleVenueRoute(world, venue, "player", room.id, date), false);
  assert.equal(accessibleVenueRoute(world, venue, resident.characterId, room.id, date), false);
  hall.closed = true;
  assert.equal(fits(), false);
  hall.closed = false;
  const banned = {
    id: "ban",
    zoneId: hall.id,
    visitorId: resident.characterId,
    issuerId: "player",
    active: true,
    issuedAt: at,
    sourceLineIds: [],
  };
  venue.access!.bans.push(banned);
  assert.equal(fits(), false, "An intermediate ban is still authoritative.");
  venue.access!.bans.pop();

  room.access!.mode = "public";
  room.access!.visitorHours = [{ days: ["Wednesday"], start: "12:20", end: "12:40" }];
  assert.equal(fits(), false, "A visit that becomes authorized halfway through is ineligible as a trespass.");
  room.access!.mode = "permission-required";
  room.access!.visitorHours = "always";
  venue.access!.work = [
    {
      characterId: resident.characterId,
      activity: "Work in Room 3",
      zoneId: room.id,
      accessZoneIds: [hall.id, room.id],
      days: ["Wednesday"],
      startMinute: 740,
      endMinute: 760,
    },
  ];
  assert.equal(fits(), false, "A shift that grants entry during the proposed visit invalidates the trespass slot.");
  venue.access!.work = [];
  const crowd = Array.from({ length: 4 }, (_, index) => {
    const member = structuredClone(resident);
    member.characterId = member.cardSnapshot.id = "occupant-" + index;
    member.incarnation = member.characterId;
    member.agenda = agendaFixture({ day: [{ ...old, venueId: venue.id, zoneId: room.id }] });
    hall.access!.memberIds.push(member.characterId);
    room.access!.memberIds.push(member.characterId);
    return member;
  });
  world.villagers.push(...crowd);
  assert.equal(fits(), false, "A full destination is ineligible even when the route is open.");
  world.villagers.splice(1);
  assert.equal(fits(), true);

  room.access!.memberIds.push(resident.characterId);
  const settled: string[] = [];
  assert.equal(
    applyWeeklyAgenda(world, resident, when, [slot], [choice], {
      onSettledDate: (key) => settled.push(key),
    }),
    0,
    "A grant issued after capture keeps the existing activity.",
  );
  assert.deepEqual(settled, [tomorrow], "The stale choice leaves a settled day for the existing job.");
  assert.deepEqual(resident.agenda.plannedDays?.[tomorrow], [old]);
  room.access!.memberIds = [];
  assert.equal(applyWeeklyAgenda(world, resident, when, [slot], [choice]), 1);
  const repair = agendaRepairRecords(world, resident, at).find(({ agenda }) => agenda?.date === tomorrow);
  assert.equal(repair?.agenda?.blocks.find(({ activity }) => activity === choice.activity)?.trespass, true);
  assert(
    !agendaWeek(world, resident.characterId, when, false).days[1]?.blocks.some(
      ({ activity }) => activity === choice.activity,
    ),
  );
  assert.equal(villagePresence(world, 720, date).get(resident.characterId)?.zoneId, room.id);
  let captured = captureSceneAttendance(world, venue.id, date);
  assert.equal(
    captured.occupants.find(({ characterId }) => characterId === resident.characterId)?.scheduledTrespass,
    "permission-required",
  );
  assert(
    !captured.occupants.some(({ characterId, zoneId }) => characterId === resident.characterId && zoneId === hall.id),
  );

  hall.closed = true;
  planRoutineDays(world, when);
  assert.equal(
    resident.agenda.plannedDays?.[tomorrow]?.[0]?.trespass,
    true,
    "An access check preserves the saved intent.",
  );
  assert.notEqual(villagePresence(world, 720, date).get(resident.characterId)?.zoneId, room.id);
  hall.closed = false;
  room.access!.memberIds.push(resident.characterId);
  assert.equal(scheduledTrespassDestination(world, resident.characterId, choice, date)?.requiresTrespass, true);
  captured = captureSceneAttendance(world, venue.id, date);
  assert.equal(
    captured.occupants.find(({ characterId }) => characterId === resident.characterId)?.scheduledTrespass,
    undefined,
  );
  hall.access!.memberIds.push(resident.characterId);
  assert.equal(scheduledTrespassDestination(world, resident.characterId, choice, date)?.requiresTrespass, false);
});

await runCase("weekly-agenda/captured-trespass-slots", () => {
  const { planner } = createWeeklyAgenda({} as never);
  const slots = Array.from({ length: 4 }, (_, position) => ({
    date: tomorrow,
    part: 2,
    startMinute: 720 + position * 45,
    endMinute: 765 + position * 45,
  }));
  const resident = { id: "mara", incarnation: "mara-one", generatedAt: at, name: "Mara", slots, recent: [] };
  const input = (captured: boolean) => ({
    start: tomorrow,
    end: tomorrow,
    residents: [
      {
        ...resident,
        places: [
          {
            id: "mill",
            name: "Mill",
            restrictedZones: [{ id: "room", name: "Room 3", ...(captured ? { slots: [0] } : {}) }],
            ordinaryZones: [{ id: "common", name: "Bar Room", slots: [0] }],
          },
        ],
      },
    ],
  });
  const restore = (captured: boolean, rows: unknown[], key = "weekly-agenda-v9") =>
    planner.recoverSavedResult(input(captured), [
      {
        key,
        status: "completed",
        response: { content: JSON.stringify({ plans: { "1-1": rows } }), finishReason: "stop" },
      } as never,
    ])?.choices[0];
  const ordinary = ["Sharpen pencils", "Bind a notebook", "Sort maps"];
  const trespass = ["Check for a hidden keepsake", 1, 1];
  assert.equal(restore(true, [trespass, ...ordinary])?.[0]?.trespass, true);
  assert.equal(
    restore(true, [null, trespass, ...ordinary])?.[0]?.activity,
    ordinary[0],
    "Removing an invalid earlier row cannot move a trespass into an offered slot.",
  );
  assert.equal(
    restore(false, [null, trespass, ...ordinary], "weekly-agenda-v8")?.[0]?.trespass,
    true,
    "A saved response with the old capture format remains replayable.",
  );
  const visit = ["Play pool", 1, 1, "visit"];
  assert.equal(restore(true, [visit, ...ordinary], "weekly-agenda-v10")?.[0]?.zoneId, "common");
  assert.equal(restore(true, [null, visit, ...ordinary], "weekly-agenda-v10")?.[0]?.activity, ordinary[0]);
});

await runCase("weekly-agenda/rebuild-and-zone-outings", () => {
  const { world, resident } = fixture();
  const base = world.venues[0]!;
  const venue = (world.venues[0] = venueFixture({
    ...base,
    zones: [
      ...(base.zones ?? []),
      { ...defaultVenueSpace("public"), id: "hall", name: "Hall", kind: "public", connectedTo: ["exterior", "bar"] },
      { ...defaultVenueSpace("public"), id: "bar", name: "Bar Room", kind: "public", connectedTo: ["hall"] },
    ],
  }));
  const room = venue.zones!.find(({ id }) => id === "bar")!;
  room.access!.visitorHours = [{ days: ["Wednesday"], start: "07:00", end: "16:00" }];
  const date = new ZonedDate(tomorrow + "T12:00:00Z", "UTC");
  const rest = { startMinute: 0, endMinute: 420, venueId: "", essential: true, activity: "Resting in chambers" };
  const chores = {
    startMinute: 420,
    endMinute: 1440,
    venueId: "",
    flexible: false,
    activity: "Copy records for hours",
  };
  resident.agenda = agendaFixture({
    day: [rest, chores],
    plannedDays: { [tomorrow]: [rest, chores] },
    reservations: [
      {
        id: "appointment",
        source: "appointment",
        dateKey: tomorrow,
        startMinute: 600,
        endMinute: 660,
        venueId: "",
        activity: "Keep appointment",
        replaces: "flexible",
      },
    ],
  });
  const slots = weeklyAgendaSlots(resident.agenda, date, resident.characterId, true);
  assert.equal(slots[0]!.startMinute, 420);
  assert(slots.every((slot) => slot.endMinute <= 600 || slot.startMinute >= 660));
  const slot = (startMinute: number, endMinute: number) => ({ date: tomorrow, part: 2, startMinute, endMinute });
  const pool = { activity: "Play pool", venueId: venue.id, zoneId: room.id };
  const outside = { activity: "Watch the street", venueId: venue.id, zoneId: "exterior" };
  const at = (minute: number) => new ZonedDate(date.getTime() + (minute - 720) * 60_000, "UTC");
  assert.equal(weeklyVenueFits(world, resident.characterId, date, { ...slot(900, 990), ...pool }, false), false);
  assert.equal(weeklyVenueFits(world, resident.characterId, date, { ...slot(1200, 1260), ...outside }, false), true);
  const hall = venue.zones!.find(({ id }) => id === "hall")!;
  hall.closed = true;
  assert.equal(
    weeklyVenueFits(world, resident.characterId, date, { ...slot(720, 780), ...pool, exactZone: true }, false),
    false,
  );
  hall.closed = false;
  const placed = applyWeeklyAgenda(
    world,
    resident,
    new ZonedDate(when, "UTC"),
    [slot(720, 780), slot(900, 990), slot(1200, 1260)],
    [pool, { ...pool, activity: "Play after closing" }, outside],
    { rebuild: true },
  );
  assert.equal(placed, 2);
  const agenda = agendaBlocksFor(resident.agenda, date);
  assert(!agenda.some(({ activity }) => activity === chores.activity || activity === "Play after closing"));
  assert(agenda.some(({ activity, purpose }) => activity === rest.activity && purpose === "rest"));
  assert(agenda.some(({ activity }) => activity === "Keep appointment"));
  const restored = coerceVillageState(JSON.parse(JSON.stringify(world)));
  assert(
    agendaBlocksFor(restored.villagers[0]!.agenda!, date).some(
      ({ activity, exactZone }) => activity === pool.activity && exactZone,
    ),
  );
  assert.equal(villagePresence(world, 730, at(730)).get(resident.characterId)?.zoneId, room.id);
  room.access!.visitorHours = [{ days: ["Wednesday"], start: "07:00", end: "12:00" }];
  assert.notEqual(
    villagePresence(world, 730, at(730)).get(resident.characterId)?.id,
    venue.id,
    "A room that closes after scheduling cannot redirect an indoor activity to the Entrance.",
  );
  assert.equal(villagePresence(world, 1210, at(1210)).get(resident.characterId)?.zoneId, "exterior");
  venue.residentIds = [resident.characterId];
  hall.closed = true;
  room.access!.visitorHours = [{ days: ["Wednesday"], start: "07:00", end: "16:00" }];
  assert.notEqual(
    villagePresence(world, 730, at(730)).get(resident.characterId)?.zoneId,
    room.id,
    "Fallback at a Villager's home still checks the route to its Zones.",
  );
  resident.agenda.activeDay = {
    dateKey: tomorrow,
    weekday: "Wednesday",
    blocks: [rest, chores],
    scheduleInformed: true,
  };
  assert.equal(agendaPlanningStart(resident.agenda, date, 480), 1440, "An activity already underway keeps its time.");
  resident.agenda.repairedDays = [tomorrow];
  assert.deepEqual(weeklyAgendaSlots(resident.agenda, date, resident.characterId, true), []);
});

await runCase("weekly-agenda/dated-rest", () => {
  const { world, resident } = fixture();
  const first = new ZonedDate(tomorrow + "T12:00:00Z", "UTC");
  const days = Array.from({ length: 7 }, (_, index) => shiftAgendaDate(first, index));
  const seed = resident.characterId;
  const profile = (rest: unknown[]) => starterAgendaBase({ routine: "A settled routine", rest }, tomorrow, 1).agenda;
  const overnight = { kind: "sleep", startMinute: 1380, endMinute: 420 };
  const agenda = (resident.agenda = profile([overnight]));
  const awake = { ...profile([overnight]), restRequired: false };
  const awakeResident = { ...resident, agenda: awake };
  const awakeSlots = days.flatMap((day) => weeklyAgendaSlots(awake, day, seed, true));
  assert.equal(weeklyRestPlans(awake, days, seed).size, 0);
  assert.equal(awakeSlots[0]!.startMinute, 0);
  assert.equal(awakeSlots.at(-1)!.endMinute, 1440);
  assert(
    applyWeeklyAgenda(
      world,
      awakeResident,
      new ZonedDate(when, "UTC"),
      awakeSlots,
      awakeSlots.map(() => ({ activity: "Polish the brass fittings", venueId: "" })),
      { rebuild: true, varyRest: true },
    ) > 0,
  );
  assert(Object.values(awake.plannedDays!).every((blocks) => blocks.every((block) => !block.restKind)));
  assert(
    awake.week!.Monday!.some((block) => block.restKind === "sleep"),
    "Keep the resident's rest template.",
  );
  const awakeSaved = coerceVillageState({ ...world, villagers: [awakeResident] }).villagers[0]!.agenda!;
  assert.equal(awakeSaved.restRequired, false);
  awakeSaved.restRequired = true;
  assert([...weeklyRestPlans(awakeSaved, days, seed).values()].flat().some((block) => block.restKind === "sleep"));
  const firstRest = { ...profile([]), restRequired: true };
  assert(weeklyAgendaSlots(firstRest, days[0]!, seed, true)[0]!.startMinute >= 420);
  assert([...weeklyRestPlans(firstRest, days, seed).values()].flat().some((block) => block.restKind === "sleep"));
  agenda.reservations = [
    {
      id: "dawn-duty",
      source: "work",
      dateKey: agendaDateKey(days[2]!),
      startMinute: 405,
      endMinute: 480,
      venueId: "",
      activity: "Open the shop",
      replaces: "routine",
    },
  ];
  const plan = weeklyRestPlans(agenda, days, seed);
  const intervals = (date: Date) => plan.get(agendaDateKey(date)) ?? agenda.week!["Monday"]!.filter((b) => b.restKind);
  const nights = days.slice(0, -1).map((day, index) => {
    const bedtime = intervals(day).find((b) => b.endMinute === 1440)!;
    const wake = intervals(days[index + 1]!).find((b) => b.startMinute === 0)!;
    assert(bedtime && wake, "Both segments of a night meet at midnight.");
    return {
      bedtime: bedtime.startMinute,
      wake: wake.endMinute,
      duration: 1440 - bedtime.startMinute + wake.endMinute,
    };
  });
  assert(new Set(nights.map(({ bedtime }) => bedtime)).size > 1);
  assert(new Set(nights.map(({ wake }) => wake)).size > 1);
  assert(new Set(nights.map(({ duration }) => duration)).size > 1);
  assert(nights[1]!.wake <= 405);
  assert.equal(
    intervals(first)[0]?.endMinute,
    overnight.endMinute,
    "The night already begun before the planning week is kept.",
  );
  const slots = days.flatMap((day) => weeklyAgendaSlots(agenda, day, seed, true, 0, plan.get(agendaDateKey(day))));
  assert.equal(
    applyWeeklyAgenda(
      world,
      resident,
      new ZonedDate(when, "UTC"),
      slots,
      slots.map((_, index) => ({ activity: "Prepare something at home " + index, venueId: "" })),
      { rebuild: true, varyRest: true },
    ),
    slots.length,
  );
  agenda.weeklyFrom = tomorrow;
  agenda.weeklyThrough = agendaDateKey(days.at(-1)!);
  const restored = coerceVillageState(JSON.parse(JSON.stringify(world))).villagers[0]!.agenda!;
  assert(restored.datedRestDays?.length);
  for (const day of days) {
    const rest = agendaBlocksFor(restored, day).filter((b) => b.restKind === "sleep");
    assert.deepEqual(
      rest.map(({ startMinute, endMinute }) => [startMinute, endMinute]),
      intervals(day).map(({ startMinute, endMinute }) => [startMinute, endMinute]),
    );
  }
  const activeDate = days[2]!;
  restored.activeDay = {
    dateKey: agendaDateKey(activeDate),
    weekday: "Friday",
    blocks: restored.plannedDays![agendaDateKey(activeDate)]!,
    scheduleInformed: true,
  };
  assert.equal(activeAgendaSleep(restored, activeDate), undefined, "The usual hours cannot overwrite dated rest.");
  const bat = profile([{ kind: "sleep", startMinute: 360, endMinute: 840 }]);
  const daytime = [...weeklyRestPlans(bat, days, "bat").values()].flat();
  assert(daytime.length && daytime.every((b) => b.startMinute >= 330 && b.endMinute <= 870));
  const robot = profile([{ kind: "other", label: "Recharging", startMinute: 720, endMinute: 780 }]);
  const charge = [...weeklyRestPlans(robot, days, "robot").values()].flat();
  assert(charge.length && charge.every((b) => b.restKind === "other" && b.activity === "Recharging"));
  const admittedFlexibility = { timingMinutes: 180, shorterMinutes: 0, longerMinutes: 0 };
  robot.restFlexibility = admittedFlexibility;
  const wide = weeklyRestPlans(robot, days, seed);
  const recharging = [...wide.values()].flat();
  assert(recharging.every((b) => b.endMinute - b.startMinute === 60));
  assert(recharging.some((b) => b.endMinute <= 720 || b.startMinute >= 780));
  resident.agenda = robot;
  const robotSlots = days.flatMap((day) => weeklyAgendaSlots(robot, day, seed, true, 0, wide.get(agendaDateKey(day))));
  robot.restFlexibility = { timingMinutes: 0, shorterMinutes: 0, longerMinutes: 0 };
  applyWeeklyAgenda(
    world,
    resident,
    new ZonedDate(when, "UTC"),
    robotSlots,
    robotSlots.map(() => ({ activity: "Inspect components", venueId: "" })),
    { rebuild: true, varyRest: true, restFlexibility: admittedFlexibility },
  );
  const repairedRobot = coerceVillageState(JSON.parse(JSON.stringify(world))).villagers[0]!.agenda!;
  assert.deepEqual(repairedRobot.restFlexibility, robot.restFlexibility);
  assert(
    Object.values(repairedRobot.plannedDays!).some((blocks) =>
      blocks.some((b) => b.restOriginMinute === 720 && (b.endMinute <= 720 || b.startMinute >= 780)),
    ),
  );
  const fixedCharge = weeklyRestPlans(repairedRobot, days, seed);
  assert(fixedCharge.size > 0);
  for (const day of days) {
    const key = agendaDateKey(day);
    const blocks = fixedCharge.get(key) ?? agendaBlocksFor(repairedRobot, day).filter((b) => b.restKind === "other");
    assert.deepEqual(
      blocks.map(({ startMinute, endMinute }) => [startMinute, endMinute]),
      [[720, 780]],
      key,
    );
  }
  const variableBat = profile([{ kind: "sleep", startMinute: 360, endMinute: 840 }]);
  variableBat.restFlexibility = { timingMinutes: 180, shorterMinutes: 120, longerMinutes: 30 };
  const sleep = ["bat", "second-bat", "third-bat"].flatMap((id) =>
    [...weeklyRestPlans(variableBat, days, id).values()].flat(),
  );
  assert(sleep.some((b) => Math.abs(b.startMinute - 360) > 30 || Math.abs(b.endMinute - 840) > 30));
  const lengths = sleep.map((b) => b.endMinute - b.startMinute);
  assert(lengths.every((length) => length >= 360 && length <= 510));
  assert(lengths.some((length) => length < 480));
  assert(lengths.some((length) => length > 480));
  const adjacent = profile([
    { kind: "sleep", startMinute: 60, endMinute: 75 },
    { kind: "sleep", startMinute: 75, endMinute: 90 },
  ]);
  const usual = adjacent.week!["Wednesday"]!.filter((block) => block.restKind);
  adjacent.datedRestDays = [tomorrow];
  adjacent.plannedDays = {
    [tomorrow]: [
      { ...usual[0]!, startMinute: 30, endMinute: 45 },
      { ...usual[1]!, startMinute: 60, endMinute: 75 },
    ],
  };
  adjacent.restFlexibility = { timingMinutes: 0, shorterMinutes: 0, longerMinutes: 0 };
  assert.deepEqual(
    weeklyRestPlans(adjacent, days, "legacy6")
      .get(tomorrow)
      ?.map(({ startMinute, endMinute }) => [startMinute, endMinute]),
    [
      [60, 75],
      [75, 90],
    ],
  );
  const crossed = profile([
    { kind: "sleep", startMinute: 60, endMinute: 120 },
    { kind: "sleep", startMinute: 150, endMinute: 210 },
  ]);
  const crossedUsual = crossed.week!["Wednesday"]!.filter((block) => block.restKind);
  crossed.datedRestDays = [tomorrow];
  crossed.plannedDays = {
    [tomorrow]: [
      { ...crossedUsual[1]!, startMinute: 30, endMinute: 90, restOriginMinute: 150 },
      { ...crossedUsual[0]!, startMinute: 150, endMinute: 210, restOriginMinute: 60 },
    ],
  };
  crossed.restFlexibility = adjacent.restFlexibility;
  assert.deepEqual(
    weeklyRestPlans(crossed, days, "wide1")
      .get(tomorrow)
      ?.map(({ startMinute, endMinute }) => [startMinute, endMinute]),
    [
      [60, 120],
      [150, 210],
    ],
  );
  assert.equal(weeklyRestPlans(profile([]), days, "no-rest").size, 0);
  const split = profile([
    { kind: "sleep", startMinute: 60, endMinute: 240 },
    { kind: "sleep", startMinute: 300, endMinute: 420 },
  ]);
  assert(
    [...weeklyRestPlans(split, days, "split").values()].every(
      (blocks) => blocks.length === 2 && blocks[0]!.endMinute <= blocks[1]!.startMinute,
    ),
  );
  const busy = profile([overnight]);
  const busyDate = days[1]!;
  busy.reservations = [
    { ...agenda.reservations[0]!, dateKey: agendaDateKey(busyDate), startMinute: 450, endMinute: 1380 },
  ];
  assert.equal(weeklyAgendaSlots(busy, busyDate, seed, true).length, 1);
  for (let trial = 0; trial < 10; trial++) {
    const trialSeed = "busy" + trial;
    const proposal = weeklyRestPlans(busy, days.slice(0, 3), trialSeed);
    const rest = proposal.get(agendaDateKey(busyDate));
    assert(weeklyAgendaSlots(busy, busyDate, trialSeed, true, 0, rest).length > 0);
    if (rest) assert(rest.find((block) => block.startMinute === 0)!.endMinute <= 420);
  }
  const repaired = profile([overnight]);
  repaired.repairedDays = [agendaDateKey(days[1]!)];
  const pending = weeklyRestPlans(repaired, days, seed);
  assert(!pending.has(agendaDateKey(days[1]!)));
  const beforeLock = pending.get(agendaDateKey(days[0]!));
  const afterLock = pending.get(agendaDateKey(days[2]!));
  assert((beforeLock?.find((block) => block.endMinute === 1440)?.startMinute ?? 1380) === 1380);
  assert((afterLock?.find((block) => block.startMinute === 0)?.endMinute ?? 420) === 420);
});

await runCase("weekly-agenda/continuous-rest", () => {
  const { world, resident } = fixture();
  const first = new ZonedDate(tomorrow + "T12:00:00Z", "UTC");
  const days = Array.from({ length: 7 }, (_, index) => shiftAgendaDate(first, index));
  const origin = agendaDateKey(days[2]!);
  const following = agendaDateKey(days[3]!);
  const profile = (startMinute: number, endMinute: number) => {
    const { agenda } = starterAgendaBase(
      { routine: "A routine", rest: [{ kind: "sleep", startMinute, endMinute }] },
      tomorrow,
      1,
    );
    agenda.restFlexibility = { timingMinutes: 120, shorterMinutes: 0, longerMinutes: 0 };
    return agenda;
  };
  const agenda = (resident.agenda = profile(1380, 420));
  const seeds = Array.from({ length: 100 }, (_, index) => "cross-midnight-" + index);
  const afterMidnight = (rest: ReturnType<typeof weeklyRestPlans>) =>
    rest.get(following)?.find(({ restOriginDate }) => restOriginDate === origin);
  const seed = seeds.find((seed) => afterMidnight(weeklyRestPlans(agenda, days, seed))?.startMinute === 60);
  assert(seed, "An 11 PM sleeper can go to bed at 1 AM.");
  resident.characterId = seed;
  resident.cardSnapshot.id = seed;
  const rest = weeklyRestPlans(agenda, days, seed);
  assert.equal(afterMidnight(rest)?.endMinute, 540, "The eight-hour sleep stays whole until 9 AM.");
  assert(rest.get(origin)?.every((block) => block.restOriginDate !== origin && block.endMinute < 1440));
  assert(
    weeklyRestPlans(agenda, days, seed, undefined, false)
      .get(origin)
      ?.some((block) => block.endMinute === 1440),
  );

  const booked = structuredClone(agenda);
  booked.reservations = [
    {
      id: "opening",
      source: "work",
      dateKey: following,
      startMinute: 510,
      endMinute: 600,
      venueId: "",
      activity: "Open the store",
      replaces: "routine",
    },
  ];
  assert.notEqual(afterMidnight(weeklyRestPlans(booked, days, seed))?.startMinute, 60);
  const locked = { ...agenda, repairedDays: [following] };
  assert(!afterMidnight(weeklyRestPlans(locked, days, seed)));

  const slots = days.flatMap((day) => weeklyAgendaSlots(agenda, day, seed, true, 0, rest.get(agendaDateKey(day))));
  const choices = slots.map(() => ({ activity: "Plan at home", venueId: "" }));
  const now = new ZonedDate(when, "UTC");
  const before = structuredClone(agenda);
  assert.equal(
    applyWeeklyAgenda(
      world,
      resident,
      now,
      slots,
      choices.map((choice, index) => (slots[index]!.date === following ? null : choice)),
      { rebuild: true, varyRest: true },
    ),
    0,
  );
  assert.deepEqual(agenda, before, "A missing day cannot publish just one side of a rest change.");
  assert(applyWeeklyAgenda(world, resident, now, slots, choices, { rebuild: true, varyRest: true }));
  agenda.weeklyFrom = tomorrow;
  agenda.weeklyThrough = agendaDateKey(days.at(-1)!);
  const restored = coerceVillageState(JSON.parse(JSON.stringify(world))).villagers[0]!.agenda!;
  assert(restored.datedRestDays?.includes(origin));
  assert(!agendaBlocksFor(restored, days[2]!).some((block) => block.restKind && block.endMinute === 1440));
  assert.equal(
    agendaBlocksFor(restored, days[3]!).find(({ restOriginDate }) => restOriginDate === origin)?.startMinute,
    60,
  );
  restored.restFlexibility = { timingMinutes: 0, shorterMinutes: 0, longerMinutes: 0 };
  const reset = weeklyRestPlans(restored, days, seed);
  assert(
    reset
      .get(origin)
      ?.some((block) => block.restOriginDate === origin && block.startMinute === 1380 && block.endMinute === 1440),
  );
  assert.deepEqual(
    reset
      .get(following)
      ?.filter((block) => block.restOriginDate === origin)
      .map(({ startMinute, endMinute }) => [startMinute, endMinute]),
    [[0, 420]],
  );

  const charge = starterAgendaBase(
    {
      routine: "A recharge routine",
      rest: [{ kind: "other", label: "Recharging", startMinute: 30, endMinute: 60 }],
    },
    tomorrow,
    1,
  ).agenda;
  charge.starterWeekThrough = "2026-11-10";
  charge.restFlexibility = agenda.restFlexibility;
  charge.reservations = [
    [0, 30],
    [60, 1440],
  ].map(([startMinute, endMinute], index) => ({
    id: "charged-work-" + index,
    source: "work",
    dateKey: origin,
    startMinute: startMinute!,
    endMinute: endMinute!,
    venueId: "",
    activity: "Watch the workshop",
    replaces: "routine",
  }));
  const chargePlan = weeklyRestPlans(charge, days, seed);
  assert(chargePlan.get(agendaDateKey(days[1]!))?.some((block) => block.restOriginDate === origin));
  assert.deepEqual(chargePlan.get(origin), [], "An empty nominal day still suppresses recurring recharge.");

  const early = profile(30, 270);
  assert(
    seeds.some((seed) =>
      weeklyRestPlans(early, days, seed)
        .get(origin)
        ?.some((block) => block.restOriginDate === following && block.startMinute === 1380 && block.endMinute === 1440),
    ),
    "A 12:30 AM rest can begin at 11 PM the previous day.",
  );
});

await runCase("weekly-agenda/pending-dates", () => {
  const { world, resident } = fixture();
  const bedtime = { startMinute: 0, endMinute: 420, activity: "Sleeping", venueId: "", essential: true };
  const copied = { startMinute: 420, endMinute: 1440, activity: "Sketch the mill", venueId: "", flexible: true };
  resident.agenda = agendaFixture({
    calendarVersion: 1,
    starterWeekThrough: "2026-11-10",
    day: [bedtime, copied],
    plannedDays: { [tomorrow]: [bedtime, copied] },
    reservations: [
      {
        ...time,
        dateKey: tomorrow,
        id: "appointment",
        activity: "Meet the player",
        source: "appointment",
        replaces: "flexible",
      },
      {
        ...time,
        dateKey: tomorrow,
        id: "shift",
        startMinute: 800,
        endMinute: 870,
        activity: "Mill shift",
        source: "work",
        replaces: "routine",
      },
    ],
  });
  const pending = agendaWeek(world, resident.characterId, when, true).days[1]!;
  assert.equal(pending.personalPlansPending, true);
  assert.deepEqual(
    pending.blocks.map(({ activity }) => activity),
    ["Sleeping", "Meet the player", "Mill shift"],
  );
  assert.equal(agendaWeek(world, resident.characterId, when, false).days[1]!.personalPlansPending, undefined);

  planRoutineDays(world, agendaCalendar(world, when));
  assert.equal(resident.agenda.plannedDays?.[tomorrow], undefined, "remove a dated copy of a starter activity");
  applyAgendaRepair(
    world,
    resident.characterId,
    "2026-11-04",
    {
      "activity:new": "Repair the mill gate",
      "start:new": "09:30",
      "end:new": "10:30",
      "purpose:new": "repair",
      "repeat:new": "weekly",
    },
    "2026-11-04T08:00:00.000Z",
    true,
  );
  const awaitingNewPlans = agendaWeek(world, resident.characterId, when, true).days[1]!;
  assert(awaitingNewPlans.personalPlansPending);
  assert(awaitingNewPlans.blocks.some(({ activity }) => activity === "Repair the mill gate"));
  const repairDay = () => agendaRepairRecords(world, resident, at)[1]!.agenda!;
  assert.equal(repairDay().personalPlansPending, true);
  const slot = { date: tomorrow, part: 1, startMinute: 510, endMinute: 570 };
  const now = agendaCalendar(world, when);
  assert.equal(
    applyWeeklyAgenda(
      world,
      resident,
      now,
      [slot, { ...slot, startMinute: 570, endMinute: 630 }],
      [
        { activity: "Bind a notebook", venueId: "" },
        { activity: "Paint the sign", venueId: "" },
      ],
    ),
    1,
  );
  resident.agenda.weeklyFrom = resident.agenda.weeklyThrough = tomorrow;
  const ready = agendaWeek(world, resident.characterId, when, true).days[1]!;
  assert.equal(ready.personalPlansPending, undefined);
  assert.equal(repairDay().personalPlansPending, undefined);
  assert.ok(ready.blocks.some(({ activity }) => activity === "Bind a notebook"));
  assert.ok(ready.blocks.some(({ activity }) => activity === "Repair the mill gate"));
  assert.ok(!ready.blocks.some(({ activity }) => activity === "Paint the sign"));
  assert.ok(ready.blocks.every(({ activity }) => activity !== copied.activity));
});

await runCase("weekly-agenda/return-refresh", async () => {
  const previousTimeZone = process.env.TZ;
  process.env.TZ = "UTC";
  mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-10T15:01:00Z") });
  try {
    const host = await packagedSceneServer({
      configure(world) {
        const mill = world.venues.find(({ id }) => id === "mill")!;
        const updated = (world.venues[world.venues.indexOf(mill)] = venueFixture({
          ...mill,
          zones: [
            ...mill.zones!,
            {
              ...defaultVenueSpace("other"),
              id: "staff-hall",
              name: "Staff Hall",
              description: "A corridor leading to a private room.",
              kind: "restricted",
              connectedTo: ["common", "store"],
            },
            {
              ...defaultVenueSpace("other"),
              id: "back-room",
              name: "Back Room",
              description: "Shelves reserved for members.",
              kind: "restricted",
              connectedTo: ["common"],
            },
            {
              ...defaultVenueSpace("other"),
              id: "store",
              name: "Room 3",
              description: "A locked room with shelves for the mill's supplies.",
              kind: "restricted",
              seen: false,
              connectedTo: ["staff-hall"],
            },
          ],
        }));
        updated.zones!.find(({ id }) => id === "back-room")!.access!.memberIds.push("mara");
        const first = world.villagers[0]!;
        first.agenda = agendaFixture({ calendarVersion: 1, starterWeekThrough: "2026-11-09" });
        const second = structuredClone(first);
        second.characterId = second.cardSnapshot.id = "fenn";
        second.incarnation = "fenn:packaged";
        second.cardSnapshot.name = "Fenn";
        world.villagers.push(second);
      },
    });
    const requests: string[] = [];
    host.model.chatComplete = async (messages: { content: string }[]) => {
      const { residents } = JSON.parse(messages.at(-1)!.content);
      assert.equal(residents.length, 1);
      const resident = residents[0];
      assert.equal(JSON.parse(resident.characterCard).name, resident.name);
      requests.push(resident.name);
      if (resident.name === "Mara" && requests.filter((name) => name === "Mara").length === 1)
        return { content: "", finishReason: "stop" };
      type OfferedZone = [number, string, [string, number[]][]];
      const store = resident.places.find(([, , zones]: [number, string, OfferedZone[]?]) =>
        zones?.some(([, name]) => name === "Room 3"),
      ) as [number, string, OfferedZone[]] | undefined;
      assert.ok(store, "The native Agenda offers the interior destination beyond a restricted approach.");
      if (resident.name === "Mara")
        assert(
          !store[2].some(([, name]) => name === "Back Room"),
          "Membership excludes the room from trespass offers.",
        );
      const room = store[2].find(([, name]) => name === "Room 3")!;
      assert(room[2].length, "The offer identifies its permitted day and activity positions.");
      if (resident.name === "Fenn") {
        // A grant arrives after the request has captured its choices and before the reply is applied.
        const saved = host.records.get("villages-village");
        const data = structuredClone(saved.data);
        const venue = data.venues.find(({ id }: { id: string }) => id === "mill");
        venue.zones.find(({ id }: { id: string }) => id === "store").access.memberIds.push("fenn");
        host.records.set(saved.id, { ...saved, revision: saved.revision + 1, data });
      }
      return {
        content: JSON.stringify({
          plans: Object.fromEntries(
            resident.days.map(([id, date, count]: [string, string, number]) => [
              id,
              Array.from({ length: count }, (_, slot) =>
                slot + 1 === room[2].find(([day]) => day === id)?.[1][0]
                  ? [`Check on a hidden keepsake ${date}`, store[0], room[0]]
                  : `Prepare tray ${date} ${slot}`,
              ),
            ]),
          ),
        }),
        finishReason: "stop",
      };
    };
    const status = async () =>
      (await host.app.inject("/api/villages/background/catchup")).json<{
        agenda: import("../packages/villages/src/shared/contracts/village.js").AgendaCatchupView | null;
      }>().agenda;
    const eventually = async (condition: () => Promise<boolean>) => {
      for (let attempt = 0; attempt < 80; attempt++) {
        if (await condition()) return;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      assert.fail("Agenda preparation did not settle");
    };
    try {
      assert.equal((await status())?.expired, true);
      assert.deepEqual(requests, [], "Reading progress does not start generation");
      const refused = await host.app.inject({
        method: "POST",
        url: "/api/villages/rooms/turn",
        payload: {
          sessionId: "browser",
          submissionId: randomUUID(),
          mode: "chat",
          message: "Good morning.",
          targetId: "",
          expectedSceneRevision: host.scene().sceneRevision,
        },
      });
      assert.equal(refused.statusCode, 409);
      assert.match(refused.body, /today’s Agendas/);
      const enter = await host.app.inject({
        method: "POST",
        url: "/api/villages/background/presence",
        payload: {
          sessionId: "agenda-return",
          visible: true,
        },
      });
      assert.equal(enter.statusCode, 200, enter.body);
      await eventually(async () => (await status())?.completed === 1);
      const before = await status();
      assert.equal(before?.failure?.name, "Mara");
      assert.equal(before.failure.message, "The planner returned an empty reply.");
      assert.equal(before.failure.diagnostic?.code, "WORK_REPLY_EMPTY");
      assert.deepEqual([...requests].sort(), ["Fenn", "Mara"]);
      const retry = await host.app.inject({
        method: "POST",
        url: "/api/villages/background/retry",
        payload: {
          ...before.failure,
          actionId: "retry-mara",
        },
      });
      assert.equal(retry.statusCode, 200, retry.body);
      await eventually(async () => (await status()) === null);
      assert.deepEqual([...requests].sort(), ["Fenn", "Mara", "Mara"]);
      const state = fixtureVillageState(host.records.get("villages-village").data, host.records);
      assert.equal(state.backgroundPace, "off");
      for (const resident of state.villagers) {
        assert.equal(resident.agenda?.weeklyFrom, "2026-11-10");
        assert.equal(resident.agenda?.weeklyThrough, "2026-11-16");
      }
      const mara = state.villagers.find(({ characterId }) => characterId === "mara")!;
      const scheduledVisits = Object.entries(mara.agenda?.plannedDays ?? {})
        .flatMap(([date, blocks]) => blocks.map((block) => ({ date, block })))
        .filter(({ block }) => block.trespass);
      assert(scheduledVisits.length > 1, "An admitted weekly reply can save multiple eligible trespass visits.");
      const scheduled = scheduledVisits[0]!;
      assert.equal(scheduled.block.zoneId, "store");
      const fenn = state.villagers.find(({ characterId }) => characterId === "fenn")!;
      assert(
        !Object.values(fenn.agenda?.plannedDays ?? {})
          .flat()
          .some(({ trespass }) => trespass),
        "The newly authorized choice leaves the existing slot in place and costs no replacement request.",
      );
      const agenda = await host.app.inject("/api/villages/agendas?characterId=mara");
      assert.equal(agenda.statusCode, 200, agenda.body);
      assert.doesNotMatch(agenda.body, /hidden keepsake|Room 3/);

      const active = host.records.get("villages-active-venue");
      await host.documents.remove("villages", active.id, active.revision);
      mock.timers.setTime(Date.parse(scheduled!.date) + scheduled!.block.startMinute * 60_000);
      const position = async () => {
        const snapshot = await host.app.inject("/api/villages");
        assert.equal(snapshot.statusCode, 200, snapshot.body);
        return snapshot.json().villagers.find(({ characterId }: { characterId: string }) => characterId === "mara")
          .place;
      };
      const roomAt = new Date(Date.now());
      const live = fixtureVillageState(host.records.get("villages-village").data, host.records);
      assert.equal(villagePresence(live, scheduled!.block.startMinute, roomAt).get("mara")?.zoneId, "store");
      assert.equal(await position(), null, "An unwitnessed scheduled trespass does not reveal the Venue.");
      assert.deepEqual([...requests].sort(), ["Fenn", "Mara", "Mara"]);
    } finally {
      await host.stop();
    }
  } finally {
    mock.timers.reset();
    if (previousTimeZone === undefined) delete process.env.TZ;
    else process.env.TZ = previousTimeZone;
  }
});

await runCase("weekly-agenda/visibility", () => {
  const { world, publish } = fixture();
  const ordinary = agendaFixture({
    calendarVersion: 1,
    day: [
      { startMinute: 0, endMinute: 360, venueId: "", activity: "Sleeping", essential: true },
      { startMinute: 1290, endMinute: 1440, venueId: "", activity: "Sleeping", essential: true },
    ],
    activeDay: { dateKey: "2026-11-10", weekday: "Tuesday", blocks: [], scheduleInformed: false },
    plannedDays: {
      [tomorrow]: [{ startMinute: 0, endMinute: 1440, venueId: "", activity: "Sorting papers", flexible: true }],
    },
    reservations: [
      {
        source: "appointment",
        id: "early-appointment",
        dateKey: tomorrow,
        startMinute: 300,
        endMinute: 420,
        venueId: "",
        activity: "Early appointment",
        replaces: "flexible",
      },
    ],
  });
  const next = new Date(tomorrow + "T12:00:00.000Z");
  assert.deepEqual(
    agendaBlocksFor(ordinary, next).map(({ activity, startMinute, endMinute }) => [activity, startMinute, endMinute]),
    [
      ["Sleeping", 0, 300],
      ["Early appointment", 300, 420],
      ["Sorting papers", 420, 1290],
      ["Sleeping", 1290, 1440],
    ],
  );
  assert.ok(
    !agendaBlocksFor({ ...ordinary, repairedDays: [tomorrow] }, next).some(({ activity }) => activity === "Sleeping"),
  );
  ordinary.activeDay!.blocks = [
    { startMinute: 0, endMinute: 600, venueId: "", activity: "Sorting papers", flexible: true },
    { startMinute: 600, endMinute: 1440, venueId: "", activity: "Sketching", flexible: true },
  ];
  const restored = activeAgendaSleep(ordinary, when)!;
  assert.deepEqual(
    restored.map(({ activity, startMinute, endMinute }) => [activity, startMinute, endMinute]),
    [
      ["Sorting papers", 0, 600],
      ["Sketching", 600, 1290],
      ["Sleeping", 1290, 1440],
    ],
  );
  ordinary.activeDay!.blocks = restored;
  assert.equal(activeAgendaSleep(ordinary, when), undefined, "Reconciliation does not rewrite an already restored day");
  ordinary.activeDay!.blocks = [
    { startMinute: 0, endMinute: 1440, venueId: "", activity: "Taking care of their own affairs", flexible: true },
  ];
  assert.equal(activeAgendaSleep(ordinary, when)?.at(-1)?.activity, "Sleeping");
  const view = (inspect = false) => agendaWeek(world, "mara", when, inspect);
  assert.equal(view().days.length, 7);
  assert.deepEqual(
    view().days.flatMap((day) => day.blocks),
    [],
  );
  const inspected = view(true);
  assert.equal(inspected.visibility, "inspect");
  assert.ok(inspected.days[0].blocks.some((block) => block.activity === "Sleep"));
  assert.ok(inspected.days[0].blocks.some((block) => block.activity === "Sort maps"));
  assert.ok(!JSON.stringify(inspected).includes("Taking care of their own affairs"));
  const said = {
    segments: [
      {
        id: "said",
        kind: "dialogue",
        speakerId: "mara",
        text: "I'll be sorting maps here until eleven this morning.",
      },
    ],
    keep: [
      {
        for: ["player"],
        about: ["mara"],
        class: "information",
        source: ["said"],
        agenda: {
          actorId: "mara",
          kind: "told",
          time: { ...time, date: "2026-11-10", startMinute: 540, endMinute: 660 },
        },
      },
    ],
  };
  const invalid = structuredClone(said);
  invalid.keep[0].agenda.time.startMinute = 541;
  assert.equal(publish(invalid, "invalid", "What are you doing today?").held, true);
  const result = publish(said, "tell", "What are you doing today?");
  assert.equal(result.held, false, JSON.stringify(result.rejected));
  assert.deepEqual(
    view().days[0].blocks.map(({ startMinute, endMinute, activity, source }) => [
      startMinute,
      endMinute,
      activity,
      source,
    ]),
    [[540, 660, "Sort maps", "told"]],
  );
  const state = coerceVillageState(JSON.parse(JSON.stringify(world)));
  assert.deepEqual(agendaWeek(state, "mara", when, false), view());
  const seenAt = "2026-11-10T09:07:00.000Z";
  const sighting = publish(
    {
      segments: [{ id: "sighting", kind: "narration", text: "Mara bends over the maps." }],
      keep: [
        {
          for: ["player"],
          about: ["mara"],
          class: "information",
          source: [{ segment: "sighting", perceive: { kind: "seen", by: ["player"] } }],
          agenda: {
            actorId: "mara",
            kind: "seen",
            time: { ...time, date: "2026-11-10", startMinute: 547, endMinute: 548 },
          },
        },
      ],
    },
    "see",
    "I look around.",
    world,
    undefined,
    seenAt,
  );
  assert.equal(sighting.held, false, JSON.stringify(sighting.rejected));
  const reloaded = coerceVillageState(JSON.parse(JSON.stringify(world)));
  assert(reloaded.continuity.versions.some(({ agenda }) => agenda?.kind === "seen"));
  assert.deepEqual(
    agendaWeek(reloaded, "mara", new Date(seenAt), false).days[0].blocks,
    agendaWeek(state, "mara", new Date(seenAt), false).days[0].blocks,
  );
  const knownBlock = {
    venueId: "mill",
    zoneId: "exterior",
    startMinute: 540,
    endMinute: 660,
    activity: "Sort maps",
    trespass: true as const,
  };
  const privateBlock = { ...knownBlock, startMinute: 720, endMinute: 780, activity: "Look for a keepsake" };
  const dayBlocks = [
    { startMinute: 0, endMinute: 360, venueId: "", activity: "Sleep", essential: true },
    knownBlock,
    privateBlock,
  ];
  world.villagers[0]!.agenda = agendaFixture({ day: dayBlocks, plannedDays: { "2026-11-10": dayBlocks } });
  const trespassItems = (inspect = false) =>
    view(inspect)
      .days[0].blocks.filter(({ trespass }) => trespass)
      .map(({ activity }) => activity);
  assert.deepEqual(trespassItems(), [], "A later private change cannot recolor a previously disclosed lawful plan");
  assert.deepEqual(trespassItems(true), ["Sort maps", "Look for a keepsake"]);
  const trespassDisclosure = structuredClone(said);
  trespassDisclosure.segments[0]!.text = "I slipped in to sort maps here, and I'll be here until eleven this morning.";
  const deliberateDisclosure = publish(
    trespassDisclosure,
    "tell-trespass",
    "Why are you here?",
    world,
    undefined,
    seenAt,
  );
  assert.equal(deliberateDisclosure.held, false, JSON.stringify(deliberateDisclosure.rejected));
  assert.deepEqual(trespassItems(), ["Sort maps"]);
  assert.equal(view().days[0].blocks.filter(({ activity }) => activity === "Sort maps").length, 1);
  assert.deepEqual(agendaWeek(coerceVillageState(world), "mara", when, false).days[0].blocks, view().days[0].blocks);
  const actor = continuityActor(world, "mara")!;
  const player = continuityActor(world, "player")!;
  world.continuity = {
    ...world.continuity,
    records: [...world.continuity.records, { id: "warmth", owner: actor, revision: 1, heads: {}, protection: {} }],
    versions: [
      ...world.continuity.versions,
      {
        ...world.continuity.versions[0],
        id: "warmth-version",
        rootId: "warmth",
        createdRevision: world.continuity.revision + 1,
        about: [player],
        relationshipScore: 60,
      },
    ],
  };
  assert.equal(view().visibility, "shared");
  assert.deepEqual(trespassItems(), ["Sort maps"], "A shared Agenda still keeps undisclosed trespass private");
  assert.ok(view().days[0].blocks.some((block) => block.activity === "Sleep"));
  world.villagers[0]!.agenda.plannedDays!["2026-11-10"] = [dayBlocks[0]!, privateBlock];
  assert.deepEqual(trespassItems(), [], "A shared Agenda shows the current schedule");
  world.continuity.versions.at(-1)!.relationshipScore = 59;
  assert.equal(view().visibility, "known");
  assert.ok(
    !view()
      .days.flatMap((day) => day.blocks)
      .some((block) => block.activity === "Sleep"),
  );
});

await runCase("weekly-agenda/agreement", () => {
  const { world, publish, scene } = fixture();
  const propose = "Let's look through maps here tomorrow from noon to one.";
  const raw = {
    segments: [
      { id: "yes", kind: "dialogue", speakerId: "mara", text: "Yes, I'll meet you here tomorrow at noon until one." },
    ],
    keep: [
      {
        id: "meet",
        for: ["player", "mara"],
        about: ["mara"],
        class: "commitment",
        text: "Meet at The Mill tomorrow at noon until one to look through maps.",
        source: [
          { input: propose, ground: { kind: "spoken", to: ["mara"] }, act: "offer" },
          { segment: "yes", act: "accept" },
        ],
        offer: { proposer: "player", participants: ["player", "mara"] },
        agenda: { actorId: "mara", kind: "offer", time, activity: "Look through maps" },
      },
    ],
  };
  const offerOnly = structuredClone(raw);
  offerOnly.keep[0].source.pop();
  offerOnly.segments[0].text = "I'll think about it.";
  assert.equal(publish(offerOnly, "offer-only", propose).held, false);
  assert.equal(world.residentPlans.appointments, undefined);
  const counter = structuredClone(raw);
  counter.segments[0].text = "No, I cannot meet you tomorrow at noon.";
  assert.equal(publish(counter, "counter", propose).held, false);
  assert.equal(world.residentPlans.appointments, undefined, "A model label cannot authorize a calendar write.");
  assert.equal(agendaWeek(world, "mara", when, false).pending, undefined);
  const explicit = structuredClone(raw);
  Object.assign(explicit.segments[0], { offerAppointment: true });
  const historical = fixture({ oldCompactCapture: true });
  const beforeOfferCheck = structuredClone(explicit);
  Object.assign(beforeOfferCheck.keep[0].agenda.time, { startMinute: 600, endMinute: 630 });
  const retained = historical.publish(beforeOfferCheck, "retained-appointment", propose);
  assert.equal(retained.held, false, JSON.stringify(retained.rejected));
  const retainedOffer = agendaWeek(historical.world, "mara", when, false).pending![0];
  assert.throws(
    () => confirmAgendaAppointment(historical.world, "mara", retainedOffer.token, when),
    /already committed/,
  );
  const result = publish(explicit, "agreement", propose);
  assert.equal(result.held, false, JSON.stringify(result.rejected));
  const pending = agendaWeek(world, "mara", when, false).pending!;
  assert.equal(pending.length, 1);
  assert.equal(world.residentPlans.appointments, undefined);
  assert.throws(() => confirmAgendaAppointment(world, "mara", "stale", when), /changed/);
  assert(confirmAgendaAppointment(world, "mara", pending.at(-1)!.token, when));
  assert(!confirmAgendaAppointment(world, "mara", pending.at(-1)!.token, when), "Replay cannot book twice.");
  const state = coerceVillageState(JSON.parse(JSON.stringify(world)));
  assert.equal(state.residentPlans.appointments?.length, 1);
  assert.ok(
    agendaBlocksFor(state.villagers[0].agenda!, new Date(tomorrow + "T12:15:00Z")).some(
      (block) => block.commitmentId === state.residentPlans.appointments![0].id && block.venueId === "mill",
    ),
  );
  const shared = agendaWeek(state, "mara", when, false).days[1].blocks;
  assert.deepEqual(
    shared.map(({ activity, source }) => [activity, source]),
    [["Look through maps", "agreed"]],
  );
  assert.equal(world.residentPlans.appointments?.length, 1);
  const due = new Date(tomorrow + "T12:15:00Z");
  assert.equal(agendaWeek(state, "mara", due, false).days[0].blocks[0].source, "agreed");
  assert.equal(Object.hasOwn(agendaWeek(state, "mara", due, false).days[0].blocks[0], "join"), false);

  const meetup = { ...scene, id: "booked-activity", startedAt: due.toISOString() };
  const greeting = publish(
    { segments: [{ kind: "dialogue", speakerId: "mara", text: "Welcome. The window is already open." }] },
    "activity-hello",
    "Good afternoon.",
    state,
    meetup,
    due.toISOString(),
  );
  assert.equal(greeting.held, false, JSON.stringify(greeting.rejected));
  const offerEvidence = "episode-context:" + result.episode!.id;
  const recall = () =>
    narrationContinuityContext(state, meetup, state.venues[0], "activity-next", "Mm-hm.", due.toISOString());
  assert(recall().parts.some(({ block }) => block.evidenceId === offerEvidence));
  const booking = state.residentPlans.appointments![0];
  const activity = booking.activity;
  booking.activity = "Something different";
  assert(!recall().parts.some(({ block }) => block.evidenceId === offerEvidence));
  booking.activity = activity;
  booking.cancelled = true;
  assert(!recall().parts.some(({ block }) => block.evidenceId === offerEvidence));
  delete booking.cancelled;

  const originalEpisodes = structuredClone(state.episodes);
  const oldCancellation = agendaWeek(state, "mara", when, false).confirmed![0]!.token;
  const beforeRepair = structuredClone(state);
  repairSceneAppointment(
    state,
    booking.id,
    { time: { ...booking.time, startMinute: 780, endMinute: 840 }, activity: "Read maps together" },
    new Date(Date.parse(at) + 500).toISOString(),
    "repair-booking",
  );
  let repaired = coerceVillageState(JSON.parse(JSON.stringify(state)));
  const correctedAgenda = agendaWeek(repaired, "mara", when, false);
  assert(
    correctedAgenda.days[1].blocks.some(
      (block) => block.startMinute === 780 && block.activity === "Read maps together" && block.source === "agreed",
    ),
  );
  assert.equal(correctedAgenda.confirmed![0]!.activity, "Read maps together");
  assert.throws(() => cancelAgendaAppointment(repaired, "mara", oldCancellation, when), /changed/);
  assert.throws(() => confirmAgendaAppointment(repaired, "mara", pending[0]!.token, when), /changed/);
  assert(!recall().parts.some(({ block }) => block.evidenceId === offerEvidence));
  assert.deepEqual(repaired.episodes, originalEpisodes);

  const withdrawal = {
    segments: [{ id: "withdrawal", kind: "dialogue", speakerId: "mara", text: "I need to cancel our appointment." }],
    keep: [
      {
        id: "close-agreement",
        replace: booking.id,
        for: ["mara", "player"],
        closeOffer: { by: "mara", reason: "withdrawn" },
        source: [{ segment: "withdrawal", act: "withdraw" }],
      },
    ],
  };
  const sceneCancellation = structuredClone(repaired);
  const stale = publish(
    withdrawal,
    "stale-withdrawal",
    "Can we still meet?",
    sceneCancellation,
    scene,
    at,
    beforeRepair,
  );
  assert(
    stale.rejected.some((row) => row.reason.includes("appointment changed")),
    JSON.stringify(stale.rejected),
  );
  assert.equal(agendaWeek(sceneCancellation, "mara", when, false).confirmed![0]!.activity, "Read maps together");
  const fresh = publish(withdrawal, "fresh-withdrawal", "Can we still meet?", sceneCancellation, scene, later);
  assert.equal(fresh.held, false, JSON.stringify(fresh.rejected));
  assert.equal(agendaWeek(sceneCancellation, "mara", when, false).confirmed, undefined);

  const nativeCancellation = coerceVillageState(JSON.parse(JSON.stringify(repaired)));
  cancelAgendaAppointment(nativeCancellation, "mara", correctedAgenda.confirmed![0]!.token, when);
  assert.equal(agendaWeek(nativeCancellation, "mara", when, false).pending, undefined);
  assert.equal(agendaWeek(nativeCancellation, "mara", when, false).confirmed, undefined);
  assert(!arrangementRepairRecords(nativeCancellation).some(({ id }) => JSON.parse(id)[2] === booking.id));
  repairSceneAppointment(repaired, booking.id, null, at, "cancel-booking");
  repaired = coerceVillageState(JSON.parse(JSON.stringify(repaired)));
  assert(!agendaWeek(repaired, "mara", when, false).days[1].blocks.some((block) => block.source === "agreed"));
  assert.throws(() => confirmAgendaAppointment(repaired, "mara", pending[0]!.token, when), /changed/);
  assert.equal(
    applySceneAppointment(repaired, repaired.continuity, { target: { id: booking.id } } as any, "old-delayed-work", at),
    false,
  );
  assert.equal(repaired.residentPlans.appointments?.length, 0);
});

await runCase("weekly-agenda/compact-context", () => {
  const { world, resident } = fixture();
  const agenda = Object.assign(resident.agenda, { calendarVersion: 1 as const });
  const day = [
    { startMinute: 0, endMinute: 720, venueId: "mill", activity: "Morning errand" },
    { startMinute: 720, endMinute: 900, venueId: "mill", activity: "Mend nets", flexible: true },
    { startMinute: 900, endMinute: 1440, venueId: "mill", activity: "Staff the desk" },
  ];
  agenda.plannedDays = { [tomorrow]: day };
  const before = agendaChangeSources(world);
  agenda.plannedDays[tomorrow] = [
    day[0]!,
    { ...day[1]!, endMinute: 780 },
    { ...day[1]!, startMinute: 780, activity: "Fill in at the library", flexible: false },
    day[2]!,
  ];
  recordAgendaChanges(world, before, when);
  const cast = [{ characterId: "mara", doing: "Talking with the player" }];
  const knownPlaces = [{ id: "mill", zones: [{ id: "exterior" }] }];
  const ordinary = sceneAgendaContext(world, cast, when, "mill", knownPlaces);
  assert.deepEqual(ordinary.activities, [{ actorId: "mara", doing: "Talking with the player" }]);
  assert(ordinary.agendaOptions.some((row) => row.time.date === tomorrow));
  assert(ordinary.agendaOptions.length <= 16);
  assert.deepEqual(ordinary.available?.mara?.[tomorrow], [[720, 780]]);
  assert.equal(Object.keys(ordinary.available?.mara ?? {}).length, 7);
  assert.deepEqual(ordinary.recentChange, {
    actorId: "mara",
    date: tomorrow,
    startMinute: 780,
    endMinute: 900,
    previous: "Mend nets",
    replacement: "Fill in at the library",
  });
  assert.equal(sceneAgendaContext(world, [], when, "mill", knownPlaces).recentChange, undefined);
  const afterWindow = new Date("2026-11-12T08:00:00.000Z");
  assert.equal(sceneAgendaContext(world, cast, afterWindow, "mill", knownPlaces).recentChange, undefined);
  const other = {
    ...resident,
    characterId: "tess",
    agenda: agendaFixture({
      day: [{ startMinute: 900, endMinute: 960, venueId: "mill", zoneId: "exterior", activity: "Check the nets" }],
    }),
  };
  const restricted = {
    ...resident,
    agenda: agendaFixture({
      day: [
        { startMinute: 540, endMinute: 600, venueId: "mill", zoneId: "store", activity: "Count supplies privately" },
        { startMinute: 660, endMinute: 720, venueId: "mill", zoneId: "store", activity: "Seal the finished order" },
      ],
    }),
  };
  const shared = sceneAgendaContext(
    { ...world, villagers: [restricted, other] },
    [...cast, { characterId: other.characterId, doing: "Visiting" }],
    when,
    "mill",
    knownPlaces,
  );
  assert(shared.agendaOptions.some((slot) => slot.actorId === other.characterId && slot.time.date === tomorrow));
  assert(shared.agendaOptions.every((slot) => slot.time.zoneId !== "store"));
  assert(!JSON.stringify(agendaWeek(world, "mara", when, true)).includes("recentChanges"));

  const storedRest = { ...day[1]!, activity: "Settling down to sleep" };
  agenda.plannedDays[tomorrow] = [day[0]!, storedRest, day[2]!];
  assert.deepEqual(sceneAgendaContext(world, cast, when, "mill", knownPlaces).available?.mara?.[tomorrow], []);
  agenda.plannedDays[tomorrow] = [day[0]!, { ...storedRest, purpose: "ordinary" as const }, day[2]!];
  assert.deepEqual(sceneAgendaContext(world, cast, when, "mill", knownPlaces).available?.mara?.[tomorrow], [
    [720, 900],
  ]);
});

await runCase("weekly-agenda/scene-scheduling", async () => {
  const previousTimeZone = process.env.TZ;
  try {
    process.env.TZ = "UTC";
    mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-10T10:00:00.000Z") });
    const host = await packagedSceneServer({
      configure(world, now) {
        const block = { startMinute: 540, endMinute: 660, venueId: "mill", zoneId: "common", activity: "Sort maps" };
        world.villagers[0].agenda = agendaFixture({
          day: [block],
          generatedAt: now,
          activeDay: { dateKey: now.slice(0, 10), weekday: "Tuesday", scheduleInformed: false, blocks: [block] },
        });
      },
    });
    let calls = 0;
    const offer = "Let's look through maps here tomorrow from noon to one.";
    host.model.chatComplete = async (messages: { content: string }[]) => {
      const agenda = messages
        .flatMap(({ content }) => content.split("\n"))
        .find((line) => line.startsWith('{"agendaOptions":'));
      assert(agenda, `turn ${calls + 1} uses fitted schedule evidence`);
      const packet = JSON.parse(agenda);
      const schedule = { ...time, zoneId: "common" };
      const destination = packet.agendaDestinations.find(
        ([, venue, zone]: [number, string, string]) => venue === "The Mill" && zone === "Common",
      )?.[0];
      assert(Number.isSafeInteger(destination), "The fitted packet provides the actual visit destination");
      if (calls > 0) {
        assert(packet.agendaOptions.some((slot: { time: { date: string } }) => slot.time.date === tomorrow));
        const valid = ++calls === 2;
        const compact = { date: schedule.date, startMinute: schedule.startMinute, endMinute: schedule.endMinute };
        return {
          content:
            "[mara] [appointment]: " +
            JSON.stringify({
              activity: "Look through maps",
              time: valid
                ? { ...compact, destination }
                : calls === 3
                  ? { ...compact, destination: packet.agendaDestinations.length + 1 }
                  : { ...compact, destination, startMinute: 600, endMinute: 630 },
            }) +
            (valid
              ? "\nNarration: A breeze lifts a page.\n[keep]: " +
                JSON.stringify({
                  id: "another-time",
                  for: ["mara", "player"],
                  about: ["mara"],
                  class: "commitment",
                  text: "Mara offers another appointment two hours later.",
                  offer: { proposer: "mara", participants: ["mara", "player"] },
                  agenda: {
                    actorId: "mara",
                    kind: "offer",
                    activity: "Look through maps",
                    time: {
                      ...schedule,
                      startMinute: schedule.startMinute + 120,
                      endMinute: schedule.endMinute + 120,
                    },
                  },
                  source: [{ segment: 1, act: "offer" }],
                })
              : ""),
          finishReason: "stop",
        };
      }
      calls++;
      const reply = {
        segments: [{ kind: "dialogue", speakerId: "mara", text: "I sort maps here from nine until eleven." }],
        keep: [
          {
            for: ["player"],
            about: ["mara"],
            class: "information",
            source: [{ segment: 1 }],
            agenda: {
              actorId: "mara",
              kind: "told",
              time: { ...schedule, date: "2026-11-10", startMinute: 540, endMinute: 660 },
            },
          },
        ],
      };
      assert(packet.agendaOptions.some((slot: { activity: string }) => slot.activity === "Sort maps"));
      return { content: JSON.stringify(reply), finishReason: "stop" };
    };
    try {
      assert.equal((await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" })).statusCode, 200);
      for (const message of ["How are you today? I am reading a book.", offer]) {
        const result = await host.app.inject({
          method: "POST",
          url: "/api/villages/rooms/turn",
          payload: {
            sessionId: "browser",
            submissionId: randomUUID(),
            message,
            mode: "chat",
            targetId: "",
            expectedSceneRevision: host.scene().sceneRevision,
          },
        });
        assert.equal(result.statusCode, 200, result.body);
        const { acceptance } = host.scene().submissions.at(-1)!;
        assert.equal(acceptance.status, "applied");
        assert.deepEqual(
          acceptance.rejected.map(({ id }) => id),
          calls === 2 ? ["another-time"] : [],
        );
      }
      const state = fixtureVillageState(host.records.get("villages-village").data, host.records);
      const returned = agendaWeek(state, "mara", new Date(), false);
      assert.equal(returned.days[1].blocks.length, 0);
      assert.deepEqual(
        returned.pending?.map(({ time }) => time),
        [{ ...time, zoneId: "common" }],
      );
      const confirmation = await host.app.inject({
        method: "POST",
        url: "/api/villages/agendas/mara/appointments",
        payload: { token: returned.pending![0].token },
      });
      assert.equal(confirmation.statusCode, 200, confirmation.body);
      const [today, next] = confirmation.json().days;
      assert.deepEqual(
        today.blocks.map(({ activity, source }: { activity: string; source: string }) => [activity, source]),
        [["Sort maps", "told"]],
      );
      assert.deepEqual(
        next.blocks.map(({ activity, source }: { activity: string; source: string }) => [activity, source]),
        [["Look through maps", "agreed"]],
      );
      const cancelToken = confirmation.json().confirmed[0].token;
      const cancelled = await host.app.inject({
        method: "POST",
        url: "/api/villages/agendas/mara/appointments",
        payload: { token: cancelToken, cancel: true },
      });
      assert.equal(cancelled.statusCode, 200, cancelled.body);
      assert.equal(cancelled.json().confirmed, undefined);
      assert.equal(cancelled.json().pending, undefined);
      assert.equal(cancelled.json().days[1].blocks.length, 0);
      for (const payload of [{ token: returned.pending![0].token }, { token: cancelToken, cancel: true }]) {
        const stale = await host.app.inject({
          method: "POST",
          url: "/api/villages/agendas/mara/appointments",
          payload,
        });
        assert.equal(stale.statusCode, 409, stale.body);
      }
      for (const message of [
        "Could we move tomorrow's meeting elsewhere?",
        "Could we meet here tomorrow from ten until ten thirty?",
      ]) {
        const unavailable = await host.app.inject({
          method: "POST",
          url: "/api/villages/rooms/turn",
          payload: {
            sessionId: "browser",
            submissionId: randomUUID(),
            message,
            mode: "chat",
            targetId: "",
            expectedSceneRevision: host.scene().sceneRevision,
          },
        });
        assert.equal(unavailable.statusCode, 200, unavailable.body);
        assert(
          unavailable
            .json()
            .session.lines.some(
              ({ content }: { content: string }) => content === "The appointment is still unsettled.",
            ),
        );
        const current = fixtureVillageState(host.records.get("villages-village").data, host.records);
        assert.equal(agendaWeek(current, "mara", new Date(), false).pending, undefined);
      }
      assert.equal(calls, 4);
    } finally {
      await host.stop();
    }
  } finally {
    mock.timers.reset();
    if (previousTimeZone === undefined) delete process.env.TZ;
    else process.env.TZ = previousTimeZone;
  }
});

await runCase("weekly-agenda/shared-scene", () => {
  const { world: state, publish, scene } = fixture();
  const due = new Date(tomorrow + "T12:15:00Z");
  const meetup = { ...scene, id: "impromptu-meetup", startedAt: due.toISOString() };
  const text = "I marked the old footbridge on this map.";
  const resultAtMeetup = publish(
    { segments: [{ id: "map", kind: "dialogue", speakerId: "mara", text }] },
    "meetup-turn",
    "A private thought",
    state,
    meetup,
    due.toISOString(),
  );
  assert.equal(resultAtMeetup.held, false, JSON.stringify(resultAtMeetup.rejected));
  const episode = resultAtMeetup.episode!;
  const closed = coerceSession({
    ...meetup,
    status: "closed",
    endReason: "player",
    endedAt: due.toISOString(),
  });
  const noExchange = structuredClone(state);
  recordSceneFollowup(noExchange, closed);
  assert.equal(noExchange.residentPlans.activities, undefined);
  closed.submissions = [
    {
      id: "meetup-turn",
      at: due.toISOString(),
      message: "A private thought",
      mode: "chat",
      targetId: "",
      requestFingerprint: "",
      acceptance: { status: "applied", rejected: [] },
      episodeId: episode.id,
    },
  ];
  recordSceneFollowup(state, closed);
  recordSceneFollowup(state, closed);
  assert.equal(Object.keys(state.residentPlans.activities!).length, 1);
  const [activity] = Object.values(state.residentPlans.activities!);
  assert.equal(activity?.outcome, "pending");
  assert.deepEqual(
    activityMoments(state, activity!).map((row) => row.text),
    [text],
  );
  assert.deepEqual(
    coerceVillageState(JSON.parse(JSON.stringify(state))).residentPlans.activities,
    state.residentPlans.activities,
  );
  const giftAt = due.toISOString();
  const legacyId = "old-appointment";
  const legacy = coerceVillageState(
    JSON.parse(
      JSON.stringify({
        ...state,
        residentPlans: {
          ...state.residentPlans,
          activities: {
            [legacyId]: {
              appointment: {
                id: legacyId,
                resident: activity.resident,
                playerIncarnation: activity.playerIncarnation,
                time,
                activity: "Tea at the Mill",
              },
              sceneId: "old-scene",
              endedAt: giftAt,
              outcome: "letter",
              keepsake: { letterId: "old-letter", caption: "A paper boat", moment: "boat" },
            },
          },
        },
      }),
    ),
  );
  assert.equal(legacy.residentPlans.activities?.[legacyId].id, legacyId);
  assert.equal(legacy.residentPlans.activities?.[legacyId].keepsake?.letterId, "old-letter");
  assert.equal(keepsakeAvailable(state, activity, giftAt), true);
  legacy.mailbox = {
    ...legacy.mailbox,
    messages: {
      "old-letter": {
        at: giftAt,
        status: "delivered",
      } as (typeof state.mailbox.messages)[string],
    },
  };
  assert.equal(keepsakeAvailable(legacy, activity, "2026-11-12T12:15:00.000Z"), false);
  assert.equal(keepsakeAvailable(legacy, activity, "2026-11-14T12:15:00.000Z"), true);
});

await runCase("weekly-agenda/opening-offer-echo", () => {
  const { world, publish } = fixture();
  const keep = {
    id: "unfounded-plan",
    class: "commitment",
    for: ["mara", "player"],
    text: "Lunch tomorrow",
    state: "offered",
    offer: { proposer: "mara", participants: ["mara", "player"], contributions: [{ by: "mara", act: "offer" }] },
  };
  const segment = { id: "hello", kind: "dialogue", speakerId: "mara", text: "It's good to see you." };
  const dependent = publish({ segments: [{ ...segment, requires: [keep.id] }], keep: [keep] }, "greeting", "");
  assert.equal(dependent.held, true);
  const opening = publish({ segments: [segment], keep: [keep] }, "greeting", "");
  assert.equal(opening.held, false, JSON.stringify(opening.rejected));
  assert.equal(opening.episode?.segments[0].content, segment.text);
  assert.equal(opening.episode?.continuityVersionIds.length, 0);
  assert.equal(world.residentPlans.appointments, undefined);
});
