import assert from "node:assert/strict";
import {
  configureVillageClock,
  guardedClockGeneration,
  withVillageClockWork,
} from "../packages/villages/src/server/adapters/time/clock-gate.js";
import { createVillageClock } from "../packages/villages/src/server/adapters/time/clock-service.js";
import {
  coerceVillageState,
  defaultVillageState,
} from "../packages/villages/src/server/domain/decoding/village-codec.js";
import type { VillageRepository } from "../packages/villages/src/server/domain/models/world-repository.js";
import { calendarReplay } from "../packages/villages/src/server/domain/rules/clock-state.js";
import { coerceSession } from "../packages/villages/src/server/domain/decoding/scene-codec.js";
import { captureSceneContinuity } from "../packages/villages/src/server/domain/rules/scene-continuity.js";
import { captureSceneLayout } from "../packages/villages/src/server/domain/rules/scene-layout.js";
import { zoneEventScene } from "../packages/villages/src/server/domain/rules/zone-events.js";
import {
  fittedNarrationReadset,
  narrationContinuityContext,
} from "../packages/villages/src/server/domain/rules/narration-context.js";
import { acceptNarration } from "../packages/villages/src/server/domain/rules/narration-native.js";
import { inspectContinuityRelationships } from "../packages/villages/src/server/domain/rules/continuity-library.js";
import { memoryHash } from "../packages/villages/src/server/domain/rules/memory-integrity.js";
import { deriveVillageMoment } from "../packages/villages/src/server/domain/rules/village-clock.js";
import { ZonedDate, calendarDate } from "../packages/villages/src/shared/helpers/zoned-date.js";
import { runCase } from "../scripts/test-cases.mjs";
import { venueFixture } from "./helpers/venues.fixture.js";
// Test cases: village-clock, village-time-advance, founding-timezone
const DAY = 86_400_000;
function fixture() {
  let wall = Date.parse("2026-10-15T02:30:00Z"),
    mono = 0;
  let state = defaultVillageState();
  state.timeZone = "America/Los_Angeles";
  state.setupAt = new Date(wall).toISOString();
  state.visitors = coerceVillageState({
    ...state,
    visitors: [
      {
        characterId: "guest",
        incarnation: "guest-one",
        letterFontId: "caveat",
        addedAt: state.setupAt,
        cardSnapshot: { id: "guest", name: "Guest", revision: 1, sourceStatus: "available", capturedAt: state.setupAt },
        visitsEnabled: true,
        visitsRevision: "visits-one",
        trip: { arrivedAt: state.setupAt, leavesAt: new Date(wall + 7_200_000).toISOString() },
      },
    ],
  }).visitors;
  const repository: VillageRepository = {
    readAuthority: async () => structuredClone(state),
    mutateAuthority: async (update) => {
      const copy = structuredClone(state);
      await update(copy);
      state = copy;
    },
  };
  // A suspended VM may stop its elapsed clock while wall time advances.
  const sources = { wall: () => wall, monotonic: () => mono, zone: () => "America/Los_Angeles" };
  const clock = createVillageClock(repository, sources);
  return {
    clock,
    repository,
    sources,
    get state() {
      return state;
    },
    get wall() {
      return wall;
    },
    jump(ms: number) {
      wall += ms;
    },
    tick(ms: number) {
      mono += ms;
    },
  };
}
async function main() {
  const f = fixture();
  await f.clock.observe();
  assert.equal(deriveVillageMoment({ foundedAt: f.state.setupAt, seed: "x", now: f.clock.now() }).localTime, "19:30");
  const deadline = f.state.visitors?.[0]?.trip?.leavesAt;
  assert(deadline);
  const binding = configureVillageClock(f.clock);
  try {
    let finish!: () => void;
    const waiting = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const work = withVillageClockWork(() =>
      guardedClockGeneration(async () => {
        await waiting;
        return "saved reply";
      }),
    );
    await new Promise((resolve) => setImmediate(resolve));
    f.jump(3 * 3600000); // Sleep: no monotonic tick.
    await f.clock.observe();
    assert.equal(f.clock.now().getTime(), f.wall);
    finish();
    assert.equal(await work, "saved reply", "sleep cannot discard an in-flight provider result");
    assert.equal(f.state.visitors?.[0]?.trip?.leavesAt, deadline, "normal sleep does not move deadlines");
    assert.ok(Date.parse(deadline) <= f.wall, "a Visitor's departure can become due during absence");
    f.jump(3650 * DAY); // A decade off is still ordinary downtime.
    const restarted = createVillageClock(f.repository, f.sources);
    await restarted.observe();
    assert.equal(restarted.now().getTime(), f.wall);
    f.jump(-3651 * DAY);
    await f.clock.observe();
    assert.ok(calendarReplay(f.state, f.clock.now()), "already-visited days do not refill opportunities");
    const backwardRestart = createVillageClock(f.repository, f.sources);
    await backwardRestart.observe();
    assert.equal(backwardRestart.now().getTime(), f.wall);
    assert.equal(f.state.visitors?.[0]?.trip?.leavesAt, deadline);
  } finally {
    binding();
  }
  const migrated = fixture();
  await migrated.repository.mutateAuthority((state) => {
    state.timeZone = "";
  });
  await migrated.clock.observe();
  assert.equal(migrated.state.timeZone, "America/Los_Angeles");
  const movedHost = createVillageClock(migrated.repository, { wall: () => migrated.wall, zone: () => "Asia/Tokyo" });
  assert.equal(
    (await movedHost.observe()).timeZone,
    "America/Los_Angeles",
    "host travel cannot change founded timezone",
  );
  const race = fixture();
  await race.clock.observe();
  race.jump(3650 * DAY);
  await race.clock.observe();
  race.jump(-3650 * DAY);
  let intervene = true;
  const racing: VillageRepository = {
    readAuthority: race.repository.readAuthority,
    mutateAuthority: async (update) => {
      if (intervene) {
        intervene = false;
        await race.repository.mutateAuthority((current) => {
          Object.assign(current, defaultVillageState(), { seed: "new-world", timeZone: "Asia/Tokyo" });
        });
      }
      await race.repository.mutateAuthority(update);
    },
  };
  const raceClock = createVillageClock(racing, race.sources);
  await raceClock.observe();
  assert.equal(race.state.timeZone, "Asia/Tokyo", "an intervening reset retains its own timezone");
  assert.equal(race.state.clock!.replayUntilDate, "", "a new world cannot inherit the previous world's future history");
  assert.equal(race.state.clock!.trustedAt, new Date(race.wall).toISOString());
  const reset = fixture();
  await reset.clock.observe();
  reset.jump(3650 * DAY);
  await reset.clock.observe();
  reset.jump(-3650 * DAY);
  await reset.repository.mutateAuthority((current) => {
    Object.assign(current, defaultVillageState(), {
      seed: "another-world",
      setupAt: new Date(reset.wall).toISOString(),
      timeZone: "America/Los_Angeles",
    });
  });
  await createVillageClock(reset.repository, reset.sources).observe();
  await reset.clock.observe();
  assert.equal(
    reset.state.clock!.trustedAt,
    new Date(reset.wall).toISOString(),
    "existing observers discard the previous world's cache",
  );
  assert.equal(reset.state.clock!.replayUntilDate, "");
  const contactVillage = fixture();
  await contactVillage.clock.observe();
  contactVillage.jump(30 * DAY);
  await contactVillage.clock.observe();
  contactVillage.jump(-30 * DAY);
  await contactVillage.clock.observe();
  const contact = contactVillage.state;
  const contactAt = contactVillage.clock.now().toISOString();
  assert(calendarReplay(contact, contactVillage.clock.now()));
  contact.seed = "clock-contact";
  contact.foundedAt = contact.setupAt;
  contact.visitors = [];
  contact.villagers = coerceVillageState({
    ...contact,
    villagers: [
      {
        characterId: "mara",
        incarnation: "mara-one",
        letterFontId: "caveat",
        addedAt: contact.setupAt,
        cardSnapshot: { id: "mara", name: "Mara", revision: 1, sourceStatus: "available", capturedAt: contact.setupAt },
      },
    ],
  }).villagers;
  const venue = venueFixture({
    spaces: [{ id: "community", description: "A place in the community.", image: null }],
    id: "square",
    name: "Square",
  });
  contact.venues = [venue];
  const resident = { characterId: "mara", name: "Mara", doing: "Resting" };
  const scene = zoneEventScene(
    coerceSession({
      version: 5,
      id: "fresh-contact",
      villageSeed: contact.seed,
      placeId: venue.id,
      zoneId: "exterior",
      status: "active",
      startedAt: contactAt,
      participants: [resident],
      activeIds: ["mara"],
      sceneAttendance: {
        capturedAt: contactAt,
        layout: captureSceneLayout(venue),
        occupants: [{ ...resident, zoneId: "exterior" }],
      },
    }),
    venue,
  );
  scene.continuity = captureSceneContinuity(contact, scene, Date.parse(contactAt));
  const context = narrationContinuityContext(contact, scene, venue, "contact-reply", "How are you?", contactAt);
  const readset = fittedNarrationReadset(
    contact,
    context,
    context.parts.map((part) => part.block.evidenceId!),
  );
  const text = "Mara enjoyed her first conversation with the player.";
  const raw = {
    segments: [{ kind: "dialogue", speakerId: "mara", text: "I enjoyed talking with you." }],
    keep: [
      { for: ["mara"], owner: "mara", about: ["player"], class: "perspective", current: true, text, source: ["self"] },
    ],
  };
  const accepted = acceptNarration(
    contact,
    { raw, readset, responseDigest: memoryHash(raw) },
    "contact-reply",
    contactAt,
  );
  assert.equal(accepted.held, false, JSON.stringify(accepted.rejected));
  assert.equal(
    inspectContinuityRelationships(contact, "mara", contactAt)[0]?.text,
    text,
    "future calendar history cannot erase a fresh contact",
  );

  console.log("Nonblocking sleep, long downtime, backward clocks, calendar replay and DST passed.");
}
async function verify() {
  await runCase("village-clock", main);
  await runCase("village-time-advance", async () => {
    {
      const h = fixture();
      await h.repository.mutateAuthority((state) => {
        state.seed = "stepped";
        state.foundedAt = state.setupAt;
      });
      const view = await h.clock.observe();
      const step = {
        worldId: view.worldId!,
        revision: view.revision,
        milliseconds: 1800000,
        actionId: "sim",
        simulation: { id: "sim", pace: "balanced" as const, steps: 336, step: 1, limit: 64 },
      };
      const first = await h.clock.advance!(step, (state) => {
        state.eventAttempts = {
          attempts: [],
          lastAttemptAt: "",
          highWaterDate: "",
          simulation: { ...step.simulation, actionId: "sim", used: 1, advancedAt: h.wall },
        };
      });
      h.jump(60 * 60_000);
      const restarted = createVillageClock(h.repository, h.sources);
      assert.equal((await restarted.observe()).instant, first.instant);
      assert.equal(restarted.now().toISOString(), first.instant);
      const second = await restarted.advance!({
        ...step,
        revision: first.revision,
        actionId: "second",
        simulation: { ...step.simulation, step: 2 },
      });
      assert.equal(Date.parse(second.instant!) - Date.parse(first.instant!), 1800000);
      await restarted.returnToRealTime!({ worldId: view.worldId!, revision: second.revision });
      h.jump(5000);
      assert.equal(restarted.now().getTime(), h.wall);
    }
    const f = fixture();
    await f.repository.mutateAuthority((state) => {
      state.seed = "time-test";
      state.foundedAt = state.setupAt;
    });
    const original = await f.clock.observe();
    const deadline = f.state.visitors?.[0]?.trip?.leavesAt;
    assert(deadline);
    const request = {
      worldId: original.worldId!,
      revision: original.revision,
      actionId: "advance-one",
      milliseconds: 90 * 60_000,
    };
    let notifications = 0;
    const unsubscribe = f.clock.onAdvance!(() => notifications++);
    await f.clock.advance!(request);
    assert.equal(f.clock.now().getTime(), f.wall + request.milliseconds);
    assert.equal(f.state.clock!.advanceMs, request.milliseconds);
    assert.equal(f.state.visitors?.[0]?.trip?.leavesAt, deadline);
    await f.clock.advance!(request);
    assert.equal(f.state.clock!.advanceMs, request.milliseconds, "A lost response cannot double the advance.");
    assert.equal(notifications, 1);
    await assert.rejects(f.clock.advance!({ ...request, milliseconds: DAY }), /another duration/);
    await assert.rejects(f.clock.advance!({ ...request, actionId: "stale" }), /already changed/);
    const current = await f.clock.observe();
    const results = await Promise.allSettled(
      ["race-a", "race-b"].map((actionId) =>
        f.clock.advance!({ ...request, revision: current.revision, actionId, milliseconds: DAY }),
      ),
    );
    assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
    assert.equal(f.state.clock!.advanceMs, request.milliseconds + DAY);
    const legacyFixture = fixture();
    await legacyFixture.repository.mutateAuthority((state) => {
      state.seed = "legacy-time-test";
      state.foundedAt = state.setupAt;
    });
    const legacyFirst = await legacyFixture.clock.observe();
    await legacyFixture.clock.advance!({
      worldId: legacyFirst.worldId!,
      revision: legacyFirst.revision,
      actionId: "legacy-last",
      milliseconds: DAY,
    });
    await legacyFixture.repository.mutateAuthority((state) => {
      // Older villages only retained the last advance identity.
      delete state.clock!.advanceReceipts;
    });
    const legacy = await legacyFixture.clock.observe();
    await legacyFixture.clock.advance!({
      worldId: legacy.worldId!,
      revision: legacy.revision,
      actionId: "after-legacy",
      milliseconds: 60_000,
    });
    assert.ok(legacyFixture.state.clock!.advanceReceipts?.some((receipt) => receipt.actionId === "legacy-last"));
    await legacyFixture.clock.advance!({
      ...request,
      worldId: legacy.worldId!,
      actionId: "legacy-last",
      milliseconds: DAY,
    });
    assert.equal(legacyFixture.state.clock!.advanceMs, DAY + 60_000);
    assert.deepEqual(coerceVillageState(JSON.parse(JSON.stringify(f.state))).clock, f.state.clock);
    f.jump(3 * 3_600_000);
    const restarted = createVillageClock(f.repository, f.sources);
    await restarted.observe();
    await restarted.advance!(request);
    assert.equal(
      f.state.clock!.advanceMs,
      request.milliseconds + DAY,
      "An earlier action remains idempotent after another advance and restart.",
    );
    await assert.rejects(restarted.advance!({ ...request, milliseconds: DAY }), /another duration/);
    assert.equal(
      restarted.now().getTime(),
      f.wall + request.milliseconds + DAY,
      "Restart retains the advance and ordinary downtime.",
    );
    for (const milliseconds of [
      0,
      -1,
      0.5,
      NaN,
      Infinity,
      Number.MAX_SAFE_INTEGER,
      Date.parse("9999-12-31T12:00:00Z") - f.wall,
    ]) {
      const view = await restarted.observe();
      await assert.rejects(
        restarted.advance!({ ...request, revision: view.revision, actionId: "invalid", milliseconds }),
      );
    }
    assert.equal(f.state.clock!.advanceMs, request.milliseconds + DAY);
    await f.repository.mutateAuthority((state) => {
      state.simulatedThrough = new Date(restarted.now().getTime()).toISOString();
      state.residentPlans.appointments = [
        {
          id: "appointment",
          resident: { id: "resident", incarnation: "one" },
          playerIncarnation: "one",
          time: { date: "2026-10-17", startMinute: 1170, endMinute: 1230, venueId: "hall" },
          activity: "Walk together",
        },
      ];
    });
    const previous = f.state;
    const advanced = await restarted.observe();
    const reset = { worldId: advanced.worldId!, revision: advanced.revision };
    await assert.rejects(restarted.returnToRealTime!({ ...reset, revision: reset.revision - 1 }), /already changed/);
    const realTime = await restarted.returnToRealTime!(reset);
    assert.equal(realTime.instant, new Date(f.wall).toISOString());
    assert.equal(realTime.advanceMs, 0);
    assert.equal(realTime.revision, advanced.revision + 1);
    assert.ok(calendarReplay(f.state, restarted.now()));
    assert.equal(f.state.clock?.trustedAt, advanced.instant);
    assert.equal(f.state.simulatedThrough, previous.simulatedThrough);
    assert.deepEqual(f.state.residentPlans.appointments, previous.residentPlans.appointments);
    assert.deepEqual(f.state.clock?.advanceReceipts, previous.clock?.advanceReceipts);
    assert.equal((await restarted.returnToRealTime!(reset)).revision, realTime.revision);
    assert.equal(
      (await restarted.advance!(request)).advanceMs,
      0,
      "An old advance receipt cannot add back its offset.",
    );
    assert.equal((await createVillageClock(f.repository, f.sources).observe()).advanceMs, 0);
    await f.repository.mutateAuthority((state) => {
      state.seed = "replacement";
      state.clock = null;
    });
    await assert.rejects(restarted.advance!(request), /Village changed/);
    assert.equal(
      restarted.now().getTime(),
      f.wall,
      "A replacement world cannot inherit another world's cached offset.",
    );
    assert.throws(
      () =>
        coerceVillageState({
          ...defaultVillageState(),
          ...f.state,
          clock: { ...original, trustedAt: f.state.setupAt, replayUntilDate: "", advanceMs: -1 },
        }),
      /saved Village time/,
    );
    unsubscribe();
    const g = fixture();
    await g.repository.mutateAuthority((state) => {
      state.seed = "in-flight";
      state.foundedAt = state.setupAt;
    });
    let view = await g.clock.observe();
    await g.clock.advance!({ worldId: view.worldId!, revision: view.revision, actionId: "first", milliseconds: DAY });
    let pause = false;
    let resume!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>((done) => {
      resume = done;
    });
    const blocked = new Promise<void>((done) => {
      entered = done;
    });
    const slowClock = createVillageClock(
      {
        async readAuthority() {
          if (pause) {
            pause = false;
            entered();
            await gate;
          }
          return g.repository.readAuthority();
        },
        async mutateAuthority(update) {
          await g.repository.mutateAuthority(async (state) => {
            const revision = state.clock?.revision;
            const result = await update(state);
            if (state.clock?.revision !== revision) pause = true;
            return result;
          });
        },
      },
      g.sources,
    );
    view = await slowClock.observe();
    const pending = slowClock.advance!({
      worldId: view.worldId!,
      revision: view.revision,
      actionId: "second",
      milliseconds: 7 * DAY,
    });
    await blocked;
    assert.equal(
      slowClock.now().getTime(),
      g.wall + 8 * DAY,
      "In-flight callbacks retain committed Village time while post-save reads are pending.",
    );
    resume();
    await pending;
  });
  await runCase("founding-timezone", async () => {
    const summer = new ZonedDate("2026-07-01T12:00:00Z", "America/Los_Angeles");
    const winter = new ZonedDate("2026-12-01T12:00:00Z", "America/Los_Angeles");
    assert.equal(summer.getTimezoneOffset(), 420);
    const island = calendarDate(new ZonedDate("2026-10-14T12:00:00Z", "Pacific/Kiritimati"), 2026, 9, 14, 0);
    assert.equal(island.getDate(), 14);
    assert.equal(island.getHours(), 0);
    const gap = calendarDate(summer, 2026, 2, 8, 2, 30);
    assert.equal(gap.getHours(), 3);
    assert.equal(gap.getMinutes(), 30);
    const repeat = calendarDate(summer, 2026, 10, 1, 1, 30);
    assert.equal(repeat.toISOString(), "2026-11-01T08:30:00.000Z");
    assert.throws(
      () =>
        coerceVillageState({
          ...defaultVillageState(),
          clock: { revision: 1, trustedAt: "invalid", replayUntilDate: "" },
        }),
      /saved village clock/,
    );
    assert.equal(winter.getTimezoneOffset(), 480);
    assert.equal(calendarDate(summer, 2026, 11, 1, 12).getHours(), 12);
    assert.equal(new ZonedDate("2026-11-01T08:30:00Z", "America/Los_Angeles").getHours(), 1);
    assert.equal(new ZonedDate("2026-11-01T09:30:00Z", "America/Los_Angeles").getHours(), 1);
    assert.equal(coerceVillageState({ ...defaultVillageState(), clock: fixture().state.clock }).clock, null);
    assert.throws(() => coerceVillageState({ ...defaultVillageState(), version: 17 }), /unsupported village format/i);

    for (const [before, after, firstHour, secondHour] of [
      ["2026-03-08T09:30:00Z", "2026-03-08T10:30:00Z", 1, 3],
      ["2026-11-01T08:30:00Z", "2026-11-01T09:30:00Z", 1, 1],
    ] as const) {
      const a = new ZonedDate(before, "America/Los_Angeles"),
        b = new ZonedDate(after, "America/Los_Angeles");
      assert.equal(a.getHours(), firstHour);
      assert.equal(b.getHours(), secondHour);
      assert.equal(b.getTime() - a.getTime(), 3600000, "DST changes civil time, never elapsed waits");
    }
    assert.equal(new ZonedDate("2026-07-01T12:00:00Z", "America/Phoenix").getTimezoneOffset(), 420);
    assert.equal(new ZonedDate("2026-12-01T12:00:00Z", "America/Phoenix").getTimezoneOffset(), 420);
  });
}
await verify().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
