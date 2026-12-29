import { prepareScenePrompt } from "./fixtures/villages-scene-writing.fixture.js";
import { venueFixture } from "./helpers/venues.fixture.js";
import { readEffectiveVillagerCard } from "../packages/villages/src/server/adapters/engine/catalog.js";
import { acceptNarration } from "../packages/villages/src/server/domain/rules/narration-native.js";
import {
  authoredLoreId,
  playSourceText,
  relationshipPlayView,
} from "../packages/villages/src/server/domain/rules/authored-relationships.js";
import { defaultVillageFixture as defaultVillageState } from "./helpers/venues.fixture.js";
// Test cases: starting-history/cold-authority, starting-history/save-recovery, starting-history/source-validation, starting-history/creator-conflict, starting-history/incarnation-fence, starting-history/established-perspective, starting-history/later-arrivals, starting-history/concurrent-arrivals, starting-history/ten-card-cost, starting-history/existing-save-cost, starting-history/lore-admission, starting-history/lore-overflow, starting-history/played-status, starting-history/retained-reading-retry, starting-history/roster-identities, starting-history/review-saved-notes, starting-history/use-cited-history
import assert from "node:assert/strict";
import { runCase } from "../scripts/test-cases.mjs";
import { createVillageRepository } from "../packages/villages/src/server/adapters/storage/village-repository.js";
import { createBackgroundContext } from "../packages/villages/src/server/adapters/operations/background-context-service.js";
import { createBackgroundWork } from "../packages/villages/src/server/jobs/background-service.js";
import { selectedCardPassages } from "../packages/villages/src/server/features/residents/starting-card-passages.js";
import {
  selectLorePassages,
  startingLorePlan,
} from "../packages/villages/src/server/features/residents/starting-lore.js";
import { createStartingTies } from "../packages/villages/src/server/features/residents/starting-ties-service.js";
import { createResidentRoster } from "../packages/villages/src/server/features/residents/resident-roster-service.js";
import { readVillagerCard } from "../packages/villages/src/server/adapters/engine/catalog.js";
import { villageWorldScope } from "../packages/villages/src/server/domain/rules/village-identity.js";
import { captureContinuityContext } from "../packages/villages/src/server/domain/rules/continuity-context.js";
import { applyRelationshipRepair } from "../packages/villages/src/server/domain/rules/repair-relationships.js";
import { continuityRelationships } from "../packages/villages/src/server/domain/rules/continuity-library.js";
import { coerceVillageState } from "../packages/villages/src/server/domain/decoding/village-codec.js";
import { createVillageStateService } from "../packages/villages/src/server/features/world/village-state-service.js";
import { continuityActor } from "../packages/villages/src/server/domain/rules/continuity-actors.js";
import {
  applyContinuityWrite,
  continuityHolderKey,
  continuityViews,
  protectContinuity,
} from "../packages/villages/src/server/domain/rules/continuity.js";
import {
  startingHistoryReady,
  historyReviewed,
  foundingHistoryReady,
} from "../packages/villages/src/server/domain/rules/starting-history.js";
import { backgroundRevision } from "../packages/villages/src/server/domain/rules/background-revision.js";
import { memoryHash } from "../packages/villages/src/server/domain/rules/memory-integrity.js";
import { latestPerspectives } from "../packages/villages/src/server/domain/rules/continuity.js";
import { retainNativeFact } from "../packages/villages/src/server/domain/rules/native-continuity.js";
import { sceneHistoryFixture } from "./helpers/scene-history-store.fixture.js";
const at = "2026-11-09T12:00:00.000Z",
  authored = "Mara taught Leo pottery. Mara worries that Leo takes dangerous risks.";
const result = () => ({
  notes: [
    {
      for: ["mara", "leo"],
      about: ["mara", "leo"],
      text: "Mara taught Leo pottery.",
      class: "experience",
      citations: [{ sourceId: "card:mara:backstory", quote: "Mara taught Leo pottery." }],
    },
    {
      for: ["mara"],
      about: ["leo"],
      text: "Mara worries about Leo taking dangerous risks.",
      class: "perspective",
      citations: [{ sourceId: "card:mara:backstory", quote: "Mara worries that Leo takes dangerous risks." }],
    },
  ],
  conflicts: [],
});
type HistoryPacket = {
  actors: { id: string; name: string; useId?: true }[];
  pending: string[];
  readCards: string[];
  sources: {
    id?: number;
    from?: string;
    content?: string;
    passages?: [number, string][];
    readForLater?: true;
    readLore?: true;
    alsoFrom?: string[];
  }[];
};
const fieldText = (row: HistoryPacket["sources"][number]) =>
  row.content ?? row.passages!.map(([, part]) => part).join("");
const numbers = (row: HistoryPacket["sources"][number]) => row.passages?.map(([number]) => number) ?? [row.id!];
async function fixture(answer: (packet: HistoryPacket, promptBytes: number) => object = result, lore: string[] = []) {
  const storage = sceneHistoryFixture(),
    context = createBackgroundContext();
  const repository = createVillageRepository(() => storage.gate.documents),
    stateService = createVillageStateService(repository);
  const world = coerceVillageState({
    ...defaultVillageState(),
    seed: "starting-world",
    setupAt: at,
    foundedAt: at,
    villagers: ["mara", "leo"].map((id) => ({
      characterId: id,
      incarnation: id + "-one",
      letterFontId: "caveat",
      addedAt: at,
      agenda: null,
      wishes: [],
      cardSnapshot: {
        id,
        name: id,
        revision: 1,
        sourceStatus: "available",
        capturedAt: at,
        backstory: id === "mara" ? authored : "Leo is a potter.",
      },
    })),
  });
  await repository.mutateAuthority(
    (state) => {
      Object.assign(state, world);
    },
    { memories: true },
  );
  let calls = 0,
    fault: "before" | "after" | undefined,
    beforeModel: (() => Promise<void>) | undefined;
  const update = storage.documents.update;
  storage.documents.update = async (input: any) => {
    const failing =
      input.id === "villages-village" && Object.keys(input.data?.startingHistory?.reviewed ?? {}).length
        ? fault
        : undefined;
    if (failing) fault = undefined;
    if (failing === "before") throw Error("Synthetic initial history save failure");
    const saved = await update(input);
    if (failing === "after") throw Error("Synthetic initial history lost acknowledgement");
    return saved;
  };
  const responseBytes: number[] = [];
  const model: any = {
    connectionId: "synthetic",
    model: "synthetic",
    name: "synthetic",
    maxContext: 32000,
    maxOutputTokens: 8192,
    fitContext: (messages: any, options: any) => ({ messages, maxTokens: options.maxTokens }),
    chatComplete: async (messages: { content: string }[], options: { reasoningEffort?: string }) => {
      assert.equal(options.reasoningEffort, "none");
      calls++;
      await beforeModel?.();
      const packet: HistoryPacket = JSON.parse(messages[1].content);
      const content = JSON.stringify({
        retainLore: packet.sources.filter((row) => row.readLore).map(() => true),
        retain: Object.fromEntries((packet.readCards ?? []).map((id) => [id, []])),
        ...answer(packet, Buffer.byteLength(JSON.stringify(messages))),
      });
      responseBytes.push(Buffer.byteLength(content));
      return {
        content,
        finishReason: "stop",
        usage: { totalTokens: 23 },
      };
    },
  };
  const feature = createStartingTies({
    readStartingLore: async () =>
      lore.map((content, index) => ({ id: String(index), bookId: "book", bookName: "Book", name: "Entry", content })),
    pendingStartingHistoryInputs: (seed) => service.pendingStartingHistoryInputs(seed),
    readVillageState: (options) => repository.readAuthority({ ...options, memories: true }),
    mutateVillageState: (mutate, options) => stateService.mutateVillageState(mutate, { ...options, memories: true }),
    queueBackgroundJob: (input) => service.queueBackgroundJob(input),
    settleBackgroundWork: () => service.settleBackgroundWork(),
    villagesLanguageModels: () => ({ resolveForRequest: async () => model }) as any,
    villagesConnectionIdFor: async () => "synthetic",
    completeWithRoom: async (model, messages, maxTokens, options) =>
      context.backgroundCalls.getStore()!(model, messages, maxTokens, options),
  });
  const service = createBackgroundWork({
    withCurrentJobWrite: (work) => repository.withAuthorityLock(work),
    withRepairWork: (work) => storage.gate.work(work),
    villagesDocuments: () => storage.gate.documents,
    villagesLogger: () => ({ debug() {}, info() {}, warn() {}, error() {}, debugOverride() {} }),
    readVillageState: (options) => repository.readAuthority(options),
    mutateVillageState: (mutate, options) => stateService.mutateVillageState(mutate, { ...options, memories: true }),
    withUsagePurpose: (_purpose, work) => work(),
    measurePipeline: (_name, _tags, work) => work(),
    runtimeDebug() {},
    backgroundCalls: context.backgroundCalls,
    handlers: [["starting-ties", feature.handler]],
  });
  const stop = service.startBackgroundWork();
  await service.recoverBackgroundWork();
  return {
    storage,
    repository,
    feature,
    service,
    calls: () => calls,
    responseBytes,
    model,
    fault: (value: "before" | "after") => {
      fault = value;
    },
    beforeModel: (work: () => Promise<void>) => {
      beforeModel = work;
    },
    cold: () => createVillageRepository(() => storage.gate.documents).readAuthority({ memories: true }),
    job: () => [...storage.rows.values()].find((row) => row.kind === "background-work")!,
    close: () => {
      stop();
      storage.release();
    },
  };
}
await runCase("starting-history/ten-card-cost", async () => {
  const tie = "La gardienne du phare lui a sauvé la vie. Mara lui fait entièrement confiance.";
  const incoming = "灯台守は私だ。マラを避けている。";
  const edited = "The composer once promised to teach Leo the violin.";
  const passages = Array.from({ length: 10 }, (_, i) => ({
    id: i === 0 ? "mara" : i === 1 ? "leo" : "resident-" + i,
    content:
      ("Shelf " + i + " contains painted pottery in many shapes and colours. ").repeat(85) + (i === 0 ? tie : ""),
  }));
  const fullBytes = passages.reduce((sum, row) => sum + Buffer.byteLength(row.content), 0);
  const costs: number[] = [];
  const f = await fixture((packet, bytes) => {
    costs.push(bytes);
    if (costs.length === 1) {
      assert.equal(packet.pending.length, 10);
      assert(packet.sources.some((row) => fieldText(row).endsWith(tie) && row.readForLater));
      return {
        notes: [],
        conflicts: [],
        retain: {
          ...Object.fromEntries(packet.readCards.map((id) => [id, []])),
          mara: [
            { sourceId: "card:mara:backstory", quote: "La gardienne du phare" },
            { sourceId: "card:mara:backstory", quote: tie },
          ],
        },
      };
    }
    // Every existing character remains addressable, including those without a retained passage.
    assert.equal(packet.actors.filter((actor) => actor.id !== "player").length, 9 + costs.length);
    assert(!packet.sources.some((row) => fieldText(row).includes("Shelf ")));
    const prior = packet.sources.find((row) => fieldText(row) === tie);
    assert(prior && !prior.readForLater);
    const ids = packet.sources.flatMap(numbers);
    assert.deepEqual(
      ids,
      ids.map((_, index) => index + 1),
    );
    assert(!packet.sources.some((row) => row.content === "La gardienne du phare"));
    if (costs.length === 2) {
      const card = packet.sources.find((row) => fieldText(row) === incoming);
      assert(card?.readForLater);
      assert.equal(card.passages?.length, 2);
      assert(bytes < fullBytes / 5, "one Visitor should cost a fraction of the ten unchanged card bodies");
      return {
        conflicts: [],
        retain: { guest: numbers(card) },
        notes: [
          {
            for: ["mara"],
            about: ["guest"],
            class: "perspective",
            text: "Mara trusts the keeper.",
            citations: [...numbers(prior), numbers(card)[0]],
          },
          {
            for: ["guest"],
            about: ["mara"],
            class: "perspective",
            text: "The keeper avoids Mara.",
            citations: numbers(card),
          },
        ],
      };
    }
    assert(packet.sources.some((row) => fieldText(row) === incoming && !row.readForLater));
    assert(
      packet.sources.some((row) => row.content === edited && row.readForLater),
      "read changed card again",
    );
    assert.deepEqual(packet.readCards.sort(), ["composer", "leo"]);
    return { notes: [], conflicts: [] };
  });
  try {
    await f.repository.mutateAuthority(
      (state) => {
        const original = state.villagers[0];
        state.villagers = passages.map(({ id, content }) => ({
          ...original,
          characterId: id,
          incarnation: id,
          cardSnapshot: { ...original.cardSnapshot, id, name: id, backstory: content },
        }));
      },
      { memories: true },
    );
    await f.feature.prepare();
    const roster = createResidentRoster({
      readVillageState: f.cold,
      mutateVillageState: async (change) => {
        await f.repository.mutateAuthority(change, { memories: true });
        return f.cold();
      },
      queueStartingTies: f.feature.queue,
      queueVillagerAgenda: async () => {},
      retireBackgroundResident: () => {},
      findVillagerCard: async (id) =>
        readVillagerCard({
          id,
          comment: "",
          data: { name: id, scenario: id === "guest" ? incoming : "The composer is visiting." },
        }),
    });
    const scope = villageWorldScope(await f.cold());
    await roster.setVisitor("guest", scope, true);
    await f.service.settleBackgroundWork();
    const village = await f.cold();
    assert(startingHistoryReady(village));
    assert.deepEqual(
      captureContinuityContext(village, ["mara", "guest"], "", at)
        .prompt.relationships?.map((row) => row.perspective)
        .sort(),
      ["Mara trusts the keeper.", "The keeper avoids Mara."],
    );
    const trust = "Mara lui fait entièrement confiance.";
    const source = village.episodes.records
      .flatMap((episode) => episode.grounding)
      .find((row) => row.excerpt === trust);
    assert(source);
    assert.equal(source.fingerprint, memoryHash(passages[0].content));
    const start = passages[0].content.indexOf(trust);
    assert.deepEqual(source.range, { start, end: start + trust.length });
    await f.repository.mutateAuthority(
      (state) => {
        state.villagers[1].cardSnapshot.backstory = edited;
      },
      { memories: true },
    );
    await roster.setVisitor("composer", scope, true);
    await f.service.settleBackgroundWork();
    await f.feature.prepare();
    assert(startingHistoryReady(await f.cold()));
    assert.equal(costs.length, 3);
    console.log(
      `Starting history, simulated UTF-8 bytes (Founding, Visitor, Visitor with edited card): prompts ${costs.join(", ")}; responses ${f.responseBytes.join(", ")}.`,
    );
  } finally {
    f.close();
  }
});
await runCase("starting-history/existing-save-cost", async () => {
  const ties = Array.from({ length: 10 }, (_, i) => "Leo trusts visitor " + i + ".");
  const dense = ties.join(" ");
  const f = await fixture((packet) => {
    if (packet.pending.includes("first")) {
      assert.deepEqual(packet.readCards.sort(), ["first", "leo", "mara"]);
      return {
        notes: [],
        conflicts: [],
        retain: {
          first: [],
          mara: [{ sourceId: "card:mara:backstory", whole: true }],
          leo: ties.map((quote) => ({ sourceId: "card:leo:backstory", quote })),
        },
      };
    }
    assert.deepEqual(packet.readCards, ["second"]);
    assert.deepEqual(
      packet.sources.map(fieldText).filter((content) => content.includes("Leo trusts")),
      [dense],
      "keep one authored field when individual excerpt IDs would cost more",
    );
    assert(!packet.sources.find((row) => fieldText(row) === dense)?.readForLater);
    return { notes: [], conflicts: [] };
  });
  try {
    await f.repository.mutateAuthority(
      (state) => {
        state.villagers[1].cardSnapshot.backstory = dense;
        state.startingHistory.reviewed = Object.fromEntries(state.villagers.map((v) => [v.characterId, v.incarnation]));
      },
      { memories: true },
    );
    await f.feature.prepare();
    assert.equal(f.calls(), 0, "opening an existing save never pays to index cards");
    for (const id of ["first", "second"]) {
      await f.repository.mutateAuthority(
        (state) => {
          const base = state.villagers[0];
          state.villagers.push({
            ...base,
            characterId: id,
            incarnation: id,
            cardSnapshot: { ...base.cardSnapshot, id, name: id, backstory: id },
          });
        },
        { memories: true },
      );
      await f.feature.prepare();
      assert(startingHistoryReady(await f.cold()));
    }
    assert.equal(f.calls(), 2);
  } finally {
    f.close();
  }
});
await runCase("starting-history/later-arrivals", async () => {
  const note = (owner: string, subject: string, text: string, sourceId: string) => ({
    for: [owner],
    about: [subject],
    class: "perspective",
    text,
    citations: [{ sourceId }],
  });
  const lore = "Mara confía en Ada por encima de casi todos. Ada evita a Mara.";
  const packets: string[][] = [];
  const f = await fixture(
    (packet) => {
      packets.push(packet.pending);
      const friendship = note("mara", "player", "The player is Mara's closest friend.", "persona:identity");
      if (packet.pending.includes("mara")) return { notes: [friendship], conflicts: [] };
      if (packet.pending.includes("ada")) {
        const sourceId = packet.sources.find((row) => fieldText(row).includes(lore))!.id;
        return {
          notes: [
            note("mara", "ada", "Mara trusts Ada.", sourceId),
            note("ada", "mara", "Ada avoids Mara.", sourceId),
            note("ada", "player", "Ada has a crush on the player.", "card:ada:scenario"),
            friendship,
          ],
          conflicts: [],
        };
      }
      return {
        notes: [
          note("john", "ada", "John enjoys Ada's company.", "card:john:scenario"),
          note("ada", "john", "Ada enjoys John's company.", "card:john:scenario"),
        ],
        conflicts: [],
      };
    },
    [lore],
  );
  const mutate = async (change: Parameters<typeof f.repository.mutateAuthority>[0]) => {
    await f.repository.mutateAuthority(change, { memories: true });
    return f.cold();
  };
  const score = async (owner: string, subject: string) => {
    const state = await f.cold();
    return captureContinuityContext(state, [owner, subject], "", at).prompt.relationships?.find(
      (e) => e.for === owner && e.about === subject,
    )?.perspective;
  };
  try {
    await mutate((state) => {
      state.playerPersonaId = "persona";
      state.playerPersonaIdentity = "Mara y yo somos mejores amigas.";
    });
    const roster = createResidentRoster({
      readVillageState: f.cold,
      mutateVillageState: mutate,
      queueStartingTies: f.feature.queue,
      queueVillagerAgenda: async () => {},
      retireBackgroundResident: () => {},
      findVillagerCard: async (id) =>
        readVillagerCard({
          id,
          comment: "",
          data: {
            name: id,
            scenario: id === "ada" ? "Ada s'éprend du joueur." : "John et Ada aiment passer du temps ensemble.",
          },
        }),
    });
    await f.feature.prepare();
    assert.equal(await score("mara", "player"), "The player is Mara's closest friend.");
    const firstDay = await f.cold();
    const owner = continuityActor(firstDay, "mara")!,
      subject = continuityActor(firstDay, "player")!;
    const excerpt = "I gave away the secret you trusted me with.";
    const afterBreach = applyContinuityWrite(
      firstDay.continuity,
      {
        id: "reaction",
        owner,
        holders: [owner],
        about: [subject],
        class: "perspective",
        current: true,
        text: "Mara recoils from the betrayal.",
        sourceIds: ["admission"],
        relationship: true,
      },
      {
        seed: firstDay.seed,
        at,
        episodeId: "betrayal",
        operationId: "betrayal",
        actors: [owner, subject],
        subjects: [subject],
        relationshipActors: [owner, subject],
        continuityRevision: firstDay.continuity.revision,
        protectedRoots: [],
        supplied: [],
        sources: [
          {
            id: "admission",
            seed: firstDay.seed,
            episodeId: "betrayal",
            unitId: "words",
            fingerprint: memoryHash(excerpt),
            actorId: "player",
            kind: "speech",
            excerpt,
            perceptions: [{ actorId: "mara", channel: "words", text: excerpt }],
          },
        ],
      },
    );
    const reaction = afterBreach.versions.at(-1)!;
    assert.equal(reaction.relationship, true);
    const scope = villageWorldScope(await f.cold());
    await mutate((state) =>
      applyRelationshipRepair(
        state,
        "mara",
        "player",
        {
          operationId: "changed-since-founding",
          values: { perspective: "I keep my distance." },
        } as Parameters<typeof applyRelationshipRepair>[3],
        at,
      ),
    );
    await roster.setVisitor("ada", scope, true);
    await f.service.settleBackgroundWork();
    assert.deepEqual(packets, [["mara", "leo"], ["ada"]]);
    assert.equal(await score("mara", "player"), "I keep my distance.");
    assert.equal(await score("mara", "ada"), "Mara trusts Ada.");
    assert.equal(await score("ada", "mara"), "Ada avoids Mara.");
    assert.equal(await score("ada", "player"), "Ada has a crush on the player.");
    assert.equal(await score("leo", "ada"), undefined);
    assert(!continuityRelationships(await f.cold(), at).some((row) => row.characterId === "ada"));
    await roster.addVillager("john");
    await f.service.settleBackgroundWork();
    assert.equal(await score("john", "ada"), "John enjoys Ada's company.");
    assert.equal(await score("ada", "john"), "Ada enjoys John's company.");
    await roster.setVisitor("ada", scope, false);
    await roster.setVisitor("ada", scope, true);
    await mutate((state) => {
      state.visitors![0].firstMetAt = at;
    });
    await roster.addVillager("ada", undefined, undefined, { kind: "visitor", scope });
    await f.feature.prepare();
    assert.equal(await score("ada", "player"), "Ada has a crush on the player.");
    assert.equal(await score("mara", "player"), "I keep my distance.");
    assert.deepEqual(packets, [["mara", "leo"], ["ada"], ["john"]]);
  } finally {
    f.close();
  }
});
await runCase("starting-history/concurrent-arrivals", async () => {
  const independent = await fixture();
  try {
    await independent.feature.prepare();
    const old = await independent.cold();
    const scope = villageWorldScope(old);
    const roster = createResidentRoster({
      readVillageState: independent.cold,
      mutateVillageState: async (mutate) => {
        await independent.repository.mutateAuthority(mutate, { memories: true });
        return independent.cold();
      },
      queueStartingTies: independent.feature.queue,
      queueVillagerAgenda: async () => {},
      retireBackgroundResident: () => {},
      findVillagerCard: async (id) =>
        readVillagerCard({
          id,
          comment: "",
          data: {
            name: id,
            description: id === "later" ? "My sibling is visitor." : "I like tea",
            ...(id === "visitor" ? { scenario: "I often meet Mara.", backstory: "I have never met Mara." } : {}),
          },
        }),
    });
    const attempted: string[][] = [];
    independent.model.chatComplete = async (messages: { content: string }[], options: { reasoningEffort?: string }) => {
      const packet = JSON.parse(messages[1].content);
      assert.equal(options.reasoningEffort, "none");
      attempted.push(packet.pending);
      if (attempted.length === 1) await roster.addVillager("resident");
      if (attempted.length === 1 || attempted.length === 2)
        return { content: "", finishReason: attempted.length === 1 ? "stop" : "length", usage: { totalTokens: 100 } };
      if (attempted.length === 5 && packet.pending.includes("visitor"))
        return {
          content: JSON.stringify({
            notes: [],
            conflicts: [
              {
                actorIds: ["visitor", "mara"],
                question: "Have they met?",
                citations: packet.sources.flatMap(numbers).slice(0, 2),
              },
            ],
          }),
          finishReason: "stop",
          usage: { totalTokens: 50 },
        };
      if (packet.pending.includes("later")) {
        assert.ok(packet.actors.some((a: { id: string }) => a.id === "visitor"));
        const id = packet.sources.find((s: { content: string }) => s.content === "My sibling is visitor.").id;
        if (attempted.length === 3)
          return {
            content: JSON.stringify({
              notes: [],
              conflicts: [
                {
                  actorIds: ["later", "visitor"],
                  question: "Are they siblings?",
                  citations: [id, packet.sources.find((s: { content: string }) => s.content === "I like tea").id],
                },
              ],
            }),
            finishReason: "stop",
            usage: { totalTokens: 45 },
          };
        return {
          content: JSON.stringify({
            notes: [
              {
                for: ["later", "visitor"],
                about: ["later", "visitor"],
                text: "They are siblings.",
                class: "information",
                citations: [id],
              },
            ],
            conflicts: [],
          }),
          finishReason: "stop",
          usage: { totalTokens: 50 },
        };
      }
      return {
        content: JSON.stringify({ notes: [], conflicts: [] }),
        finishReason: "stop",
        usage: { totalTokens: 50 },
      };
    };
    await roster.setVisitor("visitor", scope, true);
    await independent.service.settleBackgroundWork();
    assert.equal(attempted.length, 2, "Failure wakes the next independently admitted arrival");
    await roster.setVisitor("later", scope, true);
    await independent.service.settleBackgroundWork();
    await independent.feature.prepare();
    assert.deepEqual(attempted, [["visitor"], ["resident"], ["later"]]);
    const first = (await independent.cold()).startingHistory;
    assert.equal(first.conflicts.length, 1);
    const pendingJob = [...independent.storage.rows.values()].find(
      (r) => r.kind === "background-work" && r.data.status === "failed",
    )!;
    await assert.rejects(
      independent.service.retryBackgroundJob(
        pendingJob.id,
        pendingJob.data.attempt,
        "retry-held",
        pendingJob.data.instanceId,
      ),
      /review/,
    );
    assert.deepEqual((await independent.cold()).startingHistory.conflicts, first.conflicts);
    await independent.feature.clarify({
      sourceHash: first.sourceHash,
      actorIds: first.conflicts[0].actorIds,
      text: "They are siblings.",
    });
    await independent.service.settleBackgroundWork();
    assert.deepEqual(attempted[3], ["later"], "Clarification cannot buy a previously failed arrival");
    const partial = await independent.cold();
    assert.equal(partial.continuity.records.length, old.continuity.records.length + 1);
    assert.equal(startingHistoryReady(partial, new Set(["later", "mara"])), true);
    assert.equal(startingHistoryReady(partial, new Set(["visitor"])), false);
    assert.equal(startingHistoryReady(partial, new Set(["resident"])), false);
    assert.deepEqual(partial.continuity.relationshipBaselines, old.continuity.relationshipBaselines);
    const failed = [...independent.storage.rows.values()].filter(
      (r) => r.kind === "background-work" && r.data.status === "failed",
    );
    assert.deepEqual(failed.map((r) => r.data.failure.cause).sort(), ["empty_output", "output_limit"]);
    const retry = async (who: string) => {
      const row = failed.find((r) => r.data.input.source.pending.includes(who))!;
      await independent.service.retryBackgroundJob(row.id, row.data.attempt, "retry-" + who, row.data.instanceId);
      await independent.service.settleBackgroundWork();
    };
    await retry("visitor");
    const earlier = (await independent.cold()).startingHistory;
    assert.equal(earlier.conflicts.length, 1);
    await independent.feature.clarify({
      sourceHash: earlier.sourceHash,
      actorIds: earlier.conflicts[0].actorIds,
      text: "They have never met.",
    });
    await independent.service.settleBackgroundWork();
    assert.deepEqual(
      attempted.slice(4),
      [["visitor"], ["visitor"]],
      "An earlier person's answer must not buy a later failed arrival.",
    );
    await retry("resident");
    assert.deepEqual(attempted[6], ["resident"]);
    assert.ok(startingHistoryReady(await independent.cold()));
    assert.equal(attempted.length, 7);
  } finally {
    independent.close();
  }
  const batches: string[][] = [];
  const f = await fixture((packet) => {
    batches.push(packet.pending);
    return packet.pending.includes("mara") ? result() : { notes: [], conflicts: [] };
  });
  try {
    let added = false;
    f.beforeModel(async () => {
      if (added) return;
      added = true;
      await f.repository.mutateAuthority(
        (state) => {
          const existing = state.villagers[0];
          for (const id of ["c", "d"])
            state.villagers.push({
              ...existing,
              characterId: id,
              incarnation: id,
              cardSnapshot: { ...existing.cardSnapshot, id, name: id },
            });
        },
        { memories: true },
      );
      await Promise.all([f.feature.queue(), f.feature.queue()]);
    });
    await f.feature.prepare();
    assert.deepEqual(batches, [
      ["mara", "leo"],
      ["c", "d"],
    ]);
    const state = await f.cold();
    assert(startingHistoryReady(state));
    assert.equal(state.continuity.records.length, 2);
  } finally {
    f.close();
  }
});
await runCase("starting-history/played-status", async () => {
  const marriage = "Jennykins est mariée à {{user}}.";
  const trade = "Elle restaure des violons.";
  const bond = "Jennykins et Leo sont amis.";
  const original = [trade, marriage, bond].join(" ");
  // A shared meaning large enough that budgeting each holder separately would omit one revision.
  const oldStatus =
    "Jennykins and the player are married. " +
    "The terms of the union appear in the original register. ".repeat(20).trim();
  const changed = "Jennykins and the player are divorced.";
  const friends = "Jennykins and Leo are friends.";
  const lore = [
    marriage + " Le registre est bleu.",
    ...Array.from({ length: 28 }, (_, i) => "Unrelated archival background " + i),
  ];
  const visitorBelief = "I remember their wedding and assume they are still married.";
  const packets: HistoryPacket[] = [];
  const f = await fixture((packet) => {
    packets.push(packet);
    if (packet.pending.includes("mara")) {
      const book = packet.sources.find((row) => fieldText(row).includes("Le registre"))!;
      const history = packet.sources.find((row) => fieldText(row) === original)!;
      assert.equal(history.passages?.length, 3);
      return {
        notes: [
          {
            for: ["mara", "player"],
            about: ["mara", "player"],
            class: "information",
            text: oldStatus,
            citations: [numbers(history)[1], { sourceId: book.id, quote: marriage }],
          },
          {
            for: ["mara", "leo"],
            about: ["mara", "leo"],
            class: "information",
            text: friends,
            citations: [numbers(history)[2]],
          },
        ],
        conflicts: [],
        retainLore: packet.sources
          .filter((row) => row.readLore)
          .map((row) => (row === book ? [{ quote: marriage }] : null)),
      };
    }
    return {
      notes: [
        {
          for: ["mara", "player", "guest"],
          about: ["player", "mara"],
          class: "information",
          text: oldStatus,
          citations: [{ sourceId: "card:guest:scenario", quote: visitorBelief }],
        },
      ],
      conflicts: [],
    };
  }, lore);
  const mutate = async (change: Parameters<typeof f.repository.mutateAuthority>[0]) => {
    await f.repository.mutateAuthority(change, { memories: true });
    return f.cold();
  };
  let sceneCalls = 0;
  const prepare = async (state: Awaited<ReturnType<typeof f.cold>>, respond: (prompt: string) => string) => {
    const card = readEffectiveVillagerCard(state.villagers[0]);
    return prepareScenePrompt(state, card, "chat", "…", { startedAt: at }, undefined, undefined, {
      reply(prompt) {
        sceneCalls++;
        return respond(prompt);
      },
      lore: async (_ids, _context, _signal, _budget, options) => {
        assert(options?.playSources);
        return [playSourceText(options.playSources, authoredLoreId("book", "0"), "Entry: " + lore[0])];
      },
    });
  };
  try {
    await mutate((state) => {
      state.villagers[0].cardSnapshot.name = "Jennykins";
      state.villagers[0].cardSnapshot.backstory = original;
      state.venues.push(
        venueFixture({ id: "common-room", name: "Common room", description: "A familiar gathering place." }),
      );
    });
    await f.feature.prepare();
    const initial = await f.cold();
    assert(startingHistoryReady(initial), JSON.stringify(f.job().data.error));
    // Original saves have immutable citation receipts but no saved passage index.
    const legacy = structuredClone(initial);
    delete legacy.startingHistory.playSources;
    legacy.villagers[0].cardSnapshot.description = original;
    assert.equal(relationshipPlayView(legacy).villagers[0].cardSnapshot.description, trade);
    legacy.villagers[0].cardSnapshot.backstory = "New unrelated detail. " + original;
    const refreshed = relationshipPlayView(legacy).villagers[0].cardSnapshot.backstory;
    assert(refreshed.includes(trade) && refreshed.includes("New unrelated detail.") && !refreshed.includes(marriage));
    const readEntries = (prompt: string) =>
      prompt
        .split("\n")
        .filter((line) => line.startsWith('{"privateContinuity":'))
        .flatMap((line) => JSON.parse(line).privateContinuity);
    const first = await prepare(initial, (prompt) => {
      const entries = readEntries(prompt).filter((row) => row.text === oldStatus);
      assert.equal(entries.length, 1, "The Scene receives one copy of the shared status.");
      const [entry] = entries;
      assert.deepEqual(entry.holders.map((holder: { for: string }) => holder.for).sort(), ["mara", "player"]);
      return JSON.stringify({
        scene: [
          {
            kind: "speech",
            who: "mara",
            text: changed,
            keep: { for: ["mara", "player"], replace: entry.id, text: changed, class: "information" },
          },
        ],
      });
    });
    assert(first.prompt.includes(trade));
    assert(!first.prompt.includes(marriage) && !first.prompt.includes("est mariée"));
    assert(first.prompt.includes("Le registre est bleu."));
    const publication = await first.generate();
    const playedAt = publication.readset.capturedAt;
    await mutate((state) => {
      const applied = acceptNarration(state, publication, "completed-divorce", playedAt);
      assert(!applied.held && !applied.rejected.length, JSON.stringify(applied.rejected));
      assert.equal(applied.acceptedIds.length, 1);
    });
    const check = async () => {
      const state = await f.cold();
      for (const id of ["mara", "player"]) {
        const views = continuityViews(state.continuity, continuityActor(state, id)!, playedAt, new Set());
        assert(views.some((row) => row.version.text === changed));
        assert(!views.some((row) => row.version.text === oldStatus));
      }
      assert(
        continuityViews(state.continuity, continuityActor(state, "leo")!, playedAt, new Set()).some(
          (row) => row.version.text === friends,
        ),
      );
      const scene = await prepare(state, () =>
        JSON.stringify({ scene: [{ kind: "speech", who: "mara", text: "Hello." }] }),
      );
      assert(scene.prompt.includes(changed) && scene.prompt.includes(friends) && scene.prompt.includes(trade));
      assert(!scene.prompt.includes("est mariée") && !scene.prompt.includes(visitorBelief));
      assert(!readEntries(scene.prompt).some((row) => row.text === oldStatus));
      assert.equal(state.villagers[0].cardSnapshot.backstory, original);
      return scene;
    };
    await check();
    const roster = createResidentRoster({
      readVillageState: f.cold,
      mutateVillageState: mutate,
      queueStartingTies: f.feature.queue,
      queueVillagerAgenda: async () => {},
      retireBackgroundResident: () => {},
      findVillagerCard: async () =>
        readVillagerCard({ id: "guest", comment: "", data: { name: "Guest", scenario: visitorBelief } }),
    });
    await roster.setVisitor("guest", villageWorldScope(await f.cold()), true);
    await f.service.settleBackgroundWork();
    const latest = await f.cold();
    assert.equal(latest.visitors![0].cardSnapshot.scenario, visitorBelief);
    assert.equal(relationshipPlayView(latest).visitors![0].cardSnapshot.scenario, "");
    assert(
      continuityViews(latest.continuity, continuityActor(latest, "guest")!, playedAt, new Set()).some(
        (row) => row.version.class === "experience" && row.version.text.includes(oldStatus),
      ),
    );
    const afterArrival = await check();
    await afterArrival.generate();
    assert.equal(sceneCalls, 2, "one model response per played Scene exchange");
    assert.equal(f.calls(), 2, "one preparation for Founding and one for the Visitor");
    assert.deepEqual(packets[1].readCards, ["guest"]);
    assert(
      !packets[1].sources.some(
        (row) =>
          row.readLore || fieldText(row).includes("Unrelated archival background") || fieldText(row) === original,
      ),
    );
    assert.equal(lore[0], marriage + " Le registre est bleu.");
  } finally {
    f.close();
  }
});
await runCase("starting-history/cold-authority", async () => {
  const f = await fixture();
  try {
    await f.feature.prepare();
    const state = await f.cold();
    assert(startingHistoryReady(state), JSON.stringify(f.job().data));
    assert.equal(f.calls(), 1);
    assert.equal(state.continuity.records.length, 2);
    assert.equal(state.episodes.records.length, 2);
    const history = state.episodes.records[0],
      source = history.grounding.find((source) => source.kind === "context")!;
    assert.equal(source.fingerprint, memoryHash(authored));
    assert.deepEqual(source.range, { start: 0, end: 24 });
    assert.equal(source.excerpt, "Mara taught Leo pottery.");
    assert.deepEqual(source.perceptions, []);
    assert(history.dependencies[history.grounding.find((source) => source.kind === "native")!.unitId].length === 1);
    const mara = continuityActor(state, "mara")!,
      leo = continuityActor(state, "leo")!;
    assert.equal(continuityViews(state.continuity, mara, at, new Set()).length, 2);
    assert.equal(continuityViews(state.continuity, leo, at, new Set()).length, 1);
    assert.equal(continuityViews(state.continuity, continuityActor(state, "player")!, at, new Set()).length, 0);
    const view = continuityViews(state.continuity, mara, at, new Set())[0];
    await f.repository.mutateAuthority(
      (world) => {
        world.continuity = protectContinuity(
          world.continuity,
          {
            id: view.id,
            recordRevision: view.recordRevision,
            heads: { [continuityHolderKey(mara)]: view.headRevision },
          },
          [mara],
          "forget-starting",
          at,
          { forget: true },
        );
      },
      { memories: true },
    );
    await f.feature.prepare();
    assert.equal(f.calls(), 1);
    assert.equal(continuityViews((await f.cold()).continuity, mara, at, new Set()).length, 1);
  } finally {
    f.close();
  }
});
await runCase("starting-history/save-recovery", async () => {
  const self = "I think of myself as a potter.";
  const history = await fixture(() => ({
    notes: [
      ...result().notes,
      {
        class: "perspective",
        for: ["leo"],
        about: ["leo"],
        text: self,
        citations: [{ sourceId: "card:leo:personality", quote: self }],
      },
    ],
    conflicts: [],
  }));
  try {
    await history.repository.mutateAuthority((state) => {
      state.villagers.find((person) => person.characterId === "leo")!.cardSnapshot.personality = self;
    });
    await history.feature.prepare();
    const village = await history.cold();
    assert(startingHistoryReady(village), history.job().data.error);
    assert.equal(history.calls(), 1);
    const recalls = (id: string) =>
      continuityViews(village.continuity, continuityActor(village, id)!, at, new Set()).some(
        (row) => row.version.text === self,
      );
    assert(recalls("leo"));
    assert(!recalls("mara"));
    assert.deepEqual(
      captureContinuityContext(village, ["mara", "leo"], "", at).prompt.relationships?.map((row) => row.perspective),
      [result().notes[1]!.text],
    );
    assert.equal(latestPerspectives(village.continuity).size, 1);
  } finally {
    history.close();
  }
  for (const owners of [["player"], ["mara", "leo"]]) {
    const invalid = await fixture(() => ({ notes: [{ ...result().notes[1], for: owners }], conflicts: [] }));
    try {
      await invalid.feature.prepare();
      assert(!startingHistoryReady(await invalid.cold()));
    } finally {
      invalid.close();
    }
  }
  for (const fault of ["before", "after"] as const) {
    const f = await fixture();
    try {
      f.fault(fault);
      await f.feature.prepare();
      let state = await f.cold();
      assert.equal(startingHistoryReady(state), fault === "after");
      assert.equal(state.continuity.records.length, fault === "after" ? 2 : 0);
      const job = f.job();
      assert.equal(f.calls(), 1);
      assert.equal(job.data.hasResult, true);
      const summary = (await f.service.backgroundWorkSummaries()).find((s) => s.id === job.id)!;
      assert.ok(summary.savedHistoryDigest, fault);
      await f.service.retryBackgroundJob(job.id, job.data.attempt, "retry-" + fault, job.data.instanceId, {
        citedNotesFrom: summary.savedHistoryDigest,
      });
      await f.service.settleBackgroundWork();
      state = await f.cold();
      assert(startingHistoryReady(state));
      assert.equal(state.continuity.records.length, 2);
      assert.equal(state.episodes.records.length, 2);
      assert.equal(f.calls(), 1, "saved initial knowledge replays without another provider request");
      assert.equal(f.job().data.status, "completed");
    } finally {
      f.close();
    }
  }
});
await runCase("starting-history/use-cited-history", async () => {
  const description = "Mara secretly loves Leo.";
  const card = "Blue scarf. " + description;
  for (const variant of [
    "arrival",
    "saved",
    "conflict",
    "stale",
    "wrong-owner",
    "bad-quote",
    "wrong-passage",
    "private-key",
    "mixed",
    "multiple",
    "no-social-evidence",
  ]) {
    const f = await fixture((packet) => {
      const descriptionField = packet.sources.find((row) => row.from === "card:mara:description")!;
      assert.deepEqual(descriptionField.alsoFrom, ["card:leo:description"]);
      assert.equal(descriptionField.id, undefined);
      assert.deepEqual(
        descriptionField.passages?.map(([, text]) => text.trim()),
        ["Blue scarf.", description],
      );
      const [scarf, secret] = numbers(descriptionField);
      const self = {
        for: ["mara"],
        about: variant === "multiple" ? ["mara", "leo"] : ["mara"],
        text: "I am in love.",
        class: "perspective",
        citations: [
          variant === "wrong-owner"
            ? { sourceId: "card:leo:description", quote: description }
            : variant === "bad-quote"
              ? { sourceId: secret, quote: "Mara wears red." }
              : variant === "wrong-passage"
                ? { sourceId: scarf, quote: description }
                : variant === "private-key"
                  ? { sourceId: secret, [description]: true }
                  : secret,
          ...(variant === "mixed" ? result().notes[1].citations : []),
        ],
      };
      return {
        notes: [
          self,
          ...(variant === "no-social-evidence" ? [] : result().notes),
          ...(["saved", "stale", "no-social-evidence"].includes(variant)
            ? [{ ...result().notes[0], class: "information", citations: [] }]
            : []),
        ],
        conflicts:
          variant === "conflict"
            ? [
                {
                  question: "Who taught Leo?",
                  actorIds: ["mara", "leo"],
                  citations: [{ sourceId: "card:mara:backstory" }, { sourceId: "card:leo:backstory" }],
                },
              ]
            : [],
      };
    });
    try {
      await f.repository.mutateAuthority((state) => {
        for (const person of state.villagers) person.cardSnapshot.description = card;
      });
      await f.feature.prepare();
      const job = f.job();
      const summary = (await f.service.backgroundWorkSummaries()).find((s) => s.id === job.id)!;
      if (variant === "private-key" || variant === "wrong-passage") {
        assert.match(job.data.error, /exact, unambiguous authored excerpt/);
        assert(!JSON.stringify(summary).includes(description));
      }
      if (["saved", "stale"].includes(variant)) {
        assert.deepEqual(summary.arrivalIds, ["mara", "leo"]);
        assert.ok(summary.savedHistoryDigest);
        assert(!JSON.stringify(summary).includes(description));
        const recover = () =>
          f.service.retryBackgroundJob(job.id, job.data.attempt, "keep-saved", job.data.instanceId, {
            citedNotesFrom: summary.savedHistoryDigest,
          });
        await f.service.recoverBackgroundWork();
        if (variant === "stale") {
          await f.repository.mutateAuthority((state) => {
            state.villagers[0].incarnation = "mara-two";
          });
          const changed = (await f.service.backgroundWorkSummaries()).find((s) => s.id === job.id)!;
          assert.equal(changed.savedHistoryDigest, undefined);
          assert(!changed.arrivalIds?.includes("mara"));
          await assert.rejects(recover(), /changed/);
        } else {
          await recover();
          await f.service.settleBackgroundWork();
          await recover();
        }
      } else assert.equal(summary.savedHistoryDigest, undefined);
      const state = await f.cold();
      assert.equal(f.calls(), 1);
      if (["arrival", "saved"].includes(variant)) {
        assert.ok(startingHistoryReady(state), job.data.error);
        assert.equal(state.continuity.records.length, 2);
        assert.equal(state.episodes.records.length, 2);
        for (const person of state.villagers) assert.equal(person.cardSnapshot.description, card);
        for (const person of relationshipPlayView(state).villagers)
          assert.equal(person.cardSnapshot.description, "Blue scarf.");
        const recalls = (id: string) =>
          continuityViews(state.continuity, continuityActor(state, id)!, at, new Set()).map((v) => v.version.text);
        assert(recalls("mara").includes(result().notes[1].text));
        assert(!recalls("leo").includes(result().notes[1].text));
        assert(!recalls("player").length);
      } else {
        assert(!startingHistoryReady(state));
        assert.equal(state.startingHistory.conflicts.length, Number(variant === "conflict"));
        assert.equal(state.continuity.records.length, 0);
      }
    } finally {
      f.close();
    }
  }
  const intro = "She collects ceramics.\r\n";
  const mixed = "Her scarf is blue and she secretly trusts {{user}}.";
  const long = intro + mixed + " " + "Fires porcelain. ".repeat(16);
  const original = readVillagerCard({ id: "mara", comment: "", data: { name: "Mara", description: long } });
  assert.match(original.summary, /secretly trusts the player/);
  const f = await fixture((packet) => {
    assert(!packet.sources.some((row) => row.from === "card:mara:summary"));
    if (packet.pending.includes("guest")) {
      assert.deepEqual(packet.readCards, ["guest"]);
      const cached = packet.sources.find((row) => row.from?.startsWith("card:mara:description@"))!;
      assert.equal(cached.content, "and she secretly trusts {{user}}");
      return {
        notes: [
          { for: ["mara"], about: ["mara"], class: "perspective", text: "I am trusting.", citations: [cached.id] },
        ],
        conflicts: [],
      };
    }
    const field = packet.sources.find((row) => row.from === "card:mara:description")!;
    assert.equal(fieldText(field), long);
    const [first, second] = numbers(field);
    assert.equal(field.passages![0][1], intro);
    return {
      notes: [
        {
          for: ["mara"],
          about: ["player"],
          class: "perspective",
          text: "I trust the player.",
          citations: [{ sourceId: second, quote: "and she secretly trusts {{user}}" }],
        },
      ],
      conflicts: [],
      covered: [{ sourceId: first, quote: intro }, numbers(field)[4]],
      retain: { mara: [{ sourceId: second, quote: "and she secretly trusts {{user}}" }], leo: [] },
    };
  });
  try {
    await f.repository.mutateAuthority((state) => {
      const [mara, leo] = state.villagers;
      mara.cardSnapshot.description = long;
      mara.cardSnapshot.summary = original.summary;
      leo.cardSnapshot.summary = "An independent authored summary.";
      leo.cardSnapshot.appearance = long;
      leo.cardSnapshot.scenario = original.summary;
    });
    await f.feature.prepare();
    const state = await f.cold();
    assert.ok(startingHistoryReady(state), f.job().data.error);
    const [mara, leo] = relationshipPlayView(state).villagers.map((p) => p.cardSnapshot);
    assert.match(mara.description, /Her scarf is blue/);
    assert.match(mara.summary, /Her scarf is blue/);
    assert.doesNotMatch(mara.description + mara.summary + leo.appearance, /secretly trusts|collects ceramics/);
    assert.equal(leo.summary, "An independent authored summary.");
    assert.equal(leo.scenario, "", "An exact copy of the condensed summary stays private");
    const passages = state.startingHistory.playSources!["card:mara:description"].spans;
    assert.equal(
      passages.find((row) => row.text === "Fires porcelain.")!.start,
      long.indexOf("Fires porcelain.") + 2 * "Fires porcelain. ".length,
    );
    assert.equal(state.villagers[0].cardSnapshot.description, long);
    // An older save may have withheld only a synthetic preview. Its offsets
    // do not describe the original, which may be copied on another card.
    state.startingHistory.playSources = {
      "card:mara:summary": {
        fingerprint: memoryHash(original.summary),
        spans: [{ start: 0, end: original.summary.length, text: original.summary }],
      },
    };
    const legacy = relationshipPlayView(state);
    assert.equal(legacy.villagers[0].cardSnapshot.description, "");
    assert.equal(legacy.villagers[1].cardSnapshot.appearance, "");
    assert.equal(f.calls(), 1);
    await f.repository.mutateAuthority(
      (village) => {
        const base = village.villagers[1];
        village.villagers.push({
          ...base,
          characterId: "guest",
          incarnation: "guest",
          cardSnapshot: { ...base.cardSnapshot, id: "guest", name: "Guest", appearance: "", scenario: "" },
        });
      },
      { memories: true },
    );
    await f.feature.prepare();
    const later = await f.cold();
    assert.ok(startingHistoryReady(later));
    assert.equal(later.continuity.records.length, 1);
    assert.equal(relationshipPlayView(later).villagers[0].cardSnapshot.description, mara.description);
    assert.equal(f.calls(), 2);
  } finally {
    f.close();
  }
  const lore = "Historia:  \r\n- una carta\r\n\r\n- un libro.";
  const flattened = "Historia: una carta un libro.";
  const uncited = { for: ["leo"], about: ["mara"], text: "Sin evidencia.", class: "information", citations: [] };
  for (const variant of [
    "founding",
    "valid",
    "unknown",
    "uncited-perspective",
    "no-evidence",
    "wrong-quote",
    "duplicate-card",
  ]) {
    const f = await fixture(
      (packet) => ({
        notes: [
          ...(variant === "no-evidence" ? [] : [result().notes[1]]),
          {
            ...uncited,
            for: [variant === "unknown" ? "absent" : "leo"],
            class: variant === "uncited-perspective" ? "perspective" : "information",
          },
        ],
        conflicts: [],
        retain: { " mara": [], leo: [], ...(variant === "duplicate-card" ? { mara: [] } : {}) },
        retainLore: {
          [packet.sources.find((s) => s.readLore)!.id!]: [
            { quote: variant === "wrong-quote" ? "carta nueva" : flattened },
          ],
        },
      }),
      [lore],
    );
    try {
      if (variant !== "valid") {
        await f.repository.mutateAuthority((state) => {
          state.foundingPreparation = { status: "pending", currentId: "", completedIds: [], error: "" };
        });
      }
      await f.feature.prepare();
      const job = f.job();
      if (["founding", "wrong-quote", "duplicate-card"].includes(variant)) {
        const state = await f.cold();
        assert.equal(job.data.status, "completed", job.data.error);
        assert(startingHistoryReady(state));
        assert.equal(state.continuity.records.length, 1);
        if (variant !== "founding") {
          assert.equal(state.startingHistory.cardPassages, undefined);
          assert.equal(state.startingHistory.lorePassages, undefined);
        }
        assert.equal(continuityViews(state.continuity, continuityActor(state, "leo")!, at, new Set()).length, 0);
        assert.equal(f.calls(), 1, "Founding keeps only cited knowledge on the first request");
        continue;
      }
      assert.equal(job.data.status, "failed");
      const summary = (await f.service.backgroundWorkSummaries()).find((row) => row.id === job.id)!;
      assert.equal(!!summary.savedHistoryDigest, variant === "valid", "Only offer a usable saved reply");
      const use = (digest: string) =>
        f.service.retryBackgroundJob(job.id, job.data.attempt, "use-cited", job.data.instanceId, {
          citedNotesFrom: digest,
        });
      await assert.rejects(use("0".repeat(64)), /changed/);
      if (variant === "valid") {
        assert.ok(summary.savedHistoryDigest);
        await use(summary.savedHistoryDigest);
        await f.service.settleBackgroundWork();
        await use(summary.savedHistoryDigest);
        const state = await f.cold();
        assert(startingHistoryReady(state));
        assert.equal(state.continuity.records.length, 1);
        assert.equal(continuityViews(state.continuity, continuityActor(state, "leo")!, at, new Set()).length, 0);
        const entries = Object.values(state.startingHistory.lorePassages!);
        assert.equal(entries.length, 1);
        assert.equal(entries[0]!.passages.length, 1);
        const { start, end } = entries[0]!.passages[0]!;
        const retained = job.data.input.sources.find((row: { readLore?: boolean }) => row.readLore);
        assert.equal(retained.content.slice(start, end), lore);
      } else {
        await assert.rejects(use(job.data.steps.at(-1).responseRef.digest));
        const state = await f.cold();
        assert(!startingHistoryReady(state));
        assert.equal(state.continuity.records.length, 0);
      }
      assert.equal(f.calls(), 1, "review never calls the provider");
    } finally {
      f.close();
    }
  }
});
await runCase("starting-history/review-saved-notes", async () => {
  const note = result().notes[1]!;
  const pending = "Leo has a crush on the absent weaver.";
  const other = {
    ...note,
    for: ["leo"],
    about: ["mara"],
    text: pending,
    citations: [{ sourceId: "card:leo:backstory", quote: pending }],
  };
  const joint = {
    ...note,
    for: ["mara"],
    about: ["leo"],
    class: "information",
    text: "Mara taught Leo pottery.",
    citations: result().notes[0]!.citations,
  };
  const notes = [note, other, joint];
  const f = await fixture(() => ({
    notes,
    retain: { mara: [], leo: [{ sourceId: "card:leo:backstory", quote: pending }] },
  }));
  try {
    await f.repository.mutateAuthority((state) => {
      state.villagers[1]!.cardSnapshot!.backstory = pending;
    });
    await f.feature.prepare();
    const job = f.job();
    assert.equal(job.data.status, "failed");
    assert.equal(f.calls(), 1);
    const raw = JSON.stringify({
      retainLore: [],
      retain: { mara: [], leo: [{ sourceId: "card:leo:backstory", quote: pending }] },
      notes,
    });
    const review = { responseHash: memoryHash(raw), notes: ["keep", "defer", "shared"] };
    const submit = (value: unknown) =>
      f.service.retryBackgroundJob(job.id, job.data.attempt, "reviewed-history", job.data.instanceId, value);
    for (const bad of [
      { ...review, responseHash: "0".repeat(64) },
      { ...review, notes: ["shared", "defer", "shared"] },
      { ...review, notes: ["keep"] },
      { ...review, notes: ["defer", "defer", "shared"] },
    ]) {
      await assert.rejects(submit(bad));
      assert.equal(f.calls(), 1);
      assert.equal(f.job().data.status, "failed");
    }
    const pauseId = "villages-background-connection-" + backgroundRevision(job.data.connectionId);
    await f.storage.documents.create({
      id: pauseId,
      packageId: "villages",
      kind: "background-connection",
      name: "Paused connection",
      data: { version: 2, connectionId: job.data.connectionId, kind: "configuration" },
      createdAt: at,
      updatedAt: at,
    });
    await f.service.recoverBackgroundWork();
    let globalRecoveryScans = 0;
    const list = f.storage.documents.list;
    f.storage.documents.list = async (packageId: string, kind: string) => {
      if (kind === "background-connection") globalRecoveryScans++;
      return list(packageId, kind);
    };
    await submit(review);
    await f.service.settleBackgroundWork();
    await submit(review);
    assert(f.storage.rows.has(pauseId), "A local review preserves the provider pause.");
    assert.equal(globalRecoveryScans, 0, "A local review must not restart unrelated queued jobs.");
    assert.equal(f.calls(), 1);
    assert.equal(f.job().data.status, "completed", f.job().data.error);
    const world = await f.cold();
    assert(startingHistoryReady(world));
    assert.equal(world.continuity.records.length, 2);
    for (const actor of ["mara", "leo"]) {
      const views = continuityViews(world.continuity, continuityActor(world, actor)!, at, new Set());
      assert(views.some((v) => v.version.text === joint.text));
      assert(views.every((v) => v.version.text !== pending));
    }
    assert(world.startingHistory.cardPassages!.leo!.passages.length);
    assert(world.startingHistory.playSources!["card:leo:backstory"]!.spans.some((span) => span.text === pending));
  } finally {
    f.close();
  }
});
await runCase("starting-history/roster-identities", async () => {
  const f = await fixture((packet) => {
    assert(packet.actors.find((p) => p.id === "mara")?.useId);
    assert(packet.actors.find((p) => p.id === "leo")?.useId);
    return { notes: [{ ...result().notes[1], for: ["mara"], about: ["player"] }], conflicts: [] };
  });
  try {
    await f.repository.mutateAuthority((state) => {
      state.villagers[0]!.cardSnapshot!.name = "player";
      state.villagers[1]!.cardSnapshot!.name = "player";
    });
    await f.feature.prepare();
    const state = await f.cold();
    assert(startingHistoryReady(state), f.job().data.error);
    assert.equal(state.continuity.records[0]?.owner?.id, "mara");
  } finally {
    f.close();
  }
});
await runCase("starting-history/retained-reading-retry", async () => {
  const original = "Mara trusts\n\t the player.";
  let attempts = 0;
  const f = await fixture(
    (packet) => {
      attempts++;
      assert(packet.actors.some((actor) => actor.id === "player"));
      const evidence = packet.sources.find((row) => fieldText(row).endsWith(original))!;
      const note = {
        for: ["Mara"],
        about: [attempts === 1 ? "Mara" : "player"],
        class: "perspective",
        text: "Mara trusts the player.",
        citations: [{ sourceId: evidence.id, quote: "Mara trusts the player." }],
      };
      if (attempts === 1) {
        assert(evidence.readLore);
        return {
          notes: [note],
          conflicts: [],
          retain: { Mara: [], leo: [] },
          retainLore: { [evidence.id!]: [{ quote: "Mara trusts the player." }] },
        };
      }
      assert.equal(packet.readCards, undefined);
      assert(packet.sources.every((row) => !row.readLore && !row.readForLater));
      return { notes: [note], conflicts: [], retainLore: {}, retain: { Mara: [99999] } };
    },
    [original],
  );
  try {
    await f.repository.mutateAuthority((state) => {
      state.villagers[0]!.cardSnapshot!.name = "Mara";
    });
    await f.feature.prepare();
    const job = f.job();
    assert.equal(job.data.status, "failed");
    assert.equal((await f.cold()).continuity.records.length, 0);
    await f.service.retryBackgroundJob(job.id, job.data.attempt, "retry-roles", job.data.instanceId);
    await f.service.settleBackgroundWork();
    const world = await f.cold();
    assert.equal(f.job().data.status, "completed", f.job().data.error);
    assert(startingHistoryReady(world));
    assert.equal(attempts, 2);
    assert.equal(world.continuity.records.length, 1);
    const spans = Object.values(world.startingHistory.lorePassages!).flatMap((row) => row.passages);
    assert.deepEqual(
      spans.map(({ start, end }) => ("Entry: " + original).slice(start, end)),
      [original],
    );
  } finally {
    f.close();
  }
});
await runCase("starting-history/source-validation", async () => {
  const capped = await fixture();
  try {
    await capped.repository.mutateAuthority(
      (state) => {
        state.foundingPreparation = { status: "pending", currentId: "", completedIds: [], error: "" };
        state.founderIncarnations = state.villagers.map((person) => person.incarnation);
        state.opening = {
          version: 3,
          id: "opening",
          stage: "gathering",
          openingVenueId: "home",
          gatheringSceneId: "",
          residentIds: ["mara", "leo"],
        };
      },
      { memories: true },
    );
    let charges = 0;
    capped.model.chatComplete = async (_messages: unknown, options: { reasoningEffort?: string }) => {
      charges++;
      assert.equal(options.reasoningEffort, "none");
      return { content: "", finishReason: "max_tokens", usage: { totalTokens: 8192 } };
    };
    await capped.feature.prepare();
    const job = capped.job().data;
    assert.equal(job.status, "failed");
    assert.match(job.error, /before returning any starting history/);
    assert.equal(job.failure.cause, "output_limit");
    const partial = await capped.cold();
    assert.ok(foundingHistoryReady(partial), "A failed history alone cannot hold the entire Village");
    assert.ok(!startingHistoryReady(partial));
    await capped.repository.mutateAuthority(
      (state) => {
        delete state.startingHistory.deferredFounders;
      },
      { memories: true },
    );
    await capped.service.recoverBackgroundWork();
    assert.ok(foundingHistoryReady(await capped.cold()), "Restart completes the failed job handoff without dispatch");
    assert.equal(charges, 1);
    assert.ok(!historyReviewed(partial.startingHistory, partial.villagers[0]!));
    assert.equal(partial.continuity.records.length, 0);
    await capped.feature.prepare();
    assert.equal(charges, 1);
    const response = {
      content: JSON.stringify({
        notes: [{ ...result().notes[1], citations: [1] }],
        conflicts: [],
        retain: { mara: [1], leo: [] },
      }),
      finishReason: "stop",
    };
    const step = { ...job.steps[0], response };
    const recovered = capped.feature.handler.recoverSavedResult!(job.input, [step]) as ReturnType<typeof result>;
    assert.equal(recovered.notes[0]!.citations[0]!.sourceId, "card:mara:backstory");
    assert.equal(recovered.notes[0]!.citations[0]!.quote, "Mara taught Leo pottery.");
    // In a pre-passage request the same number still identifies the full field.
    const older = structuredClone(job.input);
    for (const row of older.sources) delete row.sentenceStarts;
    older.sourceHash = memoryHash([older.source, older.sources, older.indexCards]);
    assert.notEqual(older.sourceHash, job.input.sourceHash);
    assert.ok(capped.feature.handler.valid(partial, older));
    const oldReply = capped.feature.handler.recoverSavedResult!(older, [
      { ...step, key: "starting-ties-v2:" + older.sourceHash },
    ]) as ReturnType<typeof result>;
    assert.deepEqual(oldReply.notes[0]!.citations, [{ sourceId: "card:mara:backstory" }]);
    assert.equal(capped.feature.handler.recoverSavedResult!(older, [step]), undefined);
    assert.equal(charges, 1);
    assert.throws(() =>
      capped.feature.handler.recoverSavedResult!(job.input, [
        { ...step, key: "starting-ties:" + job.input.sourceHash },
      ]),
    );
    capped.model.chatComplete = async (messages: { content: string }[], options: { reasoningEffort?: string }) => {
      charges++;
      assert.equal(options.reasoningEffort, "none");
      assert.equal(JSON.parse(messages[1].content).readCards, undefined);
      return {
        content: JSON.stringify({ notes: [result().notes[1]], conflicts: [] }),
        finishReason: "stop",
        usage: { totalTokens: 42 },
      };
    };
    await capped.service.retryBackgroundJob(capped.job().id, job.attempt, "retry-history", job.instanceId);
    await capped.service.settleBackgroundWork();
    const complete = await capped.cold();
    assert.equal(charges, 2);
    assert.ok(startingHistoryReady(complete), capped.job().data.error);
    assert.equal(complete.startingHistory.deferredFounders, undefined);
    assert.equal(complete.startingHistory.cardPassages, undefined);
    assert.equal(complete.continuity.records.length, 1);
  } finally {
    capped.close();
  }
  for (const invalid of [
    "source",
    "quote",
    "private-player",
    "audience",
    "range",
    "duplicate",
    "group",
    "self",
    "history",
    "missing-index",
    "wrong-card",
    "invented-excerpt",
  ] as const) {
    const f = await fixture(() => {
      const value = result();
      if (invalid === "missing-index") return { ...value, retain: { mara: [] } };
      if (invalid === "wrong-card")
        return { ...value, retain: { mara: [{ sourceId: "card:leo:backstory", whole: true }], leo: [] } };
      if (invalid === "invented-excerpt")
        return {
          ...value,
          retain: { mara: [{ sourceId: "card:mara:backstory", quote: "A different family." }], leo: [] },
        };
      if (invalid === "source") value.notes[0].citations[0].sourceId = "invented";
      if (invalid === "quote") value.notes[0].citations[0].quote = "Mara and Leo are married.";
      if (invalid === "private-player") value.notes[1].for = ["player"];
      if (invalid === "audience") value.notes[0].for = ["outsider"];
      if (["range", "duplicate", "group", "self", "history"].includes(invalid)) {
        if (invalid === "range") value.notes[1].text = "X".repeat(641);
        if (invalid === "history") Object.assign(value.notes[0], { relationship: true });
        if (invalid === "duplicate") value.notes.push(value.notes[1]);
        if (invalid === "group") value.notes[1].about.push("player");
        if (invalid === "self") value.notes[1].about = ["mara"];
      }
      return value;
    });
    try {
      await f.feature.prepare();
      const state = await f.cold();
      assert.equal(f.calls(), 1);
      if (["missing-index", "wrong-card", "invented-excerpt"].includes(invalid)) {
        assert.equal(f.job().data.status, "completed");
        assert.ok(startingHistoryReady(state));
        assert.equal(state.startingHistory.cardPassages, undefined);
        assert.equal(state.continuity.records.length, 2);
        continue;
      }
      assert(!startingHistoryReady(state));
      assert.equal(state.continuity.records.length, 0);
      assert.equal(f.job().data.status, "failed");
    } finally {
      f.close();
    }
  }
});
await runCase("starting-history/creator-conflict", async () => {
  let clarified = false;
  const f = await fixture(() =>
    clarified
      ? result()
      : {
          notes: [
            { ...result().notes[1], for: ["leo"], about: ["player"] },
            { for: ["leo"], about: ["mara"], class: "information", text: "Unverified.", citations: [] },
          ],
          conflicts: [
            {
              actorIds: ["mara"],
              question: "Which account establishes their prior connection?",
              citations: [
                { sourceId: "card:mara:backstory", quote: "Mara taught Leo pottery." },
                { sourceId: "card:leo:backstory", quote: "Leo is a potter." },
              ],
            },
          ],
        },
  );
  try {
    await f.repository.mutateAuthority((state) => {
      state.foundingPreparation = { status: "pending", currentId: "", completedIds: [], error: "" };
    });
    await f.feature.prepare();
    const state = await f.cold();
    assert(!startingHistoryReady(state));
    assert.equal(state.startingHistory.conflicts.length, 1);
    assert.deepEqual(
      state.startingHistory.reviewed,
      {},
      "the batch stays pending until all directions can be initialized",
    );
    await f.feature.prepare();
    assert.equal(f.calls(), 1, "an unresolved creator decision does not buy another request");
    await assert.rejects(
      f.feature.clarify({ sourceHash: memoryHash("stale"), actorIds: ["mara"], text: "They know each other." }),
      /changed/,
    );
    clarified = true;
    await f.feature.clarify({
      sourceHash: state.startingHistory.sourceHash,
      actorIds: ["mara"],
      text: "Mara taught Leo; both know this.",
    });
    await f.service.settleBackgroundWork();
    const resolved = await f.cold();
    assert(startingHistoryReady(resolved));
    assert.equal(resolved.startingHistory.clarifications.length, 1);
    assert.equal(f.calls(), 2);
  } finally {
    f.close();
  }
});
await runCase("starting-history/incarnation-fence", async () => {
  const f = await fixture();
  try {
    f.beforeModel(() =>
      f.repository.mutateAuthority(
        (state) => {
          state.villagers[0].incarnation = "mara-two";
        },
        { memories: true },
      ),
    );
    await f.feature.prepare();
    const state = await f.cold();
    assert(!startingHistoryReady(state));
    assert.equal(state.continuity.records.length, 0);
    assert.equal(f.calls(), 1);
    assert.equal(f.job().data.status, "obsolete");
  } finally {
    f.close();
  }
});
await runCase("starting-history/established-perspective", async () => {
  for (const change of [{ forget: true as const }, { text: "A corrected private perspective." }]) {
    const f = await fixture();
    try {
      await f.repository.mutateAuthority(
        (state) => {
          retainNativeFact(
            state,
            {
              id: "prior-information",
              kind: "initialization",
              targetId: "leo",
              revision: 1,
              text: "Mara saw Leo at the library.",
              witnesses: ["mara"],
            },
            at,
            { class: "information", about: ["leo"] },
          );
        },
        { memories: true },
      );
      await f.feature.prepare();
      let state = await f.cold();
      assert(startingHistoryReady(state));
      assert.equal(
        state.continuity.records.length,
        3,
        "mere prior knowledge does not erase authored history or perspective",
      );
      const view = continuityViews(state.continuity, continuityActor(state, "mara")!, at, new Set()).find(
        (row) => row.version.class === "perspective",
      )!;
      await f.repository.mutateAuthority(
        (state) => {
          state.continuity = protectContinuity(
            state.continuity,
            {
              id: view.id,
              recordRevision: view.recordRevision,
              heads: { [continuityHolderKey(view.holder)]: view.headRevision },
            },
            [view.holder],
            "forget-perspective",
            view.version.at,
            change,
          );
          delete state.startingHistory.reviewed.mara;
        },
        { memories: true },
      );
      await f.feature.prepare();
      state = await f.cold();
      assert(startingHistoryReady(state));
      assert.equal(
        state.continuity.records.filter((row) => row.owner?.id === "mara").length,
        1,
        "preparation cannot overwrite or reteach the established protected perspective",
      );
      assert.equal(
        continuityViews(state.continuity, continuityActor(state, "mara")!, at, new Set()).filter(
          (row) => row.version.class === "perspective",
        ).length,
        "forget" in change ? 0 : 1,
      );
    } finally {
      f.close();
    }
  }
});

await runCase("starting-history/lore-admission", async () => {
  const tie = "Elle a gardé la lettre du futur visiteur.";
  const backstory = "L’histoire de la visiteuse. ".repeat(32).trim();
  const library = Array.from(
    { length: 30 },
    (_, i) => "Village entry " + i + " " + "blue mist ".repeat(8) + (i === 27 ? tie : ""),
  );
  const packets: HistoryPacket[] = [];
  const f = await fixture((packet) => {
    packets.push(packet);
    return {
      notes: [],
      conflicts: [],
      ...(packets.length === 2
        ? {
            retain: {
              visitor: [backstory, tie].flatMap((content) =>
                numbers(packet.sources.find((row) => fieldText(row) === content)!),
              ),
            },
          }
        : {}),
      retainLore: packet.sources
        .filter((row) => row.readLore)
        .map((row) => (fieldText(row).includes(tie) ? [{ quote: tie }] : null)),
    };
  }, library);
  try {
    await f.feature.prepare();
    assert.equal(packets[0].sources.filter((row) => row.readLore).length, 30);
    assert.equal(Object.keys((await f.cold()).startingHistory.lorePassages!).length, 30);
    library[11] = "An edited passage.";
    library.push("Newly eligible for the Visitor.");
    await f.repository.mutateAuthority(
      (state) => {
        const person = state.villagers[0];
        state.visitors = [
          {
            characterId: "visitor",
            letterFontId: person.letterFontId,
            incarnation: "first",
            addedAt: at,
            cardSnapshot: { ...person.cardSnapshot, id: "visitor", name: "Visitor", backstory },
            visitsEnabled: true,
            visitsRevision: "first",
          },
        ];
        state.startingHistory.reviewed.visitor = null;
      },
      { memories: true },
    );
    await f.feature.prepare();
    const sent = packets[1].sources;
    assert.equal(sent.filter((row) => row.readLore).length, 2);
    assert(sent.some((row) => row.content === tie));
    assert(!sent.some((row) => fieldText(row).includes("blue mist")));
    const ready = await f.cold();
    assert(startingHistoryReady(ready));
    const passages = ready.startingHistory.cardPassages!.visitor.passages;
    assert.equal(passages.length, 32);
    assert(passages.every((p) => p.sourceId === "card:visitor:backstory"));
    assert.equal(passages.map((p) => backstory.slice(p.start, p.end)).join(" "), backstory);
    await f.feature.prepare();
    assert.equal(f.calls(), 2);
  } finally {
    f.close();
  }
  // A split entry keeps its own cache coordinates, while notes cite the original book.
  const entry = { id: "large", bookId: "book", name: "History", content: "灯".repeat(20000) };
  const fields = startingLorePlan([entry]).all[0].sources;
  const chunk = fields[1];
  assert(chunk.original!.start > 0);
  const cache = selectLorePassages([chunk], [true]);
  const cached = startingLorePlan([entry], cache).all[0].sources.find((row) => row.id === chunk.id)!;
  const own = { id: "card:new:backstory", cardId: "new", content: "hello", hash: memoryHash("hello") };
  const selection = { new: [{ sourceId: cached.id, whole: true as const }] };
  const select = (lore: typeof cached, saved: typeof cache) =>
    selectedCardPassages({ new: "fingerprint" }, [own, lore], selection, saved);
  assert.deepEqual(select(cached, cache).new.passages, []);
  assert.throws(() => select(cached, {}), /saved range/);
  assert.throws(() => select(cached, { [chunk.id]: { ...cache[chunk.id], passages: [] } }), /saved range/);
  assert.throws(() => select(chunk, cache), /newly read card/);
  const incomplete = await fixture(() => ({ notes: [], conflicts: [], retainLore: [null] }), ["first", "second"]);
  try {
    await incomplete.feature.prepare();
    assert(
      startingHistoryReady(await incomplete.cold()),
      "An optional index can be discarded without losing the history",
    );
    assert.equal((await incomplete.cold()).startingHistory.lorePassages, undefined);
  } finally {
    incomplete.close();
  }
});
await runCase("starting-history/lore-overflow", async () => {
  for (const choice of ["all", "limited", "batch", "shrank"] as const) {
    const library = Array.from({ length: 4 }, (_, i) => String(i) + "灯".repeat(2500));
    const packets: HistoryPacket[] = [];
    const f = await fixture((packet) => {
      packets.push(packet);
      return { notes: [], conflicts: [], retainLore: packet.sources.filter((row) => row.readLore).map(() => null) };
    }, library);
    try {
      await f.feature.prepare();
      const review = (await f.cold()).startingHistory.loreReview!;
      assert.equal(review.count, 4);
      assert(review.fits > 0 && review.fits < review.count && review.fitTokens <= 3200 && review.total > 3200);
      assert.equal(f.calls(), 0);
      await f.feature.prepare();
      assert.equal(f.calls(), 0);
      if (choice === "batch") {
        f.model.fitContext = (messages: any, options: any) => ({
          messages,
          maxTokens: options.maxTokens,
          trimmed:
            JSON.parse(messages[1].content).sources.filter((row: { readLore?: true }) => row.readLore).length > 3,
        });
        await assert.rejects(f.feature.chooseLore({ hash: review.hash, choice: "all" }), /context/);
        assert.equal(f.calls(), 0);
        assert.equal((await f.cold()).startingHistory.loreReview?.hash, review.hash);
      }
      if (choice === "shrank") library.splice(1);
      await f.feature.chooseLore({ hash: review.hash, choice: choice === "shrank" ? "all" : choice });
      await f.service.settleBackgroundWork();
      if (choice === "batch") {
        assert(!startingHistoryReady(await f.cold()));
        const updated = (await f.cold()).startingHistory.loreReview!;
        assert(updated.count < review.count && updated.total < review.total);
        await assert.rejects(f.feature.chooseLore({ hash: review.hash, choice: "all" }), /changed/);
        assert.equal(f.calls(), 1);
        await f.feature.chooseLore({ hash: updated.hash, choice: "all" });
        await f.service.settleBackgroundWork();
        assert.equal(f.calls(), 2);
      } else {
        assert.equal(
          packets[0].sources.filter((row) => row.readLore).length,
          choice === "shrank" ? 1 : choice === "all" ? review.count : review.fits,
        );
        assert.equal(f.calls(), 1);
      }
      assert(startingHistoryReady(await f.cold()));
      assert.equal((await f.cold()).startingHistory.loreReview, undefined);
    } finally {
      f.close();
    }
  }
});
