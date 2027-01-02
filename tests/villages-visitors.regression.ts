import { socialPlanCandidates, socialPlanValid } from "../packages/villages/src/server/domain/rules/social-rules.js";
import assert from "node:assert/strict";
import { coerceVillageState } from "../packages/villages/src/server/domain/decoding/village-codec.js";
import { captureSceneAttendance } from "../packages/villages/src/server/domain/rules/scene-attendance.js";
import { evaluateZoneAccess } from "../packages/villages/src/server/domain/rules/venue-access.js";
import { defaultVenueSpace } from "../packages/villages/src/server/domain/rules/venue-model.js";
import {
  applyVisitPreference,
  visitFits,
  planningPeople,
  tripWindows,
  nextVisitorTransition,
  offerVisitorLodging,
  sameVisitorPhase,
  settleMissedInvitedVisit,
  settleVisitorTrip,
  visitingCharacters,
  visitorPositions,
  visitorLodging,
} from "../packages/villages/src/server/domain/rules/visitors.js";
import { elapsed, socialWorldFixture } from "./fixtures/social-world.fixture.js";
import { venueFixture } from "./helpers/venues.fixture.js";

const world = socialWorldFixture();
world.timeZone = "America/Los_Angeles";
world.visitors = world.villagers
  .splice(1)
  .map((person) => ({ ...person, visitsEnabled: true, visitsRevision: "initial" }));
const existingWorld = { ...world };
delete existingWorld.visitors;
assert.equal(coerceVillageState(existingWorld).visitors, undefined);

const arrival = new Date("2026-10-31T18:00:00.000Z");
const nightOne = new Date("2026-11-01T05:00:00.000Z");
const firstMorning = new Date("2026-11-01T15:00:00.000Z");
const nightTwo = new Date("2026-11-02T06:00:00.000Z");
const departure = new Date("2026-11-03T06:00:00.000Z");
const guestZone = (venueClass: "other" | "residence") => ({
  ...defaultVenueSpace(venueClass),
  id: "guest",
  name: "Guest Room",
  kind: venueClass === "residence" ? ("public" as const) : ("public" as const),
  purpose: "Guest lodging",
  seen: true,
});
const inn = venueFixture({ id: "inn", name: "Willowbank Inn", zones: [guestZone("other")] });
world.venues.push(inn);

for (let i = 0; !visitingCharacters(world, arrival)[0] && i < 100; i++) {
  world.seed = "visit-" + i;
  settleVisitorTrip(world, arrival);
}
const visitor = visitingCharacters(world, arrival)[0];
assert(visitor);
assert.deepEqual(visitor.trip, {
  arrivedAt: arrival.toISOString(),
  leavesAt: departure.toISOString(),
});
assert.equal(visitingCharacters(coerceVillageState(world), firstMorning)[0]?.trip?.lodging, undefined);
assert.equal(nextVisitorTransition(world, arrival), nightOne.getTime());
assert.equal(nextVisitorTransition(world, nightOne), firstMorning.getTime());
assert.equal(visitorPositions(world, nightOne, new Map())[0], undefined);
assert.equal(visitorPositions(world, nightTwo, new Map())[0], undefined);
assert.equal(visitorPositions(world, firstMorning, new Map())[0]?.venueId, world.venues[0].id);
assert.equal(
  visitingCharacters(world, departure)[0],
  undefined,
  "Departure is after the second local night, including DST.",
);
assert.equal(sameVisitorPhase(world, visitor.characterId, arrival, nightOne), false);
assert.equal(
  captureSceneAttendance(world, "inn", nightOne).occupants.find((person) => person.characterId === visitor.characterId)
    ?.zoneId,
  undefined,
);
settleVisitorTrip(world, firstMorning);
assert.equal(visitingCharacters(world, firstMorning)[0]?.trip.arrivedAt, arrival.toISOString());

const home = venueFixture({
  id: "player-home",
  name: "My House",
  occupancy: { playerHome: true, residentCharacterId: null, homeKind: null },
  zones: [guestZone("residence")],
});
home.destinations = { player: {} };
world.venues.push(home);
visitor.firstMetAt = arrival.toISOString();
const zone = home.zones!.find((entry) => entry.id === "guest")!;
const beforeOffer = structuredClone(world);
assert.throws(() => offerVisitorLodging(world, visitor.characterId, visitor.trip.arrivedAt, arrival), /unavailable/);
assert.deepEqual(world, beforeOffer, "A room name cannot create overnight access");
assert.equal(home.access?.permissions.length, 0);
const legacy = structuredClone(world);
const legacyHome = legacy.venues.find((venue) => venue.id === home.id)!;
legacyHome.access!.managerIds = ["player"];
const legacyVisitor = legacy.visitors!.find((person) => person.characterId === visitor.characterId)!;
legacyVisitor.trip!.lodging = { venueId: home.id, zoneId: zone.id, hostId: "player" };
legacyHome.access!.permissions.push({
  id: "previously-accepted-lodging",
  zoneId: zone.id,
  visitorId: visitor.characterId,
  issuerId: "player",
  duration: "lodging",
  expiresAt: departure.toISOString(),
  sceneId: null,
  accompaniedBy: null,
  outsideHours: true,
  revoked: false,
  issuedAt: arrival.toISOString(),
  sourceLineIds: [],
});
legacyHome.zones!.find((entry) => entry.id === zone.id)!.name = "Quiet Alcove";
assert.deepEqual(
  coerceVillageState(legacy).visitors!.find((person) => person.characterId === visitor.characterId)!.trip!.lodging,
  legacyVisitor.trip!.lodging,
);
assert(visitorLodging(legacy, legacyVisitor, nightOne), "Saved native permission survives renaming");
assert.equal(visitorPositions(legacy, nightOne, new Map())[0]?.venueId, home.id);
offerVisitorLodging(legacy, visitor.characterId, visitor.trip.arrivedAt, arrival);
assert.equal(legacyHome.access!.permissions.length, 1, "Acknowledging an old grant does not duplicate it");
assert.equal(evaluateZoneAccess(home, zone, visitor.characterId, { at: departure }).allowed, false);
assert.equal(evaluateZoneAccess(home, zone, "uninvited", { at: nightOne }).allowed, false);
assert.throws(() => offerVisitorLodging(world, visitor.characterId, visitor.trip.arrivedAt, departure), /ended/i);

const afterCheckout = structuredClone(legacy);
afterCheckout.clock = { trustedAt: departure.toISOString(), revision: 1, replayUntilDate: "2026-11-02" };
const replay = structuredClone(afterCheckout);
replay.clock = {
  ...afterCheckout.clock,
  simulationAt: nightTwo.getTime(),
  advanceMs: 1800000,
  lastAdvance: { actionId: "repeat", milliseconds: 1800000 },
};
replay.eventAttempts = {
  highWaterDate: "",
  lastAttemptAt: "",
  attempts: [],
  simulation: {
    id: "repeat",
    repeatOf: "original",
    actionId: "repeat",
    startingPoint: "point",
    startedAt: arrival.toISOString(),
    pace: "balanced",
    step: 1,
    steps: 336,
    limit: 28,
    used: 0,
    advancedAt: nightTwo.getTime(),
  },
};
assert.equal(visitingCharacters(replay, nightTwo)[0]?.characterId, visitor.characterId);
replay.eventAttempts.simulation!.step = 0;
const heldGrants = structuredClone(replay.venues.find((v) => v.id === home.id)?.access?.permissions);
assert.ok(heldGrants?.length);
settleVisitorTrip(replay, nightTwo);
assert.deepEqual(replay.venues.find((v) => v.id === home.id)?.access?.permissions, heldGrants);
delete replay.clock.simulationAt;
assert.equal(visitingCharacters(replay, nightTwo)[0], undefined);
settleVisitorTrip(afterCheckout, nightTwo);
assert.equal(visitingCharacters(afterCheckout, nightTwo)[0], undefined);
assert.equal(afterCheckout.venues.find((venue) => venue.id === home.id)?.access?.permissions.length, 0);

legacyHome.access!.permissions[0].revoked = true;
assert.equal(
  visitorLodging(legacy, legacyVisitor, nightOne),
  undefined,
  "Revoked rooms cannot be displayed as lodging",
);
settleVisitorTrip(legacy, nightOne);
assert.equal(visitingCharacters(legacy, nightOne)[0]?.trip.lodging, undefined);
assert.equal(visitorPositions(legacy, nightOne, new Map())[0], undefined, "A revoked room stays off the map.");
assert.equal(visitorPositions(world, firstMorning, new Map())[0]?.venueId, world.venues[0].id);

const host = venueFixture({
  id: "friend-home",
  name: "Ada's House",
  residentIds: ["a"],
  zones: [guestZone("residence")],
});
host.destinations = { a: {} };
host.access!.permissions.push({
  id: "approved-guest",
  duration: "standing",
  zoneId: "guest",
  visitorId: visitor.characterId,
  issuerId: "a",
  outsideHours: true,
  sceneId: null,
  accompaniedBy: null,
  revoked: false,
  issuedAt: firstMorning.toISOString(),
  sourceLineIds: [],
});
const residentHostWorld = structuredClone(world);
residentHostWorld.venues.push(host);
settleVisitorTrip(residentHostWorld, firstMorning);
assert.equal(
  visitingCharacters(residentHostWorld, firstMorning)[0]?.trip.lodging,
  undefined,
  "Standing access does not select lodging",
);
assert.equal(visitorPositions(residentHostWorld, nightTwo, new Map())[0], undefined);
const namedPublicRoom = structuredClone(world);
namedPublicRoom.venues = [structuredClone(inn)];
const beforeRename = visitorPositions(namedPublicRoom, firstMorning, new Map())[0];
namedPublicRoom.venues[0].name = "Market";
namedPublicRoom.venues[0].zones!.find((entry) => entry.id === "guest")!.name = "Arcade";
assert.deepEqual(
  visitorPositions(namedPublicRoom, firstMorning, new Map())[0]?.zoneId,
  beforeRename?.zoneId,
  "Room names do not decide daytime entry",
);

const invitationWorld = structuredClone(world);
invitationWorld.visitors = [{ ...invitationWorld.visitors![0]!, trip: undefined, visitsEnabled: true }];
const inviteFrom = "2026-10-31T12:00:00.000Z";
const lateReturn = new Date("2026-11-03T04:00:00.000Z");
for (let index = 0; index < 128 && !visitingCharacters(invitationWorld, lateReturn)[0]; index++) {
  invitationWorld.seed = "invited-return-" + index;
  applyVisitPreference(invitationWorld.visitors[0]!, "invite", { id: "invite-return", at: inviteFrom }, inviteFrom);
  settleMissedInvitedVisit(invitationWorld, inviteFrom, lateReturn);
}
const invited = visitingCharacters(invitationWorld, lateReturn)[0];
assert.ok(invited, "A saved invitation can still arrive after the daytime window while its stay is current.");
assert.ok(Date.parse(invited.trip.arrivedAt) < lateReturn.getTime());
const invitedTrip = structuredClone(invited.trip);
settleMissedInvitedVisit(invitationWorld, inviteFrom, lateReturn);
assert.deepEqual(invited.trip, invitedTrip, "Returning again cannot draw another stay.");
const noInvitation = structuredClone(invitationWorld);
delete noInvitation.visitors![0]!.trip;
delete noInvitation.visitors![0]!.visitPreference;
settleMissedInvitedVisit(noInvitation, inviteFrom, lateReturn);
assert.equal(visitingCharacters(noInvitation, lateReturn)[0], undefined, "Catch-up cannot backfill random visitors.");

// A committed stay cannot be displaced by another arrival. An invitation may overlap it.
const overlap = structuredClone(noInvitation);
const incumbent = { ...world.visitors![1]!, trip: { arrivedAt: inviteFrom, leavesAt: "2026-11-03T08:00:00.000Z" } };
overlap.visitors!.unshift(incumbent);
settleMissedInvitedVisit(overlap, inviteFrom, lateReturn);
assert.equal(visitingCharacters(overlap, lateReturn).length, 1);
overlap.visitors![1]!.visitPreference = structuredClone(invited.visitPreference);
settleMissedInvitedVisit(overlap, inviteFrom, lateReturn);
const both = visitingCharacters(overlap, lateReturn);
assert.equal(both.length, 2);
assert.equal(incumbent.trip.arrivedAt, inviteFrom);
assert.deepEqual(both[1]!.trip, invitedTrip);
const mornings = visitorPositions(overlap, lateReturn, new Map());
assert.equal(mornings.length, 2);
assert.equal(planningPeople(overlap, lateReturn).length, overlap.villagers.length + 2);
assert.equal(tripWindows(overlap, both[1]!, new Date(invitedTrip.arrivedAt)).length, 2);
const venueId = mornings[0]!.venueId;
const seats = captureSceneAttendance(overlap, venueId, lateReturn).occupants;
for (const person of both) assert(seats.some((s) => s.characterId === person.characterId));
settleVisitorTrip(overlap, lateReturn);
assert.deepEqual(
  visitingCharacters(coerceVillageState(overlap), lateReturn).map((p) => p.characterId),
  both.map((p) => p.characterId),
);
const together = structuredClone(overlap);
for (const guest of together.visitors!) {
  delete guest.trip;
  guest.visitPreference = structuredClone(invited.visitPreference);
}
settleMissedInvitedVisit(together, inviteFrom, lateReturn);
assert.equal(visitingCharacters(together, lateReturn).length, 2, "Both successful invitations settle before a reload.");
const future = structuredClone(overlap);
const third = { ...incumbent, characterId: "third", incarnation: "third", trip: undefined };
assert.equal(visitFits(future, third, inviteFrom, departure.toISOString()), false);
future.visitors![0]!.trip!.leavesAt = both[1]!.trip.arrivedAt;
assert.equal(
  visitFits(future, third, inviteFrom, departure.toISOString()),
  true,
  "Back-to-back visits can share one slot",
);

for (const hour of [20, 1]) {
  const date = new Date(hour === 20 ? "2026-10-31T20:00:00-07:00" : "2026-11-01T01:00:00-07:00");
  const test = structuredClone(noInvitation);
  test.visitors![0]!.firstMetAt = undefined;
  test.villagers[0]!.agenda = {
    day: [{ startMinute: 0, endMinute: 1440, venueId: "", activity: "Night shift", purpose: "work" }],
    generatedAt: inviteFrom,
    routineSummary: "Shift",
  };
  for (let i = 0; i < 50 && !test.visitors![0]!.trip; i++) {
    test.seed = "late-" + i;
    settleVisitorTrip(test, date);
  }
  const who = visitingCharacters(test, date)[0]!;
  assert(who);
  assert(visitorPositions(test, date, new Map()).length);
  if (hour === 1) {
    assert.equal(nextVisitorTransition(test, date), firstMorning.getTime());
    assert.equal(visitorPositions(test, firstMorning, new Map()).length, 0);
    const evening = new Date("2026-11-01T18:00:00-08:00");
    assert(visitorPositions(test, evening, new Map()).length);
    assert.equal(sameVisitorPhase(test, who.characterId, date, evening), false);
    assert.equal(tripWindows(test, who, evening).length, 2);
    const booking = structuredClone(test);
    booking.villageLife = { mode: "continuous", returnLimit: 4 };
    booking.villagers[0]!.agenda!.day = [
      { startMinute: 0, endMinute: 240, activity: "Reading", purpose: "ordinary", flexible: true, venueId: "" },
    ];
    const nextNight = new Date("2026-11-02T01:00:00-08:00");
    for (const by of [who.characterId, booking.villagers[0]!.characterId]) {
      const offers = socialPlanCandidates(booking, nextNight, [who.characterId, booking.villagers[0]!.characterId], by);
      assert(
        offers.some(
          (plan) => plan.kind === "meeting" && plan.startMinute === 120 && socialPlanValid(booking, plan, nextNight),
        ),
        JSON.stringify(offers),
      );
    }
    const sleeping = structuredClone(test);
    delete sleeping.visitors![0]!.trip;
    sleeping.villagers[0]!.agenda!.day[0]!.purpose = "rest";
    settleVisitorTrip(sleeping, date);
    assert.equal(visitingCharacters(sleeping, date).length, 0);
  }
}
const first = { id: "message-1", at: elapsed(1) };
applyVisitPreference(visitor, "invite", first, elapsed(1));
const saved = structuredClone(visitor.visitPreference);
applyVisitPreference(visitor, "invite", { id: "message-2", at: elapsed(2) }, elapsed(2));
assert.equal(visitor.visitPreference?.until, saved?.until, "a repeat invitation cannot extend the window");
assert.equal(visitor.visitPreference?.sourceId, saved?.sourceId, "a repeat invitation cannot reroll");
applyVisitPreference(visitor, "space", { id: "message-older", at: elapsed(1.5) }, elapsed(2.5));
assert.equal(visitor.visitPreference?.kind, "invite", "an older reply cannot override the latest agreement");
applyVisitPreference(visitor, "space", { id: "message-3", at: elapsed(3) }, elapsed(3));
applyVisitPreference(visitor, "invite", first, elapsed(4));
assert.equal(visitor.visitPreference?.kind, "space");
const spacing = structuredClone(world);
spacing.visitors = spacing.visitors!.filter((person) => person.characterId === visitor.characterId);
delete spacing.visitors![0].trip;
const duringSpace = new Date("2026-09-06T18:00:00.000Z");
settleVisitorTrip(spacing, duringSpace);
assert.equal(visitingCharacters(spacing, duringSpace)[0], undefined);
visitor.visitsEnabled = false;
assert.equal(visitingCharacters(world, firstMorning)[0], undefined);
