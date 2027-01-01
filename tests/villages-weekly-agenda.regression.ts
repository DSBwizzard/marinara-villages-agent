// Test cases: weekly-agenda/restored-renewal, weekly-agenda/personal-renewal, weekly-agenda/visibility, weekly-agenda/agreement, weekly-agenda/shared-scene, weekly-agenda/opening-offer-echo, weekly-agenda/scene-scheduling, weekly-agenda/composed-evidence, weekly-agenda/held-decision, weekly-agenda/compact-context, weekly-agenda/coverage, weekly-agenda/pending-dates, weekly-agenda/return-refresh, weekly-agenda/scene-line-repair, weekly-agenda/activity-kind, weekly-agenda/full-memory, weekly-agenda/founding-replies, weekly-agenda/no-bookable-window
import { createActivationScope } from "../packages/villages/src/server/adapters/engine/activation-scope.js";
import {
  configureBackgroundContext,
  backgroundCalls,
} from "../packages/villages/src/server/adapters/operations/background-context.js";
import { createBackgroundContext } from "../packages/villages/src/server/adapters/operations/background-context-service.js";
import { personalPlaces, personalFocus } from "../packages/villages/src/server/domain/rules/life-opportunities.js";
import { captureSceneAttendance } from "../packages/villages/src/server/domain/rules/scene-attendance.js";
import { sceneChatDraft } from "./helpers/tagged-scene.fixture.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mock } from "node:test";
import { backgroundSlotId } from "../packages/villages/src/server/domain/rules/background-revision.js";
import type { Job } from "../packages/villages/src/server/domain/models/background-model.js";
import { sceneDraftMessage, type ScenePartEnd } from "../packages/villages/src/shared/helpers/scene-composer.js";
import { readModelJsonObject } from "../packages/villages/src/server/domain/rules/json-reply.js";
import { runCase } from "../scripts/test-cases.mjs";
import { packagedSceneServer } from "./fixtures/packaged-scene-server.fixture.js";
import { venueFixture } from "./helpers/venues.fixture.js";
import { agendaVenues as archiveAgendaVenues } from "../packages/villages/src/server/domain/decoding/agenda-codec.js";
import { useBasicAgenda } from "../packages/villages/src/server/domain/rules/founding-tasks.js";
import { agendaFixture } from "./helpers/agenda.fixture.js";
import { fixtureVillageState } from "./helpers/village-storage.fixture.js";
import { createWeeklyAgenda } from "../packages/villages/src/server/features/residents/weekly-agenda-service.js";
import {
  defaultVillageState,
  coerceVillageState,
} from "../packages/villages/src/server/domain/decoding/village-codec.js";
import {
  cancelAgendaAppointment,
  meetingHere,
  confirmAgendaAppointment,
  sceneAgendaContext,
  sceneAgendaPlaces,
  agendaWeek,
  playerAgenda,
  repairSceneAppointment,
  applySceneAppointment,
} from "../packages/villages/src/server/domain/rules/agenda-overview.js";
import { arrangementRepairRecords } from "../packages/villages/src/server/domain/rules/repair-arrangements.js";
import { agendaRepairRecords, applyAgendaRepair } from "../packages/villages/src/server/domain/rules/repair-agenda.js";
import {
  activityMoments,
  followupInWindow,
  followupMoments,
  keepsakeAvailable,
  recordSceneFollowup,
} from "../packages/villages/src/server/domain/rules/activity-followup.js";
import {
  agendaChangeSources,
  recordAgendaChanges,
} from "../packages/villages/src/server/domain/rules/agenda-changes.js";
import {
  activeAgendaSleep,
  agendaTerms,
  rememberDisplacements,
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
import {
  repairSceneLine,
  sceneLineCorrections,
} from "../packages/villages/src/server/domain/rules/scene-line-repair.js";
import {
  selectActorContinuity,
  generationActorViews,
} from "../packages/villages/src/server/domain/rules/continuity-retrieval.js";
import { gmEpisodeView } from "../packages/villages/src/server/domain/rules/episodes.js";
import { assertContinuityRetention } from "../packages/villages/src/server/domain/rules/continuity-retention.js";
import { memoryHash } from "../packages/villages/src/server/domain/rules/memory-integrity.js";
import { zoneEventScene } from "../packages/villages/src/server/domain/rules/zone-events.js";
import { continuityActor } from "../packages/villages/src/server/domain/rules/continuity-actors.js";
import { planRoutineDays } from "../packages/villages/src/server/domain/rules/resident-agenda.js";
import {
  arrangeWeek,
  personalWeekFit,
  fitsAgendaOpening,
  renewalCalendar,
  weeklyAgendaSlots,
  shiftAgendaDate,
  agendaCalendar,
  agendaCoverage,
  applyWeeklyAgenda,
  todayAgendasPending,
  weeklyAgendaDue,
  weeklyChoiceBlock,
} from "../packages/villages/src/server/domain/rules/weekly-agenda.js";

const at = "2026-11-10T08:00:00.000Z";
const later = "2026-11-10T08:01:00.000Z";
const tomorrow = "2026-11-11";
const when = new Date(at);
const time = { date: tomorrow, startMinute: 720, endMinute: 780, venueId: "mill", zoneId: "exterior" };

function fixture({ oldCompactCapture = false, composed = false } = {}) {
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
        { startMinute: 0, endMinute: 360, venueId: "", activity: "Sleep", restKind: "sleep" as const, essential: true },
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
          ...(composed
            ? { source: { ...readset.source, composition: [{ kind: "say" as const, end: input.length }] } }
            : {}),
          ...(oldCompactCapture ? { compactSceneDecisions: true as const } : {}),
          agendaOptions: sceneAgendaContext(world, [{ characterId: "mara", doing: "Talking" }], when, venue.id, [
            { id: venue.id, zones: [{ id: "exterior" }] },
          ]).agendaOptions,
          agendaVenues: [{ id: venue.id, zones: ["exterior"] }],
        },
      },
      operation,
      instant === at ? later : instant,
    );
  }
  return { world, resident, publish, scene };
}

const maraReply = (...parts: object[]) => JSON.stringify({ beats: [{ who: "mara", parts }] });

await runCase("weekly-agenda/personal-renewal", () => {
  const { world, resident } = fixture();
  const now = agendaCalendar(world, when);
  const days = Array.from({ length: 7 }, (_, i) => shiftAgendaDate(now, i + 1));
  const [first, second, third] = days.map(agendaDateKey);
  const date = first!;
  const flexible = { startMinute: 420, endMinute: 1320, venueId: "", activity: "Drawing", flexible: true };
  resident.agenda = agendaFixture({
    calendarVersion: 1,
    starterWeekThrough: "2026-11-10",
    day: [
      {
        startMinute: 0,
        endMinute: 420,
        venueId: "",
        activity: "Sleeping",
        restKind: "sleep",
        purpose: "rest",
        essential: true,
      },
      { ...flexible, endMinute: 720 },
      {
        startMinute: 720,
        endMinute: 750,
        venueId: "",
        activity: "Rest",
        restKind: "nap",
        purpose: "rest",
        essential: true,
      },
      { ...flexible, startMinute: 750 },
      {
        startMinute: 1320,
        endMinute: 1440,
        venueId: "",
        activity: "Sleeping",
        restKind: "sleep",
        purpose: "rest",
        essential: true,
      },
    ],
    plannedDays: {
      "2026-11-08": [flexible],
      "2026-11-09": [flexible],
      "2026-11-10": [flexible, { ...flexible, activity: "Secret visit", commitmentId: "hidden" }],
    },
    reservations: [
      {
        id: "job",
        source: "work",
        dateKey: date,
        startMinute: 420,
        endMinute: 660,
        venueId: "mill",
        zoneId: world.venues[0]!.zones!.find((z) => z.kind !== "exterior")!.id,
        activity: "Run the mill",
        replaces: "routine",
      },
      {
        id: "promise",
        source: "appointment",
        dateKey: date,
        startMinute: 780,
        endMinute: 900,
        venueId: "mill",
        activity: "Private message",
        replaces: "flexible",
      },
    ],
  });
  const agenda = resident.agenda;
  const places = [{ id: "mill", name: "Mill" }];
  const renewal = renewalCalendar(agenda, now, days, places);
  assert.deepEqual(renewal.recent, [{ label: "Drawing", days: 3, last: "2026-11-10" }]);
  const habits = structuredClone(agenda);
  for (const blocks of Object.values(habits.plannedDays!)) {
    blocks.push(
      { ...flexible, activity: "Study the river", pursuit: "habit" },
      { ...flexible, activity: "Help at the mill", pursuit: "volunteer" },
    );
  }
  assert.deepEqual(
    renewalCalendar(habits, now, days, places, true).recent,
    [{ label: "Study the river", days: 3, last: "2026-11-10" }],
    "Only chosen habits carry over, never repeated starter labels or extra work",
  );
  assert.doesNotMatch(JSON.stringify(renewal), /Secret visit|Private message/);
  assert.deepEqual(renewal.calendar[0]!.booked, ["13:00-15:00"]);
  assert.deepEqual(renewal.calendar[0]!.shifts, [{ place: 1, job: "Run the mill", hours: "07:00-11:00" }]);
  assert.deepEqual(renewal.calendar[1]!.shifts, []);
  assert.deepEqual(renewal.calendar[0]!.free, ["11:00-12:00", "12:30-13:00", "15:00-22:00"]);
  const id = resident.characterId;
  const slots = days.flatMap((d) => weeklyAgendaSlots(agenda, d, id, now));
  const { handler } = createWeeklyAgenda(
    new Proxy({} as Parameters<typeof createWeeklyAgenda>[0], {
      get() {
        throw Error("Reading a captured reply must not make calls");
      },
    }),
  );
  const input = {
    coverage: true,
    ideas: true,
    start: date,
    end: agendaDateKey(days[6]!),
    residents: [
      { id, name: "Mara", incarnation: "mara-one", generatedAt: at, places, slots, renewal, recent: ["Drawing"] },
    ],
  };
  function read(activities: unknown[]) {
    const result = handler.recoverSavedResult!(input, [
      {
        key: "agenda-ideas-v2",
        status: "completed",
        fingerprint: "frozen",
        response: { content: JSON.stringify({ activities }), finishReason: "stop" },
      },
    ]);
    assert(result && result !== "basic");
    return result[0]!;
  }
  const personal = read([
    { label: "Bad kind", kind: { toString: null } },
    { label: "Open the mill", place: 1, when: "morning" },
    { label: "Cover shift", place: 1, kind: "work" },
    { label: "No date", place: 1, kind: "extra", minutes: 30 },
    { label: "Wrong place", place: 0, kind: "extra", minutes: 30, date: second },
    { label: "Already on duty", place: 1, kind: "extra", minutes: 45, date },
    { label: "Sketch the wheel", place: 1, kind: "personal", date },
    { label: "Help miller voluntarily", place: 1, kind: "extra", date: second, minutes: 60 },
    { label: "Open a sketchbook", place: 0, times: 7, when: "evening" },
  ]);
  const titles = personal.flatMap((c) => (c ? [c.activity] : []));
  assert.deepEqual([...new Set(titles)].sort(), ["Help miller voluntarily", "Open a sketchbook", "Sketch the wheel"]);
  assert.equal(titles.filter((t) => t === "Open a sketchbook").length, 7);
  assert.equal(personal.filter((c) => c?.extra).length, 1);
  const apply = (choices: typeof personal) =>
    applyWeeklyAgenda(world, resident, now, slots, choices, { renewing: true });
  const saved = structuredClone(agenda);
  const project = [
    { label: "Draw from life", project: "art", date },
    { label: "Select a sketch", project: "art" },
    { label: "Mount the sketch", project: "art" },
    { label: "Unrelated", date: third },
  ];
  const room = world.venues[0]!.zones!.find((zone) => zone.kind === "public")!;
  room.purpose = "Tea and reading";
  const openings = personalPlaces(world, id, agenda, now, slots);
  const index = openings.findIndex((p) => p.zoneId === room.id) + 1;
  assert(index > 0);
  assert.equal(openings[index - 1]!.use, "Tea and reading");
  assert(!openings.some((p) => p.zoneId === "exterior"));
  const life = (activities: unknown[]) => {
    const result = handler.recoverSavedResult!(
      {
        ...input,
        residents: [
          {
            ...input.residents[0]!,
            life: true,
            places: openings,
            renewal: renewalCalendar(agenda, now, days, openings),
          },
        ],
      },
      [
        {
          key: "agenda-ideas-v3",
          status: "completed",
          fingerprint: "life",
          response: { content: JSON.stringify({ activities }), finishReason: "stop" },
        },
      ],
    );
    assert(result && result !== "basic");
    return result[0]!;
  };
  const coverage = { ...input, dailyPlan: true, residents: [{ ...input.residents[0]!, life: true, places: openings }] };
  const stopped = (content: string, finishReason = "length") =>
    handler.recoverSavedResult!(coverage, [
      { key: "agenda-ideas-v3", status: "completed", fingerprint: "stored", response: { content, finishReason } },
    ]);
  const full = '{"activities":[{"label":"Drawing","place":0,"times":2}]}';
  for (const reason of ["length", "max_tokens"]) {
    assert.deepEqual(stopped(full, reason), stopped(full, "stop"));
    assert.notEqual(stopped(full, reason), "basic");
  }
  for (const text of [
    "",
    full.slice(0, -1),
    full + " extra",
    full + full,
    full.replace('"place":0', '"place":0,"place":1'),
    full.replace('"place":0', '"place":99'),
  ])
    assert.equal(stopped(text), "basic");
  const local = createWeeklyAgenda({ now: () => when } as Parameters<typeof createWeeklyAgenda>[0]);
  const copy = structuredClone(world),
    target = copy.villagers.find((v) => v.characterId === id)!;
  const safePlan = {
    ...coverage,
    residents: [
      {
        ...coverage.residents[0]!,
        incarnation: target.incarnation,
        renewal: renewalCalendar(target.agenda!, now, days, openings, true),
      },
    ],
  };
  // The sample shift is a slot exclusion, not a job assignment. Refresh rebuilds work from real assignments.
  const reservations = target.agenda!.reservations!.filter((r) => r.source === "appointment");
  const useBasic = () => local.handler.apply(copy, safePlan, "basic", {} as never);
  useBasic();
  const firstPass = structuredClone(target.agenda);
  const guestDays = Object.entries(firstPass!.plannedDays ?? {})
    .filter(([day]) => day >= date)
    .flatMap(([, blocks]) => blocks.filter((b) => b.activity.startsWith("Free time at ")));
  assert(guestDays.length > 0);
  assert(
    guestDays.every(
      (b) => !b.pursuit && openings.some((p) => p.role === "public" && p.id === b.venueId && p.zoneId === b.zoneId),
    ),
  );
  assert.deepEqual(firstPass!.reservations, reservations);
  for (const b of firstPass!.plannedDays?.[date] ?? [])
    if (b.activity.startsWith("Free time at "))
      assert(b.endMinute <= 420 || (b.startMinute >= 660 && b.endMinute <= 780) || b.startMinute >= 900);
  useBasic();
  assert.deepEqual(target.agenda, firstPass);
  const changed = structuredClone(world);
  const stale = slots.map(() => ({ activity: "Closed venue", venueId: "missing", zoneId: "closed" }));
  local.handler.apply(changed, safePlan, [stale], {} as never);
  assert.deepEqual(changed.villagers.find((v) => v.characterId === id)!.agenda, firstPass);
  const familiar = structuredClone(world),
    actor = familiar.villagers.find((v) => v.characterId === id)!;
  actor.agenda = structuredClone(habits);
  for (const blocks of Object.values(actor.agenda.plannedDays!))
    for (const b of blocks)
      if (b.pursuit === "habit") {
        b.purpose = "ordinary";
        b.endMinute = 480;
      }
  local.handler.apply(
    familiar,
    {
      ...safePlan,
      residents: [{ ...safePlan.residents[0]!, renewal: renewalCalendar(actor.agenda, now, days, openings, true) }],
    },
    "basic",
    {} as never,
  );
  const renewed = Object.entries(actor.agenda.plannedDays!)
    .filter(([day]) => day >= date)
    .flatMap(([, blocks]) => blocks);
  assert(renewed.some((b) => b.activity === "Study the river"));
  assert(!renewed.some((b) => b.activity === "Help at the mill"));
  const supplemented = structuredClone(world);
  const returning = supplemented.villagers.find((v) => v.characterId === id)!;
  returning.agenda = structuredClone(habits);
  for (const blocks of Object.values(returning.agenda!.plannedDays!))
    for (const b of blocks)
      if (b.pursuit === "habit") {
        b.purpose = "ordinary";
        b.endMinute = 480;
      }
  const thinChoices = life([{ label: "Polish the lens", date: second }]);
  local.handler.apply(
    supplemented,
    {
      ...safePlan,
      checkCoverage: true,
      residents: [{ ...safePlan.residents[0]!, renewal: renewalCalendar(returning.agenda, now, days, openings, true) }],
    },
    [thinChoices],
    { retrying: false },
  );
  const combined = Object.entries(returning.agenda!.plannedDays!)
    .filter(([day]) => day >= date)
    .flatMap(([, blocks]) => blocks.map((b) => b.activity));
  assert(combined.includes("Study the river") && combined.includes("Polish the lens"));
  assert(!combined.includes("Help at the mill"));
  const previousHours = room.access!.visitorHours;
  room.access!.visitorHours = [{ days: ["Thursday"], start: "07:00", end: "16:00" }];
  const guests = personalPlaces(world, "guest", agenda, now, slots);
  const guest = guests.find((g) => g.zoneId === room.id);
  assert(guest?.slots?.length);
  assert(
    guest.slots.every((i) => slots[i]!.date === second && slots[i]!.endMinute >= 450 && slots[i]!.startMinute < 960),
  );
  const window = [
    { date: second, startMinute: 930, endMinute: 983 },
    { date: second, startMinute: 600, endMinute: 715 },
  ];
  const coffee = {
    activity: "A warm drink",
    venueId: "mill",
    zoneId: room.id,
    pursuit: "interest" as const,
    maxMinutes: 75,
    personal: true,
  };
  function fit(choice: typeof coffee & { flexibleDuration?: true; fallbackSlots?: number[] }) {
    const visitor = { ...structuredClone(resident), characterId: "guest" };
    const audit = personalWeekFit();
    const count = applyWeeklyAgenda(world, visitor, now, window, [choice, null], { renewing: true, fit: audit });
    return { count, audit, placed: visitor.agenda!.plannedDays?.[second]?.find((b) => b.activity === coffee.activity) };
  }
  assert.equal(fit(coffee).count, 0, "Explicit durations cannot shrink to fit closing");
  assert.equal(fit(coffee).audit.missing()?.stage, "agenda-coverage");
  const moved = fit({ ...coffee, fallbackSlots: [1] });
  assert.deepEqual(moved.audit.slots, ["free", 0], "Placement follows the room opening, not the proposed slot");
  assert.equal(moved.audit.missing(), undefined);
  const merged = arrangeWeek(
    "guest",
    window,
    [{ choice: { activity: "Fold a map", venueId: "", maxMinutes: 30 }, rhythm: "once" }],
    [],
    true,
    { choices: [coffee, null], slots: moved.audit.slots },
  );
  assert.deepEqual(
    merged.map((c) => c?.activity),
    ["Fold a map", "A warm drink"],
  );
  const split = personalWeekFit();
  const booked = {
    ...structuredClone(resident),
    characterId: "guest",
    agenda: agendaFixture({ calendarVersion: 1 }),
  };
  booked.agenda.reservations = [
    {
      source: "work",
      dateKey: second!,
      replaces: "flexible",
      startMinute: 645,
      endMinute: 705,
      activity: "Shift",
      venueId: "mill",
      zoneId: room.id,
      id: "shift",
    },
  ];
  applyWeeklyAgenda(world, booked, now, [{ date: second!, startMinute: 600, endMinute: 750 }], [null], {
    renewing: true,
    fit: split,
  });
  assert.deepEqual(
    split.slots,
    [
      [
        [600, 645],
        [705, 750],
      ],
    ],
    "A new booking splits the slot before the follow-up",
  );
  for (const renewing of [false, true]) {
    // A new booking can shorten a gap after the GM has chosen an activity.
    // Losing the original on a failed move would be worse than leaving a gap.
    for (const minutes of [30, 60]) {
      const person = structuredClone(booked);
      const audit = personalWeekFit();
      const offered = [
        { date, startMinute: 480, endMinute: 600, part: 1 },
        { date, startMinute: 660, endMinute: 780, part: 1 },
        { date: second!, startMinute: 600, endMinute: 750, part: 1 },
      ];
      const choices = [
        { activity: "Dated lesson", venueId: "", personal: true, maxMinutes: 45 },
        { activity: "Fold paper", venueId: "", personal: true, maxMinutes: minutes, otherSlots: [2] },
        null,
      ];
      const count = applyWeeklyAgenda(world, person, now, offered, choices, { renewing, fit: audit });
      assert.equal(count, 2);
      const moved = minutes === 30;
      const placed = person.agenda!.plannedDays!;
      assert(placed[date]!.some((b) => b.activity === "Dated lesson"));
      assert.equal(
        placed[date]!.some((b) => b.activity === "Fold paper"),
        !moved,
      );
      assert.equal(!!placed[second!]?.some((b) => b.activity === "Fold paper"), moved);
      assert.equal(!!audit.missing(), !moved);
      if (moved) {
        assert.deepEqual(audit.slots, [0, null, 1]);
        const replay = arrangeWeek("guest", offered, [], [], true, { choices, slots: audit.slots });
        assert.equal(replay[2]?.activity, "Fold paper");
        assert.equal(replay[1], null);
      }
    }
  }
  const only = personalWeekFit();
  const visitor = { ...structuredClone(resident), characterId: "guest", agenda: agendaFixture({ calendarVersion: 1 }) };
  applyWeeklyAgenda(
    world,
    visitor,
    now,
    [{ date: second, startMinute: 600, endMinute: 645 }],
    [{ activity: "Rest", venueId: "", nap: true, maxMinutes: 45 }],
    { renewing: true, fit: only },
  );
  assert.deepEqual(only.slots, [0]);
  assert.equal(only.missing(), undefined, "Do not request an activity that cannot be placed alongside a nap");
  const short = fit({ ...coffee, flexibleDuration: true });
  assert.equal(short.count, 1);
  assert.equal(short.placed?.startMinute, 930);
  assert.equal(short.placed?.endMinute, 960);
  assert.equal(fit({ ...coffee, fallbackSlots: [1] }).placed?.startMinute, 600);
  room.access!.visitorHours = [{ days: ["Thursday"], start: "10:30", end: "13:00" }];
  assert.deepEqual(personalPlaces(world, "guest", agenda, now, window).find((g) => g.zoneId === room.id)?.slots, [1]);
  assert.equal(fit({ ...coffee, fallbackSlots: [1], flexibleDuration: true }).placed?.startMinute, 630);
  const partial = personalPlaces(world, "guest", agenda, now, window, true).find((g) => g.zoneId === room.id)!;
  assert.deepEqual(partial.access, { 1: [[630, 715]] }, "Do not promise the whole interval before opening");
  room.access!.visitorHours = [{ days: ["Thursday"], start: "12:00", end: "13:00" }];
  const noon = { date: second, startMinute: 660, endMinute: 765, part: 1 };
  const midday = personalPlaces(world, "guest", agenda, now, [noon], true).find((g) => g.zoneId === room.id)!;
  assert(!fitsAgendaOpening(noon, 30, 1, midday.access![0]));
  assert(fitsAgendaOpening(noon, 45, 2, midday.access![0]));
  assert(!fitsAgendaOpening(noon, 60, 2, midday.access![0]));
  room.access!.visitorHours = previousHours;
  const available = openings[index - 1]!.slots;
  openings[index - 1]!.slots = guest.slots;
  const restricted = life([
    { label: "Read near the window", place: index, days: [1, 2, 3] },
    { label: "Stay past closing", place: index, when: "evening" },
  ]);
  assert.deepEqual(
    restricted.flatMap((item, i) => (item ? [[item.activity, slots[i]!.date]] : [])),
    [["Read near the window", second]],
  );
  openings[index - 1]!.slots = available;
  const repeats = life([
    { label: "Stretch", kind: "routine", days: [1, 3, 5] },
    { label: "Sketch", day: second },
    { label: "Duplicate", days: [1, 1] },
    { label: "Ambiguous", days: [1, 3], times: 2 },
    { label: "Invalid", days: [8] },
    { label: "Wrong day", day: third, date: second },
  ]);
  assert.deepEqual(
    repeats.flatMap((item, i) => (item ? [[item.activity, slots[i]!.date]] : [])),
    [
      ["Stretch", date],
      ["Sketch", second],
      ["Stretch", third],
      ["Stretch", agendaDateKey(days[4]!)],
    ],
  );
  const leisure = life([
    { label: "Juggle folded paper birds", place: index, date },
    { label: "Volunteer to sort books", place: index, date: second, kind: "extra", minutes: 30 },
    { label: "Phantom shift", place: index, date, kind: "work" },
    { label: "No job", place: 0, date: third, kind: "extra", minutes: 45 },
  ]);
  assert.equal(apply(leisure), 2);
  const visit = resident.agenda!.plannedDays![date]!.find((b) => b.activity === "Juggle folded paper birds")!;
  assert.equal(visit.zoneId, room.id);
  assert.equal(visit.pursuit, "interest");
  assert(
    resident.agenda!.plannedDays![second!]!.some(
      (b) => b.pursuit === "volunteer" && b.endMinute - b.startMinute === 30,
    ),
  );
  assert.deepEqual(resident.agenda!.reservations, saved.reservations);
  resident.agenda = structuredClone(saved);
  const managers = room.access!.managerIds;
  room.access!.managerIds = [id];
  const during = (m: number) =>
    new Date(Date.parse(date + "T00:00:00Z") + (visit.startMinute + m) * 60000).toISOString();
  world.narrative = {
    version: 1,
    adoptedAt: at,
    revision: 1,
    weatherRevision: 0,
    weather: null,
    situations: [],
    receipts: [],
    conditions: [
      {
        id: "unsafe",
        revision: 1,
        venueId: "mill",
        zoneId: room.id,
        observation: "Wet floor",
        restriction: "ordinary-use",
        remedy: "Wait",
        situationId: "spill",
        startsAt: during(10),
        endsAt: during(20),
        clearedAt: null,
      },
    ],
  };
  assert.equal(apply(leisure), 2);
  const adjusted = resident.agenda.plannedDays![date]!.find((b) => b.activity === visit.activity)!;
  assert.deepEqual(
    [adjusted.zoneId, adjusted.startMinute, adjusted.endMinute],
    [visit.zoneId, visit.startMinute, visit.endMinute],
    "A saved damage condition leaves the planned visit in its original room and time",
  );
  delete world.narrative;
  room.access!.managerIds = managers;
  resident.agenda = structuredClone(saved);
  const rooms = world.venues[0]!.zones!;
  world.venues[0]!.zones = rooms.filter((z) => z !== room);
  assert.equal(apply(leisure), 0, "A disappeared room cannot send someone outside");
  world.venues[0]!.zones = rooms;
  resident.agenda = structuredClone(saved);
  const linked = life(project);
  assert.equal(apply(linked), 4);
  resident.agenda.weeklyFrom = date;
  resident.agenda.weeklyThrough = agendaDateKey(days[6]!);
  const chain = Object.entries(resident.agenda.plannedDays!).flatMap(([key, blocks]) =>
    blocks.filter((b) => b.project).map((b) => ({ key, b })),
  );
  assert.deepEqual(
    chain.map((x) => x.b.project!.step),
    [1, 2, 3],
  );
  const laterDay = days.find((day) => agendaDateKey(day) === chain[1]!.key)!;
  const interrupted = chain[0]!.b;
  const same = structuredClone(world);
  const continued = same.villagers[0]!.agenda!;
  const link = personalFocus(same, id, days[0]!).find((x) => x.activity === "Draw from life")!.key;
  continued.reservations!.push({
    ...saved.reservations![1]!,
    id: "outing",
    source: "social",
    dateKey: date,
    startMinute: interrupted.startMinute,
    endMinute: interrupted.endMinute,
    continues: link,
  });
  rememberDisplacements(continued, days[1]!);
  assert(
    agendaBlocksFor(continued, laterDay).some((b) => b.activity === "Select a sketch"),
    "A linked outing carries the project forward",
  );
  continued.plannedDays![date]!.find((b) => b.project)!.activity = "Different activity";
  rememberDisplacements(continued, days[1]!);
  assert(
    !agendaBlocksFor(continued, laterDay).some((b) => b.activity === "Select a sketch"),
    "An edit invalidates the old link",
  );
  resident.agenda.reservations!.push({
    ...saved.reservations![1]!,
    id: "player",
    dateKey: date,
    startMinute: interrupted.startMinute,
    endMinute: interrupted.endMinute,
  });
  assert(!agendaBlocksFor(resident.agenda, laterDay).some((b) => b.activity === "Select a sketch"));
  assert(personalFocus(world, id, days[0]!).some((f) => f.status === "displaced" && f.activity === "Draw from life"));
  assert(!JSON.stringify(personalFocus(world, id, days[0]!)).includes("Private message"));
  rememberDisplacements(resident.agenda, agendaCalendar(world, new Date(date + "T00:00:00Z")));
  const rollover = structuredClone(world);
  const previous = rollover.villagers[0]!.agenda!;
  previous.reservations!.at(-1)!.source = "work";
  previous.reservations!.at(-1)!.startMinute += 5;
  const priorTerms = agendaTerms(agendaBlocksFor(previous, days[0]!));
  rememberDisplacements(previous, days[1]!);
  assert.deepEqual(
    agendaTerms(agendaBlocksFor(previous, days[0]!)),
    priorTerms,
    "A partial overlap leaves in-flight terms intact",
  );
  previous.plannedDays![date] = structuredClone(resident.agenda.plannedDays![date]!);
  planRoutineDays(rollover, days[1]!);
  const elapsed = coerceVillageState(JSON.parse(JSON.stringify(rollover))).villagers[0]!.agenda!;
  assert(elapsed.plannedDays![date]!.some((b) => b.project?.displaced));
  assert(!agendaBlocksFor(elapsed, laterDay).some((b) => b.activity === "Select a sketch"));
  resident.agenda.reservations!.pop();
  assert(agendaBlocksFor(resident.agenda, laterDay).some((b) => b.activity === "Select a sketch"));
  for (const { key, b } of chain.slice(0, 2)) {
    const i = resident.agenda.plannedDays![key]!.findIndex((x) => x.activity === b.activity);
    const time = (m: number) => String(Math.floor(m / 60)).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0");
    applyAgendaRepair(
      world,
      id,
      key,
      { ["activity:" + i]: "A new plan", ["start:" + i]: time(b.startMinute), ["end:" + i]: time(b.endMinute) },
      at,
      false,
    );
    const reloaded = coerceVillageState(JSON.parse(JSON.stringify(world))).villagers[0]!.agenda!;
    const replacement = reloaded.plannedDays![key]!.find((x) => x.activity === "A new plan")!;
    assert(replacement && !replacement.project && !replacement.pursuit);
    assert(!agendaBlocksFor(reloaded, laterDay).some((x) => x.activity === "Select a sketch"));
    if (key !== date) assert(agendaBlocksFor(reloaded, laterDay).some((x) => x.activity === "A new plan"));
  }
  resident.agenda = agenda;
  Object.assign(agenda, structuredClone(saved));
  const ordered = read(project);
  assert.deepEqual(ordered, read(project));
  const steps = ordered.flatMap((c, i) => (c && c.activity !== "Unrelated" ? [slots[i]!.date] : []));
  assert(steps.length === 3 && steps[0] === date && steps[0]! < steps[1]! && steps[1]! < steps[2]!);
  const broken = read([project[0], { label: "Bad step", project: "art", place: 99 }, project[2], project[3]]);
  assert(!broken.some((c) => c?.activity === "Mount the sketch"));
  agenda.repairedDays = [date];
  assert.equal(apply(ordered), 1, "A player edit blocking the first step leaves only unrelated activities");
  resident.agenda = structuredClone(saved);
  assert.equal(apply(ordered), 4);
  resident.agenda = structuredClone(saved);
  const sameHabit = read([{ label: "Drawing", rhythm: "habit" }]);
  assert.equal(sameHabit.filter(Boolean).length, 3);
  const changedHabit = read([{ label: "Drawing", times: 1 }]);
  assert.equal(changedHabit.filter(Boolean).length, 1);
  // Preserve the original wire text. Re-serializing JSON would hide duplicate fields.
  const wire = (content: string) =>
    handler.recoverSavedResult!({ ...input, dailyPlan: true }, [
      { key: "agenda-ideas-v2", status: "completed", fingerprint: "raw", response: { content, finishReason: "stop" } },
    ]);
  const repeated =
    '{"activities":[{"label":"Drawing","kind":"personal","days":3,"when":"evening","when":"evening","kind":"personal"},{"label":"Quiet time"}]}';
  assert.equal(readModelJsonObject({ content: repeated }).jsonIssue, "duplicate_key");
  assert.deepEqual(wire(repeated), [
    read([{ label: "Drawing", kind: "personal", days: 3, when: "evening" }, { label: "Quiet time" }]),
  ]);
  for (const invalid of [
    repeated.replace('"kind":"personal"', '"kind":"extra"'),
    repeated.replace('"when":"evening"', '"when":"morning"'),
    repeated.replace('"when":"evening"', '"when":0'),
    repeated.replace('"days":3', '"days":3,"days":3'),
    repeated.replace('"days":3', '"days":3,"\\u0064ays":1'),
    repeated.replace('"activities":', '"activities":[],"activities":'),
  ])
    assert.equal(wire(invalid), "basic");
  const byDays = read([
    { label: "Drawing", days: 4, minutes: 45 },
    { label: "Reading", days: 2, times: 2 },
    { label: "Conflict", days: 3, times: 6 },
    { label: "Out of range", days: 8 },
    { label: "Bad count", days: "3" },
    { label: "Last step", project: "print", days: 3 },
  ]);
  assert.deepEqual(
    byDays,
    read([
      { label: "Drawing", times: 4, minutes: 45 },
      { label: "Reading", times: 2 },
      { label: "Last step", project: "print" },
    ]),
  );
  assert.equal(byDays.filter((c) => c?.activity === "Drawing").length, 4);
  const rest = read([{ label: "Second nap", kind: "nap", minutes: 45, date: second }]);
  assert.equal(apply(rest), 0);
  assert.equal(apply(personal), 9);
  assert.equal(resident.agenda.reservations!.length, 2, "Optional tasks do not change employment");
  assert(
    resident.agenda.plannedDays![second!]!.some(
      (b) =>
        b.activity === "Help miller voluntarily" &&
        b.flexible &&
        b.purpose === "ordinary" &&
        b.zoneId === saved.reservations![0]!.zoneId,
    ),
  );
  resident.agenda = structuredClone(saved);
  resident.agenda.reservations![0]!.zoneId = "unavailable-room";
  apply(personal);
  assert(
    !resident.agenda.plannedDays![second!]!.some((b) => b.activity === "Help miller voluntarily"),
    "An inaccessible workplace must not fall back to the entrance",
  );
  resident.agenda = structuredClone(saved);
  resident.agenda.reservations!.push({ ...saved.reservations![0]!, dateKey: second! });
  apply(personal);
  assert(!resident.agenda.plannedDays![second!]!.some((b) => b.activity === "Help miller voluntarily"));
});

await runCase("weekly-agenda/coverage", () => {
  const paid = { seed: "seed", status: "completed", highWaterDate: "2026-11-16" } as Job;
  assert.equal(weeklyAgendaDue(paid, "seed", "2026-11-16"), false);
  assert.equal(weeklyAgendaDue(paid, "seed", "2026-11-16", "repeat1"), true);
  assert.equal(weeklyAgendaDue({ ...paid, repeatWeekId: "repeat1" }, "seed", "2026-11-16", "repeat1"), false);
  assert.equal(weeklyAgendaDue({ ...paid, status: "running" }, "seed", "2026-11-16", "repeat2"), false);
  const { world, resident } = fixture();
  world.timeZone = "America/Los_Angeles";
  resident.agenda.calendarVersion = 1;
  resident.agenda.starterWeekThrough = "2026-11-10";
  resident.agenda.manualWeek = { actionId: "tomorrow", from: "2026-11-12", through: "2026-11-18" };
  const before = new Date("2026-11-11T07:59:59Z");
  const after = new Date("2026-11-11T08:00:00Z");
  assert.equal(agendaCoverage(world, before).ready.length, 1);
  assert.equal(todayAgendasPending(world, before), false);
  assert.equal(todayAgendasPending(world, after), true);
  resident.agenda.weeklyFrom = "2026-11-11";
  resident.agenda.weeklyThrough = "2026-11-17";
  const restored = coerceVillageState(world);
  assert.equal(todayAgendasPending(restored, after), false);
});

await runCase("weekly-agenda/restored-renewal", async () => {
  const { world, resident } = fixture();
  world.timeZone = "America/Los_Angeles";
  Object.assign(resident.agenda, { calendarVersion: 1, starterWeekThrough: "2026-11-10" });
  const before = structuredClone(resident.agenda);
  const prior = {
    seed: world.seed,
    status: "completed",
    automaticDate: "2026-11-11",
    highWaterDate: "2026-11-11",
  } as Job;
  const service = createWeeklyAgenda({
    job: async (k, id) => (k === "weekly-agenda" && id === resident.incarnation ? prior : null),
    readVillageState: async () => structuredClone(world),
    mutateVillageState: async (change) => {
      change(world);
      return world;
    },
    queue: async () => {
      throw Error("Do not buy a restored week twice");
    },
  } as Parameters<typeof createWeeklyAgenda>[0]);
  const now = new Date("2026-11-14T19:00:00Z");
  assert(todayAgendasPending(world, now));
  const held = {
    ...world,
    clock: { ...world.clock, simulationAt: now.getTime() },
    eventAttempts: { simulation: { step: 0, repeatOf: "saved" } },
  } as typeof world;
  const paused = createWeeklyAgenda({ readVillageState: async () => held } as Parameters<typeof createWeeklyAgenda>[0]);
  await paused.reconcile(held, now, true);
  assert(todayAgendasPending(world, now));
  await service.reconcile(world, now, true);
  assert(!todayAgendasPending(world, now));
  await service.reconcile(world, now);
  await service.reconcile(world, new Date("2026-11-18T19:00:00Z"), true);
  assert.deepEqual(resident.agenda, { ...before, weeklyFrom: "2026-11-14", weeklyThrough: "2026-11-17" });
  assert.equal(world.eventAttempts?.decisions?.filter((d) => d.result === "basicAgenda").length, 1);
  assert(!todayAgendasPending(coerceVillageState(world), now));
  assert(weeklyAgendaDue(prior, world.seed, "2026-11-18"));
});

await runCase("weekly-agenda/founding-replies", async () => {
  const { planner, handler } = createWeeklyAgenda(
    new Proxy({} as Parameters<typeof createWeeklyAgenda>[0], {
      get() {
        throw new Error("Saved reply recovery must use only the captured request.");
      },
    }),
  );
  const dates = Array.from({ length: 7 }, (_, i) => `2026-11-${11 + i}`);
  const slots = dates.map((date) => ({ date, startMinute: 0, endMinute: 240, part: 0 }));
  const input = {
    atFounding: true as const,
    start: dates[0]!,
    end: dates[6]!,
    bootstrap: { describe: false },
    residents: [
      {
        id: "a",
        name: "A",
        incarnation: "one",
        generatedAt: at,
        recent: [],
        slots,
        places: [
          { name: "Mill", id: "mill" },
          { name: "Mill", id: "other-mill" },
        ],
      },
    ],
  };
  const setup = { routine: "Quiet days", rest: [{ kind: "sleep", startMinute: 0, endMinute: 360 }] };
  const days = dates.map((date): unknown[] => [
    { kind: "work", label: "Study sleep patterns " + date, minutes: 120 },
    { kind: "outing", label: "Llevar papel " + date, place: 2 },
    { kind: "nap", label: "Siesta", minutes: 45 },
    { kind: "break", label: "Tomar té " + date, minutes: 30, place: 1 },
    { label: "Sell ink " + date, place: 2 },
    date === dates[0] ? "Napping" : "Mend a pen " + date,
  ]);
  const read = (plans: unknown, key = "first-week-agenda-v1") =>
    planner.recoverSavedResult(input, [
      {
        key,
        status: "completed",
        fingerprint: "saved",
        response: { content: JSON.stringify({ setup, plans }), finishReason: "stop" },
      },
    ])!.starter!.starterWeek!;
  // An interruption after saving the automatic replacement must not prompt
  // again with the original request or discard the purchased reply.
  const scope = createActivationScope();
  const release = scope.run(() => configureBackgroundContext(createBackgroundContext()));
  try {
    const response = {
      content: JSON.stringify({ setup, activities: [{ label: "Repair the loom", place: 0 }] }),
      finishReason: "stop" as const,
    };
    const restored = createWeeklyAgenda({
      job: async () => ({
        requests: 2,
        automaticRetryUsed: true,
        steps: [{ key: "agenda-ideas-v1", status: "completed", response }],
      }),
    } as unknown as Parameters<typeof createWeeklyAgenda>[0]);
    const completion = Object.assign(async () => assert.fail("Already paid"), {
      readSavedCheckpoint: (key?: string) => (key === "agenda-ideas-v1" ? { response } : undefined),
    });
    const result = await scope.run(() =>
      backgroundCalls.run(completion, () =>
        restored.planner.generate({ ...input, atFounding: undefined, ideas: true, checkCoverage: "spread" }),
      ),
    );
    assert(result.starter!.starterWeek!.choices.some((c) => c?.activity === "Repair the loom"));
  } finally {
    scope.run(release);
    scope.dispose();
  }
  const captured = {
    ...input,
    ideas: true,
    checkCoverage: "spread" as const,
    residents: [
      {
        ...input.residents[0]!,
        places: [
          { id: "mill", name: "Mill", zoneId: "reading", slots: [2], access: { 2: [[600, 660] as [number, number]] } },
        ],
      },
    ],
  };
  const original = {
    key: "agenda-ideas-v1",
    status: "completed" as const,
    fingerprint: "founder",
    response: {
      content: JSON.stringify({
        setup,
        activities: [
          { label: "Fold a kite", rhythm: "once" },
          { label: "Read at the mill", place: 1, when: "morning", minutes: 30 },
          { label: "Dinner at the mill", place: 1, when: "evening" },
        ],
      }),
      finishReason: "stop" as const,
    },
  };
  const fitted = planner.recoverSavedResult(captured, [original])!.starter!.starterWeek!;
  const source = fitted.choices.findIndex((c) => c?.activity === "Fold a kite");
  const reading = fitted.choices.findIndex((c) => c?.activity === "Read at the mill");
  assert.equal(fitted.slots[reading]!.date, dates[2]);
  assert.equal(fitted.choices[reading]!.period, 1);
  assert(!fitted.choices.some((c) => c?.activity === "Dinner at the mill"));
  const target = fitted.choices[source]!.otherSlots!.find(
    (i) => fitted.slots[i]!.date !== fitted.slots[source]!.date && fitted.slots[i]!.date !== dates[2],
  )!;
  const agendaSlots = fitted.slots.map((_, i) => (i === target ? source : i === reading ? reading : ("free" as const)));
  for (const extra of [
    [],
    [
      {
        key: "additional-activities",
        status: "completed" as const,
        fingerprint: "cut",
        response: { content: '{"activities":[', finishReason: "length" as const },
      },
    ],
  ]) {
    const replay = planner.recoverSavedResult(captured, [{ ...original, agendaSlots }, ...extra])!.starter!
      .starterWeek!;
    assert.equal(replay.choices[target]?.activity, "Fold a kite");
    assert.equal(replay.choices[source], null);
    assert.equal(replay.choices[reading]?.activity, "Read at the mill");
  }
  const week = read(days);
  const extra = [...days, ["After this week"]];
  const orderedWeek = (rows: unknown[]) => read(rows, "agenda-days-v1");
  assert.deepEqual(orderedWeek(extra), orderedWeek(days));
  const homeLabels = dates.map((date) => Array.from({ length: 9 }, (_, i) => "Knit " + date + " " + i));
  const singletons = homeLabels.map((day) => day.map((label) => [label]));
  assert.deepEqual(orderedWeek(singletons), orderedWeek(homeLabels));
  assert.throws(() => orderedWeek(homeLabels.map((day) => day.map((label) => [label, 99]))));
  assert.throws(() => orderedWeek(homeLabels.map((day) => day.map((label) => [label, 1, 2]))));
  assert.throws(() => orderedWeek([...extra, []]));
  assert.throws(() => orderedWeek([...days, { activities: days[0], date: dates[0] }]));
  assert.throws(() => orderedWeek([[], ...days]));
  assert.throws(() => orderedWeek(days.slice(1)));
  const renewal = { dailyPlan: true, coverage: true, start: input.start, end: input.end, residents: input.residents };
  const recover = (plans: unknown, data: object = renewal, finishReason = "stop") =>
    handler.recoverSavedResult!(data, [
      {
        key: "agenda-days-v1",
        status: "completed",
        fingerprint: "saved",
        response: { content: JSON.stringify({ plans }), finishReason },
      },
    ]);
  const supplied = dates.map((date) => [{ kind: "activity", label: ["Walk " + date], place: 2 }]);
  assert.deepEqual(recover(supplied), recover(dates.map((date) => [["Walk " + date, 2]])));
  assert.notEqual(recover(supplied), "basic");
  assert.equal(recover(supplied.slice(1)), "basic");
  assert.equal(recover(dates.map(() => [{ label: ["Two", "labels"] }])), "basic");
  assert.throws(() => recover(supplied.slice(1), { ...renewal, coverage: false, weekActionId: "manual" }));
  assert.throws(() => recover([], renewal, "length"));
  // A partial reply covers individual slots. No positional shift or all-week rejection.
  const ideas = (activities: unknown) =>
    handler.recoverSavedResult!({ ...renewal, ideas: true }, [
      {
        key: "agenda-ideas-v1",
        status: "completed",
        fingerprint: "ideas",
        response: { content: JSON.stringify({ activities }), finishReason: "stop" },
      },
    ]);
  // Identical interests need not produce synchronized timetables across a Village.
  const openings = dates.flatMap((date) =>
    [480, 720, 900, 1080].map((startMinute, i) => ({
      date,
      part: i === 0 ? 1 : i === 3 ? 3 : 2,
      startMinute,
      endMinute: startMinute + 90,
    })),
  );
  const stock = Array.from({ length: 15 }, (_, i) => ({
    choice: { activity: "Pursuit " + i, venueId: i % 2 ? "mill" : "" },
    rhythm: i === 0 ? ("habit" as const) : i === 1 ? ("once" as const) : ("sometimes" as const),
    ...(i === 0 ? { part: 1 } : {}),
    ...(i === 1 ? { date: dates[2] } : {}),
  }));
  // A long idea once lost its only usable slot to a repeatable activity.
  const constrained = [
    { date: dates[0]!, part: 1, startMinute: 480, endMinute: 510 },
    { date: dates[1]!, part: 1, startMinute: 480, endMinute: 600 },
    { date: dates[2]!, part: 1, startMinute: 480, endMinute: 510 },
  ];
  const variety = arrangeWeek(
    "a",
    constrained,
    [
      { choice: { activity: "My ritual", venueId: "", pursuit: "habit" }, rhythm: "habit", times: 3 },
      {
        choice: { activity: "Paint mural", venueId: "", pursuit: "interest", maxMinutes: 90 },
        rhythm: "once",
        part: 1,
      },
    ],
    [],
    true,
  );
  assert.deepEqual(
    variety.map((c) => c?.activity),
    ["My ritual", "Paint mural", "My ritual"],
  );
  const two = arrangeWeek(
    "a",
    openings,
    [{ choice: { activity: "Sketch", venueId: "", pursuit: "interest" }, rhythm: "once", available: [4, 5, 7] }],
    [],
    true,
  );
  const chosen = two.findIndex(Boolean);
  assert.deepEqual(
    two[chosen]!.fallbackSlots,
    [4, 5, 7].filter((i) => i !== chosen),
  );
  const weeks = new Set<string>();
  for (let n = 0; n < 12; n++) {
    const who = "resident-" + n;
    const week = arrangeWeek(who, openings, stock, []);
    const labels = week.map((v) => v?.activity);
    assert.deepEqual(week, arrangeWeek(who, openings, stock, []));
    weeks.add(JSON.stringify(labels));
    assert.equal(labels.filter((t) => t === "Pursuit 1").length, 1);
    assert.equal(openings[labels.indexOf("Pursuit 1")]!.date, dates[2]);
    assert(week.every((v, k) => v?.activity !== "Pursuit 0" || openings[k]!.part === 1));
    const days = dates.map((date) => labels.filter((title, i) => title && openings[i]!.date === date));
    assert(days.every((day) => new Set(day).size === day.length && day.length > 0));
    assert.equal(new Set(days.map((day) => day.join("/"))).size, 7);
    for (let i = 1; i < days.length; i++) assert(!days[i]!.some((t) => t !== "Pursuit 0" && days[i - 1]!.includes(t)));
  }
  assert.equal(weeks.size, 12);
  const noMorning = ideas([{ label: "Breakfast", when: "morning" }]);
  assert.deepEqual(noMorning, [slots.map(() => null)], "A morning action never lands overnight");
  const suggestions = [
    ...dates.slice(1).map((date) => ({ date, label: "Draw " + date })),
    { label: "Ambiguous", place: "Mill" },
    { label: "Wrong", place: 44 },
  ];
  const partial = ideas(suggestions);
  assert.deepEqual(partial, ideas(suggestions));
  assert(partial && partial !== "basic");
  assert.deepEqual(
    partial[0]!.map((choice) => choice?.activity ?? null),
    [null, ...dates.slice(1).map((date) => "Draw " + date)],
  );
  const habits = ideas([{ label: "Listen to the bells", rhythm: "habit" }]);
  assert(habits && habits !== "basic");
  const lengths = habits[0]!.flatMap((choice) => (choice ? [choice.maxMinutes!] : []));
  assert(lengths.length === 5 && lengths.every((m) => m >= 45 && m <= 90));
  assert(new Set(lengths).size > 1);
  assert.deepEqual(habits, ideas([{ label: "Listen to the bells", rhythm: "habit" }]));
  const project = ideas([{ label: "Paint scenery", minutes: 210, date: dates[0] }]);
  assert(project && project !== "basic");
  assert.equal(project[0]![0]?.maxMinutes, 210);
  assert.equal(ideas([{ label: "Nowhere", place: 99 }]), "basic");
  assert.equal(ideas([{ label: "Out of date", date: "1999-11-01" }]), "basic");
  assert.equal(handler.recoverSavedResult!(renewal, []), undefined);
  assert.deepEqual(
    read(
      days.map((activities, index) => ({ date: dates[index], activities })),
      "first-week-agenda-v2",
    ),
    week,
  );
  const numbered = structuredClone(days);
  numbered[0]![1] = ["Llevar papel " + dates[0], "2"];
  assert.deepEqual(read(numbered), week, "Quoted place numbers still select the exact listed venue.");
  assert.deepEqual(
    week,
    read(
      days.map((activities) => ({ activities })),
      "first-week-agenda-v2",
    ),
  );
  assert.equal(new Set(week.slots.map(({ date }) => date)).size, 7);
  for (const [index, date] of dates.entries()) {
    const blocks = week.choices.flatMap((choice, i) =>
      choice && week.slots[i]!.date === date ? [weeklyChoiceBlock(choice, 0, 240)] : [],
    );
    assert.equal(blocks[0]!.purpose, "ordinary");
    assert.equal(blocks[0]!.activity, "Study sleep patterns " + date);
    assert.equal(blocks[0]!.endMinute, 120);
    assert.equal(blocks[1]!.venueId, "other-mill");
    assert.equal(blocks[2]!.restKind, "nap");
    assert.equal(blocks[2]!.endMinute, 45);
    assert.equal(blocks[3]!.venueId, "mill");
    assert.equal(blocks[3]!.endMinute, 30);
    assert.equal(blocks[4]!.venueId, "other-mill");
    assert.equal(blocks[5]!.purpose, "ordinary");
    if (!index) assert.equal(blocks[5]!.activity, "Napping");
  }
  const wrapped = Object.fromEntries(
    dates.map((date, i) => [
      `1-${i + 1}`,
      {
        activities: [
          "Study sleep patterns " + date,
          { kind: "break", label: "Tea " + date, minutes: 30, place: 2 },
          ...Array.from({ length: 6 }, (_, n) => (n % 2 ? ["Walk " + date + n, 2] : "Write " + date + n)),
        ],
      },
    ]),
  );
  const recovered = read(wrapped, "weekly-agenda-v8").choices.filter(Boolean);
  assert.equal(recovered.length, 42);
  assert.equal(recovered[0]!.activity, "Study sleep patterns " + dates[0]);
  assert.equal(recovered[1]!.venueId, "other-mill");
  for (const invalid of [
    { kind: "outing", label: "Errand" },
    { label: "Errand", place: "2nd" },
    { label: "Errand", place: 3 },
    { kind: "work", label: "Task", minutes: -1 },
    { kind: "nap", label: "Rest", minutes: 90 },
    { kind: "home", label: "Walk", place: 1 },
    { kind: "appointment", label: "Meet" },
    { label: "Errand", place: 1, venueId: "other-mill" },
  ]) {
    const malformed = structuredClone(days);
    malformed[2]!.push(invalid);
    assert.deepEqual(read(malformed), week, "A bad extra suggestion cannot invalidate a complete week.");
    malformed[2]!.unshift(invalid);
    assert.deepEqual(read(malformed), week, "Skip an invalid suggestion without changing its place or duration.");
    malformed[2] = [invalid];
    assert.throws(() => read(malformed), /too few usable/);
  }
  assert.throws(() => read(days.slice(1)));
  assert.throws(() => read(days.map(() => days[0])), /variety/);
  assert.throws(() => read(days.map((activities) => ({ activities, date: dates[0] }))), /own activity list/);
});

await runCase("weekly-agenda/pending-dates", () => {
  const { world, resident } = fixture();
  const bedtime = {
    startMinute: 0,
    endMinute: 420,
    activity: "Sleeping",
    restKind: "sleep" as const,
    venueId: "",
    essential: true,
  };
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
        const first = world.villagers[0]!;
        first.agenda = agendaFixture({ calendarVersion: 1, starterWeekThrough: "2026-11-09" });
        const second = structuredClone(first);
        second.characterId = second.cardSnapshot.id = "fenn";
        second.incarnation = "fenn:packaged";
        second.cardSnapshot.name = "Fenn";
        second.agenda = agendaFixture({ calendarVersion: 1, personalizationPending: true });
        useBasicAgenda(second.agenda, "2026-11-03");
        assert.equal(second.agenda.starterWeekThrough, "2026-11-09");
        world.villagers.push(second);
      },
    });
    const requests: string[] = [];
    host.model.chatComplete = async (messages: { content: string }[], options?: any) => {
      assert.equal(options.reasoningEffort, "none");
      assert.equal(options.maxTokens, 2048);
      const { residents } = JSON.parse(messages.at(-1)!.content);
      assert.equal(residents.length, 1);
      const resident = residents[0];
      assert.equal(resident.characterCard.name, resident.name);
      assert.equal(resident.days, undefined);
      if (resident.name === "Fenn" && !requests.includes("Fenn"))
        assert.deepEqual(resident.calendar[1].rest, ["00:00-07:00", "23:00-24:00"]);
      requests.push(resident.name);
      if (resident.name === "Fenn") {
        if (requests.filter((name) => name === "Fenn").length === 1)
          return {
            content: JSON.stringify({
              activities: [
                { label: "Pack the telescope", date: "2026-11-12" },
                { label: "Pack the telescope" },
                { label: "Hidden place", place: 999 },
              ],
            }),
            finishReason: "stop",
          };
        assert.deepEqual(JSON.parse(messages.at(-1)!.content).existing, ["Pack the telescope"]);
        assert.deepEqual(resident.calendar[2], { date: "2026-11-12", free: [] });
        assert.match(resident.calendar[0].free[0], /^15:01-/);
        for (const [, , room] of resident.places)
          for (const days of Object.values(room.openings) as number[][]) assert(!days.includes(3));
      }
      if (resident.name === "Mara" && requests.filter((name) => name === "Mara").length === 1)
        return { content: "", finishReason: "stop" };
      return {
        content: JSON.stringify({
          activities: [
            { label: "Check the shutters", times: 4 },
            { label: "Breakfast", times: 4, when: "morning" },
            "Water the garden",
            "Repair a tray",
            "Weed the beds",
          ],
        }),
        finishReason: "stop",
      };
    };
    const status = async () => {
      const response = await host.app.inject("/api/villages/background/catchup");
      assert.equal(response.statusCode, 200, response.body);
      return response.json<{
        agenda: import("../packages/villages/src/shared/contracts/village.js").AgendaCatchupView | null;
      }>().agenda;
    };
    const eventually = async (condition: () => Promise<boolean>) => {
      for (let attempt = 0; attempt < 80; attempt++) {
        if (await condition()) return;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      assert.fail("Agenda preparation did not settle");
    };
    try {
      const initial = await status();
      assert.equal(initial?.expired, true);
      assert.equal(initial?.admissionPending, true);
      const saved = fixtureVillageState(host.records.get("villages-village").data, host.records);
      const id = backgroundSlotId({ kind: "weekly-agenda", subjectId: "village" });
      const legacy: Job = {
        id,
        instanceId: randomUUID(),
        kind: "weekly-agenda",
        subjectId: "village",
        seed: saved.seed,
        revision: "saved-week",
        finite: false,
        label: "Saved Agendas",
        status: "running",
        owner: "",
        attempt: 1,
        steps: [],
        hasResult: false,
        requests: 0,
        tokens: null,
        error: "",
        failedStep: null,
        retryActions: [],
        retrying: false,
        connectionId: "synthetic",
        highWaterDate: "2026-11-10",
        connectionPaused: false,
        completedCount: 0,
        usageComplete: true,
        input: {
          start: "2026-11-10",
          end: "2026-11-16",
          residents: saved.villagers.map((resident) => ({
            id: resident.characterId,
            incarnation: resident.incarnation,
            generation: resident.agendaGeneration,
            generatedAt: resident.agenda.generatedAt,
          })),
        },
      };
      const row = await host.documents.create({
        id,
        packageId: "villages",
        kind: "background-work",
        data: { ...legacy, responseStorage: 4 },
      });
      try {
        const running = await status();
        assert.equal(running?.admissionPending, undefined, "Saved weekly work already owns the unfinished Agendas");
        assert.equal(running?.working, true);
      } finally {
        await host.documents.remove("villages", id, row.revision);
      }
      assert.deepEqual(requests, [], "Reading progress does not start generation");
      const refused = await host.app.inject({
        method: "POST",
        url: "/api/villages/rooms/turn",
        payload: {
          sessionId: "browser",
          submissionId: randomUUID(),
          mode: "chat",
          ...sceneChatDraft("Good morning."),
          targetId: "",
          expectedSceneRevision: host.scene().sceneRevision,
        },
      });
      assert.equal(refused.statusCode, 409);
      assert.equal(refused.json().code, "SCENE_STALE");
      assert.deepEqual(requests, []);
      const enter = await host.app.inject({
        method: "POST",
        url: "/api/villages/background/presence",
        payload: {
          sessionId: "agenda-return",
          visible: true,
        },
      });
      assert.equal(enter.statusCode, 200, enter.body);
      await eventually(async () => requests.length >= 4 && (await status()) === null);
      assert.deepEqual(
        [...requests].sort(),
        ["Fenn", "Fenn", "Mara", "Mara"],
        "One retry each for a sparse and an empty reply",
      );
      const state = fixtureVillageState(host.records.get("villages-village").data, host.records);
      assert.equal(state.backgroundPace, "balanced");
      for (const resident of state.villagers) {
        assert.equal(resident.agenda?.weeklyFrom, "2026-11-10");
        assert.equal(resident.agenda?.weeklyThrough, "2026-11-16");
        if (resident.characterId === "fenn") {
          assert.equal(Object.keys(resident.agenda!.plannedDays!).length, 7);
          assert(resident.agenda!.plannedDays!["2026-11-12"]!.some((b) => b.activity === "Pack the telescope"));
          for (const date of Object.keys(resident.agenda!.plannedDays!)) {
            const blocks = agendaBlocksFor(resident.agenda!, new Date(date + "T12:00:00Z"));
            assert.equal(blocks[0]!.restKind, "sleep");
            assert.equal(blocks.at(-1)!.restKind, "sleep");
          }
        }
        const breakfasts = Object.values(resident.agenda?.plannedDays ?? {}).filter((blocks) =>
          blocks.some((b) => b.activity === "Breakfast"),
        );
        assert(
          !state.eventAttempts?.decisions?.some(
            (d) => d.result === "basicAgenda" && d.people.includes(resident.characterId),
          ),
        );
        assert(breakfasts.length >= 2 && breakfasts.length <= 5, "A habit recurs without filling every day");
      }
    } finally {
      await host.stop();
    }

    const interrupted = await packagedSceneServer({
      configure(world) {
        world.backgroundPace = "off";
        world.villagers[0]!.agenda = agendaFixture({ calendarVersion: 1, starterWeekThrough: "2026-11-09" });
      },
    });
    const enter = (app: typeof interrupted.app) =>
      app.inject({
        method: "POST",
        url: "/api/villages/background/presence",
        payload: { sessionId: "week-recovery", visible: true },
      });
    const agendaStatus = async (app: typeof interrupted.app) =>
      (await app.inject("/api/villages/background/catchup")).json().agenda;
    let interruptedCalls = 0;
    interrupted.model.chatComplete = async () => {
      interruptedCalls++;
      throw new Error("Request interrupted");
    };
    try {
      await enter(interrupted.app);
      await eventually(async () => !!(await agendaStatus(interrupted.app))?.failure);
      mock.timers.setTime(Date.parse("2026-11-18T12:00:00Z"));
      await enter(interrupted.app);
      const held = await agendaStatus(interrupted.app);
      assert.equal(held.failure.currentWeek, true);
      const stalled = interrupted.records.get(held.failure.id).data;
      // Reproduce an unresolved request with the next week's replacement still held at reopening.
      stalled.status = "interrupted";
      stalled.failure = { cause: "unknown_request", stage: "recovery", message: "Uncertain previous request" };
      stalled.replacement = {
        seed: stalled.seed,
        kind: stalled.kind,
        subjectId: stalled.subjectId,
        revision: "second-week",
        label: stalled.label,
        finite: false,
        automaticDate: "2026-11-18",
        input: { ...stalled.input, start: "2026-11-18", end: "2026-11-24" },
      };
      assert.equal(interruptedCalls, 1);
      mock.timers.setTime(Date.parse("2026-12-02T12:00:00Z"));
      for (const weekChoice of ["routine", "renew"]) {
        const branch = await packagedSceneServer({ records: structuredClone(interrupted.records) });
        try {
          let calls = 0;
          branch.model.chatComplete = async () => {
            calls++;
            return {
              content: JSON.stringify({
                activities: ["Walk the path", "Paint a sign", "Water flowers", "Weed the garden", "Check the shutters"],
              }),
              finishReason: "stop",
            };
          };
          const before = await agendaStatus(branch.app);
          assert.equal(before.failure.currentWeek, true);
          assert.match(before.failure.message, /may have used model credits/);
          const payload = { ...before.failure, actionId: randomUUID(), weekChoice };
          const post = (body: object) =>
            branch.app.inject({ method: "POST", url: "/api/villages/background/retry", payload: body });
          assert.equal((await post({ ...payload, expectedAttempt: 999 })).statusCode, 409);
          const manualId = backgroundSlotId({ kind: "agenda", subjectId: "mara" });
          const pending = await branch.documents.create({
            id: manualId,
            packageId: "villages",
            kind: "background-work",
            data: {
              ...stalled,
              id: "manual",
              kind: "agenda",
              subjectId: "mara",
              status: "running",
              instanceId: randomUUID(),
              replacement: undefined,
              automaticDate: undefined,
              failure: undefined,
              steps: [],
              requests: 0,
              error: "",
              input: { weekActionId: "manual" },
            },
          });
          try {
            const busy = await post(payload);
            assert.equal(busy.statusCode, 409, busy.body);
            assert.match(busy.body, /already being prepared/);
          } finally {
            await branch.documents.remove("villages", manualId, pending.revision);
          }
          assert.equal(calls, 0);
          const accepted = await post(payload);
          assert.equal(accepted.statusCode, 200, accepted.body);
          assert.equal((await post(payload)).statusCode, 200);
          await eventually(async () => (await agendaStatus(branch.app)) === null);
          const state = fixtureVillageState(branch.records.get("villages-village").data, branch.records);
          const agenda = state.villagers[0]!.agenda!;
          assert.equal(agenda.weeklyFrom, "2026-12-02");
          assert.equal(agenda.weeklyThrough, "2026-12-08");
          assert.equal(calls, weekChoice === "routine" ? 0 : 1);
          assert.equal(branch.records.get(payload.id).data.highWaterDate, "2026-12-02");
          assert(
            [...branch.records.values()].some(
              (r) => r.kind === "background-history" && r.data.instanceId === payload.expectedInstanceId,
            ),
          );
          assert.equal((await post({ ...payload, actionId: randomUUID() })).statusCode, 409);
        } finally {
          await branch.stop();
        }
      }
    } finally {
      await interrupted.stop();
      mock.timers.setTime(Date.parse("2026-11-10T15:01:00Z"));
    }
    const basic = await packagedSceneServer({
      configure(world) {
        const first = world.villagers[0]!;
        first.agenda = agendaFixture({ calendarVersion: 1, starterWeekThrough: "2026-11-16" });
        const second = structuredClone(first);
        second.characterId = second.cardSnapshot.id = "fenn";
        second.incarnation = "fenn:packaged";
        second.cardSnapshot.name = "Fenn";
        second.agenda = agendaFixture({ calendarVersion: 1, personalizationFailure: "Using the basic schedule." });
        world.villagers.push(second);
      },
    });
    try {
      const status = await agendaStatus(basic.app);
      assert.deepEqual(status, { expired: false, completed: 1, total: 2, basic: ["Fenn"] });
      assert.equal((await basic.app.inject("/api/villages")).json().todayAgendasPending, undefined);
    } finally {
      await basic.stop();
    }
    const capped = await packagedSceneServer({
      configure(world) {
        world.backgroundPace = "off";
        world.villagers[0]!.agenda = agendaFixture({ calendarVersion: 1, starterWeekThrough: "2026-11-09" });
      },
    });
    try {
      const fit = capped.model.fitContext;
      capped.model.fitContext = (messages, options) => ({ ...fit(messages, options), estimatedTokensBefore: 16001 });
      let calls = 0;
      capped.model.chatComplete = async () => {
        calls++;
        throw new Error("Unexpected oversized request");
      };
      const presence = await capped.app.inject({
        method: "POST",
        url: "/api/villages/background/presence",
        payload: { sessionId: "blocked-agenda", visible: true },
      });
      assert.equal(presence.statusCode, 200, presence.body);
      await eventually(
        async () => (await capped.app.inject("/api/villages/background/catchup")).json().agenda === null,
      );
      assert.equal(calls, 0);
      const stats = (await capped.app.inject("/api/villages/debug/return-catchup?simulation=1")).json();
      assert.equal(stats.blocked, false, "An oversized Agenda retains routines and leaves simulation usable");
      assert.equal(stats.tokens.preparation.totals.blocked, 1);
      assert.equal(stats.tokens.preparation.totals.requests, 0);
      assert.equal(stats.tokens.simulation.totals.blocked, 0);
    } finally {
      await capped.stop();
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
      {
        startMinute: 0,
        endMinute: 360,
        venueId: "",
        activity: "Sleeping",
        restKind: "sleep" as const,
        essential: true,
      },
      {
        startMinute: 1290,
        endMinute: 1440,
        venueId: "",
        activity: "Sleeping",
        restKind: "sleep" as const,
        essential: true,
      },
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
  assert.equal(activeAgendaSleep(ordinary, when), undefined, "An exact title is still an authored activity.");
  ordinary.activeDay!.blocks[0]!.purpose = "unplanned";
  assert.equal(activeAgendaSleep(ordinary, when)?.at(-1)?.activity, "Sleeping");
  const view = (inspect = false) => agendaWeek(world, "mara", when, inspect);
  assert.deepEqual(playerAgenda(world, when).days[0]!.entries, [], "Private routines stay off the map");
  const shifts = structuredClone(world);
  const access = shifts.venues[0].access!;
  access.managerIds = ["mara"];
  access.work = [
    {
      characterId: "mara",
      activity: "Cover counter",
      zoneId: "exterior",
      accessZoneIds: ["exterior"],
      days: ["Sunday", "Monday"],
      startMinute: 420,
      endMinute: 900,
    },
  ];
  assert.deepEqual(
    playerAgenda(shifts, when).days.flatMap((d) => d.entries),
    [],
  );
  access.managerIds = ["player"];
  const week = playerAgenda(shifts, when);
  assert(week.days.flatMap((d) => d.entries).every((e) => e.venueId === shifts.venues[0]!.id));
  assert.equal(week.days.length, 7);
  assert.deepEqual(
    week.days.flatMap((d) => d.entries.map((e) => [d.weekday, d.date, e.source, e.activity])),
    [
      ["Sunday", "2026-11-15", "work", "Cover counter"],
      ["Monday", "2026-11-16", "work", "Cover counter"],
    ],
  );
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
  const shared = playerAgenda(state, when).days[0]!.entries;
  assert.deepEqual(
    shared.map((row) => [row.startMinute, row.endMinute, row.activity, row.source]),
    [[540, 660, "Sort maps", "told"]],
  );
  assert.deepEqual(playerAgenda(state, next).days[0]!.entries, []);
  assert.deepEqual(playerAgenda(state, new Date("2026-11-10T18:00:00Z")).days[0]!.entries, shared);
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
    playerAgenda(reloaded, new Date(seenAt)).days[0]!.entries,
    shared,
    "A sighting never reveals the shift",
  );
  assert.deepEqual(
    agendaWeek(reloaded, "mara", new Date(seenAt), false).days[0].blocks,
    agendaWeek(state, "mara", new Date(seenAt), false).days[0].blocks,
  );
  const actor = continuityActor(world, "mara")!;
  const player = continuityActor(world, "player")!;
  world.continuity = {
    ...world.continuity,
    records: [...world.continuity.records, { id: "view", owner: actor, revision: 1, heads: {}, protection: {} }],
    versions: [
      ...world.continuity.versions,
      {
        ...world.continuity.versions[0],
        id: "view-version",
        rootId: "view",
        createdRevision: world.continuity.revision + 1,
        about: [player],
        relationship: true,
        text: "I trust the player.",
      },
    ],
  };
  assert.equal(view().visibility, "known", "A private view never shares a schedule");
  world.continuity.versions.at(-1)!.text = "I still have doubts.";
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
  assert.equal(agendaWeek(historical.world, "mara", when, false).pending, undefined);
  const available = structuredClone(historical.world);
  available.villagers[0]!.agenda = agendaFixture({
    day: [{ startMinute: 540, endMinute: 660, venueId: "mill", activity: "Free time", flexible: true }],
  });
  const retainedOffer = agendaWeek(available, "mara", when, false).pending![0];
  assert.throws(
    () => confirmAgendaAppointment(historical.world, "mara", retainedOffer.token, when),
    /already committed/,
  );
  const result = publish(explicit, "agreement", propose);
  assert.equal(result.held, false, JSON.stringify(result.rejected));
  const pending = agendaWeek(world, "mara", when, false).pending!;
  assert.equal(pending.length, 1);
  assert.equal(world.residentPlans.appointments, undefined);
  const appointmentStates = (current: typeof world, instant: string) =>
    narrationContinuityContext(current, scene, current.venues[0]!, "next", "Good afternoon.", instant, true, true)
      .parts.flatMap(({ block }) =>
        block.text.startsWith('{"privateContinuity"') ? JSON.parse(block.text).privateContinuity : [],
      )
      .filter((row) => row.appointment)
      .map((row) => row.appointment);
  const afterMeeting = tomorrow + "T13:01:00Z";
  assert(appointmentStates(world, tomorrow + "T12:00:00Z").some((entry) => entry.status === "expired"));
  assert(appointmentStates(world, afterMeeting).some((entry) => entry.status === "expired"));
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
  assert.equal(meetingHere(state, meetup, due)?.actorId, "mara");
  assert.equal(meetingHere(state, meetup, when), undefined);
  assert.equal(meetingHere(state, { ...meetup, zoneId: "different" }, due), undefined);
  const cancelledBooking = structuredClone(state);
  cancelledBooking.residentPlans.appointments![0].cancelled = true;
  assert.equal(meetingHere(cancelledBooking, meetup, due), undefined);
  const greeting = publish(
    { segments: [{ kind: "dialogue", speakerId: "mara", text: "Welcome. The window is already open." }] },
    "activity-hello",
    "Good afternoon.",
    state,
    meetup,
    due.toISOString(),
  );
  assert.equal(greeting.held, false, JSON.stringify(greeting.rejected));
  const planning = {
    sceneId: scene.id,
    id: "proposal",
    outcome: "pending" as const,
    endedAt: result.episode!.acceptedAt,
    resident: { id: "mara", incarnation: state.villagers[0].incarnation },
    playerIncarnation: continuityActor(state, "player")!.incarnation,
  };
  const decided = structuredClone(state);
  recordSceneFollowup(decided, {
    ...scene,
    status: "closed",
    endReason: "player",
    endedAt: planning.endedAt,
    submissions: [
      {
        id: "agreement",
        at: planning.endedAt,
        message: propose,
        mode: "chat",
        targetId: "",
        requestFingerprint: "",
        acceptance: { status: "applied", rejected: [] },
        episodeId: result.episode!.id,
      },
    ],
  });
  const [single] = Object.values(
    coerceVillageState(JSON.parse(JSON.stringify(decided))).residentPlans.activities ?? {},
  );
  assert(single?.basisVersion, "One shared agreement can matter.");
  assert(followupInWindow(single, due));
  assert(!followupInWindow(planning, due));
  assert(followupMoments(decided, single, due.toISOString()).length);
  assert.deepEqual(followupMoments(cancelledBooking, single, due.toISOString()), []);
  assert.deepEqual(followupMoments(decided, single, afterMeeting), []);
  assert(followupMoments(state, planning, planning.endedAt).length);
  // A booking alone can't prove attendance. Supply the receipt produced
  // by ordinary Send (covered in scene-scheduling) on an independent copy.
  assert(followupMoments(state, planning, greeting.episode!.acceptedAt).length);
  const visit = structuredClone(state);
  const receipt = meetingHere(state, meetup, due)!;
  visit.episodes.records.find((e) => e.id === greeting.episode!.id)!.attended = receipt;
  assert(followupMoments(visit, planning, planning.endedAt).length);
  assert.deepEqual(followupMoments(visit, planning, greeting.episode!.acceptedAt), []);
  assert(followupMoments(visit, { ...planning, sceneId: meetup.id }, greeting.episode!.acceptedAt).length);
  assert(activityMoments(state, planning).length, "A pending letter keeps its original evidence.");
  const attended = followupMoments(state, { ...planning, sceneId: meetup.id }, greeting.episode!.acceptedAt);
  assert(attended.some((m) => m.at === greeting.episode!.capturedAt));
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
  const legacy = structuredClone(state);
  delete legacy.residentPlans.appointments![0].termsVersionId;
  const legacyBooking = playerAgenda(legacy, when)
    .days.flatMap((d) => d.entries)
    .find((e) => e.source === "agreed")!;
  cancelAgendaAppointment(legacy, "mara", legacyBooking.action!.token, when);
  assert(
    playerAgenda(legacy, when).days.some((d) =>
      d.entries.some((e) => e.source === "cancelled" && e.activity === booking.activity && !e.action),
    ),
  );
  legacy.continuity.records
    .find((r) => r.id === booking.id)!
    .offer!.events.push({ id: "unread", act: "withdraw", by: "mara", sources: [] });
  assert(
    playerAgenda(legacy, when).days.some((d) =>
      d.entries.some((e) => e.source === "cancelled" && e.activity === booking.activity && !e.action),
    ),
  );
  const laterMeeting = structuredClone(state);
  const laterOffer = laterMeeting.continuity.records.find((r) => r.id === booking.id)!.offer!;
  laterMeeting.continuity.versions.find((v) => v.id === laterOffer.termsVersionId)!.agenda!.time.date = "2026-11-19";
  laterMeeting.residentPlans.appointments![0].time.date = "2026-11-19";
  const laterPage = playerAgenda(laterMeeting, when).days.at(-1)!;
  assert.equal(laterPage.date, "2026-11-19");
  assert(laterPage.entries.some((e) => e.source === "agreed" && e.action?.id === booking.id));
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
  assert(
    appointmentStates(repaired, at).some(
      (entry) => entry.status === "confirmed" && entry.activity === "Read maps together",
    ),
  );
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
  assert(appointmentStates(nativeCancellation, at).some((entry) => entry.status === "cancelled"));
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
  assert(appointmentStates(repaired, at).some((entry) => entry.status === "removed"));
  assert(appointmentStates(repaired, afterMeeting).some((entry) => entry.status === "expired"));

  // An unconfirmed offer and a separate observation can belong to the same witnessed exchange.
  const mixed = fixture();
  const basket = "I left the woven basket under the stairs.";
  const mixedReply = structuredClone(explicit);
  mixedReply.segments.push({ id: "basket", kind: "dialogue", speakerId: "mara", text: basket });
  const exchange = mixed.publish(mixedReply, "maps-and-basket", propose);
  assert.equal(exchange.held, false, JSON.stringify(exchange.rejected));
  const offerWords = exchange.episode!.segments[0].content;
  const meeting = { ...mixed.scene, id: "meeting-again", startedAt: due.toISOString() };
  const hello = mixed.publish(
    { segments: [{ kind: "dialogue", speakerId: "mara", text: "Hello again." }] },
    "second-hello",
    "Good afternoon.",
    mixed.world,
    meeting,
    due.toISOString(),
  );
  assert.equal(hello.held, false);
  const recallMixed = (input: string, score?: (text: string) => number) =>
    narrationContinuityContext(
      mixed.world,
      meeting,
      mixed.world.venues[0],
      "second-next",
      input,
      due.toISOString(),
      true,
      true,
      undefined,
      score,
    ).parts.find(({ block }) => block.evidenceId === "episode-context:" + exchange.episode!.id)?.block.text;
  const incidental = recallMixed("Mm-hm.");
  assert(incidental?.includes(basket));
  assert(!incidental.includes(offerWords));
  assert(!incidental.includes(propose));
  // Inject a known topical rank at the selector boundary. A question may still retrieve the dated offer.
  const topical = recallMixed("What time did you suggest yesterday?", (text) => Number(text.includes(offerWords)));
  assert(topical?.includes(offerWords), topical ?? "No historical excerpt fitted");
  assert.equal(mixed.world.residentPlans.appointments, undefined);

  const solo = fixture({ composed: true });
  const said = solo.publish(
    {
      segments: explicit.segments,
      keep: [
        {
          ...explicit.keep[0],
          source: [
            { spoken: 1, act: "offer" },
            { segment: "yes", act: "accept" },
          ],
        },
      ],
    },
    "one-offer",
    JSON.stringify(propose),
  );
  assert.equal(said.held, false, JSON.stringify(said.rejected));
  const inputs = said.episode!.grounding.filter((source) => source.unitId === "input" && source.excerpt === propose);
  assert(inputs.some((source) => !source.act) && inputs.some((source) => source.act === "offer"));
  const checkNeutral = () => {
    const packet = narrationContinuityContext(
      solo.world,
      meeting,
      solo.world.venues[0],
      "neutral",
      "Mm-hm.",
      due.toISOString(),
    );
    assert(!packet.parts.some(({ block }) => block.evidenceId === "episode-context:" + said.episode!.id));
  };
  checkNeutral();
  assert.equal(
    solo.publish(
      { segments: [{ kind: "dialogue", speakerId: "mara", text: "Hello again." }] },
      "after-a-greeting",
      '"Hello."',
      solo.world,
      meeting,
      due.toISOString(),
    ).held,
    false,
  );
  checkNeutral();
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
  const mill = world.venues[0]!;
  const storage = {
    ...structuredClone(mill.zones![1]!),
    id: "store",
    name: "Store",
    seen: true,
    kind: "restricted" as const,
  };
  storage.access = { ...storage.access!, mode: "permission-required", managerIds: ["mara"] };
  mill.zones!.push(storage, { ...structuredClone(storage), id: "secret", seen: false });
  const places = sceneAgendaPlaces(world, fixture().scene, ["mara"], [], when);
  assert.deepEqual(places[0]!.zones.find((z) => z.id === "store")?.speakers, []);
  assert(!places[0]!.zones.some((z) => z.id === "secret"));
  const disclosed = sceneAgendaContext({ ...world, villagers: [restricted] }, cast, when, "mill", places);
  assert(disclosed.agendaOptions.some((s) => s.time.zoneId === "store"));
  const market = venueFixture({ id: "market", name: "Market", category: "public" });
  const enlarged = {
    ...world,
    venues: [...world.venues, ...Array.from({ length: 12 }, (_, i) => ({ ...market, id: "market-" + i }))],
  };
  const wide = sceneAgendaPlaces(enlarged, fixture().scene, ["mara"], [], when);
  const readsetVenues = wide.map((v) => ({
    id: v.id,
    zones: v.zones.filter((z) => z.speakers.includes("mara")).map((z) => z.id),
  }));
  assert(archiveAgendaVenues.safeParse(readsetVenues).success);
  assert(readsetVenues.find((v) => v.id === "market-11")?.zones.includes("exterior"));
  assert(!JSON.stringify(agendaWeek(world, "mara", when, true)).includes("recentChanges"));

  for (const activity of [
    "Sleep",
    "Sleeping",
    "Napping",
    "Sleeping (nap)",
    "Studying sleep patterns",
    "Dormant trees",
    "Estudiar el sueño",
    "Settling down to sleep",
  ]) {
    agenda.plannedDays[tomorrow] = [day[0]!, { ...day[1]!, activity }, day[2]!];
    assert.deepEqual(sceneAgendaContext(world, cast, when, "mill", knownPlaces).available?.mara?.[tomorrow], [
      [720, 900],
    ]);
  }
  const storedRest = { ...day[1]!, activity: "Settling down to sleep", restKind: "sleep" as const };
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
          day: [
            { ...block, startMinute: 0, endMinute: 720, essential: true },
            { startMinute: 720, endMinute: 780, venueId: "", activity: "Free time", flexible: true },
            { ...block, startMinute: 780, endMinute: 1440, essential: true },
          ],
          generatedAt: now,
          activeDay: {
            dateKey: now.slice(0, 10),
            weekday: "Tuesday",
            scheduleInformed: false,
            blocks: [block, { ...block, startMinute: 660, endMinute: 1440, essential: true }],
          },
        });
      },
    });
    let calls = 0;
    const offer = "Let's look through maps here tomorrow from noon to one.";
    host.model.chatComplete = async (messages: { content: string }[]) => {
      calls++;
      const prompt = messages.map((row) => row.content).join("\n");
      if (calls === 3) {
        assert(prompt.includes("The player proposes this appointment"));
        assert(prompt.includes("[accept]"));
        assert(prompt.includes("[decline]") && prompt.includes("First line: one bracketed decision"));
        return {
          content: "[accept] " + offer,
          finishReason: "stop",
        };
      }
      if (calls > 3) {
        return {
          content: maraReply({ words: "I could make that.", choice: "appointment", terms: { activity: "Maps", time } }),
          finishReason: "stop",
        };
      }
      const line = prompt.split("\n").find((row) => row.startsWith('{"activities"'))!;
      const packet = JSON.parse(line);
      const slot = packet.activities.find((row: unknown[]) => row[2] === "Sort maps")?.[0];
      if (calls === 1) {
        assert(slot, line);
        return {
          content: maraReply({ words: "I sort maps here from nine until eleven.", choice: "agenda", terms: { slot } }),
          finishReason: "stop",
        };
      }
      assert(
        packet.free.some(
          (row: unknown[]) => row[0] === "mara" && row[1] === tomorrow && row[2] === 720 && row[3] === 780,
        ),
        line,
      );
      return {
        content: maraReply({
          words: "I have an hour free right after lunch tomorrow.",
          choice: "agenda",
          terms: { free: true },
        }),
        finishReason: "stop",
      };
    };
    try {
      assert.equal((await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" })).statusCode, 200);
      const todayDate = "2026-11-10";
      for (const [message, date] of [
        ["How are you today?", todayDate],
        ["Can you fit me in tomorrow?", tomorrow],
        ["Would you like to look through maps?", undefined],
      ] as const) {
        const result = await host.app.inject({
          method: "POST",
          url: "/api/villages/rooms/turn",
          payload: {
            sessionId: "browser",
            submissionId: randomUUID(),
            message,
            mode: "chat",
            targetId: "mara",
            ...(date
              ? { sceneAction: { kind: "availability", actorId: "mara", date } }
              : { plan: { actorId: "mara", activity: "Look through maps", time: { ...time, zoneId: "common" } } }),
            expectedSceneRevision: host.scene().sceneRevision,
          },
        });
        assert.equal(result.statusCode, 200, result.body);
        if (!date) {
          assert(result.json().session.lines.some(({ content }: { content: string }) => content === offer));
          assert(
            result
              .json()
              .recordEvents.some((event: { text: string }) => event.text === "Confirm the appointment to book it"),
          );
        }
        const { acceptance } = host.scene().submissions.at(-1)!;
        assert.equal(acceptance.status, "applied");
        assert.deepEqual(acceptance.rejected, []);
      }
      const state = fixtureVillageState(host.records.get("villages-village").data, host.records);
      const returned = agendaWeek(state, "mara", new Date(), false);
      assert.equal(returned.days[1].blocks.length, 0);
      assert.deepEqual(
        returned.disclosures?.map(({ id: _id, ...window }) => window),
        [{ date: tomorrow, startMinute: 720, endMinute: 780 }],
      );
      const repaired = structuredClone(state);
      const source = repaired.episodes.records.find((episode) =>
        episode.segments.some(({ content }) => content === "I sort maps here from nine until eleven."),
      )!;
      const original = source.segments[0];
      repairSceneLine(repaired, source.id + ":" + original.id, "Mara sorted maps at home.", "repair-disclosure", later);
      assert.equal(sceneLineCorrections(repaired, source.sceneId!).get(original.id), "Mara sorted maps at home.");
      assert.equal(source.segments[0].content, "I sort maps here from nine until eleven.");
      assert(
        !gmEpisodeView(
          source,
          repaired.continuity,
          [continuityActor(repaired, "player")!],
          repaired.episodes,
        )?.segments.some(({ id }) => id === original.id),
      );
      assert(
        !agendaWeek(repaired, "mara", new Date(), false).days[0].blocks.some(
          ({ activity }) => activity === "Sort maps",
        ),
      );
      assertContinuityRetention(repaired.continuity, repaired.episodes);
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
      assert.deepEqual(confirmation.json().disclosures, returned.disclosures);
      const [today, next] = confirmation.json().days;
      assert.deepEqual(
        today.blocks.map(({ activity, source }: { activity: string; source: string }) => [activity, source]),
        [["Sort maps", "told"]],
      );
      assert.deepEqual(
        next.blocks.map(({ activity, source }: { activity: string; source: string }) => [activity, source]),
        [["Look through maps", "agreed"]],
      );
      const bookedWorld = fixtureVillageState(host.records.get("villages-village").data, host.records);
      const agreed = structuredClone(bookedWorld);
      const oneTurn = coerceSession({
        ...host.scene(),
        status: "closed",
        endReason: "player",
        endedAt: new Date().toISOString(),
      });
      oneTurn.submissions = oneTurn.submissions.slice(-1);
      recordSceneFollowup(agreed, oneTurn);
      const [followup] = Object.values(agreed.residentPlans.activities ?? {});
      assert(followup?.basisVersion, "The editor's appointment receipt preserves the witnessed offer.");
      assert(followupMoments(agreed, followup, tomorrow + "T11:00:00.000Z").length);
      agreed.residentPlans.appointments![0]!.cancelled = true;
      assert.deepEqual(followupMoments(agreed, followup, tomorrow + "T11:00:00.000Z"), []);
      const present = captureSceneAttendance(bookedWorld, "mill", new Date(tomorrow + "T12:30:00Z")).occupants.find(
        (row) => row.characterId === "mara",
      );
      assert.deepEqual([present?.zoneId, present?.doing], ["common", "Look through maps"]);
      // Fork the confirmed save. A second exchange must not award attendance twice.
      for (const [note, expected] of [
        ["", undefined],
        [', "perspective":"I want to ask them out."', "I want to ask them out."],
        [', "perspective":"I feel uneasy."', "I feel uneasy."],
      ] as const) {
        mock.timers.setTime(Date.parse(tomorrow + "T12:15:00Z"));
        const branch = await packagedSceneServer({ records: structuredClone(host.records), rawCompletion: true });
        try {
          assert.equal((await branch.app.inject("/api/villages/rooms/active")).statusCode, 200);
          for (const turn of [1, 2]) {
            branch.model.chatComplete = async () => ({
              content:
                "Mara opens the map." + (turn === 1 && note ? '\n[memories]: [{"owner":"mara"' + note + "}]" : ""),
              finishReason: "stop",
            });
            const result = await branch.app.inject({
              method: "POST",
              url: "/api/villages/rooms/turn",
              payload: {
                sessionId: "browser",
                expectedSceneRevision: branch.scene().sceneRevision,
                submissionId: "attend-" + turn,
                mode: "chat",
                targetId: "",
                ...sceneChatDraft('"Here we are."'),
              },
            });
            assert.equal(result.statusCode, 200, result.body);
            const saved = fixtureVillageState(branch.records.get("villages-village").data, branch.records);
            assert.equal(saved.episodes.records.filter((e) => e.attended).length, 1);
            if (turn === 1) {
              const kept = coerceSession({
                ...branch.scene(),
                status: "closed",
                endReason: "player",
                endedAt: saved.episodes.records.find((e) => e.attended)!.acceptedAt,
              });
              recordSceneFollowup(saved, kept);
              assert(
                Object.values(coerceVillageState(saved).residentPlans.activities ?? {}).some(
                  (a) => a.sceneId === kept.id && a.resident.id === "mara",
                ),
              );
            }
            const profile = (await branch.app.inject("/api/villages/relationships")).json().profiles[0];
            assert.equal(saved.continuity.versions.findLast((v) => v.relationship)?.text, expected);
            assert(!("scores" in profile));
          }
        } finally {
          await branch.stop();
          mock.timers.setTime(Date.parse("2026-11-10T10:00:00.000Z"));
        }
      }
      const cancelToken = confirmation.json().confirmed[0].token;
      const cancelled = await host.app.inject({
        method: "POST",
        url: "/api/villages/agendas/mara/appointments",
        payload: { token: cancelToken, cancel: true },
      });
      assert.equal(cancelled.statusCode, 200, cancelled.body);
      assert.equal(cancelled.json().confirmed, undefined);
      assert.equal(cancelled.json().pending, undefined);
      assert.deepEqual(cancelled.json().disclosures, returned.disclosures);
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
        "Which of the two times did you mean?",
      ]) {
        const submissionId = randomUUID();
        const unavailable = await host.app.inject({
          method: "POST",
          url: "/api/villages/rooms/turn",
          payload: {
            sessionId: "browser",
            submissionId,
            ...sceneChatDraft(message),
            mode: "chat",
            targetId: "",
            expectedSceneRevision: host.scene().sceneRevision,
          },
        });
        assert.equal(unavailable.statusCode, 502, unavailable.body);
        assert.equal(
          (await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" })).json().session.operation.stage,
          "draft",
        );
        const current = fixtureVillageState(host.records.get("villages-village").data, host.records);
        assert(!current.episodes.records.some((row) => row.submissionId === submissionId));
        assert.equal(agendaWeek(current, "mara", new Date(), false).pending, undefined);
      }
      assert.equal(calls, 6);
    } finally {
      await host.stop();
    }
  } finally {
    mock.timers.reset();
    if (previousTimeZone === undefined) delete process.env.TZ;
    else process.env.TZ = previousTimeZone;
  }
});

await runCase("weekly-agenda/composed-evidence", async () => {
  const host = await packagedSceneServer({ rawCompletion: true });
  const quote = "Hello Mara!";
  const secret = "I imagine telling her ‘I stole the lilac key’ and keep quiet.";
  const attempt = "I pocket the brass key.";
  const inline = "Lovely morning.";
  const question = quote;
  const inaccessible = "Take this";
  const { message, composition } = sceneDraftMessage([
    { kind: "say", text: `"${quote}" ${secret} "${inline}"` },
    { kind: "do", text: `${attempt} The label reads "${inaccessible}".` },
    { kind: "say", text: `"${question}"` },
    { kind: "do", text: "I sit down." },
  ]);
  let calls = 0;
  host.model.chatComplete = async (messages: { content: string }[]) => {
    const prompt = messages.map(({ content }) => content).join("\n");
    calls++;
    if (calls === 1) {
      assert.match(prompt, /The player's part is already written/);
      const boundary = messages.findIndex((m) => m.content === "## Current player submission");
      assert(boundary > 0);
      const guidance = messages[boundary - 1].content;
      const action = messages[boundary + 1].content;
      assert(messages[boundary + 2].content.includes("Match the player's pace"));
      assert.equal(messages.filter((m) => m.content.includes(secret)).length, 1);
      assert(guidance.includes(JSON.stringify([" " + secret + " "])));
      assert(!action.includes(secret));
      assert.deepEqual(action.split("\n").slice(1, 6), [
        "Player: " + JSON.stringify(quote),
        "Player: " + JSON.stringify(inline),
        "Player attempts: " + JSON.stringify(attempt + ' The label reads "' + inaccessible + '".'),
        "Player: " + JSON.stringify(question),
        "Player attempts: " + JSON.stringify("I sit down."),
      ]);
      assert(prompt.includes(attempt));
      assert(prompt.includes(inaccessible));
      assert(!prompt.includes("relationshipAnswersDue"));
      return { content: "Mara smiles. “Hello. I heard the bell this morning.”", finishReason: "stop" };
    }
    assert(!prompt.includes(secret), "a later GM request does not receive the previous private thought");
    assert(prompt.includes(quote), "the later GM request receives the witnessed greeting");
    return { content: "I can show you the way.", finishReason: "stop" };
  };
  try {
    assert.equal((await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" })).statusCode, 200);
    const send = (message: string, composition: ScenePartEnd[], submissionId = randomUUID()) =>
      host.app.inject({
        method: "POST",
        url: "/api/villages/rooms/turn",
        payload: {
          sessionId: "browser",
          submissionId,
          message,
          composition,
          mode: "chat",
          targetId: "",
          expectedSceneRevision: host.scene().sceneRevision,
        },
      });
    const id = randomUUID();
    for (const declaration of [
      {},
      { composition: [] },
      { composition: [{ kind: "do", end: 1 }] },
      { sayLength: -1 },
      { composition, sayLength: 0 },
      { composition, rememberFor: "mara" },
    ]) {
      const denied = await host.app.inject({
        method: "POST",
        url: "/api/villages/rooms/turn",
        payload: {
          sessionId: "browser",
          submissionId: id,
          expectedSceneRevision: host.scene().sceneRevision,
          mode: "chat",
          message,
          ...declaration,
        },
      });
      assert.equal(denied.statusCode, 400, denied.body);
    }
    assert.equal(calls, 0);
    assert(!host.scene().submissions.some((row) => row.id === id));
    const first = await send(message, composition, id);
    assert.equal(first.statusCode, 200, first.body);
    assert.equal(first.json().session.replyWarningDiagnostic, undefined);
    assert.equal(calls, 1);
    assert.equal(host.scene().submissions.at(-1)?.message, message);
    assert.equal(host.scene().submissions.at(-1)?.acceptance.status, "applied", first.body);
    const world = fixtureVillageState(host.records.get("villages-village").data, host.records);
    const episode = world.episodes.records.find((row) => row.submissionId === id)!;
    assert.deepEqual(
      episode.grounding.filter(({ unitId }) => unitId === "input").map(({ excerpt }) => excerpt),
      [quote, inline, question],
    );
    const inputProofs = episode.grounding.filter(({ unitId }) => unitId === "input");
    assert.equal(inputProofs[0].range?.start, message.indexOf(quote));
    assert.equal(inputProofs.at(-1)!.range?.start, message.lastIndexOf(question));
    assert.deepEqual(episode.rejectedEffects ?? [], []);
    assert.equal(
      episode.continuityVersionIds.length,
      0,
      "ordinary dialogue cannot grant unrequested scores or memories",
    );
    for (const unsupported of [secret, attempt, inaccessible])
      assert(!JSON.stringify(episode.grounding).includes(unsupported));
    assert.equal((await send(message, [{ kind: "say", end: message.length }], id)).statusCode, 409);
    assert.equal(calls, 1);
    const next = await send('"Let us go."', [{ kind: "say", end: 12 }]);
    assert.equal(next.statusCode, 200, next.body);
    assert.equal(calls, 2);
  } finally {
    await host.app.close();
  }
});

await runCase("weekly-agenda/held-decision", async () => {
  const host = await packagedSceneServer();
  let calls = 0;
  host.model.chatComplete = async () => {
    calls++;
    return {
      content:
        calls === 1
          ? maraReply({ words: "That would be lovely." }, { words: "Come through.", choice: 9000 })
          : "The kitchen is still locked.",
      finishReason: "stop",
    };
  };
  try {
    const active = await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
    assert.equal(active.statusCode, 200, active.body);
    const submissionId = randomUUID();
    const submission = sceneDraftMessage([{ kind: "say", text: '"Let us go to the kitchen together."' }]);
    const send = (extra: Record<string, unknown>) =>
      host.app.inject({
        method: "POST",
        url: "/api/villages/rooms/turn",
        payload: {
          ...submission,
          sessionId: "browser",
          submissionId,
          mode: "chat",
          targetId: "",
          expectedSceneRevision: host.scene().sceneRevision,
          ...extra,
        },
      });
    const failed = await send({});
    assert.equal(failed.statusCode, 502, failed.body);
    assert.equal(calls, 1);
    assert(!host.scene().lines.some(({ content }) => content.includes("would be lovely")));
    const beforeRetry = fixtureVillageState(host.records.get("villages-village").data, host.records);
    assert(!beforeRetry.episodes.records.some((row) => row.submissionId === submissionId));
    assert.equal(
      (await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" })).json().session.operation.stage,
      "draft",
    );
    const retry = await send({ submissionId: randomUUID() });
    assert.equal(retry.statusCode, 200, retry.body);
    assert.equal(calls, 2);
    assert(host.scene().lines.some(({ content }) => content === "The kitchen is still locked."));
  } finally {
    await host.stop();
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
  assert.equal(state.residentPlans.activities, undefined);
  closed.submissions.push({ ...closed.submissions[0]!, id: "duplicate" });
  recordSceneFollowup(state, closed);
  assert.equal(state.residentPlans.activities, undefined);
  const second = "Let's take the path upstream.";
  const next = publish(
    { segments: [{ id: "path", kind: "dialogue", speakerId: "mara", text: second }] },
    "again",
    "A private thought",
    state,
    meetup,
    due.toISOString(),
  );
  assert.equal(next.held, false);
  closed.submissions[1] = { ...closed.submissions[0]!, id: "again", episodeId: next.episode!.id };
  recordSceneFollowup(state, closed);
  recordSceneFollowup(state, closed);
  assert.equal(Object.keys(state.residentPlans.activities!).length, 1);
  const [activity] = Object.values(state.residentPlans.activities!);
  assert.equal(activity?.outcome, "pending");
  assert.deepEqual(
    activityMoments(state, activity!).map((row) => row.text),
    [text, second],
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

await runCase("weekly-agenda/scene-line-repair", async () => {
  const host = await packagedSceneServer();
  const request = async (path: string, payload?: Record<string, unknown>) => {
    const response = await host.app.inject({
      method: payload === undefined ? "GET" : "POST",
      url: "/api/villages" + path,
      ...(payload ? { payload } : {}),
    });
    assert.equal(response.statusCode, 200, response.body);
    return response.json();
  };
  try {
    await request("/rooms/active");
    const denial = "It would be a lie to say that I stole the key.";
    const message = '"' + denial + '" I keep my suspicions to myself. "Goodbye."';
    host.model.chatComplete = async () => ({ content: "Hello there.", finishReason: "stop" });
    await request("/rooms/turn", {
      sessionId: "browser",
      submissionId: randomUUID(),
      expectedSceneRevision: host.scene().sceneRevision,
      ...sceneChatDraft('"Hello."'),
      mode: "chat",
    });
    host.model.chatComplete = async () => ({ content: "She nods.", finishReason: "stop" });
    const turn = await request("/rooms/turn", {
      sessionId: "browser",
      submissionId: randomUUID(),
      expectedSceneRevision: host.scene().sceneRevision,
      ...sceneChatDraft(message),
      mode: "chat",
    });
    const scope = turn.session.playback.scope;
    await request("/rooms/end", { sessionId: "browser", expectedSceneRevision: host.scene().sceneRevision });
    const original = "Hello there.";
    const corrected = "Mara greeted you from beside the door.";
    const page = await request("/repair/records?topic=world&section=scenes");
    const line = page.records.find((row: { summary: string }) => row.summary === original);
    assert(line, "Repair offers the exact heard line");
    const review = await request("/repair/review", {
      recordId: line.id,
      action: "correct",
      operationId: randomUUID(),
      values: { text: corrected },
      knowers: [],
      expectedRecord: line.token,
    });
    await request("/repair/apply", { id: review.id, token: review.token });
    for (const path of ["history", "playback"]) {
      const window = await request("/rooms/browser/" + path + "?" + new URLSearchParams({ scope }));
      assert.equal(window.lines.find((line: { content: string }) => line.content === original)?.correction, corrected);
    }
    const playerLine = page.records.find((row: { summary: string }) => row.summary === denial);
    assert(playerLine);
    assert(
      !page.records.some(
        (row: { summary: string }) => row.summary === "I stole the key" || row.summary.includes("my suspicions"),
      ),
    );
    const readWorld = () => fixtureVillageState(host.records.get("villages-village").data, host.records);
    assert(readWorld().episodes.records.some((e) => e.grounding.some((g) => g.excerpt === denial)));
    const correctedPlayer = "The player denied taking the key.";
    const playerReview = await request("/repair/review", {
      recordId: playerLine.id,
      action: "correct",
      operationId: randomUUID(),
      values: { text: correctedPlayer },
      knowers: [],
      expectedRecord: playerLine.token,
    });
    await request("/repair/apply", { id: playerReview.id, token: playerReview.token });
    const transcript = await request("/rooms/browser/history?" + new URLSearchParams({ scope }));
    const playback = transcript.lines.find((row: { content: string }) => row.content === message);
    assert(playback?.correction.includes(denial) && playback.correction.includes(correctedPlayer));
    assert(!playback.correction.includes("Goodbye."));
    const repaired = readWorld();
    const holder = continuityActor(repaired, "mara")!;
    const recalled = generationActorViews(
      repaired.continuity,
      repaired.episodes,
      [holder],
      new Date().toISOString(),
    ).map((row) => row.version.text);
    assert(recalled.includes(correctedPlayer));
    assert(!recalled.includes(denial));
  } finally {
    await host.stop();
  }
});

await runCase("weekly-agenda/activity-kind", () => {
  const input = {
    start: tomorrow,
    end: tomorrow,
    residents: [
      {
        id: "mara",
        incarnation: "one",
        generatedAt: at,
        name: "Mara",
        recent: [],
        places: [],
        slots: [{ date: tomorrow, part: 1, startMinute: 540, endMinute: 690 }],
      },
    ],
  };
  const planner = createWeeklyAgenda({} as Parameters<typeof createWeeklyAgenda>[0]).planner;
  for (const [suggestion, label, nap, duration] of [
    ["Sketch dormant trees", "Sketch dormant trees", false, 150],
    ["Study how birds sleep", "Study how birds sleep", false, 150],
    ["Napping", "Napping", false, 150],
    [{ kind: "break", label: "Listen to sleepy birds", minutes: 30 }, "Listen to sleepy birds", false, 30],
    [{ kind: "nap", label: "Under the willow", minutes: 45 }, "Under the willow", true, 45],
  ] as const) {
    const result = planner.recoverSavedResult(input, [
      {
        key: "weekly-agenda-v8",
        status: "completed",
        response: { content: JSON.stringify({ plans: { "1-1": [suggestion] } }), finishReason: "stop" },
      },
    ] as Parameters<typeof planner.recoverSavedResult>[1]);
    const choice = result?.choices[0]?.[0];
    assert(choice, label);
    const block = weeklyChoiceBlock(choice, 540, 690);
    assert.deepEqual(
      [block.activity, block.purpose, block.restKind, block.endMinute - block.startMinute],
      [label, nap ? "rest" : "ordinary", nap ? "nap" : undefined, duration],
    );
  }
});
await runCase("weekly-agenda/full-memory", async () => {
  const { world: before, publish } = fixture({ composed: true });
  const opening = "Mara ".repeat(240).trimEnd() + ".";
  const answer = "Several reasons. ".repeat(92) + "I decline the invitation.";
  const both = opening + "\n" + answer;
  const input = '"' + opening + '"';
  // Previously saved two-source Memories remain intact when the current writer no longer creates them.
  const result = publish(
    {
      segments: [{ id: "reply", kind: "dialogue", speakerId: "mara", text: answer }],
      keep: [
        {
          id: "both",
          for: ["mara", "player"],
          class: "information",
          source: ["reply", { input: "Mara", occurrence: 1, ground: { kind: "spoken", to: ["mara"] } }],
        },
      ],
    },
    "original-memory",
    input,
  );
  assert(!result.held, JSON.stringify(result.rejected));
  const world = coerceVillageState(JSON.parse(JSON.stringify(before)));
  assertContinuityRetention(world.continuity, world.episodes);
  const mara = continuityActor(world, "mara")!;
  const versions = world.continuity.versions.filter((v) => v.text === both);
  assert.equal(versions.length, 2);
  assert(Buffer.byteLength(both) > 2400);
  const select = (bytes: number) =>
    selectActorContinuity(world.continuity, world.episodes, [mara], later, {
      query: "invitation",
      bytes,
      requiredIds: [],
      identity: (id) => continuityActor(world, id),
    });
  const row = select(10000).packet.entries.find((v) => v.text === both);
  assert.deepEqual(row?.evidence, [
    { kind: "speech", by: "player" },
    { kind: "speech", by: "mara" },
  ]);
  const tight = select(700).packet;
  assert(!tight.entries.some((v) => v.id === row?.id));
  assert(!JSON.stringify(tight).includes("Several reasons"));
});

await runCase("weekly-agenda/no-bookable-window", async () => {
  const host = await packagedSceneServer({
    configure(world, now) {
      const fixed = [
        {
          startMinute: 0,
          endMinute: 1440,
          venueId: "mill",
          zoneId: "common",
          activity: "Care for the mill",
          essential: true,
        },
      ];
      world.villagers[0].agenda = agendaFixture({
        day: fixed,
        generatedAt: now,
        activeDay: {
          dateKey: now.slice(0, 10),
          weekday: new Intl.DateTimeFormat("en", { weekday: "long", timeZone: "UTC" }).format(new Date(now)),
          scheduleInformed: false,
          blocks: fixed,
        },
      });
    },
  });
  let calls = 0;
  host.model.chatComplete = async (messages) => {
    calls++;
    const packet = messages.map(({ content }) => content).join("\n");
    assert(packet.includes("Care for the mill"));
    assert(!packet.includes("Appointment speakers:"));
    assert(
      !packet.includes('[agenda]: {"available"'),
      "a full calendar can disclose scheduled activities, and has no free window to share",
    );
    assert(!packet.includes("[appointment]:"), "a full calendar keeps its facts without advertising a booking form");
    return {
      content: "I can show you the machinery while I work.",
      finishReason: "stop",
      usage: { inputTokens: 10, outputTokens: 10 },
    };
  };
  try {
    const current = await host.app.inject("/api/villages/rooms/active");
    assert.equal(current.statusCode, 200, current.body);
    const response = await host.app.inject({
      method: "POST",
      url: "/api/villages/rooms/turn",
      payload: {
        sessionId: "browser",
        submissionId: "full-calendar",
        mode: "chat",
        ...sceneChatDraft('"Do you have time for a lesson this week?"'),
        expectedSceneRevision: current.json().session.sceneRevision,
      },
    });
    assert.equal(response.statusCode, 200, response.body);
    const agenda = await host.app.inject("/api/villages/agendas?characterId=mara");
    assert.equal(agenda.statusCode, 200, agenda.body);
    assert.equal(agenda.json().pending, undefined);
    assert.equal(calls, 1);
  } finally {
    await host.stop();
  }
});
