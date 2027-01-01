// Test cases: resident-narration/history-capacity, resident-narration/observed-performer, resident-narration/catchup-dialogue-perspectives, resident-narration/catchup-private-replay, resident-narration/shared-action, resident-narration/ordinary, resident-narration/reflection, resident-narration/private-source, resident-narration/attendance, resident-narration/replay, resident-narration/large-room, resident-narration/protection, resident-narration/agreements, resident-narration/due-identities, resident-narration/mail-room, resident-narration/room-units, resident-narration/room-history-hop, resident-narration/native-access, resident-narration/native-authority, resident-narration/native-independent, resident-narration/native-calendar, resident-narration/native-residence, resident-narration/venue-outing
import assert from "node:assert/strict";
import { validateEncounterTranscript } from "../packages/villages/src/server/domain/rules/resident-narration.js";
import {
  MAX_PASSAGE_SEGMENTS,
  MAX_NARRATION_COMMANDS,
} from "../packages/villages/src/server/domain/rules/narration-contract.js";
import { runCase } from "../scripts/test-cases.mjs";
import {
  defaultVillageState,
  coerceVillageState,
} from "../packages/villages/src/server/domain/decoding/village-codec.js";
import type { ResidentPlanningOpportunity, VillageState } from "../packages/villages/src/server/domain/models/world.js";
import {
  captureResidentNarration,
  acceptResidentNarration,
  UnsubstantiatedEncounter,
} from "../packages/villages/src/server/domain/rules/resident-narration.js";
import { continuityActor } from "../packages/villages/src/server/domain/rules/continuity-actors.js";
import {
  perceivedContinuitySource,
  continuityHolderKey,
  continuityViews,
  continuitySourceUnit,
  continuityProtectionUnits,
  protectContinuity,
} from "../packages/villages/src/server/domain/rules/continuity.js";
import {
  episodeSourceGraph,
  readAcceptedEpisode,
} from "../packages/villages/src/server/domain/decoding/episode-codec.js";
import { retainNativeFact } from "../packages/villages/src/server/domain/rules/native-continuity.js";
import { actorEpisodeView, gmEpisodeView } from "../packages/villages/src/server/domain/rules/episodes.js";
import { memoryHash } from "../packages/villages/src/server/domain/rules/memory-integrity.js";
import {
  bindNarrationSegment,
  bindNarrationReceipt,
} from "../packages/villages/src/server/domain/rules/narration-sources.js";
import { memoryPayload } from "../packages/villages/src/server/adapters/storage/memory-payload-store.js";
import {
  encodeContinuityPages,
  decodeContinuityPagesSync,
} from "../packages/villages/src/server/adapters/storage/continuity-pages.js";
import { venueFixture } from "./helpers/venues.fixture.js";
import { venue as homeFixture } from "./fixtures/villages-resident-world.fixture.js";
import { agendaFixture } from "./helpers/agenda.fixture.js";
import { captureContinuityContext } from "../packages/villages/src/server/domain/rules/continuity-context.js";
import { socialPlanCandidates, acceptSocialPlan } from "../packages/villages/src/server/domain/rules/social-rules.js";
import {
  acceptResidentLetter,
  acceptMailExchange,
  readDeliveredLetter,
} from "../packages/villages/src/server/domain/rules/mail-delivery.js";

const at = "2026-11-10T12:00:00.000Z",
  later = "2026-11-10T12:10:00.000Z";
function fixture(stamp = at) {
  const at = stamp;
  const state = defaultVillageState();
  Object.assign(state, {
    seed: "resident-narration",
    setupAt: at,
    foundedAt: at,
    timeZone: "UTC",
    backgroundPace: "lively",
  });
  state.venues = [venueFixture({ id: "square", name: "Square", category: "public" })];
  const zone = state.venues[0].zones!.find((zone) => zone.kind !== "exterior")!.id,
    room = { kind: "room" as const, placeId: "square", zoneId: zone };
  state.villagers = ["mara", "leo"].map((id) => ({
    characterId: id,
    incarnation: "one",
    letterFontId: "caveat",
    addedAt: at,
    cardSnapshot: { id, name: id, capturedAt: at, revision: 1, sourceStatus: "available", tags: [] },
    agenda: agendaFixture({
      day: [
        { startMinute: 0, endMinute: 1440, venueId: "square", zoneId: zone, activity: "Free time", flexible: true },
      ],
      activeDay: {
        dateKey: "2026-11-10",
        weekday: "Tuesday",
        blocks: [
          { startMinute: 0, endMinute: 1440, venueId: "square", zoneId: zone, activity: "Free time", flexible: true },
        ],
        scheduleInformed: false,
      },
    }),
  })) as VillageState["villagers"];
  const seedRoom = (id: string, text: string) =>
    retainNativeFact(
      state,
      {
        id,
        kind: "structure",
        targetId: JSON.stringify([room.placeId, room.zoneId]),
        revision: 1,
        text,
        witnesses: [],
      },
      at,
      { room },
    );
  seedRoom("base-room", "A common room with a blue cup on the shelf and an oak table.");
  const opportunity: ResidentPlanningOpportunity = {
      id: "opportunity",
      kind: "encounter",
      startsAt: at,
      endsAt: at,
      actorIds: ["mara", "leo"],
      venueId: "square",
      zoneId: zone,
      facts: ["Mara and Leo currently share the common room."],
    },
    capture = (id = opportunity.id) => captureResidentNarration(state, { ...opportunity, id }),
    ordinary = {
      encounter: {
        opportunityId: opportunity.id,
        lines: [
          { id: "hello", speakerId: "mara", text: "How has your afternoon been?" },
          { id: "answer", speakerId: "leo", text: "Quiet, thank you." },
        ],
      },
      keep: [],
      requires: [],
    },
    views = (id: string) => {
      const holder = continuityActor(state, id)!;
      return continuityViews(
        state.continuity,
        holder,
        later,
        continuityProtectionUnits(state.continuity, holder, episodeSourceGraph(state.episodes.records, holder)),
      );
    },
    cold = () => {
      const world = "a".repeat(32),
        packet = encodeContinuityPages(memoryPayload(state), world);
      Object.assign(
        state,
        decodeContinuityPagesSync(packet.manifest, world, state.seed, (id) => packet.pages.get(id) ?? null).value,
      );
    };
  return { state, zone, room, seedRoom, opportunity, capture, ordinary, views, cold };
}
function accessFixture(stamp = at) {
  const f = fixture(stamp),
    venue = f.state.venues[0],
    zone = venue.zones!.find((zone) => zone.id === f.zone)!;
  venue.access!.managerIds = ["mara"];
  zone.access!.managerIds = ["mara"];
  const capture = f.capture(),
    reply: any = {
      ...f.ordinary,
      encounter: {
        opportunityId: f.opportunity.id,
        lines: [
          { id: "grant", speakerId: "mara", text: "Leo, you have standing permission to use this room." },
          { id: "answer", speakerId: "leo", text: "Thank you, I understand." },
        ],
      },
      commands: [
        {
          id: "permission",
          type: "permission.grant",
          by: "mara",
          visitor: "leo",
          venue: venue.id,
          zone: zone.id,
          at: "grant",
          source: ["grant"],
        },
      ],
      requires: ["permission"],
    };
  return { ...f, venue, reply, admitted: capture };
}
await runCase("resident-narration/history-capacity", () => {
  const f = fixture();
  const witnessIds = ["mara", "leo", "player"];
  for (let i = 0; i < 48; i++) {
    retainNativeFact(
      f.state,
      {
        id: "notice-" + i,
        kind: "structure",
        targetId: "square",
        revision: i + 1,
        text: "The notice records " + i + ". " + "Each stallholder keeps one copy. ".repeat(12),
        witnesses: witnessIds,
      },
      at,
      { about: witnessIds },
    );
  }
  const stateHash = memoryHash(f.state);
  const normal = f.capture().context;
  for (const entry of normal.prompt.entries) {
    const evidence = normal.historical[String(entry.source)];
    assert(evidence && evidence.actorId === entry.for);
  }
  const local = { ...f.opportunity, facts: Array.from({ length: 32 }, () => "灯".repeat(1800)) };
  assert.throws(() => captureResidentNarration(f.state, local, false, 1), /does not fit/);
  const fitted = captureResidentNarration(f.state, local);
  assert(Buffer.byteLength(JSON.stringify(fitted)) <= 192000);
  assert(fitted.context.prompt.entries.length < normal.prompt.entries.length);
  assert.equal(fitted.opportunity.facts.length, 32);
  assert.equal(memoryHash(f.state), stateHash);
  assert.deepEqual(captureResidentNarration(f.state, local), fitted);
  const oversized = { ...local, facts: Array.from({ length: 32 }, () => "🌻".repeat(1700)) };
  assert.throws(() => captureResidentNarration(f.state, oversized), /does not fit/);
});

await runCase("resident-narration/native-access", () => {
  const f = accessFixture(),
    { admitted: capture, reply } = f;
  const result = acceptResidentNarration(f.state, capture, reply, memoryHash(reply), later);
  assert(!result.held && result.episode);
  const permission = f.state.venues[0].access!.permissions.find((row) => row.visitorId === "leo")!;
  assert.equal(permission.duration, "standing");
  assert.equal(permission.sceneId, null, "a private encounter is never a synthetic Scene visit");
  assert.equal(result.episode.sceneId, undefined);
  assert.deepEqual([...result.episode.commandReceipts[0].witnesses].sort(), ["leo", "mara"]);
  assert(!result.episode.actors.some((actor) => actor.id === "player"));
  for (const missing of ["proof", "dependency", "receipt-source"]) {
    const corrupt = structuredClone(result.episode);
    if (missing === "proof") corrupt.grounding = corrupt.grounding.filter((source) => source.kind !== "speech");
    if (missing === "dependency") corrupt.dependencies = {};
    if (missing === "receipt-source")
      corrupt.grounding = corrupt.grounding.filter((source) => source.kind !== "native");
    assert.throws(() => readAcceptedEpisode(corrupt, f.state.seed), /complete current communication proof/);
  }
  for (const invalid of ["mixed-speakers", "missing-author"]) {
    const corrupt = structuredClone(result.episode),
      context = {
        seed: f.state.seed,
        episodeId: corrupt.id,
        actors: capture.actors.map(({ id, incarnation }) => ({ kind: "actor" as const, id, incarnation })),
        lines: corrupt.segments,
        labels: { answer: corrupt.segments[1].id },
        privateActorIds: ["mara", "leo"],
        positions: () => Object.fromEntries(capture.actors.map((actor) => [actor.id, actor.zoneId])),
      };
    if (invalid === "mixed-speakers") {
      const proof = bindNarrationSegment({ segment: "answer" }, context);
      corrupt.grounding.push(proof);
      corrupt.dependencies["native:" + corrupt.commandReceipts[0].id].push(continuitySourceUnit(proof));
    } else {
      corrupt.commandReceipts[0].witnesses = ["leo"];
      corrupt.grounding = corrupt.grounding.map((source) =>
        source.kind === "native" ? bindNarrationReceipt(corrupt.commandReceipts[0], context) : source,
      );
    }
    assert.throws(() => readAcceptedEpisode(corrupt, f.state.seed), /complete current communication proof/);
  }
  assert(!f.views("player").some((row) => row.version.text.includes("standing permission")));
  assert(
    f.views("leo").some((row) => row.version.text.includes("standing permission")),
    "the actual witness learns the native outcome without a second model",
  );
  f.cold();
  const accepted = memoryHash(f.state);
  assert(acceptResidentNarration(f.state, capture, reply, memoryHash(reply), later).replayed);
  assert.equal(memoryHash(f.state), accepted);
  const withdrawal = structuredClone(reply);
  withdrawal.encounter.opportunityId = "withdraw";
  withdrawal.encounter.lines[0].text = "Leo, I withdraw your standing permission to this room.";
  withdrawal.commands[0].type = "permission.revoke";
  assert(!acceptResidentNarration(f.state, f.capture("withdraw"), withdrawal, memoryHash(withdrawal), later).held);
  assert(f.state.venues[0].access!.permissions.every((permission) => permission.revoked));
});

await runCase("resident-narration/native-authority", () => {
  for (const invalid of [
    "self",
    "history",
    "other-speaker",
    "future-proof",
    "visit",
    "player",
    "fields",
    "project",
    "reflection",
    "stale",
    "historical",
  ]) {
    const f = accessFixture(),
      command = f.reply.commands[0];
    if (invalid === "self") command.source = ["self"];
    if (invalid === "history") command.source = ["h:1"];
    if (invalid === "other-speaker") command.by = "leo";
    if (invalid === "future-proof") {
      command.by = "leo";
      command.source = ["answer"];
    }
    if (invalid === "visit") {
      f.reply.commands = [{ ...command, type: "access.decide", decision: { outcome: "invite-now", visitor: "leo" } }];
      delete f.reply.commands[0].visitor;
    }
    if (invalid === "player") command.by = "player";
    if (invalid === "fields") command.operationId = "model-owned-operation";
    if (invalid === "project")
      f.reply.commands = [
        { id: "permission", type: "project.start", project: "new-project", at: "grant", source: ["grant"] },
      ];
    if (invalid === "reflection") {
      delete f.reply.encounter;
      f.reply.reflection = { actorId: "mara", text: "I privately imagine giving permission." };
    }
    if (invalid === "stale") {
      f.state.venues[0].access!.managerIds = ["player"];
      f.state.venues[0].zones!.find((zone) => zone.id === f.zone)!.access!.managerIds = ["player"];
    }
    if (invalid === "historical") f.admitted.historical = true;
    const before = memoryHash(f.state);
    if (invalid === "stale")
      assert.throws(
        () => acceptResidentNarration(f.state, f.admitted, f.reply, memoryHash(f.reply), later),
        /native authority changed/,
      );
    else assert(acceptResidentNarration(f.state, f.admitted, f.reply, memoryHash(f.reply), later).held, invalid);
    assert.equal(
      memoryHash(f.state),
      before,
      "a rejected native decision cannot mutate authority, knowledge or episode history",
    );
  }
});

await runCase("resident-narration/native-independent", () => {
  for (const sameMoment of [false, true]) {
    const f = accessFixture(),
      zone = f.state.venues[0].zones!.find((zone) => zone.id === f.zone)!;
    f.reply.encounter.lines.splice(1, 0, {
      id: "again",
      speakerId: "mara",
      text: "Leo, you retain standing permission to use this room.",
    });
    const grant = {
      ...f.reply.commands[0],
      at: sameMoment ? "grant" : "again",
      source: [sameMoment ? "grant" : "again"],
    };
    const optional = {
      id: "optional",
      type: "access.decide",
      by: "mara",
      venue: f.venue.id,
      zone: f.zone,
      at: "grant",
      source: ["grant"],
      independent: true,
      requires: ["missing"],
      decision: {
        outcome: "access-management",
        management: { action: "zone-policy", policy: { ...zone.access, managerIds: ["player"], inviterIds: [] } },
      },
    };
    f.reply.commands = [optional, grant];
    const result = acceptResidentNarration(f.state, f.admitted, f.reply, memoryHash(f.reply), later);
    assert(!result.held && result.episode, "discarded policy authority must be rebuilt before the essential grant");
    assert.deepEqual(result.acceptedIds, ["permission"]);
    const replay = acceptResidentNarration(f.state, f.admitted, f.reply, memoryHash(f.reply), later);
    assert.deepEqual(replay.rejected, result.rejected);
    assert.deepEqual(
      replay.rejected.map((row) => row.id),
      ["missing", "optional"],
    );
    assert.equal(f.state.venues[0].access!.revision, 1);
    assert(!f.state.venues[0].access!.changes.some((change) => change.action === "zone-policy"));
    assert.equal(f.state.venues[0].access!.permissions.length, 1);
    assert.equal(result.episode.commandReceipts.length, 1);
    assert.equal(result.episode.commandReceipts[0].revision, 1);
  }
});

await runCase("resident-narration/native-calendar", () => {
  for (const nonexistent of [false, true]) {
    const sourceAt = "2026-11-01T07:00:00.000Z",
      f = accessFixture(sourceAt);
    f.state.timeZone = "America/Los_Angeles";
    for (const resident of f.state.villagers) resident.agenda!.activeDay!.dateKey = "2026-11-01";
    const capture = captureResidentNarration(f.state, { ...f.opportunity, startsAt: sourceAt, endsAt: sourceAt }, true);
    f.reply.encounter.lines[0].text = nonexistent
      ? "Let us meet on March 14 at half past two."
      : "Let us meet at half past one today.";
    f.reply.commands = [
      {
        id: "permission",
        type: "appointment",
        by: "mara",
        at: "grant",
        source: ["grant"],
        when: nonexistent ? { date: "2027-03-14" } : { dayOffset: 0 },
        minute: nonexistent ? 150 : 90,
      },
    ];
    if (!nonexistent) {
      f.state.timeZone = "UTC";
      f.reply.keep = [
        {
          id: "date",
          for: ["mara"],
          owner: "mara",
          class: "commitment",
          text: "Mara intends to meet Leo at half past one on November 1.",
          source: ["native:permission", "grant"],
        },
      ];
    }
    const before = memoryHash(f.state),
      result = acceptResidentNarration(f.state, capture, f.reply, memoryHash(f.reply), later);
    assert.equal(result.held, nonexistent);
    if (nonexistent)
      assert.equal(memoryHash(f.state), before, "a nonexistent wall time cannot become a promised instant");
    else {
      assert.match(result.episode!.commandReceipts[0].text, /America\/Los_Angeles; 2026-11-01T08:30:00.000Z/);
      assert(!result.episode!.sceneId);
      assert(result.episode!.grounding.some((source) => source.kind === "native"));
      assert(f.views("mara").some((view) => view.version.text.includes("half past one")));
      f.cold();
      const accepted = memoryHash(f.state);
      assert(acceptResidentNarration(f.state, capture, f.reply, memoryHash(f.reply), later).replayed);
      assert.equal(memoryHash(f.state), accepted);
    }
  }
});

await runCase("resident-narration/native-residence", () => {
  for (const playerApproval of [false, true]) {
    const office = accessFixture();
    if (playerApproval) office.venue.access!.managerIds.push("player");
    office.reply.encounter.lines[0].text = "Leo, I propose we end your shift here.";
    office.reply.commands = [
      {
        id: "permission",
        type: "access.decide",
        by: "mara",
        venue: office.venue.id,
        zone: null,
        at: "grant",
        source: ["grant"],
        decision: {
          outcome: "access-management",
          management: { action: "work-propose", characterId: "leo", terms: null },
        },
      },
    ];
    const answer = acceptResidentNarration(
      office.state,
      office.capture(),
      office.reply,
      memoryHash(office.reply),
      later,
    );
    assert.equal(answer.held, playerApproval);
    assert.equal(office.state.venues[0].access!.workOffers?.length ?? 0, playerApproval ? 0 : 1);
    const f = fixture(),
      home = homeFixture("home", "residence");
    home.residentIds = ["mara"];
    home.occupancy.residentCharacterId = "mara";
    home.occupancy.playerHome = playerApproval;

    home.access!.managerIds = ["mara", ...(playerApproval ? ["player"] : [])];
    for (const zone of home.zones!)
      if (zone.kind !== "exterior") zone.access!.managerIds = ["mara", ...(playerApproval ? ["player"] : [])];
    f.state.venues.push(home);
    const reply = {
      ...f.ordinary,
      encounter: {
        opportunityId: f.opportunity.id,
        lines: [
          { id: "request", speakerId: "leo", text: "Mara, I would like to live in your shared sleeping room at Home." },
          { id: "approve", speakerId: "mara", text: "Leo, I approve your exact move request to share Home." },
        ],
      },
      commands: [
        { id: "request", type: "residence.request", by: "leo", venue: "home", at: "request", source: ["request"] },
        {
          id: "approval",
          type: "residence.decide",
          by: "mara",
          person: "leo",
          venue: "home",
          approved: true,
          at: "approve",
          source: ["approve"],
          requires: ["request"],
        },
      ],
      requires: ["approval"],
    };
    const capture = f.capture();
    assert.equal(
      capture.residence.homes.some((row) => row.id === home.id),
      !playerApproval,
    );
    if (!playerApproval) {
      const invite = {
        ...reply,
        encounter: {
          ...reply.encounter,
          lines: [
            { id: "request", speakerId: "mara", text: "Leo, I want the player to move into my room at Home." },
            { id: "answer", speakerId: "leo", text: "Have you asked them?" },
          ],
        },
        commands: [{ ...reply.commands[0], by: "mara", person: "player" }],
        requires: ["request"],
      };
      const result = acceptResidentNarration(f.state, capture, invite, memoryHash(invite), later);
      assert(result.held, "a resident cannot start a move for the absent player");
      assert(!f.state.residences.some((row) => row.characterId === "player"));
    }
    const result = acceptResidentNarration(f.state, capture, reply, memoryHash(reply), later);
    if (playerApproval) {
      assert(result.held);
      assert(!f.state.residences.some((row) => row.characterId === "leo"));
      continue;
    }
    assert(!result.held && result.episode);
    const move = f.state.residences.find((row) => row.characterId === "leo")!;
    assert.equal(move.status, "moving");
    assert.equal(move.agreement!.approvals.mara, true);
    assert(
      !move.agreement!.approvals.player,
      "a private encounter cannot supply the absent Player's required approval",
    );
    assert(
      !f.state.venues.find((row) => row.id === "home")!.residentIds!.includes("leo"),
      "approval does not complete a native move",
    );
    assert.equal(result.episode.commandReceipts.length, 2);
    assert(!result.episode.actors.some((row) => row.id === "player"));
    f.cold();
  }
});

await runCase("resident-narration/shared-action", () => {
  for (const historical of [false, true]) {
    for (const count of [8, 9, 11, 14, 15, 16, 24, 25, MAX_PASSAGE_SEGMENTS]) {
      const f = fixture(),
        capture = captureResidentNarration(f.state, f.opportunity, historical);
      const lines = Array.from({ length: count }, (_, index) => {
        const id = "line" + index;
        return (count === 8 ? index === 4 : count !== 9 && index % 5 === 0)
          ? { id, kind: "narration", actors: ["mara", "leo"], text: "They both reach for the blue cup." }
          : { ...f.ordinary.encounter.lines[count === 9 ? Number(index === 1) : index % 2], id };
      });
      const reply = { ...f.ordinary, encounter: { ...f.ordinary.encounter, lines } };
      const digest = memoryHash(reply);
      const result = acceptResidentNarration(f.state, capture, reply, digest, later);
      assert(!result.held && result.episode);
      assert.deepEqual(
        result.episode.segments.map((s) => s.content),
        lines.map((s) => s.text),
      );
      for (const segment of result.episode.segments) {
        assert.deepEqual(segment.heardBy, ["mara", "leo"]);
        assert.equal(segment.performedBy, undefined);
      }
      assert.equal(
        actorEpisodeView(result.episode, f.state.continuity, continuityActor(f.state, "player")!, f.state.episodes),
        null,
      );
      f.cold();
      const before = structuredClone(f.state);
      assert(acceptResidentNarration(f.state, capture, reply, digest, later).replayed);
      assert.deepEqual(f.state, before);
    }
  }
  const f = fixture(),
    capture = f.capture();
  const both = { kind: "narration", actors: ["mara", "leo"], text: "They lift the table." };
  const readings = Array.from({ length: MAX_NARRATION_COMMANDS }, (_, i) => ({
    id: "read" + i,
    kind: "narration",
    actors: ["mara"],
    read: "paper" + i,
    text: "She reads the notice.",
  }));
  const full = { ...f.ordinary.encounter, lines: readings };
  validateEncounterTranscript(full, capture, 0);
  assert.throws(() => validateEncounterTranscript(full, capture, 1), /receipt limit/);
  const overflow = { ...f.ordinary, encounter: { ...full, lines: [...readings, { ...readings[0], id: "extra" }] } };
  assert.throws(
    () => acceptResidentNarration(f.state, capture, overflow, memoryHash(overflow), later),
    /receipt limit/,
  );
  const [mara, leo] = f.ordinary.encounter.lines;
  for (const lines of [
    [mara, both],
    [mara, leo, { ...both, speakerId: "mara" }],
    [mara, leo, { ...both, actors: ["mara"], speakerId: "leo" }],
    [mara, leo, { ...both, read: "paper" }],
    [mara, leo, { ...both, actors: ["mara", "mara"] }],
    [mara, leo, { ...both, actors: ["leo", "player"] }],
    [mara, leo, { ...both, actors: ["mara", "leo", "third"] }],
    Array.from({ length: MAX_PASSAGE_SEGMENTS + 1 }, (_, i) => ({ ...(i % 2 ? leo : mara), id: "s" + i })),
    Array.from({ length: 9 }, (_, i) => ({ ...(i % 2 ? leo : mara), id: "s" + i, text: "s".repeat(534) })),
    [leo, { ...mara, text: "s".repeat(601) }],
  ]) {
    const reply = { ...f.ordinary, encounter: { ...f.ordinary.encounter, lines } };
    assert.throws(() => acceptResidentNarration(f.state, capture, reply, memoryHash(reply), later));
  }
});

await runCase("resident-narration/ordinary", () => {
  {
    const f = fixture(),
      capture = f.capture(),
      reply = {
        ...f.ordinary,
        encounter: {
          ...f.ordinary.encounter,
          lines: [
            ...f.ordinary.encounter.lines,
            { kind: "narration", actors: ["mara"], speakerId: "mara", text: "Mara opens the window." },
          ],
        },
      };
    const one = acceptResidentNarration(f.state, capture, reply, memoryHash(reply), later);
    assert(one.episode);
    const action = one.episode.segments.at(-1)!;
    assert.equal(action.kind, "narration");
    assert.equal(action.performedBy, "mara");
  }
  const f = fixture(),
    result = acceptResidentNarration(f.state, f.capture(), f.ordinary, memoryHash("one GM"), later);
  assert(!result.held && result.episode);
  assert(!result.episode.sceneId);
  assert.deepEqual(
    result.episode.actors.map((row) => row.id),
    ["mara", "leo"],
  );
  assert(result.episode.segments.every((line) => !line.heardBy.includes("player")));
  assert.equal(
    actorEpisodeView(result.episode, f.state.continuity, continuityActor(f.state, "player")!, f.state.episodes),
    null,
  );
  assert.equal(
    actorEpisodeView(result.episode, f.state.continuity, continuityActor(f.state, "leo")!, f.state.episodes)?.segments
      .length,
    2,
  );
  f.cold();
  assert.equal(f.views("player").length, 0);
});
await runCase("resident-narration/reflection", () => {
  const f = fixture(),
    result = acceptResidentNarration(
      f.state,
      f.capture(),
      {
        reflection: { actorId: "mara", text: "Mara privately decides she wants a quieter studio." },
        keep: [
          {
            id: "wish",
            for: ["mara"],
            owner: "mara",
            class: "desire",
            text: "I want a quieter studio.",
            source: ["self"],
          },
        ],
        requires: ["wish"],
      },
      memoryHash("reflection"),
      later,
    );
  assert(!result.held && result.episode);
  f.cold();
  assert.equal(f.views("mara")[0].version.text, "I want a quieter studio.");
  assert.equal(f.views("leo").length, 0);
  assert.equal(f.views("player").length, 0);
  const own = actorEpisodeView(
    result.episode,
    f.state.continuity,
    continuityActor(f.state, "mara")!,
    f.state.episodes,
  )!;
  assert.equal(own.segments[0].channel, "private");
  assert.equal(
    actorEpisodeView(result.episode, f.state.continuity, continuityActor(f.state, "leo")!, f.state.episodes)?.segments
      .length,
    0,
  );
});
await runCase("resident-narration/private-source", () => {
  for (const source of [
    { segment: "reflection", perceive: { kind: "seen", by: ["mara"] } },
    { segment: "reflection", act: "offer" },
    "reflection",
    "self",
    { input: "Player agrees", ground: { kind: "spoken", to: ["mara"] } },
  ]) {
    const f = fixture(),
      before = structuredClone(f.state),
      result = acceptResidentNarration(
        f.state,
        f.capture(),
        {
          reflection: { actorId: "mara", text: "Mara privately imagines Leo owning a horse." },
          keep: [{ id: "invalid", for: ["mara"], class: "information", text: "Leo owns a horse.", source: [source] }],
          requires: ["invalid"],
        },
        memoryHash("private"),
        later,
      );
    assert(result.held);
    assert.deepEqual(f.state, before, "an unspoken private thought cannot prove an outside fact");
  }
  const f = fixture(),
    result = acceptResidentNarration(
      f.state,
      f.capture(),
      {
        reflection: { actorId: "mara", text: "Mara privately wants to learn pottery." },
        keep: [
          {
            id: "wish",
            for: ["mara"],
            owner: "mara",
            class: "desire",
            text: "I want to learn pottery.",
            source: ["reflection"],
          },
        ],
        requires: ["wish"],
      },
      memoryHash("private desire"),
      later,
    );
  assert(!result.held);
  f.cold();
  const next = f.capture("next-reflection");
  assert(
    Object.values(next.context.historical).some((source) => source.kind === "private" && source.actorId === "mara"),
  );
  assert(
    !Object.values(next.context.historical).some(
      (source) => source.kind === "observation" && source.excerpt.includes("privately wants"),
    ),
    "cold historical recall retains the private channel",
  );
});
await runCase("resident-narration/attendance", () => {
  for (const projection of ["activeDay", "plannedDays"]) {
    const f = fixture();
    if (projection === "plannedDays") {
      const agenda = f.state.villagers[0].agenda!;
      agenda.plannedDays = { "2026-11-10": structuredClone(agenda.activeDay!.blocks) };
      delete agenda.activeDay;
    }
    const captured = f.capture(),
      agenda = f.state.villagers[0].agenda!;
    (projection === "activeDay" ? agenda.activeDay!.blocks : agenda.plannedDays!["2026-11-10"])[0].zoneId = "exterior";
    const before = structuredClone(f.state);
    assert.throws(
      () => acceptResidentNarration(f.state, captured, f.ordinary, memoryHash("old attendance"), later),
      /native authority|native attendance/,
    );
    assert.deepEqual(f.state, before);
  }
  const f = fixture();
  assert(
    !acceptResidentNarration(
      f.state,
      f.capture(),
      f.ordinary,
      memoryHash("later acceptance"),
      "2026-11-11T12:00:00.000Z",
    ).held,
    "elapsed wall time alone does not rewrite the captured source instant",
  );
});
await runCase("resident-narration/replay", () => {
  const f = fixture(),
    capture = f.capture(),
    digest = memoryHash("one saved response");
  acceptResidentNarration(f.state, capture, f.ordinary, digest, later);
  f.state.villagers[0].incarnation = "replacement";
  const before = structuredClone(f.state);
  assert(acceptResidentNarration(f.state, capture, f.ordinary, digest, later).replayed);
  assert.deepEqual(f.state, before);
  assert.throws(
    () => acceptResidentNarration(f.state, capture, { ...f.ordinary, requires: ["forged"] }, digest, later),
    /identity reused/,
  );
});
await runCase("resident-narration/large-room", () => {
  const f = fixture();
  for (let index = 0; index < 28; index++)
    f.seedRoom(
      "facet-" + index,
      "Facet " + index + ": " + "A patterned curtain hangs beside a quiet alcove. ".repeat(30),
    );
  const capture = f.capture();
  assert(capture.room!.packet.partial);
  assert(capture.room!.packet.total > capture.room!.packet.entries.length);
  const omitted = f.state.continuity.records.find(
    (record) => !capture.room!.supplied.some((target) => target.id === record.id),
  )!;
  const before = structuredClone(f.state),
    invalid = {
      ...f.ordinary,
      keep: [
        { id: "unfitted", for: "room", replace: omitted.id, text: "The whole room is empty.", source: ["action"] },
      ],
      requires: ["unfitted"],
      encounter: {
        ...f.ordinary.encounter,
        lines: [
          ...f.ordinary.encounter.lines,
          { id: "action", kind: "narration", text: "Mara moves the blue cup from the shelf to the oak table." },
        ],
      },
    };
  assert(acceptResidentNarration(f.state, capture, invalid, memoryHash("unfitted room"), later).held);
  assert.deepEqual(f.state, before);
  assert(!acceptResidentNarration(f.state, capture, f.ordinary, memoryHash("ordinary large room"), later).held);
  f.cold();
  assert(f.state.continuity.records.some((record) => record.id === omitted.id));
});
await runCase("resident-narration/protection", () => {
  const f = fixture(),
    mara = continuityActor(f.state, "mara")!;
  retainNativeFact(
    f.state,
    {
      id: "private-wish",
      kind: "initialization",
      targetId: "mara",
      revision: 1,
      text: "I want to visit the secret observatory.",
      witnesses: ["mara"],
    },
    at,
    { class: "desire", owner: mara },
  );
  const capture = f.capture(),
    record = f.state.continuity.records.find((record) => record.owner?.id === "mara")!,
    key = continuityHolderKey(mara);
  const accepted = acceptResidentNarration(f.state, capture, f.ordinary, memoryHash("private context"), later);
  assert(!accepted.held && accepted.episode);
  f.state.continuity = protectContinuity(
    f.state.continuity,
    { id: record.id, recordRevision: record.revision, heads: { [key]: record.heads[key].revision } },
    [mara],
    "forget-private",
    later,
    { forget: true },
  );
  f.cold();
  assert.equal(
    gmEpisodeView(accepted.episode, f.state.continuity, [mara], f.state.episodes),
    null,
    "uncited fitted private context also protects the generated native encounter",
  );
  assert.throws(
    () =>
      acceptResidentNarration(
        f.state,
        { ...capture, opportunity: { ...capture.opportunity, id: "late" } },
        { ...f.ordinary, encounter: { ...f.ordinary.encounter, opportunityId: "late" } },
        memoryHash("stale"),
        later,
      ),
    /protection changed/,
  );
});
await runCase("resident-narration/agreements", () => {
  const f = fixture(),
    terms = "Visit the fair on Saturday, only if Delia comes and nobody cancels work.",
    first = {
      encounter: {
        opportunityId: "opportunity",
        lines: [
          { id: "offer", speakerId: "mara", text: terms },
          { id: "reply", speakerId: "leo", text: "Let me think about those exact conditions." },
        ],
      },
      keep: [
        {
          id: "offer",
          for: ["mara", "leo"],
          class: "commitment",
          text: terms,
          offer: { proposer: "mara", participants: ["mara", "leo"] },
          source: [{ segment: "offer", act: "offer" }],
        },
      ],
      requires: ["offer"],
    };
  assert(!acceptResidentNarration(f.state, f.capture(), first, memoryHash("offer"), later).held);
  const root = f.views("mara")[0].id,
    next = f.capture("next");
  assert(
    !acceptResidentNarration(
      f.state,
      next,
      {
        encounter: {
          opportunityId: "next",
          lines: [
            {
              id: "accept",
              speakerId: "leo",
              text: "I accept those exact conditions, including Delia and neither of us cancelling work.",
            },
            { id: "reply", speakerId: "mara", text: "Then we have a plan." },
          ],
        },
        keep: [
          {
            id: "assent",
            for: ["mara", "leo"],
            replace: root,
            accept: "leo",
            source: [{ segment: "accept", act: "accept" }],
          },
        ],
        requires: ["assent"],
      },
      memoryHash("later assent"),
      later,
    ).held,
  );
  f.cold();
  assert.equal(f.views("leo")[0].offer?.state, "accepted");
  assert.equal(f.views("leo")[0].version.text, terms);
  assert.equal(f.state.continuity.records.filter((record) => record.offer).length, 1);

  const withdrawal = (id: string) => ({
    encounter: {
      opportunityId: id,
      lines: [
        { id: "withdrawal", speakerId: "mara", text: "I'm withdrawing my offer to visit the fair." },
        { id: "acknowledgment", speakerId: "leo", text: "I understand." },
      ],
    },
    keep: [
      {
        id: "withdraw-offer",
        for: ["mara"],
        replace: root,
        closeOffer: { by: "mara", reason: "withdrawn" },
        source: [{ segment: "withdrawal", act: "withdraw" }],
      },
    ],
    requires: ["withdraw-offer"],
  });
  const staleCapture = f.capture("stale-withdrawal");
  f.state.residentPlans.appointmentRepairs = {
    [root]: { operationId: "repair-appointment", at: new Date(Date.parse(at) + 60000).toISOString() },
  };
  const staleReply = withdrawal("stale-withdrawal");
  const stale = acceptResidentNarration(f.state, staleCapture, staleReply, memoryHash(staleReply), later);
  assert(stale.held && stale.rejected.some((effect) => effect.reason.includes("appointment changed")));
  assert.equal(f.views("mara")[0].offer?.state, "accepted");

  const freshCapture = captureResidentNarration(f.state, {
    ...f.opportunity,
    id: "fresh-withdrawal",
    startsAt: later,
    endsAt: later,
  });
  const freshReply = withdrawal("fresh-withdrawal");
  const fresh = acceptResidentNarration(f.state, freshCapture, freshReply, memoryHash(freshReply), later);
  assert(!fresh.held, JSON.stringify(fresh.rejected));
  assert.equal(f.views("mara")[0].offer?.state, "withdrawn");
});

await runCase("resident-narration/due-identities", () => {
  const state = defaultVillageState(),
    actorIds = ["00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002"],
    venueId = "00000000-0000-4000-8000-000000000003",
    zoneId = "00000000-0000-4000-8000-000000000004";
  Object.assign(state, {
    seed: "w".repeat(160),
    setupAt: at,
    foundedAt: at,
    timeZone: "UTC",
    backgroundPace: "lively",
  });
  const venue = venueFixture({ id: venueId, name: "Square", category: "public" });
  const common = venue.zones!.find((zone) => zone.kind !== "exterior")!,
    previousId = common.id;
  common.id = zoneId;
  for (const zone of venue.zones!) zone.connectedTo = zone.connectedTo?.map((id) => (id === previousId ? zoneId : id));
  state.venues = [venue];
  state.villagers = actorIds.map((id) => ({
    characterId: id,
    incarnation: memoryHash(id),
    letterFontId: "caveat",
    addedAt: at,
    cardSnapshot: { id, name: id, capturedAt: at, revision: 1, sourceStatus: "available", tags: [] },
    wishes: [],
    agenda: agendaFixture({
      day: [{ startMinute: 0, endMinute: 1440, venueId, zoneId: "exterior", activity: "Free time", flexible: true }],
    }),
  })) as VillageState["villagers"];
  const candidates = socialPlanCandidates(state, new Date(at)),
    plan = candidates.find((plan) => plan.kind === "meeting")!;
  assert(plan);
  assert(plan.id.length < 80);
  acceptSocialPlan(state, candidates, plan.id, new Date(at));
  const sourceDate = new Date(at);
  sourceDate.setUTCHours(0, plan.startMinute, 0, 0);
  const instant = sourceDate.toISOString(),
    opportunity: ResidentPlanningOpportunity = {
      id: plan.id + ":encounter",
      kind: "encounter",
      startsAt: instant,
      endsAt: instant,
      actorIds,
      venueId,
      zoneId,
      facts: ["An accepted shared-time plan is happening now."],
    };
  const captured = captureResidentNarration(state, opportunity),
    result = acceptResidentNarration(
      state,
      captured,
      {
        encounter: {
          opportunityId: opportunity.id,
          lines: [
            { speakerId: actorIds[0], text: "Hello again." },
            { speakerId: actorIds[1], text: "It is good to see you." },
          ],
        },
        keep: [],
        requires: [],
      },
      memoryHash("UUID meeting"),
      new Date(sourceDate.getTime() + 5 * 60_000).toISOString(),
    );
  assert(!result.held && result.episode);
  const cold = coerceVillageState(JSON.parse(JSON.stringify(state)));
  assert.equal(cold.episodes.records.at(-1)!.submissionId, opportunity.id);
  assert.equal(cold.residentPlans.plans[0].id, plan.id);
});

await runCase("resident-narration/mail-room", () => {
  for (const meaningful of [false, true]) {
    const f = fixture(),
      capture = f.capture(),
      source = capture.room!,
      roomContext = {
        holder: source.holder,
        provenance: source.provenance,
        fingerprint: source.fingerprint,
        protectedRoots: source.protections.map((row) => row.id),
      },
      mail = {
        id: "room-letter",
        at,
        from: continuityActor(f.state, "mara")!,
        to: continuityActor(f.state, "player")!,
      },
      text = "The blue cup is on the shelf beside the oak table.";
    acceptResidentLetter(
      f.state,
      capture.context,
      mail,
      text,
      "room-letter",
      {
        keep: meaningful
          ? [{ id: "cup", for: ["mara", "player"], class: "information", text, source: ["letter"] }]
          : [],
        requires: meaningful ? ["cup"] : [],
      },
      memoryHash("existing resident GM"),
      later,
      roomContext,
    );
    const written = f.state.episodes.records.at(-1)!;
    assert.equal(written.room?.placeId, "square");
    assert.deepEqual(
      written.actors.map((row) => row.id),
      ["mara"],
    );
    assert.equal(f.views("player").length, 0);
    f.cold();
    const record = f.state.continuity.records.find((record) => record.heads[continuityHolderKey(f.room)])!,
      key = continuityHolderKey(f.room);
    f.state.continuity = protectContinuity(
      f.state.continuity,
      { id: record.id, recordRevision: record.revision, heads: { [key]: record.heads[key].revision } },
      [f.room],
      "correct-room",
      later,
      { text: "A common room with an empty shelf beside an oak table." },
    );
    f.cold();
    assert.equal(
      gmEpisodeView(written, f.state.continuity, [continuityActor(f.state, "mara")!], f.state.episodes),
      null,
      "a generated letter cannot restore protected room context in GM recall",
    );
    assert.equal(f.state.mailbox.messages[mail.id].text, text, "the original signed text stays exact");
    const before = structuredClone(f.state);
    readDeliveredLetter(f.state, mail.id, later);
    f.cold();
    const held = f.state.mailbox.messages[mail.id];
    assert.equal(held.withheld, "protection-changed");
    assert.equal(held.readAt, undefined);
    assert.equal(held.text, text, "withholding preserves the original signed text");
    assert.deepEqual(f.state.episodes, before.episodes, "withholding does not add a reading episode");
    assert.equal(f.views("player").length, 0);
  }
});

await runCase("resident-narration/room-units", () => {
  for (const wrongScope of ["actor", "foreign-room"]) {
    const f = fixture(),
      mara = continuityActor(f.state, "mara")!,
      roomKey = continuityHolderKey(f.room),
      actorKey = continuityHolderKey(mara);
    retainNativeFact(
      f.state,
      {
        id: "observed-room",
        kind: "structure",
        targetId: JSON.stringify([f.room.placeId, f.room.zoneId]),
        revision: 1,
        text: "A shared room with a cabinet.",
        witnesses: ["mara"],
        observedBy: ["mara"],
      },
      at,
      { room: f.room },
    );
    let versionId: string;
    if (wrongScope === "actor") {
      const record = f.state.continuity.records.find((record) => record.heads[roomKey] && record.heads[actorKey])!;
      f.state.continuity = protectContinuity(
        f.state.continuity,
        { id: record.id, recordRevision: record.revision, heads: { [actorKey]: record.heads[actorKey].revision } },
        [mara],
        "correct-actor-view",
        at,
        { text: "Mara's private account of the room." },
      );
      versionId = f.state.continuity.records.find((row) => row.id === record.id)!.heads[actorKey].versionId;
      assert(f.state.continuity.versions.find((version) => version.id === versionId)!.room);
    } else {
      const venue = venueFixture({ id: "elsewhere", name: "Elsewhere", category: "public" });
      f.state.venues.push(venue);
      const room = {
        kind: "room" as const,
        placeId: venue.id,
        zoneId: venue.zones!.find((zone) => zone.kind !== "exterior")!.id,
      };
      retainNativeFact(
        f.state,
        {
          id: "foreign-room",
          kind: "structure",
          targetId: JSON.stringify([room.placeId, room.zoneId]),
          revision: 1,
          text: "A different room.",
          witnesses: [],
        },
        at,
        { room },
      );
      versionId = f.state.continuity.records.find((record) => record.heads[continuityHolderKey(room)])!.heads[
        continuityHolderKey(room)
      ].versionId;
    }
    f.cold();
    const capture = f.capture(),
      source = capture.room!,
      before = structuredClone(f.state);
    assert.throws(
      () =>
        acceptResidentLetter(
          f.state,
          capture.context,
          { id: "forged-room", at, from: mara, to: continuityActor(f.state, "player")! },
          "An ordinary signed note.",
          "forged-room",
          { keep: [], requires: [] },
          memoryHash("wrong room scope"),
          later,
          {
            holder: source.holder,
            provenance: [JSON.stringify(["version", versionId])],
            fingerprint: source.fingerprint,
            protectedRoots: source.protections.map((row) => row.id),
          },
        ),
      /room context lost its admitted canonical source/,
    );
    assert.deepEqual(f.state, before);
    acceptResidentLetter(
      f.state,
      capture.context,
      { id: "cold-forgery", at, from: mara, to: continuityActor(f.state, "player")! },
      "An ordinary note.",
      "cold-forgery",
      { keep: [], requires: [] },
      memoryHash("valid note"),
      later,
    );
    const forged = structuredClone(f.state.episodes);
    forged.records[forged.records.length - 1].holderDependencies![roomKey] = Object.fromEntries(
      forged.records
        .at(-1)!
        .commandReceipts.filter((receipt) => receipt.mail)
        .map((receipt) => ["mail:" + receipt.mail!.sourceHash, [JSON.stringify(["version", versionId])]]),
    );
    for (const directRoom of [false, true]) {
      f.state.episodes = structuredClone(forged);
      if (directRoom) f.state.episodes.records[f.state.episodes.records.length - 1].room = f.room;
      assert.throws(() => f.cold(), /private room context lost its admitted canonical version/);
    }
  }
});

await runCase("resident-narration/room-history-hop", () => {
  const f = fixture(),
    captured = f.capture(),
    room = captured.room!,
    mara = continuityActor(f.state, "mara")!,
    player = continuityActor(f.state, "player")!,
    first = { id: "room-origin", at, from: mara, to: player };
  acceptResidentLetter(
    f.state,
    captured.context,
    first,
    "The blue cup is on the shelf beside the oak table.",
    "room-origin",
    { keep: [], requires: [] },
    memoryHash("first existing opportunity"),
    later,
    {
      holder: room.holder,
      provenance: room.provenance,
      fingerprint: room.fingerprint,
      protectedRoots: room.protections.map((row) => row.id),
    },
  );
  const next = captureContinuityContext(f.state, ["player", "mara"], "blue cup shelf", at);
  assert(
    JSON.stringify(next.prompt.history).includes("blue cup"),
    "the second GM really receives the first room-derived artifact",
  );
  acceptResidentLetter(
    f.state,
    next,
    { id: "room-descendant", at, from: mara, to: player },
    "As I mentioned, the blue cup is on the shelf.",
    "room-descendant",
    { keep: [], requires: [] },
    memoryHash("second existing opportunity"),
    later,
  );
  const descendant = f.state.episodes.records.at(-1)!;
  const current = f.capture("history-reflection");
  const reflected = acceptResidentNarration(
    f.state,
    current,
    {
      reflection: { actorId: "mara", text: "Mara privately considers moving the blue cup from its shelf." },
      keep: [],
      requires: [],
    },
    memoryHash("existing reflection"),
    later,
  ).episode!;
  acceptResidentLetter(
    f.state,
    current.context,
    { id: "same-room-descendant", at, from: mara, to: player },
    "The blue cup remains on that shelf.",
    "same-room-descendant",
    { keep: [], requires: [] },
    memoryHash("existing room opportunity"),
    later,
    {
      holder: current.room!.holder,
      provenance: current.room!.provenance,
      fingerprint: current.room!.fingerprint,
      protectedRoots: current.room!.protections.map((row) => row.id),
    },
  );
  const sameRoom = f.state.episodes.records.at(-1)!;
  const exchange = {
    capture: next,
    incoming: {
      id: "independent-incoming",
      at,
      from: player,
      to: mara,
      text: "Hello.",
      requestId: "independent-incoming",
    },
    incomingMeaning: {
      keep: [{ id: "bad", for: ["player", "mara"], text: "", source: ["letter"], independent: true }],
      requires: [],
    },
    replyText: "Hello back.",
    replyMeaning: { keep: [], requires: [] },
    responseDigest: memoryHash("existing personal mail"),
  };
  const rejected = acceptMailExchange(f.state, exchange, later);
  assert.deepEqual(acceptMailExchange(f.state, exchange, later), rejected);
  assert(rejected.some((row) => row.id === "bad"));
  assert.equal(f.state.mailbox.messages["independent-incoming"].text, "Hello.");
  assert.equal(f.state.mailbox.messages["independent-incoming:reply"].text, "Hello back.");
  const key = continuityHolderKey(f.room),
    record = f.state.continuity.records.find((record) => record.heads[key])!;
  f.state.continuity = protectContinuity(
    f.state.continuity,
    { id: record.id, recordRevision: record.revision, heads: { [key]: record.heads[key].revision } },
    [f.room],
    "correct-origin-room",
    later,
    { text: "A room with an empty shelf and an oak table." },
  );
  f.cold();
  for (const episode of [descendant, sameRoom, reflected])
    assert.equal(
      gmEpisodeView(episode, f.state.continuity, [mara], f.state.episodes),
      null,
      "room protection must survive actual fitted history in letters and private reflection",
    );
  assert(
    actorEpisodeView(reflected, f.state.continuity, mara, f.state.episodes)?.segments[0].text.includes("blue cup"),
    "individual historical knowledge is distinct from GM room truth",
  );
  const before = structuredClone(f.state);
  assert.throws(
    () =>
      acceptResidentLetter(
        f.state,
        next,
        { id: "queued-descendant", at, from: mara, to: player },
        "A queued letter.",
        "queued-descendant",
        { keep: [], requires: [] },
        memoryHash("existing queued letter"),
        later,
      ),
    /context protection changed/,
  );
  assert.deepEqual(f.state, before);
});

await runCase("resident-narration/observed-performer", () => {
  const f = fixture(),
    capture = f.capture();
  const beat = {
    id: "gesture",
    kind: "narration",
    actors: ["leo"],
    text: "Leo sets the repaired brooch in Mara's hand.",
  };
  const reply = {
    ...f.ordinary,
    encounter: { ...f.ordinary.encounter, lines: [...f.ordinary.encounter.lines, beat] },
    keep: [
      {
        id: "rapport",
        for: ["mara"],
        owner: "mara",
        class: "perspective",
        current: true,
        about: ["leo"],
        text: "I was touched by his care.",
        source: [{ segment: "gesture", perceive: { kind: "seen", by: ["mara"] } }],
        relationship: true,
      },
    ],
    requires: ["rapport"],
  };
  const result = acceptResidentNarration(f.state, capture, reply, memoryHash(reply), later);
  assert(!result.held && result.episode, JSON.stringify(result.rejected));
  assert(f.views("mara").some((row) => row.version.relationship && row.version.text === "I was touched by his care."));
  const evidence = result.episode.grounding.find((s) => s.kind === "observation" && s.actorId === "leo")!;
  assert(evidence);
  assert.equal(perceivedContinuitySource(evidence, "leo"), false);
  f.cold();
});

await runCase("resident-narration/catchup-private-replay", () => {
  const f = fixture();
  const capture = captureResidentNarration(f.state, f.opportunity, true);
  const privateText = { mara: "I was relieved to see him set the cup down.", leo: "I am still uneasy about the cup." };
  const action = { id: "gesture", kind: "narration", actors: ["leo"], text: "Leo sets the blue cup on the table." };
  const reply = {
    ...f.ordinary,
    encounter: { ...f.ordinary.encounter, lines: [...f.ordinary.encounter.lines, action] },
    keep: Object.entries(privateText).map(([owner, text]) => ({
      id: owner + "-perspective",
      for: owner,
      self: true,
      class: "perspective",
      current: true,
      text,
      source: [{ segment: "answer" }, { segment: "gesture" }],
    })),
  };
  const saved = structuredClone(reply);
  const responseDigest = memoryHash(saved);

  for (const ungrounded of ["performer", "owner"]) {
    const invalidState = structuredClone(f.state);
    const invalid = structuredClone(saved);
    if (ungrounded === "performer") {
      invalid.encounter.lines = [...f.ordinary.encounter.lines, { ...action, actors: undefined }];
    } else invalid.keep[1].for = "player";
    const result = acceptResidentNarration(
      invalidState,
      capture,
      { ...invalid, requires: ["leo-perspective", "mara-perspective"] },
      responseDigest,
      later,
    );
    assert(result.held, ungrounded + " must be bound to the captured opportunity");
    assert.deepEqual(invalidState.continuity, f.state.continuity);
    assert.deepEqual(invalidState.episodes, f.state.episodes);
  }

  const accepted = acceptResidentNarration(f.state, capture, reply, responseDigest, later);
  assert(!accepted.held && accepted.episode, JSON.stringify(accepted.rejected));
  assert.deepEqual(reply, saved);
  assert.equal(accepted.episode.responseDigest, memoryHash([capture, saved, responseDigest]));
  assert.equal(accepted.episode.continuityVersionIds.length, 2);
  const replay = acceptResidentNarration(f.state, capture, reply, responseDigest, later);
  assert(replay.replayed);
  f.cold();
  for (const [owner, text] of Object.entries(privateText)) {
    const views = f.views(owner);
    const memory = views.find((row) => row.version.text === text);
    assert(memory);
    const record = f.state.continuity.records.find((row) => row.id === memory.version.rootId)!;
    assert.equal(record.owner?.id, owner);
    assert.deepEqual(
      Object.values(record.heads).map((head) => head.holder),
      [record.owner],
    );
    const seen = memory.version.sources.find((source) => source.kind === "observation");
    assert.equal(seen?.actorId, "leo");
    assert.deepEqual(
      seen?.perceptions.map(({ actorId, channel }) => [actorId, channel]),
      [[owner, "sight"]],
    );
    assert(!f.views("player").some((row) => row.version.text === text));
  }
});

await runCase("resident-narration/catchup-dialogue-perspectives", () => {
  const f = fixture();
  const capture = captureResidentNarration(f.state, f.opportunity, true);
  const before = structuredClone(f.state);
  const first = f.ordinary.encounter.lines[0]!;
  for (const lines of [[first], [first, { ...first, id: "again", text: "Still there?" }]]) {
    const oneVoice = { ...f.ordinary, encounter: { ...f.ordinary.encounter, lines } };
    const accept = (source: typeof capture) =>
      acceptResidentNarration(f.state, source, oneVoice, memoryHash(oneVoice), later);
    assert.throws(() => accept(capture), UnsubstantiatedEncounter);
    assert.throws(() => accept(f.capture()), /encounter needs a visible deed or two actual speakers/);
    assert.deepEqual(f.state, before, "A rejected greeting cannot create a meeting or a witness memory.");
  }
  const deed = {
    ...f.ordinary,
    encounter: {
      ...f.ordinary.encounter,
      lines: [{ id: "wave", kind: "narration", actors: ["leo"], text: "Leo waves to Mara." }],
    },
  };
  const seen = acceptResidentNarration(structuredClone(f.state), capture, deed, memoryHash(deed), later);
  assert(!seen.held && seen.episode, "One visible action can stand alone.");
  const reply = {
    ...f.ordinary,
    keep: [
      { id: "mara-memory", for: ["mara"], text: "I was glad he answered.", class: "perspective", source: ["answer"] },
      {
        id: "leo-memory",
        for: ["leo"],
        text: "I was surprised by her question.",
        class: "perspective",
        source: ["hello"],
      },
    ],
  };
  const saved = structuredClone(reply);
  const digest = memoryHash(reply);
  const annotated = {
    ...reply,
    keep: [
      { ...reply.keep[0], about: ["leo"], relationship: true, source: ["unheard"], independent: true },
      { ...reply.keep[1], source: ["unheard"] },
    ],
  };
  const heldState = structuredClone(f.state);
  for (const must of [["mara-memory"], ["leo-memory"]]) {
    const required = { ...annotated, requires: must };
    assert(acceptResidentNarration(heldState, capture, required, memoryHash(required), later).held);
    assert.deepEqual(heldState.episodes, f.state.episodes);
  }
  for (const current of [false, true]) {
    const f = fixture();
    const withScore = {
      ...reply,
      keep: [{ ...reply.keep[0], about: ["leo"], current, relationship: true }],
    };
    const applied = acceptResidentNarration(f.state, capture, withScore, memoryHash(withScore), later);
    assert(!applied.held && applied.episode);
    assert.equal(applied.episode.continuityVersionIds.length, Number(current));
    assert.equal(applied.rejected.length, current ? 0 : 1);
    f.cold();
    const stored = f.views("mara").find(({ version }) => version.id === applied.episode!.continuityVersionIds[0]);
    assert.equal(!!stored?.version.relationship, current);
  }
  const witness = fixture();
  const settled = acceptResidentNarration(witness.state, capture, annotated, memoryHash(annotated), later);
  assert(!settled.held && settled.episode, JSON.stringify(settled.rejected));
  assert.equal(settled.episode.segments.length, 2);
  assert.equal(settled.episode.continuityVersionIds.length, 0);
  assert.equal(settled.rejected.length, 2);
  witness.cold();
  assert(acceptResidentNarration(witness.state, capture, annotated, memoryHash(annotated), later).replayed);
  for (const fields of [{ for: ["player"] }, { for: ["mara", "leo"] }, { source: ["older-episode"] }]) {
    const invalid = { ...reply, keep: [{ ...reply.keep[0], ...fields }, reply.keep[1]] };
    const unchanged = structuredClone(f.state);
    const result = acceptResidentNarration(
      unchanged,
      capture,
      { ...invalid, requires: ["mara-memory"] },
      memoryHash(invalid),
      later,
    );
    assert(result.held);
    assert.deepEqual(unchanged.continuity, f.state.continuity);
    assert.deepEqual(unchanged.episodes, f.state.episodes);
  }
  const result = acceptResidentNarration(f.state, capture, reply, digest, later);
  assert(!result.held && result.episode, JSON.stringify(result.rejected));
  assert.deepEqual(reply, saved);
  assert.equal(result.episode.continuityVersionIds.length, 2);
  assert(acceptResidentNarration(f.state, capture, saved, digest, later).replayed);
  f.cold();
  for (const [index, row] of reply.keep.entries()) {
    const owner = row.for[0];
    const other = reply.keep[1 - index].for[0];
    const memory = f.views(owner).find(({ version }) => version.text === row.text);
    assert(memory);
    const speech = memory.version.sources.find(({ kind }) => kind === "speech");
    assert.equal(speech?.actorId, other);
    assert.deepEqual(
      speech?.perceptions.map(({ actorId, channel }) => [actorId, channel]),
      [[owner, "words"]],
    );
    assert(!f.views(other).some(({ version }) => version.text === row.text));
    assert(!f.views("player").some(({ version }) => version.text === row.text));
  }
});

await runCase("resident-narration/venue-outing", () => {
  for (const source of [["hello", "answer"], ["hello"]]) {
    const f = fixture();
    f.state.venues.push(venueFixture({ id: "orchard", name: "The Orchard", category: "public" }));
    const capture = f.capture();
    const reply = {
      ...f.ordinary,
      encounter: {
        ...f.ordinary.encounter,
        lines: [
          { id: "hello", speakerId: "mara", text: "I want to pick the early apples. Come with me?" },
          { id: "answer", speakerId: "leo", text: "Get the basket. I'll race you there." },
        ],
      },
      commands: [
        {
          id: "journey",
          at: "answer",
          type: "venue.trip",
          venue: "orchard",
          actors: ["mara", "leo"],
          source,
          independent: true,
        },
      ],
    };
    const result = acceptResidentNarration(f.state, capture, reply, memoryHash(reply), later);
    if (source.length === 1) {
      assert(result.held, "a trip missing a traveler's independent consent holds the whole encounter");
      assert(!f.state.residentPlans.outings);
    } else {
      assert(!result.held, JSON.stringify(result.rejected));
      const accepted = result.episode?.commandReceipts.find((row) => row.outing);
      assert(accepted);
      assert.deepEqual(accepted.witnesses, ["mara", "leo"]);
      f.cold();
      for (const id of ["mara", "leo"]) {
        assert.equal(f.state.residentPlans.outings?.[id].venueId, "orchard");
        assert(
          f.views(id).some((v) => v.version.text === accepted.text),
          "travelers recall arriving after a cold read",
        );
      }
      assert(!f.views("player").some((v) => v.version.text === accepted.text));
    }
  }
});
