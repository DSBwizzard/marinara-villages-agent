import { sharedVenuesFixture } from "./helpers/venues.fixture.js";
import { defaultVillageFixture as defaultVillageState } from "./helpers/venues.fixture.js";
// Test cases: resident-planning/one-gm, resident-planning/housing, resident-planning/reflection, resident-planning/mail, resident-planning/activity-mail, resident-planning/pre-spend, resident-planning/paid-hold, resident-planning/independent, resident-planning/catchup, resident-planning/catchup-relationship, resident-planning/live-perception, resident-planning/strict-input, resident-planning/protected-context, resident-planning/live-scene, resident-planning/mail-initiative, resident-planning/delayed-meeting, resident-planning/background-recovery
import assert from "node:assert/strict";
import { runCase } from "../scripts/test-cases.mjs";
import { coerceVillageState } from "../packages/villages/src/server/domain/decoding/village-codec.js";
import {
  readEffectiveVillagerCard,
  readVillagerCard,
} from "../packages/villages/src/server/adapters/engine/catalog.js";
import { snapshotFromCard } from "../packages/villages/src/server/domain/rules/resident-card-snapshot.js";
import { createResidentPlanning } from "../packages/villages/src/server/features/residents/resident-planning-service.js";
import { captureReturnContext } from "../packages/villages/src/server/domain/rules/return-catchup-capture.js";
import {
  appendReturnRelationshipRefresh,
  discoverReturnBatch,
} from "../packages/villages/src/server/domain/rules/return-catchup-state.js";
import {
  continuityRelationships,
  perceptionPrompt,
} from "../packages/villages/src/server/domain/rules/continuity-library.js";
import { reserveEventAttempt } from "../packages/villages/src/server/domain/rules/event-attempts.js";
import {
  readResidentPlanningInput,
  readResidentPlanningProposal,
} from "../packages/villages/src/server/domain/rules/resident-planning.js";
import { retainNativeFact } from "../packages/villages/src/server/domain/rules/native-continuity.js";
import { continuityActor } from "../packages/villages/src/server/domain/rules/continuity-actors.js";
import {
  applyContinuityWrite,
  continuityHolderKey,
  continuityViews,
  protectContinuity,
} from "../packages/villages/src/server/domain/rules/continuity.js";
import { readKeepsakes } from "../packages/villages/src/server/domain/rules/mailbox-view.js";
import { recallEpisodeSpeech } from "../packages/villages/src/server/domain/rules/episodes.js";
import { readDeliveredLetter } from "../packages/villages/src/server/domain/rules/mail-delivery.js";
import {
  activityMomentId,
  recordSceneFollowup,
} from "../packages/villages/src/server/domain/rules/activity-followup.js";
import { acceptNarration } from "../packages/villages/src/server/domain/rules/narration-native.js";
import { narrationContinuityContext } from "../packages/villages/src/server/domain/rules/narration-context.js";
import { fittedNarrationReadset } from "../packages/villages/src/server/domain/rules/narration-context.js";
import { memoryHash } from "../packages/villages/src/server/domain/rules/memory-integrity.js";
import { venueFixture } from "./helpers/venues.fixture.js";
import { agendaFixture } from "./helpers/agenda.fixture.js";
import type { VillageState, ResidentPlanningOpportunity } from "../packages/villages/src/server/domain/models/world.js";
import {
  readFoundingCircumstances,
  seedFoundingCircumstances,
} from "../packages/villages/src/server/domain/rules/founding-circumstances.js";
import { coerceSession } from "../packages/villages/src/server/domain/decoding/scene-codec.js";
import { zoneEventScene } from "../packages/villages/src/server/domain/rules/zone-events.js";
import { captureSceneLayout } from "../packages/villages/src/server/domain/rules/scene-layout.js";
import { socialPlanCandidates, acceptSocialPlan } from "../packages/villages/src/server/domain/rules/social-rules.js";
import { ZonedDate } from "../packages/villages/src/shared/helpers/zoned-date.js";
import { configureBackgroundContext } from "../packages/villages/src/server/adapters/operations/background-context.js";
import { createBackgroundContext } from "../packages/villages/src/server/adapters/operations/background-context-service.js";
import { createBackgroundWork } from "../packages/villages/src/server/jobs/background-service.js";
import { createVillageRepository } from "../packages/villages/src/server/adapters/storage/village-repository.js";
import { sceneHistoryFixture } from "./helpers/scene-history-store.fixture.js";
import { captureContinuityContext } from "../packages/villages/src/server/domain/rules/continuity-context.js";
import { collectRetainedStorage } from "../packages/villages/src/server/features/repair/retained-storage-cleanup.js";
import { configureVillageClock } from "../packages/villages/src/server/adapters/time/clock-gate.js";
import { venue as homeFixture } from "./fixtures/villages-projects.fixture.js";
import { narrationAccessPrompt } from "../packages/villages/src/server/domain/rules/narration-access.js";
import { narrationResidencePrompt } from "../packages/villages/src/server/domain/rules/narration-residence.js";
import { requestResidenceMove } from "../packages/villages/src/server/domain/rules/residence-move.js";

function fixture(now = new Date()) {
  const at = now.toISOString(),
    state = defaultVillageState();
  Object.assign(state, {
    seed: "native-planner",
    name: "Test village",
    setting: "A shared village",
    setupAt: at,
    foundedAt: new Date(now.getTime() - 86400000).toISOString(),
    simulatedThrough: at,
    timeZone: "UTC",
    backgroundPace: "lively",
  });
  state.venues = [...[venueFixture({ id: "square", name: "Square", category: "public" })], ...sharedVenuesFixture()];
  const zone = state.venues[0].zones!.find((row) => row.kind !== "exterior")!.id,
    room = { kind: "room" as const, placeId: "square", zoneId: zone };
  state.villagers = ["mara", "leo"].map((id) => ({
    incarnation: "one",
    characterId: id,
    letterFontId: "caveat",
    addedAt: at,
    cardSnapshot: snapshotFromCard(
      readVillagerCard({ id, comment: "", data: { name: id, description: "A distinctive complete character." } }),
      1,
    ),
    agenda: agendaFixture({
      day: [
        { startMinute: 0, endMinute: 1440, activity: "Free time", venueId: "square", zoneId: zone, flexible: true },
      ],
    }),
  })) as VillageState["villagers"];
  retainNativeFact(
    state,
    {
      id: "room",
      kind: "structure",
      targetId: JSON.stringify([room.placeId, room.zoneId]),
      revision: 1,
      text: "A room with a blue cup on the shelf.",
      witnesses: [],
    },
    at,
    { room },
  );
  const queued: any[] = [],
    calls: any[] = [],
    background = createBackgroundContext();
  let payload: any = {},
    prior: any = null,
    activeScene: any = null;
  const model: any = {
    connectionId: "fixture",
    model: "fixture",
    maxOutputTokens: 4096,
    maxContext: 100000,
    chatComplete: async () => ({ finishReason: "stop", content: JSON.stringify(payload) }),
    fitContext: (messages: any, options: any) => ({ messages, ...options }),
  };
  const service = createResidentPlanning({
    activeVenueSession: async () => activeScene,
    readVillageState: async () => state,
    readEffectiveVillagerCard,
    queueBackgroundJob: async (input) => {
      queued.push(input);
    },
    backgroundJobSnapshot: async () => prior,
    villagesLanguageModels: () => ({ resolveForRequest: async () => model }) as any,
    villagesConnectionIdFor: async () => "fixture",
    completeWithRoom: async (_model, messages, _tokens, options) => {
      assert.equal(options?.responseFormat?.type, "json_object");
      assert(messages.some((row) => row.role === "system" && /\bJSON\b/i.test(String(row.content))));
      await options?.beforeBackgroundDispatch?.();
      calls.push(messages);
      const complete = background.backgroundCalls.getStore();
      return complete ? complete(_model, messages, _tokens, options) : model.chatComplete(messages, options);
    },
  });
  const views = (id: string) => continuityViews(state.continuity, continuityActor(state, id)!, at, new Set());
  function correct() {
    const key = continuityHolderKey(room),
      record = state.continuity.records.find((row) => row.heads[key])!;
    state.continuity = protectContinuity(
      state.continuity,
      { id: record.id, recordRevision: record.revision, heads: { [key]: record.heads[key].revision } },
      [room],
      "correct-room",
      at,
      { text: "An empty shelf." },
    );
  }
  const encounter = (input: any) => ({
    encounter: {
      opportunityId: input.context.narration.opportunity.id,
      lines: [
        { id: "hello", speakerId: "mara", text: "How was your afternoon?" },
        { id: "answer", speakerId: "leo", text: "Quiet, thank you." },
      ],
    },
  });
  return {
    now,
    at,
    state,
    zone,
    room,
    queued,
    calls,
    service,
    background,
    views,
    correct,
    encounter,
    payload: (value: any) => (payload = value),
    prior: (value: any) => (prior = value),
    scene: (value: any) => (activeScene = value),
  };
}

await runCase("resident-planning/one-gm", async () => {
  const f = fixture();
  await f.service.reconcile(f.now);
  assert.equal(f.calls.length, 0);
  const input = f.queued[0].input;
  assert.equal(input.context.narration.opportunity.kind, "encounter");
  f.payload(f.encounter(input));
  const result = await f.service.handler.generate(input);
  assert.equal(f.calls.length, 1);
  assert.equal(f.service.handler.valid(f.state, input), true);
  f.service.handler.apply(f.state, input, result, { retrying: false });
  const episode = f.state.episodes.records.at(-1)!;
  assert.deepEqual(
    f.service.handler.recoverSavedResult!(input, [
      {
        key: "resident-planning:gm:" + input.context.narration.opportunity.id,
        status: "completed",
        response: { finishReason: "stop", content: JSON.stringify(f.encounter(input)) },
      },
    ] as any),
    result,
    "saved response recovery uses the same native parser without a new request",
  );
  assert(!episode.sceneId);
  assert.equal(episode.opportunity!.id, input.context.narration.opportunity.id);
  assert.equal(episode.segments.length, 2);
  assert(!f.state.socialOutbox?.length && !f.state.socialMailOutbox?.length);
  assert.equal(f.state.planningUsage.count, 1);
  f.service.handler.apply(f.state, input, result, { retrying: true });
  assert.equal(f.state.planningUsage.count, 1);
  assert.equal(f.calls.length, 1);
});

await runCase("resident-planning/housing", async () => {
  const f = fixture();
  const open = homeFixture("open", "residence");
  open.residentIds = [];
  open.access!.managerIds = [];
  const occupied = homeFixture("occupied", "residence");
  occupied.residentIds = ["leo"];
  const unfinished = { ...structuredClone(open), id: "unfinished", constructionStatus: "worksite" as const };
  const reserved = { ...structuredClone(open), id: "reserved" };
  f.state.venues.push(open, occupied, unfinished, reserved);
  requestResidenceMove(f.state, "leo", "reserved", "player", "", "leo-reservation", f.now);

  await f.service.reconcile(f.now);
  const input = readResidentPlanningInput(f.queued[0].input);
  assert.deepEqual(input.context.housing, [
    {
      characterId: "mara",
      destinations: [
        { id: "square", name: "Square" },
        { id: "fixture-public-1", name: "Fixture commons 1" },
        { id: "fixture-public-2", name: "Fixture commons 2" },
        { id: "open", name: "open" },
      ],
    },
  ]);
  const housingRequests = [{ characterId: "mara", venueId: "open" }];
  for (const venueId of ["occupied", "unfinished", "reserved"]) {
    assert.throws(
      () => readResidentPlanningProposal({ housingRequests: [{ characterId: "mara", venueId }] }, input.context),
      /housing choice was not offered/,
    );
  }
  for (const characterId of ["leo", "stranger"]) {
    assert.throws(
      () => readResidentPlanningProposal({ housingRequests: [{ characterId, venueId: "open" }] }, input.context),
      /housing choice was not offered/,
    );
  }
  f.payload({ housingRequests });
  const result = await f.service.handler.generate(input);
  const occupiedAfterPurchase = structuredClone(f.state);
  occupiedAfterPurchase.venues.find((venue) => venue.id === "open")!.residentIds = ["leo"];
  assert.throws(
    () => f.service.handler.apply(occupiedAfterPurchase, input, result, { retrying: false }),
    /housing destination changed/,
  );
  assert(!occupiedAfterPurchase.residences.some((row) => row.characterId === "mara"));
  f.service.handler.apply(f.state, input, result, { retrying: false });
  assert.equal(f.state.residences.find((row) => row.characterId === "mara")?.status, "pending");
  assert.deepEqual(open.residentIds, []);
});

await runCase("resident-planning/reflection", async () => {
  const f = fixture();
  await f.service.reconcile(f.now);
  const input = f.queued[0].input;
  const reflection =
    "She turns over the afternoon's noise and what it meant for her music. ".repeat(9) +
    "Mara privately decides she wants a quieter studio.";
  f.payload({
    reflection: { actorId: "mara", text: reflection },
    keep: [
      {
        id: "wish",
        for: ["mara"],
        owner: "mara",
        class: "desire",
        text: "Mara wants a quieter studio.",
        source: [{ segment: "reflection", perceive: { kind: "private", by: ["mara"] } }],
      },
    ],
    requires: ["wish"],
  });
  const result = await f.service.handler.generate(input);
  f.service.handler.apply(f.state, input, structuredClone(result), { retrying: true });
  assert.equal(f.state.episodes.records.at(-1)?.segments[0]?.content, reflection);
  assert(f.views("mara").some((row) => row.version.class === "desire"));
  assert.equal(f.views("leo").length, 0);
  assert.equal(f.views("player").length, 0);
  assert.equal(f.calls.length, 1);
  f.payload({ reflection: { actorId: "mara", text: "x".repeat(2001) } });
  await assert.rejects(f.service.handler.generate(input), /at most 2000|<=2000/);
});
function savedPlanningReply(input: any, payload: unknown, fingerprint?: string) {
  return {
    key: "resident-planning:gm:" + input.context.narration.opportunity.id + (fingerprint ? ":scoped" : ""),
    status: "completed",
    ...(fingerprint ? { fingerprint } : {}),
    response: { finishReason: "stop", content: JSON.stringify(payload) },
  } as any;
}

await runCase("resident-planning/mail", async () => {
  const f = fixture();
  await f.service.reconcile(f.now);
  const input = f.queued[0].input;
  const authored = {
    mail: { senderId: "mara", text: "Dear friend, the common room has a blue cup on its shelf. — Mara" },
    keep: [
      {
        id: "remember",
        for: ["mara", "player"],
        class: "information",
        text: "Mara wrote that the common room has a blue cup.",
        source: ["letter"],
      },
    ],
    requires: ["remember"],
  };
  f.payload(authored);
  await assert.rejects(() => f.service.handler.generate(input), /witnessed Activity/);
  assert.doesNotMatch(JSON.stringify(f.calls[0]), /mail:\{senderId,text\}/);
  const result = f.service.handler.recoverSavedResult!(input, [savedPlanningReply(input, authored)]);
  f.service.handler.apply(f.state, input, result, { retrying: false });
  const letter = Object.values(f.state.mailbox.messages)[0];
  assert.equal(letter.status, "delivered");
  assert.equal(f.views("player").length, 0);
  readDeliveredLetter(f.state, letter.id, new Date().toISOString());
  assert(f.state.mailbox.messages[letter.id].readAt);
  assert.equal(f.state.mailbox.messages[letter.id].text, letter.text);
  assert.equal(f.views("player").length, 0);
  assert.equal(f.calls.length, 1);
  const release = configureBackgroundContext(f.background);
  try {
    const saved = savedPlanningReply(input, authored);
    const readSavedCheckpoint = (key: string) => (key === saved.key ? saved.response : undefined);
    const noProvider = Object.assign(
      async () => {
        throw Error("Saved response must bypass provider dispatch");
      },
      { readSavedCheckpoint },
    );
    const startupReplay = await f.background.backgroundCalls.run(noProvider, () => f.service.handler.generate(input));
    assert.deepEqual(startupReplay, result);
    assert.equal(f.calls.length, 1);
  } finally {
    release();
  }
  const storage = sceneHistoryFixture(),
    repository = createVillageRepository(() => storage.gate.documents);
  try {
    await repository.mutateAuthority((state) => Object.assign(state, f.state), { memories: true });
    const before = await repository.readAuthority({ memories: true });
    await collectRetainedStorage(storage.gate);
    const cold = await createVillageRepository(() => storage.gate.documents).readAuthority({ memories: true });
    assert.deepEqual(
      cold.mailbox,
      before.mailbox,
      "native mailbox and original artifacts survive real owned-history collection",
    );
  } finally {
    storage.release();
  }
  const protectedMail = fixture();
  await protectedMail.service.reconcile(protectedMail.now);
  const protectedInput = protectedMail.queued[0].input;
  const protectedResult = protectedMail.service.handler.recoverSavedResult!(protectedInput, [
    savedPlanningReply(protectedInput, { mail: { senderId: "mara", text: "A room with a blue cup on the shelf." } }),
  ]);
  protectedMail.service.handler.apply(protectedMail.state, protectedInput, protectedResult, { retrying: false });
  const unread = Object.values(protectedMail.state.mailbox.messages)[0];
  assert.equal(unread.reading!.keep.length, 0);
  protectedMail.correct();
  const beforeOpening = structuredClone(protectedMail.state.episodes);
  readDeliveredLetter(protectedMail.state, unread.id, new Date().toISOString());
  const withheld = protectedMail.state.mailbox.messages[unread.id];
  assert.equal(withheld.withheld, "protection-changed");
  assert.equal(withheld.readAt, undefined);
  assert.equal(withheld.text, unread.text);
  assert.deepEqual(withheld.reading, unread.reading);
  assert.deepEqual(protectedMail.state.episodes, beforeOpening);
  const lastRevision = protectedMail.state.mailbox.revision;
  readDeliveredLetter(protectedMail.state, unread.id, new Date().toISOString());
  assert.equal(protectedMail.state.mailbox.revision, lastRevision);
  assert.equal(protectedMail.calls.length, 0);
});
await runCase("resident-planning/activity-mail", async () => {
  const separate = "Mara prefers tea without sugar.";
  const secret = "Leo has a private letter about his appointment.";
  for (const change of [
    "unrelated",
    "witnessed",
    "short quote",
    "truncated quote",
    "reader scope",
    "gift",
    "read gift",
  ] as const) {
    const afterDelivery = !["unrelated", "witnessed"].includes(change);
    const gift = change === "gift" || change === "read gift";
    const exact =
      change === "short quote"
        ? "Meet at dusk"
        : change === "truncated quote"
          ? "I marked the old footbridge on this map. ".repeat(35)
          : "I marked the old footbridge on this map.";
    const note = change === "truncated quote" ? "The old footbridge is marked." : exact;
    const f = fixture(),
      { state, now, at, zone } = f,
      venue = state.venues[0];
    const source = zoneEventScene(
      coerceSession({
        version: 5,
        id: "shared-activity",
        placeId: venue.id,
        placeName: venue.name,
        zoneId: zone,
        villageSeed: state.seed,
        sceneRevision: 1,
        startedAt: at,
        lastActivityAt: at,
        status: "active",
        activeIds: ["mara"],
        participants: [{ characterId: "mara", name: "Mara", doing: "Talking" }],
        sceneAttendance: {
          capturedAt: at,
          layout: captureSceneLayout(venue),
          occupants: [{ characterId: "mara", name: "Mara", doing: "Talking", zoneId: zone }],
        },
      }),
      venue,
    );
    const publish = (id: string, spoken: string, retain = false) => {
      const thought = "PRIVATE PLAYER THOUGHT ABOUT A COIN";
      const context = narrationContinuityContext(state, source, venue, id, thought, at);
      const raw = {
        segments: [{ id: "map", kind: "dialogue", speakerId: "mara", text: spoken }],
        ...(retain
          ? { keep: [{ id: "trail", for: ["mara"], class: "information", text: note, source: ["map"] }] }
          : {}),
      };
      const result = acceptNarration(
        state,
        {
          raw,
          responseDigest: memoryHash(raw),
          readset: fittedNarrationReadset(
            state,
            context,
            context.parts.flatMap(({ block }) => (block.evidenceId ? [block.evidenceId] : [])),
          ),
        },
        id,
        at,
      );
      assert.equal(result.held, false, JSON.stringify(result.rejected));
      return result.episode!;
    };
    const episode = publish("shared-turn", exact, change !== "reader scope");
    if (change === "reader scope") {
      const reader = { kind: "actor" as const, ...continuityActor(state, "player")! };
      const evidence = recallEpisodeSpeech(episode, episode.segments[0].id, state.continuity, reader, state.episodes);
      assert(evidence);
      state.continuity = applyContinuityWrite(
        state.continuity,
        {
          id: "reader-exact-head",
          class: "information",
          holders: [reader],
          sourceIds: [evidence.id],
          text: note,
        },
        {
          seed: state.seed,
          episodeId: episode.id,
          operationId: episode.operationId,
          actors: episode.actors,
          at,
          sources: [evidence],
          supplied: [],
          protectedRoots: [],
        },
      );
    }
    if (change === "reader scope") {
      const added = state.continuity.versions.at(-1)!;
      state.episodes = {
        ...state.episodes,
        records: state.episodes.records.map((row) =>
          row.id === episode.id ? { ...row, continuityVersionIds: [...row.continuityVersionIds, added.id] } : row,
        ),
      };
    }
    for (const [id, text] of [
      ["mara", separate],
      ["leo", secret],
    ]) {
      retainNativeFact(
        state,
        { id: "separate-" + id, kind: "initialization", targetId: id, revision: 1, text, witnesses: [id] },
        at,
        { class: "information", owner: continuityActor(state, id)! },
      );
    }
    const closed = coerceSession({ ...source, status: "closed", endReason: "player", endedAt: at });
    closed.submissions = [
      {
        id: "shared-turn",
        at,
        message: "A thought",
        mode: "chat",
        targetId: "",
        requestFingerprint: "",
        acceptance: { status: "applied", rejected: [] },
        episodeId: episode.id,
      },
    ];
    recordSceneFollowup(state, closed);
    await f.service.reconcile(now);
    const input = f.queued[0].input;
    assert(input.context.activity);
    const moment = input.context.activity.moments[0];
    const reply = {
      mail: {
        senderId: "mara",
        text:
          change === "short quote"
            ? "I remember when you said “" + exact + "”."
            : gift
              ? "I enjoyed seeing you."
              : "Dear friend, " + moment.text + " — Mara",
        ...(gift ? { keepsake: { moment: activityMomentId(moment), caption: exact } } : {}),
      },
    };
    f.payload(reply);
    const result = await f.service.handler.generate(input);
    const prompt = JSON.stringify(f.calls[0]);
    assert(prompt.includes(exact.slice(0, 1200)));
    for (const privateText of [secret, separate, "PRIVATE PLAYER THOUGHT", "blue cup", "episodeId"])
      assert(!prompt.includes(privateText), privateText);
    assert.throws(
      () => f.service.handler.recoverSavedResult!(input, [savedPlanningReply(input, reply, "0".repeat(64))]),
      /exact dispatched prompt/,
    );
    const recovered = f.service.handler.recoverSavedResult!(input, [
      savedPlanningReply(input, reply, result.activityPrompt),
    ]);
    assert.deepEqual(recovered, result);
    const holder = {
      kind: "actor" as const,
      ...continuityActor(state, change === "reader scope" ? "player" : "mara")!,
    };
    const key = continuityHolderKey(holder);
    const targetText = change === "unrelated" ? separate : note;
    const retained = state.continuity.versions.find((row) => row.text === targetText);
    assert(retained, targetText);
    const record = state.continuity.records.find((row) => row.heads[key]?.versionId === retained.id)!;
    const apply = () => f.service.handler.apply(state, input, recovered, { retrying: false });
    if (afterDelivery) apply();
    if (change === "read gift") {
      const [letter] = Object.values(state.mailbox.messages);
      readDeliveredLetter(state, letter.id, at);
      assert.equal(readKeepsakes(state).length, 1);
      const activity = state.residentPlans.activities![input.context.narration.opportunity.id];
      activity.keepsake!.moment = moment.id;
      assert.equal(
        readKeepsakes(state).length,
        1,
        "A retained current-format Keepsake can still find its exact source",
      );
    }
    state.continuity = protectContinuity(
      state.continuity,
      { id: record.id, recordRevision: record.revision, heads: { [key]: record.heads[key].revision } },
      [holder],
      "protect-" + change,
      at,
      change === "truncated quote" ? { text: "The route was unmarked." } : { forget: true },
    );
    if (change === "witnessed") {
      assert.throws(apply, /witnessed moments changed/);
      assert.deepEqual(state.mailbox.messages, {});
    } else if (change === "read gift") {
      assert.equal(readKeepsakes(state).length, 0);
      state.residentPlans.activities![input.context.narration.opportunity.id].keepsake!.moment =
        activityMomentId(moment);
      assert.equal(readKeepsakes(state).length, 0);
    } else if (afterDelivery) {
      const [letter] = Object.values(state.mailbox.messages);
      assert(letter);
      readDeliveredLetter(state, letter.id, at);
      assert.equal(state.mailbox.messages[letter.id].withheld, "protection-changed");
      assert.equal(state.mailbox.messages[letter.id].readAt, undefined);
    } else {
      publish("new-turn", "I added a newer note to the same map.");
      apply();
      apply();
      const letters = Object.values(state.mailbox.messages);
      assert.equal(letters.length, 1);
      assert.equal(letters[0].text, reply.mail.text);
      assert.equal(letters[0].readAt, undefined);
      readDeliveredLetter(state, letters[0].id, at);
      assert.equal(state.mailbox.messages[letters[0].id].readAt, at);
    }
    assert.equal(f.calls.length, 1);
  }
});

await runCase("resident-planning/pre-spend", async () => {
  for (const changed of ["room", "attendance"]) {
    const f = fixture();
    await f.service.reconcile(f.now);
    const input = f.queued[0].input;
    if (changed === "room") f.correct();
    else f.state.villagers[0].incarnation = "replacement";
    await assert.rejects(f.service.handler.generate(input));
    assert.equal(f.calls.length, 0);
  }
});
await runCase("resident-planning/paid-hold", async () => {
  const f = fixture();
  await f.service.reconcile(f.now);
  const input = f.queued[0].input;
  f.payload(f.encounter(input));
  const result = await f.service.handler.generate(input);
  f.correct();
  const before = structuredClone(f.state);
  assert.throws(
    () => f.service.handler.apply(f.state, input, result, { retrying: false }),
    /protection changed|room context changed/,
  );
  assert.deepEqual(f.state, before);
  assert.equal(f.calls.length, 1);
});
await runCase("resident-planning/independent", async () => {
  const f = fixture();
  await f.service.reconcile(f.now);
  const input = f.queued[0].input;
  f.payload({
    ...f.encounter(input),
    keep: [{ id: "bad", for: ["mara"], text: "", source: ["hello"], independent: true }],
  });
  const result = await f.service.handler.generate(input);
  f.service.handler.apply(f.state, input, result, { retrying: false });
  assert.equal(f.state.episodes.records.at(-1)!.segments.length, 2);
  assert.equal(f.views("mara").length, 0);
  assert.equal(f.calls.length, 1);
});
await runCase("resident-planning/catchup", async () => {
  const f = fixture(),
    departure = new Date(f.now.getTime() - 2 * 3600000),
    capture = captureReturnContext(f.state, departure),
    eventAt = new Date(f.now.getTime() - 3600000).toISOString(),
    opportunity: ResidentPlanningOpportunity = {
      id: "historical",
      kind: "encounter",
      startsAt: eventAt,
      endsAt: eventAt,
      actorIds: ["mara", "leo"],
      venueId: "square",
      zoneId: f.zone,
      facts: ["Residents shared this Zone during the absence."],
    };
  f.state.returnCatchup = {
    capture,
    batch: {
      id: "return",
      status: "running",
      from: capture.at,
      until: f.at,
      budgetDate: f.at.slice(0, 10),
      opportunityLimit: 1,
      opportunities: [opportunity],
      records: [{ opportunityId: opportunity.id, status: "queued" }],
    },
  };
  await f.service.queueReturnOpportunity("return", opportunity, capture);
  const input = f.queued[0].input;
  f.payload({
    ...f.encounter(input),
    keep: [
      {
        id: "learn",
        for: ["mara"],
        class: "information",
        text: "Leo said their afternoon was quiet.",
        source: ["answer"],
      },
    ],
    requires: ["learn"],
  });
  const result = await f.service.handler.generate(input);
  f.service.handler.apply(f.state, input, result, { retrying: false });
  assert.equal(f.state.returnCatchup.batch!.records![0].status, "settled");
  assert.equal(f.state.returnCatchup.capture!.continuityRevision, f.state.continuity.revision);
  assert.equal(f.state.returnCatchup.capture!.episodeRevision, f.state.episodes.revision);
  assert(f.views("mara").length);
  assert(!f.state.socialOutbox?.length);
  assert.equal(f.calls.length, 1);
  assert.equal(coerceVillageState(f.state).returnCatchup!.capture!.episodeRevision, f.state.episodes.revision);
});
await runCase("resident-planning/live-perception", async () => {
  const f = fixture();
  for (const resident of f.state.villagers) resident.relationshipScene = { id: "closed-together", endedAt: f.at };
  await f.service.reconcile(f.now);
  const job = f.queued.at(-1)!;
  const input = job.input;
  assert.equal(job.subjectId, "relationship");
  assert.equal(job.automaticDate, f.at.slice(0, 10));
  assert.deepEqual(
    input.context.perception.map(({ id }: { id: string }) => id),
    ["mara", "leo"],
  );
  const line = "I feel at ease when you are here.";
  f.payload({
    keep: [
      { owner: "mara", answer: [line] },
      { owner: "leo", answer: ["I am curious about you."] },
    ],
  });
  const result = await f.service.handler.generate(input);
  assert.equal(f.calls.length, 1);
  const paused = structuredClone(f.state);
  paused.backgroundPace = "off";
  assert.equal(f.service.handler.valid(paused, input), false);
  f.service.handler.apply(paused, input, result, { retrying: false });
  assert(!paused.processedActionIds.includes(input.context.narration.opportunity.id));
  assert.equal(perceptionPrompt(paused, ["mara", "leo"]).length, 2);
  f.service.handler.apply(f.state, input, result, { retrying: false });
  assert.equal(continuityRelationships(f.state, f.at)[0].scores[0].answer, line);
  assert.equal(perceptionPrompt(f.state, ["mara", "leo"]).length, 0);
  f.state.villagers[0].perceptionDue = { id: "b".repeat(64), at: f.at };
  await f.service.reconcile(f.now);
  const refresh = f.queued.at(-1)!.input;
  f.payload({ keep: [{ owner: "mara", unchanged: true }] });
  const unchanged = await f.service.handler.generate(refresh);
  f.service.handler.apply(f.state, refresh, unchanged, { retrying: false });
  assert.equal(perceptionPrompt(f.state, ["mara"]).length, 0);
  assert.equal(continuityRelationships(coerceVillageState(f.state), f.at)[0].scores[0].answer, line);
});
await runCase("resident-planning/catchup-relationship", async () => {
  const returned = new Date(),
    f = fixture(new Date(returned.getTime() - 2 * 60 * 60_000));
  const state = f.state;
  state.backgroundPace = "quiet";
  for (const resident of state.villagers) resident.cardSnapshot.capturedAt = f.at;
  const departure = captureReturnContext(state, f.now);
  state.returnCatchup = { capture: departure };
  discoverReturnBatch(state, returned, "before-first-scene");
  assert.equal(state.returnCatchup.batch?.relationshipRefresh, undefined);
  state.villagers[0].relationshipScene = { id: "completed-scene", endedAt: f.at };
  const capture = captureReturnContext(state, f.now);
  state.returnCatchup = { capture };
  discoverReturnBatch(state, returned, "after-first-scene");
  const batch = state.returnCatchup.batch!;
  assert.equal(batch.relationshipRefresh, true);
  assert.equal(batch.opportunityLimit, 2);
  assert(batch.opportunities!.length <= 1, "the final write reserves part of Quiet's existing allowance");
  batch.status = "running";
  for (const record of batch.records!) {
    reserveEventAttempt(state, record.opportunityId, batch.budgetDate, returned.getTime(), batch.id);
    record.status = "settled";
  }
  const afterHistory = "Mara appreciated being asked about her craft.";
  for (const [id, text, witnesses] of [
    ["settled-history", afterHistory, ["mara"]],
    ["private-player-input", "PLAYER ONLY SENTINEL", ["player"]],
  ] as const)
    retainNativeFact(
      state,
      { id, kind: "initialization", targetId: id, revision: 1, text, witnesses: [...witnesses] },
      returned.toISOString(),
      { about: ["player"] },
    );
  assert(appendReturnRelationshipRefresh(state, batch));
  assert(!appendReturnRelationshipRefresh(state, batch));
  const final = batch.opportunities!.at(-1)!;
  assert.equal(final.kind, "relationship");
  assert.deepEqual(final.actorIds, ["mara"]);
  assert.equal(coerceVillageState(state).returnCatchup!.batch!.opportunities!.at(-1)!.kind, "relationship");
  await f.service.queueReturnOpportunity(batch.id, final, capture);
  const input = f.queued.at(-1).input;
  assert.equal(input.context.narration.historical, undefined);
  assert.equal(input.catchup.batchId, batch.id);
  const line = "I liked how curious you were.";
  f.payload({
    keep: [
      {
        owner: "mara",
        answer: [line],
      },
    ],
  });
  reserveEventAttempt(state, "paid-final", batch.budgetDate, returned.getTime(), batch.id);
  const result = await f.service.handler.generate(input);
  const prompt = JSON.stringify(f.calls[0]);
  assert(prompt.includes(afterHistory), "capture uses post-history continuity");
  assert(!prompt.includes("PLAYER ONLY SENTINEL"));
  assert(!prompt.includes('"gmPrivateInput"'));
  const stale = structuredClone(state);
  stale.villagers[0].cardSnapshot.name = "Changed identity";
  f.service.handler.apply(stale, input, result, { retrying: false });
  assert.deepEqual(stale.returnCatchup!.batch!.records!.at(-1)!.outcome, { relationshipBlurbs: 0 });
  f.service.handler.apply(state, input, result, { retrying: false });
  f.service.handler.apply(state, input, result, { retrying: false });
  assert.equal(f.calls.length, 1);
  assert.deepEqual(state.returnCatchup!.batch!.records!.at(-1)!.outcome, { relationshipBlurbs: 1 });
  assert.equal(state.episodes.records.at(-1)?.segments.length, 0);
  assert.equal(state.episodes.records.at(-1)?.opportunity?.kind, "relationship");
  const profiles = continuityRelationships(coerceVillageState(state), returned.toISOString());
  assert.equal(profiles[0].scores[0].answer, line);
  assert.equal(profiles[0].scores[0].score, 0);
  assert.equal(profiles[1].scores[0].answer, undefined);
});

await runCase("resident-planning/protected-context", async () => {
  const f = fixture(),
    secret = "FORGOTTEN CIRCUMSTANCE SENTINEL",
    corrected = "The village is peaceful.",
    holders = ["player", "mara", "leo"].map((id) => continuityActor(f.state, id)!);
  seedFoundingCircumstances(
    f.state,
    readFoundingCircumstances([{ scope: "village", summary: secret }], [], f.at),
    holders.map((row) => row.id),
    f.at,
  );
  const record = f.state.continuity.records.at(-1)!,
    heads = Object.fromEntries(
      holders.map((holder) => [continuityHolderKey(holder), record.heads[continuityHolderKey(holder)].revision]),
    );
  f.state.continuity = protectContinuity(
    f.state.continuity,
    { id: record.id, recordRevision: record.revision, heads },
    holders,
    "correct-circumstance",
    f.at,
    { text: corrected },
  );
  for (const resident of f.state.villagers)
    for (const activity of resident.agenda!.routineProfile!.activities)
      activity.activity = "FORGOTTEN ROUTINE SENTINEL";
  await f.service.reconcile(f.now);
  const input = f.queued[0].input;
  f.payload({});
  await f.service.handler.generate(input);
  const packet = JSON.parse(f.calls[0][1].content);
  assert(packet.continuity.protections.some((row: { id: string }) => row.id === record.id));
  const prompt = String(f.calls[0][0].content) + JSON.stringify(packet);
  assert(!prompt.includes(secret), "protected old wording stays out of the serialized prompt");
  assert(!prompt.includes("FORGOTTEN ROUTINE SENTINEL"));
  assert(prompt.includes(corrected), "canonical corrected circumstances are required common context");
  assert.equal(
    f.state.narrative!.situations[0].summary,
    secret,
    "administrative continuity edits preserve native mechanics",
  );
  for (const onlyUnrelated of [false, true]) {
    const next = fixture();
    if (onlyUnrelated) {
      const outside = structuredClone(next.state.villagers[0]);
      outside.characterId = "outside";
      outside.cardSnapshot = { ...outside.cardSnapshot, id: "outside", name: "Outside" };
      outside.agenda = null;
      next.state.villagers.push(outside);
    }
    const ids = onlyUnrelated ? ["outside"] : ["player", "mara", "leo"],
      situations = readFoundingCircumstances([{ scope: "village", summary: secret }], [], next.at);
    seedFoundingCircumstances(next.state, situations, ids, next.at);
    if (!onlyUnrelated) {
      const row = next.state.continuity.records.at(-1)!,
        owners = ids.map((id) => continuityActor(next.state, id)!);
      next.state.continuity = protectContinuity(
        next.state.continuity,
        {
          id: row.id,
          recordRevision: row.revision,
          heads: Object.fromEntries(
            owners.map((owner) => [continuityHolderKey(owner), row.heads[continuityHolderKey(owner)].revision]),
          ),
        },
        owners,
        "forget-all",
        next.at,
        { forget: true },
      );
    }
    const mail = captureContinuityContext(next.state, ["player", "mara"], "An unrelated greeting", next.at);
    assert(
      !JSON.stringify(mail.prompt.entries).includes(secret),
      "unavailable circumstances neither block shared mail capture nor become learned context",
    );
    await next.service.reconcile(next.now);
    await next.service.handler.generate(next.queued[0].input);
    assert.equal(
      next.calls.length,
      1,
      "all-holder Forget and unrelated-holder-only facts do not block ordinary new opportunities",
    );
  }
});

await runCase("resident-planning/live-scene", async () => {
  function scene(f: ReturnType<typeof fixture>, zoneId: string, startedAt = f.at) {
    return zoneEventScene(
      coerceSession({
        version: 5,
        id: "active-scene",
        placeId: "square",
        placeName: "Square",
        villageSeed: f.state.seed,
        zoneId,
        sceneRevision: 1,
        startedAt,
        lastActivityAt: startedAt,
        status: "active",
        activeIds: ["mara", "leo"],
        participants: ["mara", "leo"].map((characterId) => ({ characterId, name: characterId, doing: "Free time" })),
        sceneAttendance: {
          capturedAt: startedAt,
          layout: captureSceneLayout(f.state.venues[0]),
          occupants: ["mara", "leo"].map((characterId) => ({
            characterId,
            name: characterId,
            doing: "Free time",
            zoneId: f.zone,
          })),
        },
      }),
      f.state.venues[0],
    );
  }
  const local = fixture();
  local.scene(scene(local, local.zone));
  await local.service.reconcile(local.now);
  assert.equal(local.queued.length, 0, "same-zone active local cast is not an absent-player opportunity");
  const queued = fixture();
  await queued.service.reconcile(queued.now);
  queued.scene(scene(queued, queued.zone));
  await assert.rejects(queued.service.handler.generate(queued.queued[0].input), /live Scene/);
  assert.equal(queued.calls.length, 0);
  const remote = fixture();
  remote.scene(scene(remote, "exterior"));
  await remote.service.reconcile(remote.now);
  assert.equal(
    remote.queued[0].input.context.narration.opportunity.kind,
    "encounter",
    "ordinary offscreen dialogue in another actual Zone stays separate",
  );
  const later = fixture();
  await later.service.reconcile(later.now);
  later.scene(scene(later, later.zone, new Date(later.now.getTime() + 60000).toISOString()));
  await later.service.handler.generate(later.queued[0].input);
  assert.equal(later.calls.length, 1, "a later arrival cannot change the earlier admitted audience");
});

await runCase("resident-planning/mail-initiative", async () => {
  const f = fixture(new Date(Date.now() - 120000)),
    mara = continuityActor(f.state, "mara")!,
    leo = continuityActor(f.state, "leo")!;
  for (let index = 0; index < 20; index++)
    retainNativeFact(
      f.state,
      {
        id: "motive-" + index,
        kind: "initialization",
        targetId: "mara",
        revision: 1,
        text: "Mara wants a new studio theme " + index + ". " + "A detailed personal intention. ".repeat(65),
        witnesses: ["mara"],
      },
      f.at,
      { class: "desire", owner: mara },
    );
  retainNativeFact(
    f.state,
    {
      id: "leo-motive",
      kind: "initialization",
      targetId: "leo",
      revision: 1,
      text: "Leo wants a quiet afternoon.",
      witnesses: ["leo"],
    },
    f.at,
    { class: "desire", owner: leo },
  );
  await f.service.reconcile(f.now);
  const first = f.queued[0].input,
    offered = first.context.narration.context.offered.find((row: any) => row.holder.id === "mara").ids;
  assert(offered.length > 0 && offered.length < 20, "the actual bounded capture leaves some motives for later");
  const result = f.service.handler.recoverSavedResult!(first, [
    savedPlanningReply(first, { mail: { senderId: "mara", text: "Dear friend, how have you been? — Mara" } }),
  ]);
  f.service.handler.apply(f.state, first, result, { retrying: false });
  const written = f.state.episodes.records.at(-1)!;
  assert.deepEqual(
    written.offered,
    [{ holder: mara, ids: offered }],
    "only the actual writer advances fitted initiative",
  );
  Object.assign(f.state, coerceVillageState(JSON.parse(JSON.stringify(f.state))));
  await f.service.reconcile(new Date(f.now.getTime() + 60000));
  assert.equal(f.queued.length, 1, "A settled shared visit is not repurchased on the next refresh");
  await f.service.reconcile(new Date(f.now.getTime() + 86_400_000));
  const second = f.queued[1].input.context.narration.context.offered.find((row: any) => row.holder.id === "mara").ids;
  assert(
    second.some((id: string) => !offered.includes(id)),
    "accepted mail rotates bounded motive coverage after cold reopen",
  );
});

await runCase("resident-planning/delayed-meeting", async () => {
  const source = new Date(Date.now() - 3 * 3600000);
  source.setUTCMinutes(0, 0, 0);
  const f = fixture(source);
  // This case tests delayed meeting recovery, without unrelated avoidance destinations in the candidate pool.
  f.state.venues = f.state.venues.filter((venue) => venue.id === "square");
  for (const resident of f.state.villagers)
    resident.agenda!.activeDay = {
      dateKey: source.toISOString().slice(0, 10),
      weekday: new Intl.DateTimeFormat("en", { weekday: "long", timeZone: "UTC" }).format(source),
      scheduleInformed: false,
      blocks: resident.agenda!.day,
    };
  const local = new ZonedDate(source, "UTC"),
    plan = socialPlanCandidates(f.state, local).find((row) => row.kind === "meeting")!;
  assert(plan);
  acceptSocialPlan(f.state, [plan], plan.id, local);
  const at = new Date(source);
  at.setUTCHours(Math.floor(plan.startMinute / 60), (plan.startMinute % 60) + 1, 0, 0);
  await f.service.reconcile(at, true);
  const input = f.queued[0].input;
  f.payload(f.encounter(input));
  const result = await f.service.handler.generate(input);
  const releaseClock = configureVillageClock({
    now: () => new Date(Date.parse(input.context.narration.context.at) + 3600000),
    observe: async () => null,
  });
  try {
    f.service.handler.apply(f.state, input, result, { retrying: false });
  } finally {
    releaseClock();
  }
  assert.equal(
    f.state.residentPlans.plans.find((row) => row.id === plan.id)!.status,
    "completed",
    "provider delay beyond an unchanged meeting interval does not erase its captured event",
  );
  assert.equal(f.calls.length, 1);
});

await runCase("resident-planning/strict-input", async () => {
  const f = fixture(),
    home = homeFixture("home", "residence"),
    secret = "REMOTE_ROOM_SENTINEL_774";
  home.zones!.find((zone) => zone.kind === "public")!.description = secret;
  home.residentIds = ["mara"];

  home.occupancy.residentCharacterId = "mara";
  home.access!.managerIds = ["mara"];
  f.state.venues.push(home);
  f.state.venues[0].access!.managerIds = ["mara"];
  f.state.venues[0].zones!.find((zone) => zone.id === f.zone)!.access!.managerIds = ["mara"];
  requestResidenceMove(f.state, "leo", "home", "villager", "", "private-home-request", f.now);
  await f.service.reconcile(f.now);
  const input = f.queued[0].input;
  assert.throws(() => readResidentPlanningInput({ ...input, admitted: { wishes: [] } }));
  f.payload({ ...f.encounter(input), meaning: { wishChanges: [] } });
  await assert.rejects(f.service.handler.generate(input));
  assert.equal(f.calls.length, 1);
  assert.equal(f.state.planningUsage.count, 0);
  assert(!JSON.stringify(f.calls[0]).includes(secret), "valid native scopes do not reveal remote room contents");
  for (const field of [
    "access-zone",
    "access-policy",
    "residence-zone",
    "duplicate-manager",
    "offstage-manager",
    "unrelated-request",
  ]) {
    const corrupt = structuredClone(input),
      capture = corrupt.context.narration;
    if (field === "access-zone") capture.access[0].authorities[0].zones[0].description = secret;
    if (field === "access-policy") capture.access[0].authorities[0].zones[0].policy.description = secret;
    if (field === "residence-zone") capture.residence.homes[0].sleepZones[0].description = secret;
    if (field === "duplicate-manager") capture.access[0].authorities[0].zones[0].policy.managerIds = ["mara", "mara"];
    if (field === "offstage-manager") capture.access[0].authorities[0].actorId = "unrelated";
    if (field === "unrelated-request") {
      capture.residence.requests[0].person = "unrelated";
      capture.residence.requests[0].requiredIds = ["unrelated"];
    }
    assert.throws(() => readResidentPlanningInput(corrupt), undefined, field);
    await assert.rejects(f.service.handler.generate(corrupt));
    assert.equal(f.calls.length, 1, "invalid stored scope is rejected before another provider admission");
    assert(!narrationAccessPrompt(capture.access).includes(secret));
    assert(!narrationResidencePrompt(capture.residence).includes(secret));
  }
});

await runCase("resident-planning/background-recovery", async () => {
  const f = fixture(),
    storage = sceneHistoryFixture(),
    repository = createVillageRepository(() => storage.gate.documents);
  let failPages = false;
  f.state.venues[0].access!.managerIds = ["mara"];
  f.state.venues[0].zones!.find((zone) => zone.id === f.zone)!.access!.managerIds = ["mara"];
  const create = storage.documents.create;
  storage.documents.create = async (input: any) => {
    if (failPages && input.kind === "memory-page") throw Error("injected native page failure");
    return create(input);
  };
  try {
    await repository.mutateAuthority((state) => Object.assign(state, f.state), { memories: true });
    Object.assign(f.state, await repository.readAuthority({ memories: true }));
    await f.service.reconcile(f.now);
    const work = f.queued[0];
    const response = f.encounter(work.input);
    response.encounter.lines[0].text = "Leo, you have standing permission to use this room.";
    f.payload({
      ...response,
      commands: [
        {
          id: "grant",
          type: "permission.grant",
          by: "mara",
          visitor: "leo",
          venue: "square",
          zone: f.zone,
          at: "hello",
          source: ["hello"],
        },
      ],
      requires: ["grant"],
    });
    const worker = createBackgroundWork({
      villagesDocuments: () => storage.gate.documents,
      villagesLogger: () => ({ warn() {}, info() {}, error() {} }),
      readVillageAuthority: (options: any) => repository.readAuthority(options),
      mutateVillageAuthority: (update: any, options: any) => {
        assert.equal(options.memories, true);
        return repository.mutateAuthority(update, options);
      },
      readVillageState: () => {
        throw Error("native planner must use raw authority");
      },
      mutateVillageState: () => {
        throw Error("native planner must publish in its raw root CAS");
      },
      withUsagePurpose: (_purpose: string, run: any) => run(),
      measurePipeline: (_name: string, _facts: any, run: any) => run(),
      runtimeDebug() {},
      backgroundCalls: f.background.backgroundCalls,
      withCurrentJobWrite: (run: any) => repository.withAuthorityLock!(run),
      handlers: [["resident-planning", f.service.handler]],
    } as any);
    await worker.villageBackgroundPresence("planner-test", true);
    failPages = true;
    await worker.queueBackgroundJob(work);
    await worker.settleBackgroundWork();
    const failed = (await worker.backgroundWorkSummaries())[0];
    assert.equal(failed.status, "failed");
    assert.equal(failed.requests, 1);
    assert.equal(f.calls.length, 1);
    assert(
      [...storage.rows.values()].some((row) => row.kind === "background-work" && row.data.hasResult),
      "the actual worker retains its purchased native result before page failure",
    );
    assert.equal((await repository.readAuthority({ memories: true })).planningUsage.count, 0);
    assert.equal(
      (await repository.readAuthority({ memories: true })).venues[0].access!.permissions.length,
      0,
      "a failed history write cannot publish an unaccepted native grant",
    );
    failPages = false;
    await worker.retryBackgroundJob(failed.id, failed.attempt, "retry-native", failed.instanceId);
    await worker.settleBackgroundWork();
    const completed = (await worker.backgroundWorkSummaries())[0],
      accepted = await repository.readAuthority({ memories: true });
    assert.equal(completed.status, "completed");
    assert.equal(accepted.planningUsage.count, 1);
    assert.equal(accepted.venues[0].access!.permissions.length, 1);
    assert.equal(accepted.venues[0].access!.permissions[0].sceneId, null);
    assert(
      ![...storage.rows.values()].some((row) => row.kind === "venue-visit"),
      "actual background native acceptance never creates a fake Scene",
    );
    assert(
      accepted.episodes.records.some((row) => row.opportunity?.id === work.input.context.narration.opportunity.id),
    );
    assert.equal(f.calls.length, 1, "page recovery reuses the saved result with zero further requests");
    await repository.mutateAuthority((state) => {
      state.processedActionIds = [];
      state.villagers[0].incarnation = "replacement";
    });
    await worker.queueBackgroundJob(work);
    await worker.settleBackgroundWork();
    assert.equal((await repository.readAuthority({ memories: true })).planningUsage.count, 1);
    assert.equal(
      f.calls.length,
      1,
      "durable background acceptance wins over bounded action-ID eviction and later identity changes",
    );
  } finally {
    storage.release();
  }
});
