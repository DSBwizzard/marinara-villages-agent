// Test cases: resident-planning/initiative/menus
import assert from "node:assert/strict";
import { runCase } from "../scripts/test-cases.mjs";
import { residentPlanningFixture } from "./helpers/resident-planning.fixture.js";
import { venueFixture } from "./helpers/venues.fixture.js";
import type { VillageState } from "../packages/villages/src/server/domain/models/world.js";
import { personalPlans, sharedVisits } from "../packages/villages/src/server/domain/rules/resident-planning.js";
import { acceptSocialPlan, recordSocialAttendance } from "../packages/villages/src/server/domain/rules/social-rules.js";
import { ZonedDate } from "../packages/villages/src/shared/helpers/zoned-date.js";

await runCase("resident-planning/initiative/menus", () => {
  const now = new Date("2026-10-15T12:00:00Z");
  const { state } = residentPlanningFixture(now);
  state.villageLife = { mode: "continuous", requestLimit: 12, returnLimit: 4 };
  state.backgroundPace = "balanced";
  const menu = (v: VillageState, day: number, pendingPeer?: string) =>
    personalPlans(
      v,
      "mara",
      new ZonedDate(now.getTime() + day * 86400000, "UTC"),
      new Set(),
      {
        available: 4,
        free: 4,
        futureFree: 4,
      },
      new Set(),
      true,
      pendingPeer,
    );
  // A public job can add an informal destination, never displace an
  // existing evening outing or tomorrow's invitation from a bounded menu.
  const town = structuredClone(state);
  for (let i = 0; i < 7; i++)
    town.venues.push(venueFixture({ id: "shop-" + i, name: "Shop " + i, category: "public" }));
  for (const day of [0, 1]) {
    const ordinary = menu(town, day);
    const staffed = structuredClone(town);
    for (const venue of staffed.venues) if (venue.id.startsWith("shop-")) venue.workerIds = ["leo"];
    const expanded = menu(staffed, day);
    assert(expanded.length <= 60);
    assert(
      ordinary.every((p) => expanded.some((q) => q.id === p.id)),
      "Staffing a venue must preserve earlier choices",
    );
    assert(expanded.length > ordinary.length, "A spare opening can suggest a visit to a public workplace");
  }
  const prior = menu(state, 0).find((p) => p.kind === "meeting" && p.dateKey === "2026-10-15")!;
  assert(prior);
  for (const size of [3, 6, 12]) {
    const v = structuredClone(state);
    while (v.villagers.length < size) {
      const id = "other-" + v.villagers.length;
      v.villagers.push({ ...structuredClone(v.villagers[0]!), characterId: id, incarnation: id });
    }
    const contacts = (day: number) => new Set(menu(v, day).flatMap((p) => p.actors.map((a) => a.id)));
    if (size >= 6) {
      const week = structuredClone(v);
      for (let day = 0; day < 7; day++) {
        const at = new ZonedDate(now.getTime() + day * 86400000, "UTC");
        const offers = menu(week, day);
        const meeting = offers.find((p) => p.kind === "meeting" && p.dateKey === at.toISOString().slice(0, 10))!;
        assert(meeting);
        acceptSocialPlan(week, offers, meeting.id, at);
        at.setHours(0, meeting.startMinute + 1, 0, 0);
        recordSocialAttendance(week, at, new Set());
        assert.equal(week.residentPlans.plans.at(-1)?.status, "completed");
      }
      assert.equal(week.residentPlans.plans.length, 7);
    }
    const before = contacts(1);
    const rotated = structuredClone(v);
    const offered = menu(rotated, 0);
    assert.deepEqual(menu(rotated, 0), offered);
    rotated.eventAttempts = {
      attempts: [],
      lastAttemptAt: "",
      highWaterDate: "",
      decisions: [
        {
          at: "2026-10-14T12:00:00Z",
          kind: "Free time",
          people: ["mara"],
          result: "Planned a personal outing",
          invitationOffered: true,
          historical: false,
          updates: 0,
        },
      ],
    };
    const again = menu(rotated, 0);
    assert.deepEqual(again.map((p) => p.id).sort(), offered.map((p) => p.id).sort());
    const firstPeer = (rows: typeof again) =>
      rows.find((p) => p.kind === "meeting")!.actors.find((a) => a.id !== "mara")!.id;
    assert.notEqual(firstPeer(again), firstPeer(offered), "Equivalent opportunities rotate without changing the terms");
    const alone = offered.find((p) => p.personal)!;
    const groups = new Map([[JSON.stringify([alone.venueId, alone.zoneId]), ["mara", firstPeer(again)]]]);
    const start = new ZonedDate(alone.dateKey + "T00:00:00Z", "UTC");
    start.setHours(0, alone.startMinute, 0, 0);
    rotated.residentPlans.plans = [{ ...alone, status: "planned" }];
    assert.equal(sharedVisits(rotated, start, groups).length, 1);
    rotated.residentPlans.plans[0]!.privateTime = true;
    assert.equal(sharedVisits(rotated, start, groups).length, 0);
    start.setHours(0, alone.endMinute, 0, 0);
    assert.equal(sharedVisits(rotated, start, groups).length, 1);
    if (size === 12) {
      const outside = v.villagers.find((r) => !before.has(r.characterId))!.characterId;
      assert(
        menu(v, 1, outside).some((p) => p.actors.some((a) => a.id === outside)),
        "A still-visible private intention brings an eligible neighbour into a crowded menu",
      );
    }
    for (const status of ["missed", "cancelled"] as const) {
      v.residentPlans.plans = [{ ...prior, status }];
      assert.deepEqual(contacts(1), before, "A failed booking does not penalize this companion");
    }
    v.residentPlans.plans = [{ ...prior, status: "completed" }];
    const chance = ["mara", "other-2"];
    v.episodes.records.push({
      sceneId: "chance",
      actors: chance.map((id) => ({ id, incarnation: v.villagers.find((r) => r.characterId === id)!.incarnation })),
      segments: chance.map((speakerId) => ({ speakerId, heardBy: chance })),
    } as any);
    const peers = new Set<string>();
    for (let day = 1; day <= 7; day++) {
      const offered = contacts(day);
      assert(offered.has("leo"), "An existing companion can still be invited");
      for (const id of offered) peers.add(id);
    }
    assert(peers.size >= Math.min(6, size), "Unfamiliar residents rotate too");
    const { agenda: _, ...guest } = structuredClone(v.villagers[1]!);
    v.visitors = [
      {
        ...guest,
        characterId: "guest",
        incarnation: "guest",
        visitsEnabled: true,
        visitsRevision: "trip",
        trip: { venueId: "square", arrivedAt: "2026-10-16T09:00:00Z", leavesAt: "2026-10-16T17:00:00Z" },
      },
    ];
    const offers = menu(v, 1);
    const visits = offers.filter((p) => p.actors.some((a) => a.id === "guest"));
    assert(visits.length && visits.every((p) => p.dateKey === "2026-10-16" && p.endMinute <= 17 * 60));
    assert(offers.some((p) => p.personal) && offers.some((p) => p.actors.some((a) => a.id === "leo")));
    assert(!contacts(2).has("guest"), "No invitation after departure");
  }
});
