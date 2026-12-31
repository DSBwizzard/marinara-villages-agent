// Test cases: mail-continuity/written-private, mail-continuity/read-terms, mail-continuity/written-consent, mail-continuity/read-no-consent, mail-continuity/stage-identity, mail-continuity/replacement-disclosure, mail-continuity/protection, mail-continuity/source-integrity, mail-continuity/scene-context, mail-continuity/accepted-replay, mail-continuity/authority-race, mail-continuity/optional-effects, mail-continuity/private-reader, mail-continuity/fitted-knowledge, mail-continuity/wish-proof
import assert from "node:assert/strict";
import { runCase } from "../scripts/test-cases.mjs";
import { defaultVillageState } from "../packages/villages/src/server/domain/decoding/village-codec.js";
import type { VillageState } from "../packages/villages/src/server/domain/models/world.js";
import type { AcceptedEpisode } from "../packages/villages/src/server/domain/models/episode-model.js";
import type {
  ContinuityTarget,
  ContinuityEvidence,
  ContinuityView,
} from "../packages/villages/src/server/domain/models/continuity-model.js";
import { continuityActor } from "../packages/villages/src/server/domain/rules/continuity-actors.js";
import {
  applyContinuityWrite,
  continuityHolderKey,
  continuityViews,
  continuityProtectionUnits,
  protectContinuity,
  continuityProtectionFingerprint,
  continuityKnowledge,
  continuitySourceUnit,
} from "../packages/villages/src/server/domain/rules/continuity.js";
import { acceptMailContinuity } from "../packages/villages/src/server/domain/rules/mail-continuity.js";
import {
  mailReceipt,
  mailEvidence,
  type MailIdentity,
} from "../packages/villages/src/server/domain/rules/mail-evidence.js";
import {
  appendEpisode,
  actorEpisodeView,
  gmEpisodeView,
} from "../packages/villages/src/server/domain/rules/episodes.js";
import {
  readAcceptedEpisode,
  episodeSourceGraph,
} from "../packages/villages/src/server/domain/decoding/episode-codec.js";
import { assertNarrationDecision } from "../packages/villages/src/server/domain/rules/narration-access.js";
import { memoryHash } from "../packages/villages/src/server/domain/rules/memory-integrity.js";
import {
  encodeContinuityPages,
  decodeContinuityPagesSync,
} from "../packages/villages/src/server/adapters/storage/continuity-pages.js";
import { coerceSession } from "../packages/villages/src/server/domain/decoding/scene-codec.js";
import {
  narrationContinuityContext,
  fittedNarrationReadset,
} from "../packages/villages/src/server/domain/rules/narration-context.js";
import { zoneEventScene } from "../packages/villages/src/server/domain/rules/zone-events.js";
import { captureSceneLayout } from "../packages/villages/src/server/domain/rules/scene-layout.js";
import { venueFixture } from "./helpers/venues.fixture.js";

import { captureContinuityContext } from "../packages/villages/src/server/domain/rules/continuity-context.js";
const at = "2026-11-09T12:00:00.000Z";
const terms =
  "Visit the fair together on Saturday only if Delia comes and the north path is open. Nobody must cancel work. 🌿";
function fixture() {
  const state = { ...defaultVillageState(), seed: "world", setupAt: at };
  state.villagers = [
    { characterId: "mara", incarnation: "one", cardSnapshot: { name: "Mara" } },
  ] as VillageState["villagers"];
  const player = continuityActor(state, "player")!,
    mara = continuityActor(state, "mara")!;
  const identity: MailIdentity = {
    id: "letter-one",
    at,
    from: { id: mara.id, incarnation: mara.incarnation },
    to: { id: player.id, incarnation: player.incarnation },
  };
  function target(id: string, holders = [mara, player]): ContinuityTarget {
    const record = state.continuity.records.find((record) => record.id === id)!;
    return {
      id,
      recordRevision: record.revision,
      heads: Object.fromEntries(
        holders
          .filter((holder) => record.heads[continuityHolderKey(holder)])
          .map((holder) => [continuityHolderKey(holder), record.heads[continuityHolderKey(holder)].revision]),
      ),
    };
  }
  function stage(
    mail: MailIdentity,
    text: string,
    phase: "written" | "read",
    raws: unknown[] = [],
    supplied: ContinuityTarget[] = [],
    act?: ContinuityEvidence["act"],
    fitted: ContinuityView[] = [],
    replyTo?: string,
  ) {
    const receipt = mailReceipt(state.seed, mail, text, phase),
      before = state.continuity;
    const actors = (phase === "written" ? [mail.from] : [mail.from, mail.to]).map((actor) => ({
      kind: "actor" as const,
      ...actor,
    }));
    const historical = Object.fromEntries(
        fitted.map((view, index) => ["h:" + index, continuityKnowledge(view, state.seed, receipt.id)]),
      ),
      provenance: Record<string, string[]> = {};
    for (const [index, view] of fitted.entries())
      (provenance[continuityHolderKey(view.holder)] ??= []).push(continuitySourceUnit(historical["h:" + index]));
    const admission = {
      seed: state.seed,
      operationId: receipt.id,
      episodeId: receipt.id,
      at,
      actors: actors.map(({ id, incarnation }) => ({ id, incarnation })),
      subjects: [player, mara],
      continuityRevision: before.revision,
      sources: [],
      supplied,
      protectedRoots: [],
      protectionFingerprint: continuityProtectionFingerprint(
        state.continuity,
        [mail.from, mail.to].map((party) => ({ kind: "actor", ...party })),
      ),
      provenance,
    };
    const publication = {
      setupAt: state.setupAt,
      mail,
      text,
      phase,
      requestId: mail.id,
      ...(replyTo && { replyTo }),
      admission,
      historical,
      keep: raws,
      offered: [],
      requires: [],
      responseDigest: memoryHash([receipt, raws]),
    };
    const result = acceptMailContinuity(state, publication, at);
    assert.equal(result.held, false, JSON.stringify(result.rejected));
    assert(result.episode);
    if (act) assert(result.episode.grounding.some((source) => source.act === act));
    return { episode: result.episode, receipt, publication };
  }
  const rows = (holder = player) =>
    continuityViews(
      state.continuity,
      holder,
      at,
      continuityProtectionUnits(state.continuity, holder, episodeSourceGraph(state.episodes.records, holder)),
    );
  function cold() {
    const scope = "a".repeat(32),
      packet = encodeContinuityPages(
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
      decodeContinuityPagesSync(packet.manifest, scope, state.seed, (id) => packet.pages.get(id) ?? null).value,
    );
  }
  return { state, identity, player, mara, stage, target, rows, cold };
}

await runCase("mail-continuity/written-private", () => {
  const f = fixture(),
    { episode } = f.stage(f.identity, terms, "written");
  assert.deepEqual(f.state.continuity.records, [], "routine letters need no fabricated Memory");
  assert.equal(gmEpisodeView(episode, f.state.continuity, [f.player], f.state.episodes), null);
  assert.equal(actorEpisodeView(episode, f.state.continuity, f.mara, f.state.episodes)?.letters[0].text, terms);
  assert.equal(actorEpisodeView(episode, f.state.continuity, f.player, f.state.episodes), null);
  f.cold();
  assert(!f.state.episodes.records[0].sceneId);
  assert.deepEqual(f.state.episodes.records[0].segments, []);
  const exact = " \n" + "🌿".repeat(1997) + "\n   ";
  assert.equal(exact.length, 4000);
  f.stage({ ...f.identity, id: "long-verbatim-letter" }, exact, "written");
  f.cold();
  assert.equal(
    actorEpisodeView(f.state.episodes.records[1], f.state.continuity, f.mara, f.state.episodes)?.letters[0].text,
    exact,
    "the maximum legal Unicode letter retains every original whitespace byte",
  );
});

await runCase("mail-continuity/read-terms", () => {
  const f = fixture();
  f.stage(
    f.identity,
    terms,
    "written",
    [
      {
        id: "offer",
        for: ["mara"],
        class: "commitment",
        text: terms,
        offer: { proposer: "mara", participants: ["mara", "player"] },
        source: ["letter"],
      },
    ],
    [],
    "offer",
  );
  const root = f.state.continuity.records[0];
  assert.deepEqual(f.rows(), []);
  f.stage(
    f.identity,
    terms,
    "read",
    [{ id: "learn", replace: root.id, for: ["player"], source: ["letter"] }],
    [f.target(root.id)],
  );
  f.cold();
  assert.equal(f.rows()[0].version.text, terms);
  assert.equal(f.rows()[0].offer?.state, "offered");
  const reply = captureContinuityContext(f.state, ["player", "mara"], terms, at, "correspondence");
  assert.deepEqual(
    reply.supplied.find((t) => t.id === root.id),
    f.target(root.id),
  );
  const source = f.rows()[0].offer!.contributions[0].sources[0];
  assert.equal(source.kind, "written");
  assert.equal(source.act, undefined, "reading old words does not forge a new canonical decision act");
  assert.equal(source.episodeId, f.state.episodes.records[1].id);
});

await runCase("mail-continuity/written-consent", () => {
  const f = fixture();
  f.stage(
    f.identity,
    terms,
    "written",
    [
      {
        id: "offer",
        for: ["mara"],
        class: "commitment",
        text: terms,
        offer: { proposer: "mara", participants: ["mara", "player"] },
        source: ["letter"],
      },
    ],
    [],
    "offer",
  );
  const root = f.state.continuity.records[0];
  f.stage(
    f.identity,
    terms,
    "read",
    [{ id: "learn", replace: root.id, for: ["player"], source: ["letter"] }],
    [f.target(root.id)],
  );
  const reply = { ...f.identity, id: "letter-two", from: f.identity.to, to: f.identity.from },
    text = "I accept those exact Saturday terms, including Delia and the open path.";
  const saved = f.stage(
    reply,
    text,
    "written",
    [{ id: "accept", replace: root.id, for: ["player"], accept: "player", source: ["letter"], independent: true }],
    [f.target(root.id)],
  );
  assert.match(saved.episode.rejectedEffects?.find((row) => row.id === "accept")?.reason ?? "", /player confirmation/);
  assert.equal(f.rows()[0].offer?.state, "offered");
  f.stage(reply, text, "read", []);
  f.cold();
  assert.equal(f.rows(f.mara)[0].offer?.state, "offered");
  assert.equal(f.rows(f.mara)[0].version.text, terms);
  assert.equal(f.state.continuity.records[0].offer!.events.length, 1, "reading cannot grant consent");
});

await runCase("mail-continuity/read-no-consent", () => {
  const f = fixture();
  f.stage(
    f.identity,
    terms,
    "written",
    [
      {
        id: "offer",
        for: ["mara"],
        class: "commitment",
        text: terms,
        offer: { proposer: "mara", participants: ["mara", "player"] },
        source: ["letter"],
      },
    ],
    [],
    "offer",
  );
  const root = f.state.continuity.records[0];
  f.stage(
    f.identity,
    terms,
    "read",
    [{ id: "learn", replace: root.id, for: ["player"], source: ["letter"] }],
    [f.target(root.id)],
  );
  const mail = { ...f.identity, id: "non-deciding-reply", from: f.identity.to, to: f.identity.from };
  const text = "I received your proposal and will consider it.";
  f.stage(mail, text, "written");
  const { receipt, episode } = f.stage(mail, text, "read");
  for (const act of ["accept", "refuse", "withdraw"] as const) {
    assert.throws(() => mailEvidence(episode.id, f.state.seed, receipt, act), /cannot create a decision/);
    const source = {
      ...mailEvidence(episode.id, f.state.seed, receipt),
      id: "mail-source-" + memoryHash([episode.id, receipt.id, act]).slice(0, 32),
      act,
    };
    assert.throws(
      () => readAcceptedEpisode({ ...episode, grounding: [source] }, f.state.seed),
      /cannot create a decision/,
    );
    const target = f.target(root.id);
    assert.throws(
      () =>
        applyContinuityWrite(
          f.state.continuity,
          {
            id: "forged-" + act,
            holders: [f.player],
            target,
            sourceIds: [source.id],
            ...(act === "accept"
              ? { accept: "player" }
              : { closeOffer: { by: "player", reason: act === "refuse" ? "refused" : "withdrawn" } }),
          },
          {
            seed: f.state.seed,
            operationId: episode.id,
            episodeId: episode.id,
            at,
            actors: [f.mara, f.player],
            supplied: [target],
            protectedRoots: [],
            sources: [source],
          },
        ),
      /actual deciding speech/,
    );
  }
  assert.equal(f.state.continuity.records[0].offer!.events.length, 1);
  f.cold();
});

await runCase("mail-continuity/stage-identity", () => {
  const f = fixture(),
    { episode } = f.stage(f.identity, terms, "written");
  const structural = mailReceipt(f.state.seed, { ...f.identity, from: f.mara, to: f.player }, terms, "written");
  assert.deepEqual(structural, episode.commandReceipts[0], "actor holders are normalized at the receipt boundary");
  for (const changed of [
    { mail: f.identity, text: "Different terms" },
    { mail: { ...f.identity, from: { ...f.identity.from, incarnation: "replacement" } }, text: terms },
    { mail: { ...f.identity, to: { ...f.identity.to, incarnation: "replacement-player" } }, text: terms },
  ]) {
    const receipt = mailReceipt(f.state.seed, changed.mail, changed.text, "written");
    const conflicting = {
      ...episode,
      id: receipt.id,
      operationId: receipt.id,
      submissionId: receipt.id,
      commandReceipts: [receipt],
      actors: [{ ...receipt.mail!.from, zoneId: "native" }],
      holderDependencies: {},
    };
    assert.throws(() => appendEpisode(f.state.episodes, conflicting, f.state.seed), /message identity changed/);
  }
  const read = f.stage(f.identity, terms, "read").episode;
  assert.equal(appendEpisode(f.state.episodes, read, f.state.seed), f.state.episodes, "exact read replay is inert");
  assert.throws(
    () =>
      appendEpisode(
        f.state.episodes,
        {
          ...read,
          id: "another-read",
          operationId: "another-read",
          submissionId: "another-read",
        },
        f.state.seed,
      ),
    /canonical episode identity/,
  );
  f.cold();
});

await runCase("mail-continuity/replacement-disclosure", () => {
  const f = fixture();
  f.stage(
    f.identity,
    terms,
    "written",
    [
      {
        id: "offer",
        for: ["mara"],
        class: "commitment",
        text: terms,
        offer: { proposer: "mara", participants: ["mara", "player"] },
        source: ["letter"],
      },
    ],
    [],
    "offer",
  );
  const root = f.state.continuity.records[0];
  f.stage(
    f.identity,
    terms,
    "read",
    [{ id: "learn", replace: root.id, for: ["player"], source: ["letter"] }],
    [f.target(root.id)],
  );
  f.state.villagers[0].incarnation = "replacement";
  const replacement = continuityActor(f.state, "mara")!,
    mail = {
      ...f.identity,
      id: "report-to-replacement",
      from: f.identity.to,
      to: { id: replacement.id, incarnation: replacement.incarnation },
    };
  const report = "The former Mara once offered a Saturday fair visit with these conditions: " + terms;
  f.stage(mail, report, "written");
  const supplied = f.target(root.id),
    target = { ...supplied, heads: { ...supplied.heads, [continuityHolderKey(replacement)]: 0 } };
  f.stage(mail, report, "read", [{ id: "learn", replace: root.id, for: ["mara"], source: ["letter"] }], [target]);
  assert.equal(f.rows(replacement)[0].version.text, terms);
  assert.deepEqual(
    f.rows(replacement)[0].offer?.contributions,
    [],
    "a fresh disclosure does not inherit a predecessor's words",
  );
  assert.equal(f.rows(f.mara)[0].offer?.contributions[0].by, "mara", "the original author retains her own evidence");
  f.cold();
});

await runCase("mail-continuity/protection", () => {
  const f = fixture();
  f.stage(f.identity, terms, "written");
  const { episode } = f.stage(f.identity, terms, "read", [
    {
      id: "learn",
      for: ["player"],
      class: "information",
      text: "Mara wrote that the fair visit depends on Delia and the path.",
      source: ["letter"],
    },
  ]);
  const root = f.state.continuity.records[0];
  f.state.continuity = protectContinuity(f.state.continuity, f.target(root.id), [f.player], "forget-letter", at, {
    forget: true,
  });
  f.cold();
  assert.deepEqual(actorEpisodeView(episode, f.state.continuity, f.player, f.state.episodes)?.letters, []);
  assert.equal(gmEpisodeView(episode, f.state.continuity, [f.player], f.state.episodes), null);
  assert.deepEqual(f.rows(), []);
});

await runCase("mail-continuity/accepted-replay", () => {
  const f = fixture(),
    { publication } = f.stage(f.identity, terms, "written", [
      {
        id: "remember",
        for: ["mara"],
        class: "information",
        text: terms,
        source: ["letter"],
      },
    ]);
  f.state.continuity = protectContinuity(
    f.state.continuity,
    f.target(f.state.continuity.records[0].id),
    [f.mara],
    "forget-before-replay",
    at,
    { forget: true },
  );
  f.state.villagers[0].incarnation = "replacement";
  const before = structuredClone(f.state);
  assert.equal(acceptMailContinuity(f.state, publication, "2026-11-09T13:00:00.000Z").replayed, true);
  assert.deepEqual(f.state, before, "accepted replay precedes changed authority and cannot re-teach forgotten text");
  assert.throws(() => acceptMailContinuity(f.state, { ...publication, keep: [] }, at), /identity reused/);
  f.cold();
  assert.deepEqual(f.rows(f.mara), []);
});

await runCase("mail-continuity/authority-race", () => {
  const f = fixture(),
    empty = structuredClone(f.state),
    { publication } = f.stage(f.identity, terms, "written");
  const replaced = structuredClone(empty);
  replaced.villagers[0].incarnation = "replacement";
  const beforeReplacement = structuredClone(replaced);
  assert.throws(() => acceptMailContinuity(replaced, publication, at), /correspondent incarnation changed/);
  assert.deepEqual(replaced, beforeReplacement);
  const reset = { ...structuredClone(empty), setupAt: "2026-11-09T13:00:00.000Z" };
  assert.throws(() => acceptMailContinuity(reset, publication, at), /world changed/);
  const g = fixture();
  g.stage(g.identity, terms, "written", [{ id: "known", for: ["mara"], text: terms, source: ["letter"] }]);
  const original = structuredClone(g.state),
    next = g.stage({ ...g.identity, id: "second-letter" }, "I will ask Delia.", "written").publication;
  original.continuity = protectContinuity(
    original.continuity,
    g.target(original.continuity.records[0].id),
    [g.mara],
    "forget-during-generation",
    at,
    { forget: true },
  );
  const beforeProtection = structuredClone(original);
  assert.throws(() => acceptMailContinuity(original, next, at), /protection changed/);
  assert.deepEqual(original, beforeProtection, "a stale saved completion cannot publish an envelope or any effects");
  f.state.villagers[0].incarnation = "replacement";
  f.stage(f.identity, terms, "read");
  assert.equal(
    f.state.mailbox.messages[f.identity.id].readAt,
    at,
    "the player can read an old author's frozen letter after replacement",
  );
  const h = fixture();
  h.stage(h.identity, terms, "written", [{ id: "author", for: ["mara"], text: terms, source: ["letter"] }]);
  const root = h.state.continuity.records[0];
  h.state.villagers[0].incarnation = "replacement";
  const beforeRead = structuredClone(h.state),
    read = h.stage(
      h.identity,
      terms,
      "read",
      [{ id: "reader", replace: root.id, for: ["player"], source: ["letter"] }],
      [h.target(root.id)],
    );
  const untouched = structuredClone(beforeRead),
    authorWrite = acceptMailContinuity(
      beforeRead,
      {
        ...read.publication,
        keep: [
          {
            id: "change-absent-author",
            replace: root.id,
            for: ["mara"],
            text: "The former author now holds a different view.",
            source: ["letter"],
          },
        ],
      },
      at,
    );
  assert.equal(authorWrite.held, true);
  assert(authorWrite.rejected.some((failure) => failure.reason.includes("actual writer or reader")));
  assert.deepEqual(beforeRead, untouched);
  assert.equal(beforeRead.mailbox.messages[h.identity.id].readAt, undefined);
  const originalHead = beforeRead.continuity.records[0].heads[continuityHolderKey(h.mara)];
  assert.equal(beforeRead.continuity.versions.find((version) => version.id === originalHead.versionId)!.text, terms);
});

await runCase("mail-continuity/optional-effects", () => {
  const f = fixture(),
    before = structuredClone(f.state),
    { publication } = f.stage(f.identity, terms, "written", [
      { id: "valid", for: ["mara"], text: terms, source: ["letter"] },
      { id: "optional", for: ["mara"], text: terms.repeat(30), source: ["letter"], independent: true },
    ]);
  assert.equal(f.state.continuity.records.length, 1);
  assert.equal(f.state.mailbox.messages[f.identity.id].status, "delivered");
  const replay = acceptMailContinuity(f.state, publication, at);
  assert.deepEqual(
    replay.rejected.map((row) => row.id),
    ["optional"],
  );
  assert.deepEqual(replay.episode?.rejectedEffects, replay.rejected);
  const candidate = structuredClone(before),
    held = acceptMailContinuity(candidate, { ...publication, requires: ["optional"] }, at);
  assert.equal(held.held, true, "an asserted lasting result cannot drop its failed required keep");
  assert(held.rejected.some((row) => row.id === "optional"));
  assert.deepEqual(candidate, before, "critical failure publishes neither letter nor valid-looking partial changes");
  f.cold();
});

await runCase("mail-continuity/private-reader", () => {
  const f = fixture(),
    incoming = { ...f.identity, id: "incoming", from: f.identity.to, to: f.identity.from },
    text = "Would you consider the fair visit?";
  f.stage(incoming, text, "written");
  const unread = structuredClone(f.state),
    { episode, publication } = f.stage(incoming, text, "read", [
      {
        id: "reason",
        for: ["mara"],
        owner: "mara",
        class: "motivation",
        text: "I want to understand the player's reason before deciding.",
        source: ["self"],
      },
    ]);
  assert.equal(f.rows(f.mara)[0].version.class, "motivation");
  assert.deepEqual(f.rows(), []);
  assert.equal(gmEpisodeView(episode, f.state.continuity, [f.player], f.state.episodes), null);
  const invalid = acceptMailContinuity(
    unread,
    {
      ...publication,
      keep: [
        {
          id: "invent-player-decision",
          for: ["player"],
          owner: "player",
          class: "commitment",
          text: "The player decided to attend.",
          source: ["self"],
        },
      ],
    },
    at,
  );
  assert.equal(invalid.held, true);
  assert.equal(unread.mailbox.messages.incoming.readAt, undefined);
  f.cold();
});

await runCase("mail-continuity/wish-proof", () => {
  for (const deed of [true, false]) {
    const f = fixture();
    const aim = deed ? "I want to paint a boat." : "I want to write to Player about boats.";
    f.stage(f.identity, "Hello.", "written", [
      { class: "desire", owner: "mara", for: ["mara"], source: ["self"], text: aim, ...(deed && { wishDeed: true }) },
    ]);
    f.cold();
    const wish = f.rows(f.mara)[0];
    const close = { owner: "mara", for: ["mara"], replace: wish.id, retire: "fulfilled", independent: true };
    const write = (id: string, source: string) =>
      f.stage(
        { ...f.identity, id },
        "I painted a boat.",
        "written",
        [{ ...close, source: [source] }],
        [f.target(wish.id)],
        undefined,
        [wish],
      );
    write("unsupported", "self");
    assert(f.rows(f.mara)[0].current);
    write("boat", "letter");
    f.cold();
    assert.equal(f.rows(f.mara)[0].version.closed?.reason, deed ? undefined : "fulfilled");
    assert.equal(f.rows().length, 0);
  }
  const f = fixture();
  f.stage(
    f.identity,
    "Hi.",
    "written",
    ["A boat", "A table"].map((text) => ({
      class: "desire",
      wishDeed: true,
      owner: "mara",
      for: ["mara"],
      source: ["self"],
      text,
    })),
  );
  const [a, b] = f.rows(f.mara);
  f.stage(
    { ...f.identity, id: "bad-parent" },
    "Plans.",
    "written",
    [
      {
        class: "desire",
        owner: "mara",
        for: ["mara"],
        replace: a.id,
        parent: b.id,
        facet: "approach",
        text: "An idea",
        source: ["self"],
        independent: true,
      },
    ],
    [f.target(a.id), f.target(b.id)],
    undefined,
    [a, b],
  );
  f.cold();
  assert.equal(f.rows(f.mara).find((r) => r.id === a.id)?.version.id, a.version.id);
});

await runCase("mail-continuity/fitted-knowledge", () => {
  const f = fixture();
  f.stage(f.identity, "A quiet note.", "written", [
    {
      id: "private-goal",
      for: ["mara"],
      owner: "mara",
      class: "desire",
      text: "I want some quiet time to think.",
      source: ["self"],
    },
  ]);
  const privateView = f.rows(f.mara)[0],
    generated = f.stage(
      { ...f.identity, id: "generated-from-goal" },
      "I may be busy on Saturday.",
      "written",
      [],
      [],
      undefined,
      [privateView],
    );
  assert.equal(generated.episode.continuityVersionIds.length, 0, "ordinary generated mail needs no fake Memory");
  assert(generated.episode.grounding.some((source) => source.kind === "knowledge"));
  const own = { ...f.identity, id: "own-old-note", from: f.identity.to, to: f.identity.from };
  f.stage(own, "An old plan I wrote down.", "written", [
    { id: "own-memory", for: ["player"], text: "I wrote an old plan.", source: ["letter"] },
  ]);
  const ownView = f.rows()[0],
    incoming = { ...own, id: "independent-question" },
    exact = "Would you consider the fair visit?",
    original = f.stage(incoming, exact, "written", [], [], undefined, [ownView]),
    read = f.stage(
      incoming,
      exact,
      "read",
      [
        {
          id: "reader-reason",
          for: ["mara"],
          owner: "mara",
          class: "motivation",
          text: "I want to think about this question privately.",
          source: ["self"],
        },
      ],
      [],
      undefined,
      [privateView],
    );
  f.cold();
  f.state.continuity = protectContinuity(
    f.state.continuity,
    f.target(privateView.id),
    [f.mara],
    "forget-private-goal",
    at,
    { forget: true },
  );
  f.state.continuity = protectContinuity(
    f.state.continuity,
    f.target(ownView.id),
    [f.player],
    "forget-own-old-plan",
    at,
    { forget: true },
  );
  f.cold();
  assert.deepEqual(
    actorEpisodeView(generated.episode, f.state.continuity, f.mara, f.state.episodes)?.letters,
    [],
    "generated prose follows its fitted private knowledge dependency",
  );
  assert.equal(
    actorEpisodeView(original.episode, f.state.continuity, f.player, f.state.episodes)?.letters[0].text,
    exact,
    "original player writing is independent of fitted private context",
  );
  assert.equal(
    actorEpisodeView(read.episode, f.state.continuity, f.mara, f.state.episodes)?.letters[0].text,
    exact,
    "received words are independent of the reader's private interpretation",
  );
  assert(
    !f.rows(f.mara).some((view) => view.version.text.includes("this question privately")),
    "the derived private reader meaning still follows its context dependency",
  );
});

await runCase("mail-continuity/source-integrity", () => {
  const f = fixture(),
    { receipt, episode } = f.stage(f.identity, terms, "written");
  const leaked = structuredClone(episode),
    proof = mailEvidence(episode.id, f.state.seed, receipt);
  leaked.grounding = [
    { ...proof, perceptions: [...proof.perceptions, { actorId: "player", channel: "words", text: terms }] },
  ];
  assert.throws(() => readAcceptedEpisode(leaked, f.state.seed), /unknown episode source witness|letter or readers/);
  const claimed = structuredClone(episode);
  claimed.commandReceipts[0].text = "Mara says the roof was rebuilt.";
  assert.throws(() => readAcceptedEpisode(claimed, f.state.seed), /letter content/);
  const changed = structuredClone(episode);
  changed.actors[0].incarnation = "replacement";
  changed.holderDependencies = {};
  assert.throws(() => readAcceptedEpisode(changed, f.state.seed), /correspondent incarnation/);
  assert.throws(
    () =>
      assertNarrationDecision(f.state, "mara", { seed: f.state.seed, episodeId: episode.id, actors: [f.mara] } as any, [
        proof,
      ]),
    /complete current communication/,
  );
  assert.throws(
    () =>
      applyContinuityWrite(
        f.state.continuity,
        {
          id: "fake-roof",
          holders: [{ kind: "room", placeId: "house", zoneId: "parlor" }],
          text: "The roof was rebuilt.",
          sourceIds: [proof.id],
        },
        {
          seed: f.state.seed,
          episodeId: episode.id,
          operationId: "fake-roof",
          at,
          actors: [f.mara],
          room: { kind: "room", placeId: "house", zoneId: "parlor" },
          sources: [proof],
          supplied: [],
          protectedRoots: [],
        },
      ),
    /actual outcome/,
  );
  const read = mailReceipt(f.state.seed, f.identity, terms, "read");
  const readEpisode = {
    ...episode,
    id: read.id,
    operationId: read.id,
    submissionId: read.id,
    commandReceipts: [read],
    holderDependencies: {},
    actors: [f.mara, f.player].map((actor) => ({ id: actor.id, incarnation: actor.incarnation, zoneId: "native" })),
  };
  assert.throws(
    () => appendEpisode({ format: 1, revision: 0, records: [] }, readEpisode, f.state.seed),
    /original writing/,
  );
  for (const end of ["from", "to"] as const) {
    const forged = mailReceipt(
      f.state.seed,
      { ...f.identity, [end]: { ...f.identity[end], incarnation: "replacement" } },
      terms,
      "read",
    );
    const actors = [forged.mail!.from, forged.mail!.to].map((actor) => ({ ...actor, zoneId: "native" }));
    assert.throws(
      () =>
        appendEpisode(
          f.state.episodes,
          {
            ...readEpisode,
            id: forged.id,
            operationId: forged.id,
            submissionId: forged.id,
            commandReceipts: [forged],
            actors,
          },
          f.state.seed,
        ),
      /original writing/,
      "digest-valid replacement endpoints cannot adopt old writing",
    );
  }
  const strengthened = structuredClone(episode);
  strengthened.grounding = [
    { ...proof, kind: "native", actorId: undefined, unitId: "native:" + receipt.id, fingerprint: memoryHash(receipt) },
  ];
  assert.throws(
    () => readAcceptedEpisode(strengthened, f.state.seed),
    /native source/,
    "a written claim cannot be upgraded to a native fact",
  );
});

await runCase("mail-continuity/scene-context", () => {
  const f = fixture();
  f.stage(f.identity, terms, "written");
  const read = f.stage(f.identity, terms, "read");
  const venue = venueFixture({ id: "cafe" }),
    zoneId = venue.zones!.find((zone) => zone.kind !== "exterior")!.id;
  f.state.venues = [venue];
  const scene = zoneEventScene(
    coerceSession({
      version: 5,
      id: "scene",
      sceneRevision: 1,
      placeId: venue.id,
      villageSeed: f.state.seed,
      zoneId,
      activeIds: ["mara"],
      participants: [{ characterId: "mara", name: "Mara", doing: "Talking" }],
      sceneAttendance: {
        capturedAt: at,
        layout: captureSceneLayout(venue),
        occupants: [{ characterId: "mara", name: "Mara", doing: "Talking", zoneId }],
      },
    }),
    venue,
  );
  const rankLetter = (text: string) => Number(text.includes(terms));
  const context = narrationContinuityContext(
    f.state,
    scene,
    venue,
    "follow-up",
    "About your Saturday letter—why?",
    at,
    false,
    false,
    undefined,
    rankLetter,
  );
  const fit = fittedNarrationReadset(
    f.state,
    context,
    context.parts.flatMap((part) => (part.block.evidenceId ? [part.block.evidenceId] : [])),
  );
  assert(
    Object.values(fit.source.historical).some(
      (source) =>
        source.kind === "written" &&
        source.episodeId === read.episode.id &&
        source.perceptions.some((row) => row.actorId === "player"),
    ),
  );
  const prompt = context.parts.map((part) => part.block.text).join("\n");
  assert(prompt.includes(terms));
  assert(prompt.includes('"letters"'));
  const note = "Mara, the spare wheel is under a blue tarpaulin behind the shed. Can we use it at noon? — Robin";
  const answer =
    "Robin — Noon works. I'll meet you at the shed and we'll see whether that wheel's worth the trouble. If it's buckled, I'll say so plainly; better to find out now than on the quay road.";
  const original = { id: "wheel", at, from: f.identity.to, to: f.identity.from };
  const reply = { ...f.identity, id: "noon" };
  const recall = (
    actors = ["mara"],
    visit = scene,
    question = "Did you get my note? Where did I say the wheel was?",
    when = at,
  ) =>
    narrationContinuityContext(
      f.state,
      visit,
      venue,
      "visit",
      question,
      when,
      false,
      false,
      undefined,
      undefined,
      [],
      undefined,
      undefined,
      [],
      undefined,
      true,
      { kind: "room", actors },
    ).parts.find((p) => p.block.evidenceId === "direct-correspondence");
  f.stage(original, note, "written");
  f.stage(original, note, "read");
  assert(!recall(), "a mailbox row cannot replace an Episode");
  f.stage(reply, answer, "written", [], [], undefined, [], original.id);
  f.state.mailbox = structuredClone(f.state.mailbox);
  const messages = f.state.mailbox.messages;
  const privateCue = recall()!;
  assert(privateCue.block.text.includes(note) && privateCue.block.text.includes(answer));
  assert(privateCue.block.text.includes('"playerReadReply":false'));
  assert.equal(privateCue.episodeIds.length, 3);
  assert(!recall(["mara", "kit"]));
  messages.noon.withheld = "protection-changed";
  assert(!recall());
  delete messages.noon.withheld;
  messages.noon.readAt = at;
  assert(!recall(), "missing or protected reading evidence");
  delete messages.noon.readAt;
  f.stage(
    reply,
    answer,
    "read",
    [{ id: "reply", for: ["player"], class: "information", text: "Mara wrote that noon works.", source: ["letter"] }],
    [],
    undefined,
    [],
    original.id,
  );
  assert(recall()!.block.text.includes('"playerReadReply":true'));
  const later = structuredClone(scene);
  later.submissions = [{ at } as (typeof scene.submissions)[number]];
  const other = { ...later.sceneAttendance!.occupants[0], characterId: "kit", name: "Kit", zoneId: "exterior" };
  f.state.villagers.push({
    ...f.state.villagers[0],
    characterId: "kit",
    incarnation: "two",
    cardSnapshot: { ...f.state.villagers[0].cardSnapshot, name: "Kit" },
  });
  later.sceneAttendance!.occupants.push(other);
  const first = () => recall(["mara"], later, "¿Qué tal?", "2026-11-10T10:00:00.000Z");
  const beforeUnread = structuredClone(f.state);
  const next = { ...original, id: "evening" };
  f.stage(next, "Blueberries", "written");
  f.stage(next, "Blueberries", "read");
  f.stage({ ...reply, id: "unopened" }, "Pancakes", "written", [], [], undefined, [], next.id);
  assert(first()?.block.text.includes(answer), "New unread mail cannot displace the last pair both read");
  Object.assign(f.state, beforeUnread);
  const shared = first()!;
  assert(shared.block.text.includes(answer) && shared.block.text.includes(note));
  assert(!JSON.stringify(shared.provenance).includes("kit"));
  assert(!recall(["mara"], later, "¿Qué tal?", "2026-11-12T10:00:00.000Z"));
  other.zoneId = zoneId;
  assert(!first(), "A listener prevents private recall even without a speaking role");
  other.zoneId = "exterior";
  f.state.mailbox = structuredClone(f.state.mailbox);
  f.state.mailbox.messages.noon.withheld = "protection-changed";
  assert(!first());
  delete f.state.mailbox.messages.noon.withheld;
  const saved = f.state.continuity;
  f.state.continuity = protectContinuity(saved, f.target(saved.records.at(-1)!.id), [f.player], "forget-reply", at, {
    forget: true,
  });
  assert(!recall(), "protecting the reading also removes the paired writing from private context");
  assert(!first());
  f.state.continuity = saved;
  f.state.villagers[0].incarnation = "replacement";
  assert(!recall(), "a new resident cannot inherit a predecessor's mail");
  const replaced = narrationContinuityContext(
    f.state,
    { ...scene, id: "new-scene" },
    venue,
    "replacement-follow-up",
    "About that Saturday letter.",
    at,
    false,
    false,
    undefined,
    rankLetter,
  );
  const oldLetter = replaced.parts
    .map((part) => JSON.parse(part.block.text))
    .find((part) => part.interaction?.letters?.length);
  assert.deepEqual(
    oldLetter.interaction.formerActors,
    ["mara"],
    "old written authors never become a same-ID replacement in the prompt",
  );
  const spoken: AcceptedEpisode = {
    ...read.episode,
    id: "old-conversation",
    operationId: "old-conversation",
    sceneId: "old-scene",
    commandReceipts: [],
    holderDependencies: {},
    actors: [
      { id: "player", incarnation: f.player.incarnation, zoneId },
      { id: "mara", incarnation: "one", zoneId },
      { id: "leo", incarnation: "one", zoneId },
    ],
    segments: [
      {
        id: "old-words",
        speakerId: "mara",
        name: "Mara",
        role: "assistant",
        kind: "dialogue",
        content: "I will ask about the brass compass.",
        at,
        zoneId,
        heardBy: ["player", "mara"],
      },
    ],
  };
  f.state.episodes = appendEpisode(f.state.episodes, spoken, f.state.seed);
  f.state.villagers.push({
    characterId: "leo",
    incarnation: "replacement",
    cardSnapshot: { name: "Leo" },
  } as VillageState["villagers"][number]);
  const speechContext = narrationContinuityContext(
    f.state,
    { ...scene, id: "third-scene" },
    venue,
    "speech-follow-up",
    "About the brass compass?",
    at,
    false,
    false,
    undefined,
    (text) => Number(text.includes(spoken.segments[0].content)),
  );
  const oldTalk = speechContext.parts
    .map((part) => JSON.parse(part.block.text))
    .find((part) =>
      part.interaction?.historyLines.some((line: { text?: string }) => line.text === spoken.segments[0].content),
    );
  assert.deepEqual(
    oldTalk.interaction.formerActors,
    ["mara"],
    "identity labels cannot reveal an unseen former attendee",
  );
  assert(
    f.state.episodes.records
      .filter((episode) => episode.commandReceipts.some((receipt) => receipt.mail))
      .every((episode) => !episode.sceneId),
    "letter recall creates no Scene or attendance",
  );
});
