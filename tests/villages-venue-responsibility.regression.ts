import { ZonedDate } from "../packages/villages/src/shared/helpers/zoned-date.js";
import assert from "node:assert/strict";
import { venueFixture } from "./helpers/venues.fixture.js";
import { defaultVillageState } from "../packages/villages/src/server/domain/decoding/village-codec.js";
import { captureResidenceAgreement } from "../packages/villages/src/server/domain/rules/residence-agreement.js";
import {
  initializeVenueAccess,
  managesAccess,
  mayInvite,
  evaluateZoneAccess,
  applyAccessCommand,
  projectVenueAccess,
  projectZoneAccess,
  readVenueAccess,
} from "../packages/villages/src/server/domain/rules/venue-access.js";
import type { AccessCommand } from "../packages/villages/src/shared/helpers/venue-access.js";

const at = new ZonedDate("2026-11-23T10:00:00Z", "UTC");
const venue = venueFixture({
  id: "cafe",
  residentIds: ["a", "b", "friend"],
  occupancy: { playerHome: false, residentCharacterId: "a", homeKind: null },
  zones: [
    { id: "exterior", kind: "exterior", name: "Entrance", description: "", image: null },
    { id: "floor", kind: "public", name: "Café floor", description: "", image: null },
    { id: "bed", kind: "personal", ownerId: "a", name: "Bedroom", description: "", image: null },
  ],
});
initializeVenueAccess(venue);
venue.destinations = { a: { sleep: "bed" }, b: { sleep: "bed" }, friend: { sleep: "floor" } };
venue.access!.work = [
  {
    characterId: "worker",
    activity: "Serving",
    zoneId: "floor",
    accessZoneIds: ["floor"],
    days: ["Monday"],
    startMinute: 540,
    endMinute: 1020,
  },
];
const known = ["player", "a", "b", "operator", "worker", "friend", "guest"];
const command = (actor: string, value: Omit<AccessCommand, "operationId" | "expectedRevision">) =>
  applyAccessCommand(
    venue,
    {
      ...value,
      operationId: "op-" + venue.access!.revision,
      expectedRevision: venue.access!.revision,
    } as AccessCommand,
    actor,
    at.toISOString(),
    known,
  );
assert.deepEqual(projectVenueAccess(venue, "player")!.runnerIds, [], "A new household has no Venue operator");
for (const resident of venue.residentIds!) {
  assert.equal(managesAccess(venue, null, resident), false, "Residents do not manage their Venue");
  assert.equal(managesAccess(venue, "floor", resident), false, "Residents do not control general spaces");
}
assert.equal(managesAccess(venue, "bed", "a"), true);
assert.equal(managesAccess(venue, "bed", "b"), true, "Shared-bedroom privacy survives without a Venue operator");
assert.equal(managesAccess(venue, "bed", "player"), false);
assert.equal(evaluateZoneAccess(venue, venue.zones![2]!, "player", { at }).allowed, false);
const bedroomPolicy = structuredClone(venue.zones![2]!.access);
assert.throws(() => command("player", { action: "venue-policy", zoneId: null, managerIds: ["player"] }), /manage/);
venue.access!.managerIds = ["operator"];
assert.deepEqual(projectVenueAccess(venue, "player")!.runnerIds, ["operator"]);
assert.deepEqual(venue.zones![2]!.access, bedroomPolicy, "Appointing an operator preserves room privacy");
initializeVenueAccess(venue);
assert.deepEqual(venue.access!.managerIds, ["operator"], "Initialization preserves explicit saved management");
assert.equal(managesAccess(venue, "floor", "operator"), true);
venue.zones![1]!.access!.managerIds = ["a"];
assert.equal(managesAccess(venue, "floor", "operator"), true, "Legacy Zone delegates do not displace the operator");
assert.equal(managesAccess(venue, "bed", "operator"), false);
assert.equal(managesAccess(venue, "bed", "b"), true);
assert.equal(mayInvite(venue, venue.zones![2]!, "b"), true);
assert.equal(managesAccess(venue, "floor", "friend"), false, "A couch arrangement grants no café authority");
assert.equal(mayInvite(venue, venue.zones![1]!, "worker"), false);
venue.access!.work[0]!.inviteGuests = true;
assert.equal(mayInvite(venue, venue.zones![1]!, "worker"), false, "The retired work flag grants no invitations");
assert.equal(mayInvite(venue, venue.zones![2]!, "worker"), false);
venue.zones![1]!.access!.mode = "permission-required";
assert.equal(evaluateZoneAccess(venue, venue.zones![1]!, "worker", { at }).allowed, true);
assert.equal(
  evaluateZoneAccess(venue, venue.zones![1]!, "worker", { at: new ZonedDate("2026-11-23T20:00:00Z", "UTC") }).allowed,
  false,
);
const workVenue = structuredClone(venue);
assert.throws(
  () =>
    applyAccessCommand(
      workVenue,
      {
        action: "invite",
        operationId: "worker-guest",
        expectedRevision: workVenue.access!.revision,
        zoneId: "floor",
        visitorId: "guest",
        duration: "standing",
        accompanied: false,
        outsideHours: false,
      },
      "worker",
      at.toISOString(),
      known,
    ),
  /invite|manage|authority/i,
);
const afterShift = new ZonedDate("2026-11-23T20:00:00Z", "UTC");
assert.equal(evaluateZoneAccess(workVenue, workVenue.zones![1]!, "guest", { at: afterShift }).allowed, false);
assert.deepEqual(
  readVenueAccess(JSON.parse(JSON.stringify(workVenue.access)))!.work,
  workVenue.access!.work,
  "Legacy Work terms still load",
);
workVenue.access!.work[0]!.inviteGuests = false;
initializeVenueAccess(workVenue);
assert.equal(evaluateZoneAccess(workVenue, workVenue.zones![1]!, "guest", { at: afterShift }).allowed, false);
assert.throws(() => command("a", { action: "ban", zoneId: "bed", visitorId: "b" } as any), /Home arrangement/);
assert.throws(() => command("operator", { action: "ban", zoneId: null, visitorId: "guest" } as any), /manage/);
venue.access!.bans.push({
  id: "old-ban",
  zoneId: null,
  visitorId: "guest",
  issuerId: "operator",
  active: true,
  issuedAt: at.toISOString(),
  sourceLineIds: [],
});
venue.access!.permissions.push({
  id: "private-invitation",
  zoneId: "bed",
  visitorId: "guest",
  issuerId: "a",
  duration: "standing",
  sceneId: null,
  accompaniedBy: null,
  outsideHours: false,
  revoked: false,
  issuedAt: at.toISOString(),
  sourceLineIds: [],
});
assert.deepEqual(
  projectVenueAccess(venue, "operator")!.exceptionInvitations,
  [],
  "Operators cannot inspect private invitations",
);
const schedule = [{ days: ["Monday"], start: "08:00", end: "18:00" }];
venue.access!.visitorHours = schedule;
venue.zones![1]!.access!.visitorHours = "inherit";
initializeVenueAccess(venue);
assert.deepEqual(
  venue.zones![1]!.access!.visitorHours,
  schedule,
  "Saved schedules become explicit without changing them",
);
assert.deepEqual(projectZoneAccess(venue, venue.zones![1]!, "operator", { at }).visitorHours, schedule);
assert.throws(
  () =>
    command("operator", {
      action: "venue-policy",
      zoneId: null,
      managerIds: ["operator"],
      visitorHours: schedule,
    } as any),
  /specific Zone/,
);
const unclaim = { action: "venue-policy" as const, zoneId: null, managerIds: [] };
assert.throws(() => command("player", unclaim));
command("operator", { action: "venue-policy", zoneId: null, managerIds: ["player"] } as any);
command("player", unclaim);
assert.deepEqual(venue.access!.managerIds, []);
assert.equal(projectVenueAccess(venue, "player")!.canManage, false);
assert.throws(() => command("player", { action: "venue-policy", zoneId: null, managerIds: ["player"] }), /manage/);
assert.equal(managesAccess(venue, "floor", "a"), true, "A separate Zone assignment survives the Venue vacancy");
assert.equal(managesAccess(venue, "bed", "b"), true, "Shared-bedroom residents keep control of their bedroom");
const floor = venue.zones!.find((zone) => zone.id === "floor")!;
command("a", { action: "zone-policy", zoneId: floor.id, policy: { ...floor.access!, managerIds: [] } } as any);
assert.deepEqual(floor.access!.managerIds, []);
const vacantFloor = projectZoneAccess(venue, floor, "player", { at });
assert.equal(vacantFloor.decision.canManage, false);
assert.equal(vacantFloor.decision.canInvite, false);
assert.equal(vacantFloor.decision.allowed, false);
assert.equal(vacantFloor.policy, undefined);
assert.throws(
  () => command("player", { action: "zone-policy", zoneId: floor.id, policy: floor.access! } as any),
  /manage/,
);
const emptyVenue = venueFixture({
  id: "empty",
  zones: [{ id: "room", kind: "public", name: "Room", description: "", image: null }],
});
emptyVenue.access!.managerIds = [];
const state = defaultVillageState();
state.venues = [emptyVenue];
assert.deepEqual(
  captureResidenceAgreement(state, emptyVenue, "guest", "room", "new-home", at.toISOString()).requiredIds,
  ["guest"],
  "A vacant Venue has no manager who must approve a move",
);
const unclaimedRoom = emptyVenue.zones!.find((zone) => zone.id === "room")!;
unclaimedRoom.access!.mode = "permission-required";
assert.equal(managesAccess(emptyVenue, "room", "player"), false);
assert.equal(
  evaluateZoneAccess(emptyVenue, unclaimedRoom, "player", { at }).allowed,
  false,
  "Vacancy does not grant private entry",
);
unclaimedRoom.access!.mode = "public";
unclaimedRoom.access!.visitorHours = [{ days: ["Monday"], start: "17:00", end: "23:00" }];
assert.equal(
  evaluateZoneAccess(emptyVenue, unclaimedRoom, "player", { at }).allowed,
  false,
  "Vacancy does not bypass visiting hours",
);
unclaimedRoom.access!.visitorHours = "always";
assert.equal(evaluateZoneAccess(emptyVenue, unclaimedRoom, "player", { at }).reason, "public");
unclaimedRoom.access!.managerIds = ["guest"];
assert.equal(
  managesAccess(emptyVenue, "room", "player"),
  false,
  "An unclaimed Venue does not take over a Zone with an assigned controller",
);
console.log("Venue responsibility, shared bedrooms, scheduled work, private invitations and explicit hours passed.");
