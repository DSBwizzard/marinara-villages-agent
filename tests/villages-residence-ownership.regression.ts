import {
  residenceProposal,
  restoreResidenceRequests,
} from "../packages/villages/src/server/domain/rules/residence-agreement.js";
import { decideResidenceMove } from "../packages/villages/src/server/domain/rules/residence-move.js";
import { venueFixture } from "./helpers/venues.fixture.js";
import assert from "node:assert/strict";
import {
  createActivationScope,
  activationScope,
} from "../packages/villages/src/server/adapters/engine/activation-scope.js";
import { defaultVillageState } from "../packages/villages/src/server/domain/decoding/village-codec.js";
import type { VillageSnapshot, VillageState } from "../packages/villages/src/server/domain/models/world.js";
import { venueDraftFixture as venueDraft } from "./helpers/venues.fixture.js";
import { defaultVenueSpace } from "../packages/villages/src/server/domain/rules/venue-model.js";
import {
  createResidences,
  type ResidencePorts,
} from "../packages/villages/src/server/features/venues/residence-service.js";
import {
  configureResidences,
  proposeVillageResidence,
} from "../packages/villages/src/server/features/venues/residences.js";

function deferred() {
  return Promise.withResolvers<void>();
}
function fixture(name: string) {
  const state = defaultVillageState();
  state.name = name;
  state.seed = `seed-${name}`;
  state.villagers = [
    {
      letterFontId: "caveat",
      characterId: "same",
      incarnation: "resident-" + name,
      cardSnapshot: { id: "same", name, capturedAt: "captured" },
      addedAt: "added",
      agenda: null,
    } as any,
  ];
  const destination = venueDraft(
    venueFixture({
      spaces: [{ id: "residence", description: "A small home", image: null }],
      residentIds: [null].filter((id) => typeof id === "string" && !!id),
      id: "destination",

      name: `${name} home`,
      description: "A small home",
    }),
    null,
  );
  state.venues = [destination];
  const calls: string[] = [],
    owners: unknown[] = [],
    snapshots: (Date | undefined)[] = [];
  const gate = deferred(),
    entered = deferred();
  let pauseWrite = false,
    retry: ((state: VillageState) => void) | undefined;
  const note = (operation: string) => {
    calls.push(operation);
    owners.push(activationScope());
  };
  const ports: ResidencePorts = {
    async mutateVillageState(update) {
      note("mutate");
      if (pauseWrite) {
        pauseWrite = false;
        entered.resolve();
        await gate.promise;
        owners.push(activationScope());
      }
      const first = structuredClone(state);
      update(first);
      if (retry) {
        retry(state);
        retry = undefined;
        const second = structuredClone(state);
        update(second);
        Object.assign(state, second);
      } else Object.assign(state, first);
      return structuredClone(state);
    },
    async buildVillageSnapshot(now) {
      note("snapshot");
      snapshots.push(now);
      return { village: { name } } as VillageSnapshot;
    },
  };
  const service = createResidences(ports);
  assert.deepEqual(calls, [], "Construction starts no storage, preparation or model work.");
  return {
    state,
    destination,
    service,
    calls,
    owners,
    snapshots,
    gate,
    entered,
    pauseWrite() {
      pauseWrite = true;
    },
    retryWith(work: (state: VillageState) => void) {
      retry = work;
    },
  };
}
const a = fixture("A"),
  b = fixture("B");
await a.service.proposeVillageResidence("same", "destination");
await b.service.proposeVillageResidence("same", "destination");
assert.equal(a.state.residences[0]!.status, "pending");
assert.equal(b.state.residences[0]!.status, "pending");
await assert.rejects(a.service.decideVillageResidence("same", true, "stale-scope"), /reviewed move/);
const scope = a.state.residences[0]!.agreement!.scope;
decideResidenceMove(a.state, "same", true, "villager", "same", scope, new Date(a.state.residences[0]!.requestedAt));
assert.equal(a.state.residences[0]!.status, "moving");
assert.equal(b.state.residences[0]!.status, "pending");
const completion = Date.parse(a.state.residences[0]!.completesAt!);
const before = new Date(completion - 1),
  after = new Date(completion + 1);
await a.service.completeVillageResidence("same", false, before);
assert.equal(a.state.residences[0]!.status, "moving");
await a.service.completeVillageResidence("same", false, after);
assert.equal(a.state.residences[0]!.status, "current");
assert.deepEqual(a.state.venues[0]!.residentIds, ["same"]);
assert.equal(a.snapshots.at(-1), after, "The final snapshot retains the caller's clock.");
const home = a.state.venues[0]!;
const previousAssignment = home.destinations!.same.sleep!;
const currentZone = home.zones!.find((zone) => zone.id === previousAssignment)!;
home.zones!.push({ ...structuredClone(currentZone), id: "loft", name: "Loft" });
currentZone.connectedTo = [...(currentZone.connectedTo ?? []), "loft"];
home.zones!.at(-1)!.connectedTo = [currentZone.id];
await a.service.proposeVillageResidence("same", home.id, "player", "", "loft");
const loftRequest = structuredClone(a.state.residences[0]);
restoreResidenceRequests(a.state);
assert.deepEqual(a.state.residences[0], loftRequest, "A different room in the same home still needs consent.");
await assert.rejects(a.service.proposeVillageResidence("same", home.id, "player", "", previousAssignment));
assert.deepEqual(a.state.residences[0], loftRequest, "An unchanged assignment cannot replace a genuine offer.");
// The profile retains the learned room after an unseen move. Submitting any guess must leave the proposal alone.
a.state.venues[0]!.destinations!.same.sleep = "loft";
for (const guess of [previousAssignment, "loft"]) {
  await assert.rejects(
    a.service.proposeVillageResidence("same", home.id, "player", "", guess),
    /once you know where this resident sleeps/,
  );
  assert.deepEqual(a.state.residences[0], loftRequest);
}

const changed = fixture("CAS");
const recordedDecision = fixture("Recorded decision");
await recordedDecision.service.proposeVillageResidence("same", "destination");
const reviewed = recordedDecision.state.residences[0]!.agreement!.requestId;
await recordedDecision.service.decideVillageResidence("same", false, reviewed);
await recordedDecision.service.proposeVillageResidence("same", "destination");
const recordedMove = structuredClone(recordedDecision.state.residences);
await assert.rejects(recordedDecision.service.decideVillageResidence("same", true, reviewed), /reviewed move/);
assert.deepEqual(
  recordedDecision.state.residences,
  recordedMove,
  "A stale approval cannot decide the replacement move.",
);
changed.retryWith((state) => {
  state.venues[0]!.residentIds = ["other"];
  state.venues[0]!.occupancy.residentCharacterId = "other";
});
await assert.doesNotReject(changed.service.proposeVillageResidence("same", "destination"));
assert.equal(changed.state.residences.length, 1, "A retry can propose sharing with the current household.");
assert(changed.state.residences[0].agreement!.requiredIds.includes("other"));
assert.equal(changed.state.residences[0].agreement!.approvals.other, undefined, "A new housemate must agree");
const postponed = fixture("Postponed"),
  attemptClock = new Date("2026-10-06T12:00:00Z");
const proposed = residenceProposal(
  postponed.state,
  "same",
  postponed.state.venues[0],
  "player",
  "2026-10-05T12:00:00Z",
  "",
  "postponed-move",
);
proposed.agreement!.approvals = Object.fromEntries(proposed.agreement!.requiredIds.map((id) => [id, true]));
postponed.state.residences = [{ ...proposed, status: "moving", completesAt: "2026-10-06T11:00:00Z" }];
postponed.retryWith((state) => {
  state.residences[0]!.completesAt = "2026-10-07T12:00:00Z";
});
await postponed.service.completeVillageResidence("same", false, attemptClock);
assert.equal(postponed.state.residences[0]!.status, "moving");
assert.equal(postponed.state.venues[0]!.occupancy.residentCharacterId, null);
assert.deepEqual(postponed.calls, ["mutate", "snapshot"]);
const completedRetry = fixture("Completed retry");
completedRetry.state.residences = [{ ...postponed.state.residences[0]!, completesAt: "2026-10-06T11:00:00Z" }];
completedRetry.retryWith((state) => {
  state.name = "Concurrent metadata";
});
await completedRetry.service.completeVillageResidence("same", false, attemptClock);
assert.equal(completedRetry.state.residences[0]!.status, "current");
assert.equal(completedRetry.state.name, "Concurrent metadata");
assert.deepEqual(completedRetry.calls, ["mutate", "snapshot"]);
const invalid = fixture("Invalid");
await assert.rejects(invalid.service.proposeVillageResidence("absent", "destination"), /not in this village/);
assert.deepEqual(invalid.calls, ["mutate"]);

const roomMove = fixture("Room move");
const neutralRoom = {
  ...defaultVenueSpace("residence", "Neutral room"),
  id: "vacant",
  name: "Bedroom",
  kind: "personal" as const,
  roomSpecification: "A garden-facing window",
  preparation: { status: "ready" as const },
  seen: true,
  initialImageAttemptedAt: "2026-10-05T12:00:00Z",
  image: { id: "neutral", ref: "global-gallery:neutral", url: "https://example.test/neutral.png" },
};
roomMove.destination.layoutVersion = 1;
Object.assign(roomMove.destination, venueFixture({ ...roomMove.destination, zones: [neutralRoom] }));
const roomProposal = residenceProposal(
  roomMove.state,
  "same",
  roomMove.destination,
  "player",
  "2026-10-05T12:00:00Z",
  "vacant",
  "room-move",
);
roomProposal.agreement!.approvals = Object.fromEntries(roomProposal.agreement!.requiredIds.map((id) => [id, true]));
roomMove.state.residences = [{ ...roomProposal, status: "moving" }];
await roomMove.service.completeVillageResidence("same", true, attemptClock);
const occupiedRoom = roomMove.state.venues[0].zones!.find((zone) => zone.id === "vacant")!;
assert.equal(occupiedRoom.ownerId, "same");
assert.equal(occupiedRoom.roomSpecification, "A garden-facing window");
assert.equal(occupiedRoom.seen, true);
assert.equal(occupiedRoom.image?.id, "neutral");
assert.equal(occupiedRoom.initialImageAttemptedAt, neutralRoom.initialImageAttemptedAt);
assert.equal(occupiedRoom.preparation?.status, "ready");
assert.equal(
  roomMove.state.venues[0].archivedZones![0].zone.image?.id,
  "neutral",
  "previous neutral image is archived when personal occupancy starts",
);

const one = createActivationScope(),
  two = createActivationScope();
const first = fixture("First"),
  second = fixture("Second");
const releaseFirst = one.run(() => configureResidences(first.service));
const releaseSecond = two.run(() => configureResidences(second.service));

one.run(() => first.pauseWrite());
const pending = one.run(() => proposeVillageResidence("same", "destination"));
await first.entered.promise;

await two.run(async () => assert.equal((await proposeVillageResidence("same", "destination")).village.name, "Second"));
first.gate.resolve();
assert.equal((await pending).village.name, "First");
assert(first.owners.every((owner) => owner === one));
assert(second.owners.every((owner) => owner === two));
two.run(() => one.run(releaseFirst));
one.dispose();

const missing = createActivationScope();
await two.run(() =>
  assert.rejects(
    missing.run(() => proposeVillageResidence("same", "destination")),
    /not configured/,
  ),
);
two.run(() => two.run(releaseSecond));
two.dispose();

missing.dispose();
await assert.rejects(
  two.run(() => proposeVillageResidence("same", "destination")),
  /not configured/,
);

console.log(
  "Residence ownership: independent transitions, approval/capacity/CAS checks, caller clock, preserved physical rooms and scoped cleanup passed.",
);
