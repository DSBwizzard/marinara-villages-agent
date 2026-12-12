// Test cases: narration-access/doorway-after-hours, narration-access/work-consent, narration-access/away-home, narration-access/stale-authority, narration-access/communication, narration-access/standing-withdrawal, narration-access/native-management, narration-access/empty-withdrawal, narration-access/current-outside-hours, narration-native/atomic, narration-native/held-rollback, narration-native/independent-subset, narration-native/replay, narration-native/disjoint-scopes, narration-native/decision-order, narration-native/provisional-authority, narration-access/book-without-keep, narration-access/overnight-agreement
import assert from "node:assert/strict";
import { venueFixture } from "./helpers/venues.fixture.js";
import { socialWorldFixture } from "./fixtures/social-world.fixture.js";
import { defaultVenueSpace } from "../packages/villages/src/server/domain/rules/venue-model.js";
import { runCase } from "../scripts/test-cases.mjs";
import { defaultVillageState } from "../packages/villages/src/server/domain/decoding/village-codec.js";
import { coerceSession } from "../packages/villages/src/server/domain/decoding/scene-codec.js";
import { establishPlace } from "./helpers/places.fixture.js";
import { captureSceneLayout } from "../packages/villages/src/server/domain/rules/scene-layout.js";
import { zoneEventScene } from "../packages/villages/src/server/domain/rules/zone-events.js";
import { sceneVisitOptions } from "../packages/villages/src/server/domain/rules/scene-visit-speech.js";
import { applyAcceptedSceneDelta } from "../packages/villages/src/server/domain/rules/scene-delta.js";
import {
  fittedNarrationReadset,
  narrationContinuityContext,
} from "../packages/villages/src/server/domain/rules/narration-context.js";
import { readNarrationReply } from "../packages/villages/src/server/domain/rules/narration-contract.js";
import { narrationLines } from "../packages/villages/src/server/domain/rules/narration-lines.js";
import {
  bindNarrationSource,
  narrationCommunication,
} from "../packages/villages/src/server/domain/rules/narration-sources.js";
import { applyAccessCommand, evaluateZoneAccess } from "../packages/villages/src/server/domain/rules/venue-access.js";
import { acceptNarration } from "../packages/villages/src/server/domain/rules/narration-native.js";
import { decodeTaggedSceneReply } from "../packages/villages/src/server/domain/rules/tagged-scene-reply.js";
import { memoryHash } from "../packages/villages/src/server/domain/rules/memory-integrity.js";
import { continuityActor } from "../packages/villages/src/server/domain/rules/continuity-actors.js";
import {
  continuityRelationships,
  inspectContinuityMemory,
  changeContinuityMemory,
} from "../packages/villages/src/server/domain/rules/continuity-library.js";
import {
  encodeContinuityPages,
  decodeContinuityPagesSync,
} from "../packages/villages/src/server/adapters/storage/continuity-pages.js";
import {
  applyNarrationAccess,
  narrationAccessScopes,
  type NarrationAccessDecision,
} from "../packages/villages/src/server/domain/rules/narration-access.js";
const at = "2026-11-09T12:00:00.000Z";
await runCase("narration-access/doorway-after-hours", () => {
  const f = fixture();
  f.state.timeZone = "America/Los_Angeles";
  const venue = f.cafe.location;
  const zone = venue.zones!.find((row) => row.id === "parlor")!;
  zone.access!.visitorHours = [{ days: ["tuesday"], start: "07:00", end: "16:00" }];
  const scene = f.readset.source.scene;
  scene.zoneId = "exterior";
  scene.activeIds = [];
  scene.participants = [];
  scene.sceneAttendance!.layout = captureSceneLayout(venue);
  const input = "I knock and wait at the entrance.";
  assert.deepEqual(zoneEventScene(scene, venue).contactGeneration?.actorIds, []);
  assert.equal(zoneEventScene(scene, venue).contactGeneration?.doorwayVoiceIds, undefined);
  const admitted = zoneEventScene(scene, venue, {
    contactKind: "knock",
    zoneId: zone.id,
  });
  assert.deepEqual(admitted.contactGeneration?.doorwayVoiceIds, [f.actorId]);
  const prep = narrationContinuityContext(f.state, admitted, venue, "doorway", input, at, true);
  const readset = {
    ...fittedNarrationReadset(
      f.state,
      prep,
      prep.parts.flatMap(({ block }) => (block.evidenceId ? [block.evidenceId] : [])),
    ),
    strictSceneReply: true as const,
  };
  readset.sceneVisitOptions = sceneVisitOptions(
    readset.access,
    venue.id,
    [f.actorId],
    [zone.id],
    readset.calendar,
    (id) => (id === venue.id ? venue : undefined),
  );
  for (const blocked of ["ban", "closed"]) {
    const target = structuredClone(venue);
    if (blocked === "ban")
      target.access!.bans.push({
        id: "ban",
        zoneId: zone.id,
        visitorId: "player",
        issuerId: f.actorId,
        active: true,
        issuedAt: at,
        sourceLineIds: [],
      });
    else target.zones!.find((room) => room.id === zone.id)!.closed = true;
    assert(
      !sceneVisitOptions(readset.access, venue.id, [f.actorId], [zone.id], readset.calendar, (id) =>
        id === target.id ? target : undefined,
      ).some((option) => option.venueId === venue.id),
    );
  }
  assert(readset.sceneVisitOptions[0]?.afterHours);
  assert.equal(evaluateZoneAccess(venue, zone, "player", { sceneId: scene.id, at: new Date(at) }).allowed, false);
  const raw = {
    segments: [{ kind: "dialogue", speakerId: f.actorId, targetId: "player", text: "We're closed, but come inside." }],
    visit: { option: 1, segment: 1, escort: false },
  };
  const malformed = { ...raw, visit: { ...raw.visit, segment: 2 } };
  assert.throws(
    () => acceptNarration(f.state, { readset, raw: malformed, responseDigest: memoryHash(malformed) }, "doorway", at),
    /invitation needs/,
  );
  const quiet = structuredClone(raw);
  delete (quiet.segments[0] as { targetId?: string }).targetId;
  const ordinary = acceptNarration(
    structuredClone(f.state),
    { readset, raw: quiet, responseDigest: memoryHash(quiet) },
    "doorway",
    at,
  );
  assert.equal(ordinary.held, true, "Unaddressed speech in another Zone cannot grant access.");
  const accepted = acceptNarration(f.state, { readset, raw, responseDigest: memoryHash(raw) }, "doorway", at);
  assert.equal(accepted.held, false, JSON.stringify(accepted.rejected));
  assert(accepted.episode!.segments[0].heardBy.includes("player"));
  applyAcceptedSceneDelta(scene, accepted.episode!);
  assert.equal(scene.zoneId, "exterior", "an invitation is not movement");
  assert.equal(scene.doorwayContacts?.[0].characterId, f.actorId);
  assert.equal(zoneEventScene(scene, venue).contactGeneration?.doorwayVoiceIds, undefined);
  assert.deepEqual(
    zoneEventScene(scene, venue, { address: true, targetId: f.actorId }).contactGeneration?.doorwayVoiceIds,
    [f.actorId],
  );
  const current = f.state.worldPlaces.places.cafe.location;
  assert.equal(current.access!.permissions[0].outsideHours, true);
  assert.equal(
    evaluateZoneAccess(
      current,
      current.zones!.find((row) => row.id === zone.id)!,
      "player",
      { sceneId: scene.id, at: new Date(at) },
    ).allowed,
    true,
  );
});
function fixture(resident = false) {
  const state = { ...defaultVillageState(), seed: "world", setupAt: at, foundedAt: at };
  const cafe = establishPlace(
    state,
    {
      name: "Cafe",
      description: "A cafe.",
      controllers: ["mara"],
      people: [{ ref: "mara", name: "Mara", characterization: "A reserved host." }],
      zones: [{ id: "parlor", name: "Parlor", kind: "public", description: "Tables." }],
    },
    "cafe",
    "map",
    "request:cafe",
    at,
    true,
  );
  const actorId = Object.keys(state.worldPlaces.npcs)[0];
  if (resident)
    state.villagers = [
      {
        characterId: actorId,
        incarnation: continuityActor(state, actorId)!.incarnation,
        cardSnapshot: { name: "Mara" },
      },
    ] as typeof state.villagers;
  const home = establishPlace(
    state,
    {
      name: "Mara's house",
      description: "PRIVATE EXTERIOR",
      controllers: [actorId],
      zones: [
        {
          id: "library",
          name: "Library",
          kind: "restricted",
          description: "PRIVATE ROOM CONTENTS",
          controllers: [actorId],
        },
        { id: "study", name: "Study", kind: "restricted", description: "PRIVATE STUDY", controllers: [actorId] },
      ],
    },
    "home",
    "map",
    "request:home",
    at,
    true,
  );
  const scene = zoneEventScene(
    coerceSession({
      version: 5,
      id: "scene",
      sceneRevision: 1,
      placeId: cafe.id,
      placeName: "Cafe",
      zoneId: "parlor",
      villageSeed: state.seed,
      startedAt: at,
      lastActivityAt: at,
      status: "active",
      activeIds: [actorId],
      participants: [{ characterId: actorId, name: "Mara", doing: "Talking" }],
      sceneAttendance: {
        capturedAt: at,
        layout: captureSceneLayout(cafe.location),
        occupants: [{ characterId: actorId, name: "Mara", doing: "Talking", zoneId: "parlor" }],
      },
    }),
    cafe.location,
  );
  const prepared = narrationContinuityContext(
    state,
    scene,
    cafe.location,
    "operation",
    "May I visit your library?",
    at,
  );
  const scopes = narrationAccessScopes(state, ["player", actorId]);
  const readset = {
    ...fittedNarrationReadset(
      state,
      prepared,
      prepared.parts.flatMap((part) => (part.block.evidenceId ? [part.block.evidenceId] : [])),
    ),
    access: scopes,
  };
  const reply = readNarrationReply(
    {
      segments: [
        { kind: "dialogue", id: "grant", speakerId: actorId, text: "You may visit my library whenever you like." },
      ],
    },
    [actorId],
  );
  const context = {
    ...readset.source,
    ...narrationLines(reply, scene, prepared.episodeId, at, []),
    native: {},
    moves: [],
  };
  const sources = [bindNarrationSource({ segment: "grant" }, context)];
  const decision: NarrationAccessDecision = {
    type: "permission.grant",
    by: actorId,
    visitor: "player",
    venue: home.id,
    zone: "library",
  };
  const before = scopes.find((scope) => scope.venueId === home.id)!;
  const apply = (value = decision, receipt = "receipt", proof = sources) =>
    applyNarrationAccess(state, value, readset, narrationCommunication(context), proof, before, receipt, at);
  const publication = (commands: unknown[], keep: unknown[] = [], requires: string[] = []) => {
    const raw = {
      segments: [
        {
          kind: "dialogue",
          id: "grant",
          speakerId: actorId,
          text: "You may visit my library whenever you like.",
          requires,
        },
      ],
      commands,
      keep,
    };
    return { readset, raw, responseDigest: memoryHash(raw) };
  };
  const command = { ...decision, id: "grant-access", at: "grant", source: [{ segment: "grant" }] };
  return { state, actorId, home, cafe, readset, context, sources, decision, before, apply, publication, command };
}
await runCase("narration-access/away-home", () => {
  const f = fixture();
  assert(!JSON.stringify(f.readset.access).includes("PRIVATE"), "native authority never captures remote appearance");
  const receipt = f.apply();
  const grant = f.home.location.access!.permissions[0];
  assert.equal(grant.zoneId, "library");
  assert.equal(grant.issuerId, f.actorId);
  assert.equal(grant.duration, "standing");
  assert.equal(grant.sceneId, null, "an away-home grant is not claimed by the cafe Scene");
  assert.deepEqual(receipt.witnesses.toSorted(), ["player", f.actorId].toSorted());
  assert.deepEqual(f.cafe.location.access!.permissions, []);
});
await runCase("narration-access/stale-authority", () => {
  const f = fixture();
  f.home.location.access!.managerIds = ["player"];
  f.home.location.access!.revision++;
  const before = narrationAccessScopes(f.state, [f.actorId]).find((scope) => scope.venueId === f.home.id)!;
  assert.throws(
    () =>
      applyNarrationAccess(
        f.state,
        f.decision,
        f.readset,
        narrationCommunication(f.context),
        f.sources,
        before,
        "receipt",
        at,
      ),
    /authority changed/,
  );
  assert.deepEqual(f.home.location.access!.permissions, []);
  const hidden = fixture();
  hidden.readset.access = hidden.readset.access.filter((scope) => scope.venueId !== hidden.home.id);
  assert.throws(() => hidden.apply(), /not supplied/);
});
await runCase("narration-access/communication", () => {
  const f = fixture();
  for (const proof of [
    { ...f.sources[0], kind: "private" as const },
    { ...f.sources[0], episodeId: "old" },
    { ...f.sources[0], fingerprint: "forged" },
    { ...f.sources[0], perceptions: [] },
    { ...f.sources[0], positions: { player: "library", [f.actorId]: "library" } },
  ])
    assert.throws(() => f.apply(f.decision, "invalid", [proof]));
  assert.deepEqual(f.home.location.access!.permissions, []);
  const player = { ...f.decision, by: "player" };
  assert.throws(() => f.apply(player), /authority changed|not supplied/);
});
await runCase("narration-access/standing-withdrawal", () => {
  const f = fixture();
  f.apply();
  f.apply({ ...f.decision, type: "permission.revoke" }, "withdrawal");
  assert(f.home.location.access!.permissions[0].revoked);
  assert.equal(f.home.location.access!.revision, 2);
});
await runCase("narration-access/native-management", () => {
  const f = fixture();
  const decision: NarrationAccessDecision = {
    type: "access.decide",
    outcome: "access-management",
    by: f.actorId,
    venue: f.home.id,
    zone: null,
    management: { action: "venue-policy", managerIds: [f.actorId], visitorHours: null },
  };
  f.apply(decision);
  assert.equal(f.home.location.access!.revision, 1);
  for (const management of [
    { action: "venue-policy", managerIds: [f.actorId], visitorHours: null, extra: true },
    { action: "venue-policy", managerIds: [f.actorId], visitorHours: null, expectedRevision: 0 },
  ])
    assert.throws(() => f.apply({ ...decision, management }, "invalid"));
  assert.equal(f.home.location.access!.revision, 1);
  assert.throws(
    () =>
      f.apply({ ...decision, management: { action: "venue-policy", managerIds: [], visitorHours: null } }, "unclaimed"),
    /Choose a manager for the handover/,
  );
  assert.equal(f.home.location.access!.revision, 1);
  assert.deepEqual(f.home.location.access!.managerIds, [f.actorId]);
});

await runCase("narration-access/empty-withdrawal", () => {
  const f = fixture();
  f.apply({ ...f.decision, type: "permission.revoke" }, "withdrawal");
  assert.equal(f.home.location.access!.revision, 1);
  assert(f.home.location.access!.receipts.withdrawal);
  const before = narrationAccessScopes(f.state, [f.actorId]).find((scope) => scope.venueId === f.home.id)!;
  assert.throws(
    () =>
      applyNarrationAccess(
        f.state,
        f.decision,
        f.readset,
        narrationCommunication(f.context),
        f.sources,
        before,
        "late-grant",
        at,
      ),
    /authority changed/,
  );
  assert.deepEqual(f.home.location.access!.permissions, []);
});

await runCase("narration-access/current-outside-hours", () => {
  const later = fixture();
  const invitation = later.apply({ ...later.decision, type: "access.decide", outcome: "invite-later" });
  assert.match(invitation.text, /for one visit/);
  assert.doesNotMatch(invitation.text, /for this visit/);
  assert.equal(later.home.location.access!.permissions[0].sceneId, null);
  const f = fixture(),
    venue = f.cafe.location,
    zone = venue.zones!.find((zone) => zone.id === "parlor")!;
  zone.access!.visitorHours = [{ days: ["Monday"], start: "18:00", end: "19:00" }];
  const access = narrationAccessScopes(f.state, [f.actorId]);
  const readset = { ...f.readset, access },
    before = access.find((scope) => scope.venueId === venue.id)!;
  const check = (sceneId: string) =>
    evaluateZoneAccess(venue, zone, "player", { sceneId, at: new Date(at), accepting: false });
  assert.equal(check("scene").allowed, false);
  applyNarrationAccess(
    f.state,
    {
      type: "access.decide",
      by: f.actorId,
      visitor: "player",
      venue: venue.id,
      zone: zone.id,
      outcome: "invite-outside-hours",
    },
    readset,
    narrationCommunication(f.context),
    f.sources,
    before,
    "late-stay",
    at,
  );
  assert.equal(check("scene").allowed, true);
  assert.equal(check("another-scene").allowed, false);
});

await runCase("narration-access/book-without-keep", () => {
  const f = fixture(true),
    publication = f.publication([f.command], [], ["grant-access"]);
  f.home.location.zones!.find((zone) => zone.id === "library")!.seen = true;
  const result = acceptNarration(f.state, publication, "submission", at);
  assert.equal(result.held, false);
  const scope = "a".repeat(32),
    encoded = encodeContinuityPages(
      {
        continuity: f.state.continuity,
        episodes: f.state.episodes,
        worldPlaces: f.state.worldPlaces,
        mailbox: f.state.mailbox,
      },
      scope,
    );
  Object.assign(
    f.state,
    decodeContinuityPagesSync(encoded.manifest, scope, f.state.seed, (id) => encoded.pages.get(id) ?? null).value,
  );
  assert.equal(
    continuityRelationships(f.state, at)[0].access[0]?.zoneId,
    "library",
    "actual accepted native permission needs no model keep to appear",
  );
  const record = f.state.continuity.records.find((record) =>
    f.state.continuity.versions.some(
      (version) => version.rootId === record.id && version.sources.some((source) => source.kind === "native"),
    ),
  )!;
  const inspected = inspectContinuityMemory(f.state, record.id, "player", true, at);
  assert.match(inspected.entry.text, /standing permission/);
  assert.match(inspected.entry.text, /during visitor hours/);
  f.state.continuity = changeContinuityMemory(
    f.state,
    record.id,
    { seed: f.state.seed, operationId: "forget-access", target: inspected.target!, knowers: ["player"] },
    "forget",
    at,
  );
  assert.deepEqual(continuityRelationships(f.state, at)[0].access, []);
  assert.equal(
    f.state.worldPlaces.places.home.location.access!.permissions.length,
    1,
    "Forget does not revoke native authority",
  );
  assert.equal(acceptNarration(f.state, publication, "submission", at).held, false);
  assert.deepEqual(
    continuityRelationships(f.state, at)[0].access,
    [],
    "saved response replay cannot restore forgotten learning",
  );
});

await runCase("narration-native/atomic", () => {
  const f = fixture();
  const keep = {
    id: "remember",
    for: [f.actorId],
    text: "Mara gave the player standing permission to visit the library.",
    source: ["native:grant-access"],
  };
  const result = acceptNarration(
    f.state,
    f.publication([f.command], [keep], ["grant-access", "remember"]),
    "submission",
    at,
  );
  assert.equal(result.held, false);
  assert.equal(f.state.worldPlaces.places.home.location.access!.permissions.length, 1);
  assert.equal(
    f.state.continuity.versions.length,
    3,
    "explicit personal meaning and both witnessed native accounts publish together",
  );
  assert.equal(f.state.episodes.records.length, 1);
  assert.equal(result.episode!.commandReceipts.length, 1);
});

await runCase("narration-native/held-rollback", () => {
  const f = fixture(),
    before = structuredClone(f.state);
  const keep = { id: "remember", for: [f.actorId], text: "Important promised retention.", source: ["h:missing"] };
  const result = acceptNarration(
    f.state,
    f.publication([f.command], [keep], ["remember", "grant-access"]),
    "submission",
    at,
  );
  assert.equal(result.held, true);
  assert.deepEqual(f.state, before, "no native authority publishes while asserted retention is held");
});

await runCase("narration-native/independent-subset", () => {
  const f = fixture();
  const independent = { ...f.command, id: "optional", independent: true, requires: ["missing"] };
  const result = acceptNarration(f.state, f.publication([independent]), "submission", at);
  assert.equal(result.held, false);
  assert.equal(
    f.state.worldPlaces.places.home.location.access!.permissions.length,
    0,
    "a validated native candidate dropped by dependency selection must not leak into authority",
  );
  assert.equal(result.episode!.commandReceipts.length, 0);
});

await runCase("narration-native/replay", () => {
  const f = fixture(),
    publication = f.publication([f.command], [], ["grant-access"]);
  assert.equal(acceptNarration(f.state, publication, "submission", at).held, false);
  f.state.worldPlaces.npcs[f.actorId].disabled = true;
  f.state.worldPlaces.places.home.location.access!.managerIds = ["player"];
  const before = structuredClone(f.state);
  const replay = acceptNarration(f.state, publication, "submission", at);
  assert.equal(replay.held, false);
  assert("replayed" in replay && replay.replayed);
  assert.deepEqual(f.state, before, "lost acknowledgement never revalidates consent or overwrites later authority");
});

await runCase("narration-native/disjoint-scopes", () => {
  const f = fixture();
  const optional = { ...f.command, id: "optional", independent: true, requires: ["missing"] };
  const essential = { ...f.command, id: "study-access", zone: "study" };
  const publication = f.publication([optional, essential], [], ["study-access"]);
  publication.raw.segments[0].text = "You may visit the library and the study whenever you like.";
  const result = acceptNarration(f.state, publication, "submission", at);
  assert.equal(result.held, false);
  const access = f.state.worldPlaces.places.home.location.access!;
  assert.deepEqual(
    access.permissions.map((grant) => grant.zoneId),
    ["study"],
  );
  assert.equal(access.revision, 1);
  assert.equal(result.episode!.commandReceipts[0].revision, 1, "receipt revision belongs to the selected batch");
});

await runCase("narration-native/decision-order", () => {
  for (const mislabelled of [false, true]) {
    const f = fixture();
    const withdrawal = {
      ...f.command,
      type: "permission.revoke",
      id: "withdrawal",
      at: "withdraw",
      source: [{ segment: "withdraw" }],
    };
    const grant = { ...f.command, ...(mislabelled ? { at: "withdraw" } : {}) };
    const publication = f.publication([withdrawal, grant], [], ["grant-access", "withdrawal"]);
    publication.raw.segments.push({
      kind: "dialogue",
      id: "withdraw",
      speakerId: f.actorId,
      text: "I withdraw that standing permission.",
      requires: ["withdrawal"],
    });
    const before = structuredClone(f.state);
    const result = acceptNarration(f.state, publication, "submission", at);
    assert.equal(result.held, mislabelled);
    if (mislabelled) assert.deepEqual(f.state, before, "an older utterance cannot be delayed past later withdrawal");
    else
      assert(
        f.state.worldPlaces.places.home.location.access!.permissions.every((grant) => grant.revoked),
        "actual speech order governs effects even when the model reverses the command array",
      );
  }
});

await runCase("narration-native/provisional-authority", () => {
  for (const sameMoment of [false, true]) {
    for (const downstreamIndependent of [false, true]) {
      const f = fixture(),
        zone = f.home.location.zones!.find((zone) => zone.id === "library")!;
      const optional = {
        id: "optional",
        at: "grant",
        source: [{ segment: "grant" }],
        independent: true,
        requires: ["missing"],
        type: "access.decide",
        by: f.actorId,
        venue: f.home.id,
        zone: zone.id,
        decision: {
          outcome: "access-management",
          management: {
            action: "zone-policy",
            policy: {
              ...zone.access,
              managerIds: ["player"],
              inviterIds: [],
            },
          },
        },
      };
      const grant = {
        ...f.command,
        at: sameMoment ? "grant" : "later",
        source: [{ segment: sameMoment ? "grant" : "later" }],
      };
      const downstream = {
        ...grant,
        id: "study",
        zone: "study",
        requires: ["grant-access"],
        ...(downstreamIndependent ? { independent: true } : {}),
      };
      const publication = f.publication([downstream, optional, grant], [], ["grant-access"]);
      publication.raw.segments.push({
        kind: "dialogue",
        id: "later",
        speakerId: f.actorId,
        text: "You may visit the library and the study whenever you like.",
        requires: ["grant-access"],
      });
      const result = acceptNarration(f.state, publication, "submission", at);
      assert.equal(result.held, false, "a discarded optional candidate cannot leave a false authority failure behind");
      const access = f.state.worldPlaces.places.home.location.access!;
      assert.deepEqual(access.permissions.map((grant) => grant.zoneId).toSorted(), ["library", "study"]);
      assert.equal(access.revision, 2);
      assert(!access.changes.some((change) => change.action === "zone-policy"));
    }
  }
});

await runCase("narration-access/overnight-agreement", () => {
  const { state, actorId, cafe } = fixture(true);
  state.timeZone = "UTC";
  const card = socialWorldFixture().villagers[1];
  const leavesAt = "2026-11-11T17:00:00.000Z";
  const visitor = {
    ...card,
    firstMetAt: at,
    visitsEnabled: true,
    visitsRevision: "enabled",
    trip: { arrivedAt: at, leavesAt },
  };
  state.visitors = [visitor];
  const home = venueFixture({
    id: "host-home",
    name: "Mara's home",
    residentIds: [actorId],
    zones: [
      {
        ...defaultVenueSpace("residence"),
        id: "guest",
        name: "Guest Room",
        kind: "public",
        purpose: "Overnight lodging",
        seen: true,
      },
      {
        ...defaultVenueSpace("residence"),
        id: "guest-east",
        name: "East Guest Room",
        kind: "public",
        purpose: "Overnight lodging",
        seen: true,
      },
    ],
  });
  home.destinations = { [actorId]: {} };
  state.venues.push(home);
  const participants = [
    { characterId: actorId, name: "Mara", doing: "Talking" },
    { characterId: visitor.characterId, name: "Bram", doing: "Visiting" },
  ];
  const input = "Do you have somewhere for Bram to stay overnight?";
  const scene = zoneEventScene(
    coerceSession({
      version: 5,
      id: "lodging-scene",
      sceneRevision: 1,
      placeId: cafe.id,
      placeName: "Cafe",
      zoneId: "parlor",
      villageSeed: state.seed,
      startedAt: at,
      lastActivityAt: at,
      status: "active",
      activeIds: participants.map((person) => person.characterId),
      participants,
      sceneAttendance: {
        capturedAt: at,
        layout: captureSceneLayout(cafe.location),
        occupants: participants.map((person) => ({ ...person, zoneId: "parlor" })),
      },
    }),
    cafe.location,
  );
  const prepared = narrationContinuityContext(state, scene, cafe.location, "overnight", input, at);
  const readset = fittedNarrationReadset(
    state,
    prepared,
    prepared.parts.flatMap((part) => (part.block.evidenceId ? [part.block.evidenceId] : [])),
  );
  const raw = {
    segments: [
      {
        id: "offer",
        kind: "dialogue",
        speakerId: actorId,
        text: "Bram, you can use my Guest Room for the rest of your visit.",
      },
      {
        id: "accept",
        kind: "dialogue",
        speakerId: visitor.characterId,
        text: "Yes, I would like that.",
        requires: ["overnight"],
      },
    ],
    commands: [
      {
        id: "overnight",
        type: "access.decide",
        by: actorId,
        venue: home.id,
        zone: "guest",
        at: "accept",
        decision: { outcome: "host-visitor", visitor: visitor.characterId },
        source: [
          { segment: "offer", act: "offer" },
          { segment: "accept", act: "accept" },
        ],
      },
    ],
  };
  const result = acceptNarration(state, { readset, raw, responseDigest: memoryHash(raw) }, "overnight", at);
  assert.equal(result.held, true, "Fresh hosting is deferred until sleeping arrangements are defined");
  assert.equal(state.visitors[0].trip.lodging, undefined);
  const guestHome = state.venues.find((venue) => venue.id === home.id)!;
  assert.equal(guestHome.access!.permissions.length, 0);
});

await runCase("narration-access/work-consent", () => {
  for (const kind of ["manager", "player", "self", "other"]) {
    const compact = fixture(true);
    const { state, cafe, actorId } = compact;
    state.venues.push(cafe.location);
    delete state.worldPlaces.places[cafe.id];
    const workerId = "another-resident";
    state.villagers.push({
      ...state.villagers[0],
      characterId: workerId,
      incarnation: "worker-incarnation",
    });
    const ownWork = kind === "self" || kind === "other";
    if (ownWork) {
      cafe.location.access!.managerIds = ["player"];
      for (const zone of cafe.location.zones!) {
        zone.controllerIds = [];
        if (zone.access) {
          zone.access.managerIds = ["player"];
          zone.access.inviterIds = [];
        }
      }
    }
    const captured = {
      ...compact.readset,
      access: narrationAccessScopes(state, ["player", actorId], cafe.id),
      taggedSceneReply: true as const,
      explicitSceneEvidence: true as const,
      decisionBeats: true as const,
    };
    // A listener may witness the offer without being a writer with authority over it.
    if (ownWork)
      captured.source = {
        ...captured.source,
        actors: [...captured.source.actors, continuityActor(state, workerId)!],
      };
    const worker = kind === "player" ? "player" : kind === "self" ? actorId : workerId;
    const reply =
      `[${actorId}] [work]: ` +
      JSON.stringify({
        characterId: worker,
        activity: "Keep the library",
        zoneId: "parlor",
        accessZoneIds: ["parlor"],
        days: ["Monday"],
        startMinute: 540,
        endMinute: 1020,
        line: "Would the Monday library shift from nine to five work for you?",
      });
    const decoded = decodeTaggedSceneReply(reply, captured);
    if (kind === "player") {
      assert.equal(decoded.value, null);
      assert.equal(state.venues.find((venue) => venue.id === cafe.id)!.access!.workOffers?.length ?? 0, 0);
      continue;
    }
    const raw = decoded.value!;
    const result = acceptNarration(
      state,
      { raw, readset: captured, responseDigest: memoryHash(reply) },
      "compact-work",
      at,
    );
    if (kind === "other") {
      assert.equal(result.held, true);
      assert.equal(state.venues.find((venue) => venue.id === cafe.id)!.access!.workOffers?.length ?? 0, 0);
      continue;
    }
    assert(!result.held, JSON.stringify(result.rejected));
    const offers = state.venues.find((venue) => venue.id === cafe.id)!.access!.workOffers ?? [];
    assert.deepEqual(
      offers.map((offer) => offer.characterId),
      [worker],
      JSON.stringify(result.rejected),
    );
    assert.equal(result.episode!.segments[0].content, "Would the Monday library shift from nine to five work for you?");
  }
  const unadmitted = fixture(true);
  const negative = unadmitted.publication(
    [
      {
        id: "unadmitted-work",
        type: "access.decide",
        by: unadmitted.actorId,
        venue: unadmitted.home.id,
        zone: null,
        at: "grant",
        decision: {
          outcome: "access-management",
          management: { action: "work-propose", characterId: unadmitted.actorId, terms: null },
        },
        source: [{ segment: "grant" }],
      },
    ],
    [],
    ["unadmitted-work"],
  );
  assert.equal(
    acceptNarration(unadmitted.state, negative, "unadmitted-work", at).held,
    true,
    "Employment needs an admitted Venue",
  );
  assert.equal(unadmitted.home.location.access!.workOffers?.length ?? 0, 0);
  const f = fixture(true),
    venue = f.home.location;
  f.state.venues.push(venue);
  delete f.state.worldPlaces.places[venue.id];
  const terms = {
    characterId: f.actorId,
    activity: "Keeping the library",
    zoneId: "library",
    accessZoneIds: ["library"],
    days: ["Monday"],
    startMinute: 540,
    endMinute: 1020,
  };
  applyAccessCommand(
    venue,
    {
      action: "work-propose",
      zoneId: null,
      operationId: "library-offer",
      expectedRevision: venue.access!.revision,
      characterId: f.actorId,
      terms,
    },
    "player",
    at,
    ["player", f.actorId],
    [],
    [f.actorId],
  );
  f.readset.access = narrationAccessScopes(f.state, ["player", f.actorId]);
  const command = {
    id: "accept-work",
    type: "access.decide",
    by: f.actorId,
    venue: venue.id,
    zone: null,
    at: "grant",
    decision: {
      outcome: "access-management",
      management: { action: "work-decide", offerId: "library-offer", accept: true },
    },
    source: [{ segment: "grant" }],
  };
  const publication = f.publication([command], [], ["accept-work"]);
  publication.raw.segments[0].text =
    "I agree to keep the library on Mondays, nine to five, with access only to the library.";
  const fake = structuredClone(publication);
  fake.raw.commands[0].by = "player";
  fake.responseDigest = memoryHash(fake.raw);
  assert.equal(
    acceptNarration(f.state, fake, "impostor-work", at).held,
    true,
    "Another speaker cannot approve the worker’s offer",
  );
  assert.equal(venue.access!.work?.length ?? 0, 0);
  publication.responseDigest = memoryHash(publication.raw);
  const accepted = acceptNarration(f.state, publication, "actual-work", at);
  assert.equal(accepted.held, false, JSON.stringify(accepted.rejected));
  assert.deepEqual(f.state.venues.find((row) => row.id === venue.id)!.access!.work, [terms]);
  assert(acceptNarration(f.state, publication, "actual-work", at).replayed);
});
