import {
  applyRelationshipRepair,
  relationshipRepairRecords,
} from "../packages/villages/src/server/domain/rules/repair-relationships.js";
// Test cases: relationships/repair-baseline, relationships/player-snapshot, relationships/scoring, relationships/archived-perspective, relationships/daily-pacing, relationships/romantic-interest, relationships/answer-cadence, relationships/behavior-context, relationships/shared-terms, relationships/common-protection, relationships/identity-labels, relationships/native-access, relationships/access-calendar, relationships/pure-reads
import assert from "node:assert/strict";
import { runCase } from "../scripts/test-cases.mjs";
import { defaultVillageState } from "../packages/villages/src/server/domain/decoding/village-codec.js";
import type { VillageState } from "../packages/villages/src/server/domain/models/world.js";
import type { ContinuityWrite } from "../packages/villages/src/server/domain/models/continuity-model.js";
import type { AcceptedEpisode } from "../packages/villages/src/server/domain/models/episode-model.js";
import { continuityActor, relationshipActors } from "../packages/villages/src/server/domain/rules/continuity-actors.js";
import { captureContinuityContext } from "../packages/villages/src/server/domain/rules/continuity-context.js";
import { continuityCaptureSchema } from "../packages/villages/src/server/domain/decoding/continuity-context-codec.js";
import {
  applyContinuityWrite,
  continuityHolderKey,
  continuitySelfSource,
  continuityViews,
} from "../packages/villages/src/server/domain/rules/continuity.js";
import { readAcceptedEpisode } from "../packages/villages/src/server/domain/decoding/episode-codec.js";
import { appendEpisode } from "../packages/villages/src/server/domain/rules/episodes.js";
import { episodeSpeechEvidence } from "../packages/villages/src/server/domain/rules/episode-sources.js";
import { prepareContinuityKeep } from "../packages/villages/src/server/domain/rules/narration-keep.js";
import { memoryHash } from "../packages/villages/src/server/domain/rules/memory-integrity.js";
import {
  continuityRelationships,
  inspectContinuityRelationships,
  continuityMemoryLibrary,
  inspectContinuityMemory,
  changeContinuityMemory,
} from "../packages/villages/src/server/domain/rules/continuity-library.js";
import { createRelationships } from "../packages/villages/src/server/features/residents/relationship-service.js";
import {
  encodeContinuityPages,
  decodeContinuityPagesSync,
} from "../packages/villages/src/server/adapters/storage/continuity-pages.js";
import { retainNativeFact } from "../packages/villages/src/server/domain/rules/native-continuity.js";
import { applyAccessCommand, readAccessCommand } from "../packages/villages/src/server/domain/rules/venue-access.js";
import { venueFixture } from "./helpers/venues.fixture.js";
const at = "2026-11-09T12:00:00.000Z";
function fixture() {
  const state = { ...defaultVillageState(), seed: "world", setupAt: at };
  state.villagers = ["mara", "leo"].map((id) => ({
    characterId: id,
    incarnation: "one",
    cardSnapshot: { name: id === "mara" ? "Mara" : "Leo" },
  })) as VillageState["villagers"];
  const actor = (id: string) => continuityActor(state, id)!;
  function keep(
    write: Omit<ContinuityWrite, "sourceIds">,
    speaker = "mara",
    act?: "offer" | "accept",
    admittedRevision = state.continuity.revision,
    moment = at,
    earlierId?: string,
  ) {
    const id = write.id,
      content = write.relationship ? "Come by tomorrow." : (write.text ?? "I agree to those exact terms."),
      before = state.continuity;
    const actors = [
      ...new Map(
        [...write.holders.filter((holder) => holder.kind === "actor"), actor(speaker)].map((holder) => [
          holder.id,
          holder,
        ]),
      ).values(),
    ];
    const episode: AcceptedEpisode = {
      format: 1,
      id,
      seed: state.seed,
      sceneId: "scene-" + id,
      submissionId: "turn-" + id,
      operationId: id,
      capturedAt: moment,
      acceptedAt: moment,
      responseDigest: memoryHash(id),
      admittedContinuityRevision: admittedRevision,
      privateInput: "",
      actors: actors.map(({ id, incarnation }) => ({ id, incarnation, zoneId: "parlor" })),
      segments: [
        {
          id: "line-" + id,
          role: "assistant",
          speakerId: speaker,
          name: actor(speaker).id,
          content,
          at: moment,
          kind: "dialogue",
          zoneId: "parlor",
          heardBy: actors.map((actor) => actor.id),
        },
      ],
      grounding: [],
      continuityVersionIds: [],
      offered: [],
      commandReceipts: [],
      dependencies: {},
    };
    const source = { ...episodeSpeechEvidence(episode, episode.segments[0].id)!, ...(act ? { act } : {}) };
    const earlier = earlierId ? state.episodes.records.find((episode) => episode.id === earlierId)! : undefined;
    const historical = earlier ? { prior: earlier.grounding[0] } : {};
    const self =
      write.relationship && write.owner && write.holders.length === 1
        ? continuitySelfSource(
            { seed: state.seed, episodeId: id, operationId: id },
            {
              holder: write.owner,
              writeId: write.id,
              text: write.text!,
              class: "perspective",
            },
          )
        : undefined;
    episode.grounding = self ? [source, self] : [source];
    const admission = {
      seed: state.seed,
      operationId: id,
      episodeId: id,
      at: moment,
      actors: episode.actors,
      relationshipActors: relationshipActors(state),
      ...(earlier ? { sourceActors: { [earlier.id]: earlier.actors } } : {}),
      continuityRevision: admittedRevision,
      subjects: [actor("player"), ...state.villagers.map((person) => actor(person.characterId))],
      sources: [source],
      supplied: [
        ...(write.target ? [write.target] : []),
        ...(write.parentId
          ? [
              target(
                write.parentId,
                write.holders.filter((holder) => holder.kind === "actor").map((holder) => holder.id),
              ),
            ]
          : []),
      ],
      protectedRoots: [],
    };
    const prepared =
      write.relationship &&
      prepareContinuityKeep(
        {
          id: write.id,
          class: write.class,
          owner: write.owner?.id,
          for: write.holders.map((holder) => (holder.kind === "actor" ? holder.id : "room")),
          text: write.text,
          about: write.about?.map((subject) => subject.id),
          current: write.current,
          relationship: write.relationship,
          source: self ? ["reply", "self"] : earlier ? ["reply", "h:1"] : ["reply"],
        },
        0,
        before,
        admission,
        {
          ...admission,
          actors,
          bindSource: (ref) => (ref === "self" ? self! : ref === "h:1" ? historical.prior! : source),
        },
      );
    state.continuity = applyContinuityWrite(
      before,
      prepared ? prepared.write : { ...write, sourceIds: [source.id] },
      prepared ? prepared.admission : admission,
    );
    episode.continuityVersionIds = state.continuity.versions.slice(before.versions.length).map((version) => version.id);
    state.episodes = appendEpisode(state.episodes, episode, state.seed);
    return state.continuity.records.find((record) => record.id === state.continuity.versions.at(-1)!.rootId)!;
  }
  const target = (id: string, ids: string[]) => {
    const record = state.continuity.records.find((record) => record.id === id)!;
    return {
      id,
      recordRevision: record.revision,
      heads: Object.fromEntries(
        ids.map((id) => {
          const key = continuityHolderKey(actor(id));
          return [key, record.heads[key]?.revision ?? 0];
        }),
      ),
    };
  };
  function cold() {
    const scope = "a".repeat(32),
      encoded = encodeContinuityPages(
        {
          continuity: state.continuity,
          episodes: state.episodes,
          worldPlaces: state.worldPlaces,
          mailbox: state.mailbox,
        },
        scope,
      );
    Object.assign(
      state,
      decodeContinuityPagesSync(encoded.manifest, scope, state.seed, (id) => encoded.pages.get(id) ?? null).value,
    );
  }
  return { state, actor, keep, target, cold, profiles: () => continuityRelationships(state, at) };
}

await runCase("relationships/behavior-context", () => {
  const f = fixture();
  applyRelationshipRepair(
    f.state,
    "mara",
    "player",
    {
      operationId: "initial",
      recordId: "",
      action: "correct",
      values: { perspective: "I am drawn to their curiosity." },
      knowers: [],
      expectedRecord: "",
    },
    at,
  );
  for (const [owner, subject, view] of [
    ["mara", "leo", "I want to see him again."],
    ["leo", "mara", "I do not trust her."],
  ] as const)
    f.keep(
      {
        id: owner + "-" + subject,
        holders: [f.actor(owner)],
        owner: f.actor(owner),
        class: "perspective",
        about: [f.actor(subject)],
        text: view,
        current: true,
        relationship: true,
      },
      subject,
    );
  const capture = (ids: string[]) => continuityCaptureSchema.parse(captureContinuityContext(f.state, ids, "", at));
  assert.deepEqual(capture(["player", "mara"]).prompt.relationships, [
    { for: "mara", about: "player", perspective: "I am drawn to their curiosity." },
  ]);
  const residents = capture(["player", "mara", "leo"]);
  assert.deepEqual(residents.prompt.relationships, [
    { for: "mara", about: "player", perspective: "I am drawn to their curiosity." },
    { for: "mara", about: "leo", perspective: "I want to see him again." },
    { for: "leo", about: "mara", perspective: "I do not trust her." },
  ]);
  f.state.villagers[0].incarnation = "replacement";
  assert.equal(capture(["player", "mara", "leo"]).prompt.relationships, undefined);
  assert.equal(continuityCaptureSchema.parse(residents).prompt.relationships?.length, 3);
});

await runCase("relationships/player-snapshot", () => {
  const f = fixture();
  const root = f.keep({
    id: "shared",
    holders: [f.actor("player"), f.actor("mara")],
    owner: f.actor("mara"),
    class: "perspective",
    about: [f.actor("player")],
    text: "Mara enjoys our conversations but has not promised friendship.",
    current: true,
  });
  const before = f.profiles();
  assert.equal(before[0].entries[0].text, f.state.continuity.versions[0].text);
  f.keep({
    id: "private-change",
    holders: [f.actor("mara")],
    target: f.target(root.id, ["mara"]),
    text: "PRIVATE: Mara now doubts the player.",
  });
  f.cold();
  assert.deepEqual(f.profiles(), before, "private changes cannot update a learned snapshot, revision or count");
  assert.equal(inspectContinuityRelationships(f.state, "mara", at)[0].text, "PRIVATE: Mara now doubts the player.");
  assert.deepEqual(
    f.profiles()[0].entries[0].knownBy.map((person) => person.id),
    ["player"],
  );
});
const privately = (f: ReturnType<typeof fixture>, id: string, text: string) => ({
  id,
  owner: f.actor("mara"),
  holders: [f.actor("mara")],
  about: [f.actor("leo")],
  class: "perspective" as const,
  current: true,
  relationship: true as const,
  text,
});
const viewOfLeo = (f: ReturnType<typeof fixture>) =>
  captureContinuityContext(f.state, ["mara", "leo"], "", at).prompt.relationships?.find((x) => x.for === "mara")
    ?.perspective;
await runCase("relationships/archived-perspective", () => {
  const f = fixture();
  const root = f.keep({
    id: "past",
    holders: [f.actor("mara"), f.actor("player")],
    owner: f.actor("mara"),
    class: "perspective",
    about: [f.actor("player")],
    text: "He waited for me.",
    current: true,
  });
  const archived = structuredClone(f.state.continuity);
  const row = archived.versions.find((v) => v.id === root.heads[continuityHolderKey(f.actor("mara"))].versionId)!;
  const day = { date: at.slice(0, 10), start: 1, gained: 2, lost: 0, breach: 0 };
  Object.assign(row, {
    relationshipScore: 3,
    relationshipDay: day,
    relationshipAnswer: "Private older answer",
    relationshipAnswerScore: 3,
  });
  f.state.continuity = archived;
  f.cold();
  assert.deepEqual(f.state.continuity.versions, archived.versions);
  const view = continuityViews(f.state.continuity, f.actor("mara"), at, new Set());
  assert(view.some((v) => v.version.text === row.text));
  assert.doesNotMatch(
    JSON.stringify([view, f.profiles(), captureContinuityContext(f.state, ["mara", "leo"], "", at).prompt]),
    /relationshipScore|relationshipAnswer|Private older answer/,
  );
  assert.equal(captureContinuityContext(f.state, ["mara"], "", at).prompt.relationships?.length ?? 0, 0);
  for (const changed of [
    { about: [{ id: "leo", incarnation: "one" }] },
    { romanticInterest: 10 },
    { relationshipScore: 4 },
    { relationship: true },
    { relationshipDay: undefined },
    { romanticInterest: 21 },
    { relationshipAnswer: "bad\nanswer" },
    { unknownHistory: true },
  ]) {
    f.state.continuity = structuredClone(archived);
    Object.assign(
      f.state.continuity.versions.find((v) => v.id === row.id)!,
      changed,
    );
    assert.throws(() => f.cold());
  }
  f.state.continuity = structuredClone(archived);
  const inspection = inspectContinuityMemory(f.state, root.id, "mara", true, at);
  f.state.continuity = changeContinuityMemory(
    f.state,
    root.id,
    {
      operationId: "edit-archive",
      seed: f.state.seed,
      target: inspection.target!,
      knowers: ["mara"],
      text: "He waited nearby.",
    },
    "repair",
    at,
  );
  f.cold();
  assert.doesNotMatch(JSON.stringify(f.state.continuity.versions.at(-1)), /relationshipScore|relationshipAnswer/);
  const id = "relationship-" + at.slice(0, 10);
  const episodeId = "resident-" + memoryHash([f.state.seed, id]).slice(0, 32);
  const previous = {
    format: 1,
    id: episodeId,
    operationId: episodeId,
    submissionId: id,
    seed: f.state.seed,
    capturedAt: at,
    acceptedAt: at,
    responseDigest: memoryHash(id),
    admittedContinuityRevision: 0,
    privateInput: "",
    actors: [{ id: "mara", incarnation: "one", zoneId: "native" }],
    segments: [],
    grounding: [],
    continuityVersionIds: [],
    offered: [],
    commandReceipts: [],
    dependencies: {},
    opportunity: { id, kind: "relationship", venueId: "", zoneId: "native" },
  };
  assert.deepEqual(readAcceptedEpisode(previous, f.state.seed).opportunity, previous.opportunity);
  for (const extra of [{ segments: [{}] }, { offered: [{ holder: f.actor("mara"), ids: [] }] }])
    assert.throws(() => readAcceptedEpisode({ ...previous, ...extra }, f.state.seed), /native resident opportunity/);

  assert.throws(
    () => readAcceptedEpisode({ ...previous, sceneId: "not-a-scene" }, f.state.seed),
    /native resident opportunity/,
  );
  assert.throws(
    () =>
      readAcceptedEpisode(
        { ...previous, actors: [{ id: "player", incarnation: "one", zoneId: "native" }] },
        f.state.seed,
      ),
    /native resident opportunity/,
  );
});
await runCase("relationships/scoring", () => {
  const f = fixture();
  const first = privately(f, "first", "I miss him and still distrust him.");
  const root = f.keep(first, "leo");
  f.cold();
  assert.equal(viewOfLeo(f), first.text);
  assert(!JSON.stringify(f.profiles()).includes(first.text));
  assert(!JSON.stringify(captureContinuityContext(f.state, ["leo"], "", at)).includes(first.text));
  const inspection = inspectContinuityMemory(f.state, root.id, "mara", true, at);
  const corrected = "I still miss him, but I can rely on him now.";
  f.state.continuity = changeContinuityMemory(
    f.state,
    root.id,
    { operationId: "correct-view", seed: f.state.seed, target: inspection.target!, knowers: ["mara"], text: corrected },
    "repair",
    at,
  );
  f.cold();
  assert.equal(viewOfLeo(f), corrected);
  assert(!JSON.stringify(captureContinuityContext(f.state, ["mara", "leo"], "", at).prompt).includes(first.text));
});
await runCase("relationships/daily-pacing", () => {
  const f = fixture(),
    revision = f.state.continuity.revision;
  f.keep(privately(f, "first", "I trust him."), "leo");
  const update = privately(f, "second", "I trusted him once. I'll keep my distance.");
  assert.throws(() => f.keep(update, "leo", undefined, revision), /changed since admission/);
  f.keep(update, "leo");
  f.cold();
  assert.equal(viewOfLeo(f), update.text);
  assert.equal(f.state.continuity.versions.filter((v) => v.relationship).length, 2);
});
await runCase("relationships/romantic-interest", () => {
  const f = fixture();
  const update = privately(f, "first", "I would ask him out if I knew where I stood.");
  f.keep(update, "leo");
  assert(!f.profiles().some((p) => p.dating));
  assert.equal(captureContinuityContext(f.state, ["mara", "leo"], "", at).prompt.relationships?.length, 1);
});
await runCase("relationships/answer-cadence", () => {
  const f = fixture(),
    write = privately(f, "first", "Something changed.");
  assert.throws(() => f.keep(write, "mara"));
  assert.throws(() => f.keep({ ...write, holders: [f.actor("player")], owner: f.actor("player") }, "leo"));
  assert.throws(() => f.keep({ ...write, holders: [f.actor("mara"), f.actor("leo")] }, "leo"));
  assert.throws(() => f.keep({ ...write, text: "X".repeat(641) }, "leo"));
  assert.equal(viewOfLeo(f), undefined);
});
await runCase("relationships/shared-terms", () => {
  const f = fixture(),
    terms =
      "Mara and Leo will visit the fair only if Delia comes, the path is open, and nobody has a work commitment. 🌿";
  const root = f.keep(
    {
      id: "offer",
      holders: [f.actor("player"), f.actor("mara"), f.actor("leo")],
      class: "commitment",
      text: terms,
      offer: { proposer: "mara", participants: ["mara", "leo"] },
    },
    "mara",
    "offer",
  );
  f.keep(
    {
      id: "accept",
      holders: [f.actor("leo"), f.actor("mara")],
      target: f.target(root.id, ["mara", "leo"]),
      accept: "leo",
    },
    "leo",
    "accept",
  );
  f.cold();
  const publicEntry = f.profiles()[0].entries[0];
  assert.equal(publicEntry.text, terms);
  assert.equal(publicEntry.offer?.state, "offered", "the notebook cannot see an unheard later acceptance");
  assert.equal(inspectContinuityRelationships(f.state, "mara", at)[0].offer?.state, "accepted");
  const motive = f.keep({
    id: "motive",
    holders: [f.actor("mara")],
    owner: f.actor("mara"),
    class: "motivation",
    text: "PRIVATE: Mara wants to make time for Leo.",
    current: true,
  });
  const facet = f.keep({
    id: "boundary",
    holders: [f.actor("mara")],
    parentId: motive.id,
    class: "perspective",
    facet: "boundary",
    about: [f.actor("leo")],
    text: "Mara will not pressure Leo to cancel work.",
    current: true,
  });
  assert(!f.profiles().some((profile) => profile.entries.some((entry) => [motive.id, facet.id].includes(entry.id))));
  assert.equal(
    inspectContinuityRelationships(f.state, "mara", at).find((entry) => entry.id === facet.id)?.parentId,
    motive.id,
  );
});
await runCase("relationships/common-protection", () => {
  const f = fixture(),
    root = f.keep({
      id: "concern",
      holders: [f.actor("player"), f.actor("mara")],
      owner: f.actor("mara"),
      class: "perspective",
      text: "Mara worries the player is leaving.",
      current: true,
    });
  const before = f.profiles();
  let inspection = inspectContinuityMemory(f.state, root.id, "mara", true, at);
  f.state.continuity = changeContinuityMemory(
    f.state,
    root.id,
    {
      operationId: "correct",
      seed: f.state.seed,
      target: inspection.target!,
      knowers: ["mara"],
      text: "Mara understands that the trip is temporary.",
    },
    "repair",
    at,
  );
  f.cold();
  const corrected = inspectContinuityRelationships(f.state, "mara", at)[0];
  assert.equal(corrected.text, "Mara understands that the trip is temporary.");
  assert.deepEqual(corrected.support, []);
  assert.deepEqual(f.profiles(), before);
  assert.equal(
    continuityMemoryLibrary(f.state, { inspection: true, characterId: "mara" }, at).entries[0].kind,
    "perspective",
    "common Inspect exposes mental entries to existing Correct/Forget controls",
  );
  inspection = inspectContinuityMemory(f.state, root.id, "player", true, at);
  f.state.continuity = changeContinuityMemory(
    f.state,
    root.id,
    { operationId: "forget-player", seed: f.state.seed, target: inspection.target!, knowers: ["player"] },
    "forget",
    at,
  );
  assert.deepEqual(f.profiles()[0].entries, []);
});
await runCase("relationships/identity-labels", () => {
  const f = fixture();
  const root = f.keep({
    id: "old-friendship",
    holders: [f.actor("player"), f.actor("mara")],
    owner: f.actor("mara"),
    class: "perspective",
    about: [f.actor("leo")],
    text: "Mara considers Leo a friend, though they disagree about work.",
    current: true,
  });
  f.state.villagers[0].incarnation = "replacement";
  f.state.villagers[0].cardSnapshot.name = "New Mara";
  assert.deepEqual(f.profiles()[0].entries, []);
  assert.equal(f.profiles()[1].entries[0].owner?.name, "Former resident");
  assert.equal(
    inspectContinuityMemory(f.state, root.id, "player", false, at).knowers[0].support[0].speaker?.name,
    "Former resident",
  );
  assert.deepEqual(inspectContinuityRelationships(f.state, "mara", at), []);
  f.state.villagers[1].incarnation = "replacement";
  assert.deepEqual(f.profiles()[1].entries, [], "old subject bindings cannot attach notes to a replacement");
});
await runCase("relationships/native-access", () => {
  const f = fixture(),
    venue = venueFixture({ id: "home", residentIds: ["mara"] });
  venue.access!.managerIds = ["mara"];
  const zone = venue.zones!.find((zone) => zone.kind !== "exterior")!;
  zone.seen = true;
  f.state.venues = [venue];
  const grant = "native-invitation";
  applyAccessCommand(
    venue,
    readAccessCommand({
      operationId: grant,
      expectedRevision: venue.access!.revision,
      zoneId: zone.id,
      action: "invite",
      visitorId: "player",
      duration: "standing",
      accompanied: false,
      outsideHours: true,
    }),
    "mara",
    at,
    ["player", "mara"],
    ["invitation"],
  );
  assert.deepEqual(f.profiles()[0].access, [], "unlearned permissions cannot expose a remote Zone");
  retainNativeFact(
    f.state,
    {
      id: grant,
      kind: "access",
      targetId: venue.id,
      revision: venue.access!.revision,
      text: "Mara gave the player standing permission.",
      witnesses: ["player", "mara"],
    },
    at,
  );
  f.cold();
  assert.equal(f.profiles()[0].access[0]?.zoneId, zone.id);
  assert.equal(f.profiles()[0].access[0]?.active, true);
  zone.preparation = { status: "pending" };
  assert.equal(f.profiles()[0].access[0]?.active, false);
  delete zone.preparation;
  f.state.villagers[0].incarnation = "replacement";
  assert.deepEqual(f.profiles()[0].access, [], "a replacement does not inherit the old issuer's invitation");
});
await runCase("relationships/access-calendar", () => {
  const previous = process.env.TZ;
  try {
    process.env.TZ = "UTC";
    assert.equal(new Date(at).getHours(), 12);
    for (const open of [false, true]) {
      const f = fixture(),
        venue = venueFixture({ id: "home", residentIds: ["mara"] }),
        zone = venue.zones!.find((zone) => zone.kind !== "exterior")!,
        grant = "calendar-invitation";
      f.state.timeZone = "America/Los_Angeles";
      f.state.venues = [venue];
      venue.occupancy.playerHome = false;
      venue.access!.managerIds = ["mara"];
      zone.seen = true;
      zone.access = {
        ...zone.access!,
        mode: "permission-required",
        managerIds: ["mara"],
        memberIds: [],
        memberRoles: [],
        visitorHours: [{ days: ["Monday"], start: open ? "03:00" : "11:00", end: open ? "05:00" : "13:00" }],
      };
      applyAccessCommand(
        venue,
        readAccessCommand({
          operationId: grant,
          expectedRevision: venue.access!.revision,
          zoneId: zone.id,
          action: "invite",
          visitorId: "player",
          duration: "standing",
          accompanied: false,
          outsideHours: false,
        }),
        "mara",
        at,
        ["player", "mara"],
        ["invitation"],
      );
      retainNativeFact(
        f.state,
        {
          id: grant,
          kind: "access",
          targetId: venue.id,
          revision: venue.access!.revision,
          text: "Mara granted standing permission during visitor hours.",
          witnesses: ["player", "mara"],
        },
        at,
      );
      f.cold();
      const before = structuredClone(venue.access);
      assert.equal(f.profiles()[0].access[0]?.active, open, "The People book uses Village-local visitor hours");
      assert.deepEqual(venue.access, before, "Reading availability cannot change the underlying invitation");
    }
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});
await runCase("relationships/pure-reads", async () => {
  const f = fixture();
  f.keep({
    id: "known",
    holders: [f.actor("player"), f.actor("mara")],
    owner: f.actor("mara"),
    class: "perspective",
    text: "Mara enjoys the player's company.",
  });
  for (const field of ["relationshipContext", "socialOutbox"])
    Object.defineProperty(f.state, field, {
      configurable: true,
      get() {
        throw new Error("retired state read");
      },
    });
  let clarified = 0;
  const service = createRelationships({
    readVillageState: async () => f.state,
    now: () => new Date(at),
    clarifyStartingTies: async () => {
      clarified++;
    },
    backgroundWorkSummaries: async () => [],
  } as any);
  const before = memoryHash([f.state.continuity, f.state.episodes, f.state.startingHistory]);
  await service.readRelationshipsView();
  const inspect = await service.readRelationshipsInspect();
  assert.equal(inspect.residents[0].entries[0].text, "Mara enjoys the player's company.");
  assert.equal(memoryHash([f.state.continuity, f.state.episodes, f.state.startingHistory]), before);
  await service.clarifyRelationships({ text: "An existing clarification" });
  assert.equal(clarified, 1);
});

await runCase("relationships/repair-baseline", () => {
  const f = fixture();
  const repair = (perspective: string, operationId: string) =>
    applyRelationshipRepair(
      f.state,
      "mara",
      "leo",
      { operationId, recordId: "", action: "correct", values: { perspective }, knowers: [], expectedRecord: "" },
      at,
    );
  const revision = f.state.continuity.revision;
  repair("I want to give him another chance.", "baseline-first");
  f.cold();
  assert.equal(viewOfLeo(f), "I want to give him another chance.");
  assert(relationshipRepairRecords(f.state, "mara").some((row) => row.fields[0]?.value === viewOfLeo(f)));
  const update = privately(f, "loss", "I feel guarded again.");
  assert.throws(() => f.keep(update, "leo", undefined, revision), /changed since admission/);
  f.keep(update, "leo");
  f.cold();
  assert.equal(viewOfLeo(f), update.text);
  repair("", "baseline-clear");
  f.cold();
  assert.equal(viewOfLeo(f), undefined);
  assert.throws(() => repair("x".repeat(641), "oversized"));
});
