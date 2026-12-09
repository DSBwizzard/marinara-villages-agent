// Test cases: packaged-scene/ordinary, packaged-scene/invitation, packaged-scene/revoked, packaged-scene/refused, packaged-scene/banned, packaged-scene/escort-ban, packaged-scene/strict-reply, packaged-scene/narration-and-speech, packaged-scene/first-contact, packaged-scene/lasting-room
import { createSceneQueryService } from "../packages/villages/src/server/features/scenes/scene-query-service.js";
import { memoryHash } from "../packages/villages/src/server/domain/rules/memory-integrity.js";
import { repairableSceneLines } from "../packages/villages/src/server/domain/rules/scene-line-repair.js";
import { villageWorldScope } from "../packages/villages/src/server/domain/rules/village-identity.js";
import { sceneDraftMessage } from "../packages/villages/src/shared/helpers/scene-composer.js";
import { readAcceptedEpisode } from "../packages/villages/src/server/domain/decoding/episode-codec.js";
import { sceneChatDraft } from "./helpers/tagged-scene.fixture.js";
import assert from "node:assert/strict";
import type { NarrationReadset } from "../packages/villages/src/server/domain/models/narration-model.js";
import { decodeTaggedSceneReply } from "../packages/villages/src/server/domain/rules/tagged-scene-reply.js";
import { acceptNarration } from "../packages/villages/src/server/domain/rules/narration-native.js";
import { memoryHash } from "../packages/villages/src/server/domain/rules/memory-integrity.js";
import { runCase } from "../scripts/test-cases.mjs";
import { packagedSceneServer } from "./fixtures/packaged-scene-server.fixture.js";
import { fixtureVillageState } from "./helpers/village-storage.fixture.js";
import { defaultVenueSpace } from "../packages/villages/src/server/domain/rules/venue-model.js";
import {
  applyAccessCommand,
  initializeVenueAccess,
} from "../packages/villages/src/server/domain/rules/venue-access.js";
import { actorEpisodeView, gmEpisodeView } from "../packages/villages/src/server/domain/rules/episodes.js";
import { generationActorViews } from "../packages/villages/src/server/domain/rules/continuity-retrieval.js";
import { continuityActor } from "../packages/villages/src/server/domain/rules/continuity-actors.js";

for (const scenario of ["ordinary", "invitation", "revoked", "refused", "banned", "escort-ban"])
  await runCase("packaged-scene/" + scenario, async () => {
    const invited = scenario !== "ordinary";
    const host = await packagedSceneServer({
      configure(world) {
        if (!invited) return;
        const venue = world.venues[0];
        venue.zones!.find((zone) => zone.id === "common")!.connectedTo!.push("hall");
        venue.zones!.push({
          ...defaultVenueSpace("other"),
          id: "hall",
          name: "Hall",
          kind: "public",
          description: "A corridor connects the common room and workshop.",
          connectedTo: ["common", "workshop"],
          access: {
            mode: "public",
            managerIds: ["player"],
            memberIds: ["player"],
            memberRoles: [],
            inviterIds: ["player"],
            visitorHours: "always",
            accompanied: false,
          },
        });
        venue.zones!.push({
          ...defaultVenueSpace("other"),
          id: "workshop",
          name: "Workshop",
          kind: "restricted",
          description: "A workbench stands beside a window.",
          connectedTo: ["hall"],
          seen: true,
          access: {
            mode: "permission-required",
            managerIds: ["mara"],
            memberIds: ["mara"],
            memberRoles: [],
            inviterIds: ["mara"],
            visitorHours: "always",
            accompanied: false,
          },
        });
        initializeVenueAccess(venue);
      },
    });
    let calls = 0;
    const message = invited
      ? "May I use your workshop?"
      : "  *I privately think about the silver key.* I ask, “Tea?”\n  🪑  ";
    host.model.chatComplete = async (messages: any[]) => {
      calls++;
      const submission = JSON.parse(messages.at(invited && calls === 1 ? -1 : -2).content);
      if (calls === 1 && !invited) {
        assert.deepEqual(
          submission.map((part: { kind: string }) => part.kind),
          ["private", "spoken", "private"],
        );
        assert.deepEqual(submission[1], { kind: "spoken", text: "“Tea?”", source: { spoken: 1 } });
      } else if (calls === 1) {
        assert.deepEqual(submission, [{ kind: "spoken", text: message, source: { spoken: 1 } }]);
        const prompt = messages.map((row) => row.content).join("\n");
        assert.match(prompt, /asks the resident for one visit/);
        assert.doesNotMatch(prompt, /Scoped native access authority|management handover/);
        return {
          content: JSON.stringify({
            scene: [
              {
                kind: "speech",
                who: "mara",
                text: "Yes, you can use the workshop now.",
                choice: "agree",
              },
            ],
          }),
          finishReason: "stop",
        };
      } else assert.deepEqual(submission, [{ kind: "private", text: "Why?" }]);
      if (calls === 2)
        assert(
          messages.every((row) => !row.content.includes(message)),
          "a previous raw draft is not model-facing history",
        );
      return {
        finishReason: "stop",
        content: JSON.stringify({
          segments: [
            {
              id: "said",
              kind: "dialogue",
              speakerId: "mara",
              text: invited
                ? "Yes, you can use the workshop now."
                : calls === 1
                  ? "Tea sounds good."
                  : "It is a quiet way to spend the afternoon.",
              ...(invited ? { requires: ["invite"] } : {}),
            },
          ],
          ...(invited
            ? {
                commands: [
                  {
                    id: "invite",
                    type: "access.decide",
                    by: "mara",
                    venue: "mill",
                    zone: "workshop",
                    decision: { outcome: "invite-now", visitor: "player" },
                    at: "said",
                    source: ["said"],
                  },
                ],
              }
            : {}),
        }),
        usage: { inputTokens: 10, outputTokens: 10 },
      };
    };
    try {
      const active = await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
      assert.equal(active.statusCode, 200, active.body);
      const payload = {
        sessionId: "browser",
        submissionId: invited ? "a2222222-2222-4222-8222-222222222222" : "a1111111-1111-4111-8111-111111111111",
        ...(invited
          ? { message, accessRequest: { actorId: "mara", venueId: "mill", zoneId: "workshop", duration: "visit" } }
          : sceneChatDraft(message)),
        mode: "chat",
        targetId: invited ? "mara" : "",
        expectedSceneRevision: host.scene().sceneRevision,
      };
      const response = await host.app.inject({ method: "POST", url: "/api/villages/rooms/turn", payload });
      assert.equal(response.statusCode, 200, response.body);
      assert.equal(calls, 1, "one package-level GM call publishes the complete turn");
      const saved = host.scene(),
        turn = saved.submissions.at(-1)!;
      assert.equal(turn.message, message);
      assert.equal(turn.acceptance.status, "applied");
      const input = saved.lines.find((line) => line.inputOf === turn.id)!;
      assert.equal(input.content, message);
      assert.equal(input.kind, "input");
      assert.deepEqual(input.heardBy, []);
      if (invited) assert(host.scene().submissions.at(-1)?.accessRequest?.zoneId === "workshop");
      const world = fixtureVillageState(host.records.get("villages-village").data, host.records);
      const episode = world.episodes.records.find((episode) => episode.id === turn.episodeId)!;
      assert.equal(episode.privateInput, message);
      assert(
        !JSON.stringify(
          actorEpisodeView(episode, world.continuity, continuityActor(world, "mara")!, world.episodes),
        ).includes("silver key"),
        "the original private thought is not automatic character evidence",
      );
      const replay = await host.app.inject({ method: "POST", url: "/api/villages/rooms/turn", payload });
      assert.equal(replay.statusCode, 200, replay.body);
      assert.equal(calls, 1, "replay cannot repurchase or reinterpret an accepted response");
      assert.equal(host.scene().submissions.length, 1);
      if (invited) {
        const permission = world.venues[0].access!.permissions.find((row) => row.zoneId === "workshop")!;
        assert.equal(permission.duration, "visit");
        assert.equal(permission.sceneId, "browser");
        assert(!permission.accompaniedBy);
        const view = await host.app.inject({ method: "GET", url: "/api/villages" });
        assert.equal(view.statusCode, 200, view.body);
        const entry = view.json().sceneVenue.venue.zones.find((zone: any) => zone.id === "workshop").accessView;
        assert(entry.decision.allowed, JSON.stringify(entry));
        assert.equal(
          host.scene().accompanying?.find((row) => row.characterId === "mara")?.zoneId,
          "common",
          "previewing entry leaves the inviter in place",
        );
        const deny = async () => {
          const root = await host.documents.getById("villages", "villages-village");
          const venue = root.data.venues[0];
          applyAccessCommand(
            venue,
            {
              action:
                scenario === "revoked" || scenario === "invitation"
                  ? "revoke"
                  : scenario === "refused"
                    ? "refuse-entry"
                    : "ban",
              operationId: "concurrent-access-change",
              expectedRevision: venue.access.revision,
              zoneId: scenario === "escort-ban" ? "hall" : "workshop",
              ...(scenario === "revoked" || scenario === "invitation"
                ? { permissionId: permission.id }
                : { visitorId: scenario === "escort-ban" ? "mara" : "player" }),
              ...(scenario === "refused" ? { sceneId: "browser" } : {}),
            } as any,
            scenario === "escort-ban" ? "player" : "mara",
            new Date().toISOString(),
            ["player", "mara"],
            ["concurrent-native-change"],
          );
          assert(await host.documents.update({ ...root, expectedRevision: root.revision }));
        };
        if (scenario !== "invitation") await deny();
        const movePayload = {
          sessionId: "browser",
          zoneId: "workshop",
          expectedSceneRevision: host.scene().sceneRevision,
          operationId: "c2222222-2222-4222-8222-222222222222",
        };
        const moved = await host.app.inject({
          method: "POST",
          url: "/api/villages/rooms/zone",
          payload: movePayload,
        });
        if (scenario !== "invitation" && scenario !== "escort-ban") {
          assert.equal(moved.statusCode, 409, moved.body);
          assert.equal(host.scene().zoneId, "common");
          assert.equal(host.scene().accompanying?.find((row) => row.characterId === "mara")?.zoneId, "common");
          assert(!host.scene().navigationReceipts?.some((row) => row.id === movePayload.operationId));
          assert.equal(calls, 1, "a failed free Move never purchases a replacement narration");
          return;
        }
        assert.equal(moved.statusCode, 200, moved.body);
        assert.equal(host.scene().zoneId, "workshop");
        assert.equal(host.scene().accompanying?.find((row) => row.characterId === "mara")?.zoneId, "common");
        assert.equal(calls, 1, "using an accepted native invitation makes no model call");
        if (scenario === "invitation") await deny();
        const movedAgain = await host.app.inject({
          method: "POST",
          url: "/api/villages/rooms/zone",
          payload: movePayload,
        });
        assert.equal(movedAgain.statusCode, 200, movedAgain.body);
        assert.equal(
          host.scene().navigationReceipts!.filter((row) => row.id === movePayload.operationId).length,
          1,
          "a later revocation cannot erase or repeat an already completed Move",
        );
        assert.equal(host.scene().zoneId, "workshop");
        assert.equal(calls, 1);
        const returned = await host.app.inject({
          method: "POST",
          url: "/api/villages/rooms/zone",
          payload: {
            ...movePayload,
            zoneId: "common",
            expectedSceneRevision: host.scene().sceneRevision,
            operationId: "e2222222-2222-4222-8222-222222222222",
          },
        });
        assert.equal(returned.statusCode, 200, returned.body);
        const delayed = await host.app.inject({
          method: "POST",
          url: "/api/villages/rooms/zone",
          payload: movePayload,
        });
        assert.equal(delayed.statusCode, 200, delayed.body);
        assert.equal(host.scene().zoneId, "common", "a delayed completed Move cannot reverse newer navigation");
        assert.equal(host.scene().navigationReceipts!.length, 2);
        assert.equal(calls, 1);
      } else {
        const next = await host.app.inject({
          method: "POST",
          url: "/api/villages/rooms/turn",
          payload: {
            ...payload,
            submissionId: "b1111111-1111-4111-8111-111111111111",
            expectedSceneRevision: host.scene().sceneRevision,
            ...sceneChatDraft("Why?"),
          },
        });
        assert.equal(next.statusCode, 200, next.body);
        assert.equal(calls, 2);
        assert.equal(host.scene().submissions.at(-1)!.message, "Why?");
      }
    } finally {
      await host.stop();
    }
  });

await runCase("packaged-scene/narration-and-speech", async () => {
  for (const separate of [true, false]) await checkNarrationAndSpeech(separate);
});

async function checkNarrationAndSpeech(separate: boolean) {
  const host = await packagedSceneServer();
  const opening = "A wedge of cheese lands on the board.";
  const impression = "Perhaps she missed the old kitchen.";
  const action = "Mara sets her cup down and lowers her voice.";
  const ambient = "She turns the cup once on its saucer.";
  const speech = "I read “Please wait here” on the sign.";
  const whisper = "I think someone is waiting.";
  const thought = "*I wonder if I should leave.*";
  let calls = 0;
  host.model.chatComplete = async (messages: { content: string }[]) => {
    calls++;
    assert(messages.at(-1)!.content.includes("Present speakers:"));
    return {
      finishReason: "stop",
      content: JSON.stringify({
        beats: [
          { parts: [{ visible: opening }] },
          { parts: [{ private: separate ? "\n\n" + impression : impression }] },
          { who: "mara", parts: [{ visible: action }] },
          { who: "mara", parts: [{ words: speech }] },
          { parts: [{ visible: ambient }] },
          {
            who: "mara",
            parts: [
              {
                words: whisper,
                whisper: "player",
                keep: { for: ["mara"], class: "information", source: [{ segment: 2, perceive: { kind: "seen" } }] },
              },
            ],
          },
        ],
      }),
    };
  };
  try {
    const active = await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
    assert.equal(active.statusCode, 200, active.body);
    const request = {
      method: "POST" as const,
      url: "/api/villages/rooms/turn",
      payload: {
        sessionId: "browser",
        submissionId: "narration-and-speech",
        ...sceneChatDraft(thought),
        mode: "chat",
        targetId: "",
        expectedSceneRevision: host.scene().sceneRevision,
      },
    };
    const response = await host.app.inject(request);
    assert.equal(response.statusCode, 200, response.body);
    const expected = [
      ["narration", "__venue_scene__", opening],
      ["narration", "__venue_scene__", impression],
      ["narration", "__venue_scene__", action],
      ["dialogue", "mara", speech],
      ["narration", "__venue_scene__", ambient],
      ["whisper", "mara", whisper],
    ];
    const turn = host.scene().submissions.at(-1)!;
    assert.equal(turn.acceptance.status, "applied");
    assert.equal(turn.acceptance.rejected.length, 1);
    const world = fixtureVillageState(host.records.get("villages-village").data, host.records);
    const episode = world.episodes.records.find(({ id }) => id === turn.episodeId)!;
    assert.deepEqual(
      episode.segments.map(({ kind, speakerId, content }) => [kind, speakerId, content]),
      expected,
    );
    assert.deepEqual(
      episode.segments.filter((line) => line.kind !== "narration").map(({ zoneId, heardBy }) => [zoneId, heardBy]),
      [
        ["common", ["mara", "player"]],
        ["common", ["mara", "player"]],
      ],
    );
    assert.deepEqual(episode.commandReceipts, []);
    assert.equal(episode.segments[2].performedBy, "mara");
    const narrator = episode.segments[1];
    assert(narrator.narratorOnly && !narrator.performedBy);
    assert.deepEqual(narrator.heardBy, ["player"]);
    assert(!episode.grounding.some((proof) => proof.unitId === narrator.id));
    const gm = gmEpisodeView(episode, world.continuity, [continuityActor(world, "mara")!], world.episodes);
    const privateLine = gm?.segments.find((row) => row.id === narrator.id);
    assert.equal(privateLine, undefined);
    const repair = repairableSceneLines(world, episode.sceneId!, [episode]);
    assert(repair.some(({ line }) => line.content === opening));
    assert(!repair.some(({ line }) => line.content === impression));
    assert(episode.rejectedEffects?.some((effect) => effect.reason.includes("impressions cannot establish facts")));
    assert(
      !actorEpisodeView(episode, world.continuity, continuityActor(world, "player")!, world.episodes)?.segments.some(
        (row) => row.text === impression,
      ),
    );
    const anonymous = episode.segments[4];
    assert.equal(anonymous.performedBy, undefined);
    const sight = episode.grounding.find((row) => row.unitId === anonymous.id && row.kind === "observation")!;
    assert(sight && !sight.actorId);
    const forged = structuredClone(episode);
    forged.grounding.push({
      ...sight,
      id: "forged-impression-sight",
      unitId: narrator.id,
      excerpt: impression,
      fingerprint: memoryHash(narrator),
      moment: { index: 1, side: "after" },
      perceptions: [{ actorId: "player", channel: "sight", text: impression }],
    });
    assert.throws(() => readAcceptedEpisode(forged, world.seed), /impression cannot have witnessed evidence/);
    assert.deepEqual(sight.perceptions.map((p) => p.actorId).sort(), ["mara", "player"]);
    const recall = actorEpisodeView(episode, world.continuity, continuityActor(world, "mara")!, world.episodes)!;
    assert.deepEqual(recall.input, []);
    assert.deepEqual(
      recall.segments.map(({ channel, text }) => [channel, text]),
      [
        ["sight", opening],
        ["sight", action],
        ["words", speech],
        ["sight", ambient],
        ["words", whisper],
      ],
    );
    const replay = await host.app.inject(request);
    assert.equal(replay.statusCode, 200, replay.body);
    assert.equal(calls, 1);
    assert.deepEqual(
      replay
        .json()
        .session.lines.filter(({ role }: { role: string }) => role === "assistant")
        .map(({ kind, speakerId, content }: { kind: string; speakerId: string; content: string }) => [
          kind,
          speakerId,
          content,
        ]),
      expected,
    );
  } finally {
    await host.stop();
  }
}

await runCase("packaged-scene/strict-reply", async () => {
  const host = await packagedSceneServer();
  let calls = 0;
  host.model.chatComplete = async () => {
    calls++;
    return {
      finishReason: "stop",
      content: JSON.stringify({
        input: [{ kind: "speech", text: "A retired inventory." }],
        segments: [{ kind: "dialogue", speakerId: "mara", text: "Unsupported reply." }],
      }),
    };
  };
  try {
    const active = await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
    assert.equal(active.statusCode, 200, active.body);
    const response = await host.app.inject({
      method: "POST",
      url: "/api/villages/rooms/turn",
      payload: {
        sessionId: "browser",
        submissionId: "d1111111-1111-4111-8111-111111111111",
        ...sceneChatDraft("Hello."),
        mode: "chat",
        targetId: "",
        expectedSceneRevision: host.scene().sceneRevision,
      },
    });
    assert(response.statusCode >= 400, response.body);
    assert.equal(calls, 1, response.body);
    assert.equal(host.scene().submissions.length, 0, "an unusable reply never adds an exchange");
    assert.equal((host.scene().operation?.input as { message?: string })?.message, "Hello.");
    assert.equal(host.scene().operation?.status, "interrupted");
    assert(!host.scene().lines.some((line) => line.content === "Unsupported reply."));
    assert(
      !Object.keys(host.scene().operation?.checkpoints ?? {}).some((key) => key.startsWith("writing-completion:")),
    );
  } finally {
    await host.stop();
  }
});

await runCase("packaged-scene/lasting-room", async () => {
  const host = await packagedSceneServer({ rawCompletion: true });
  const world = () => fixtureVillageState(host.records.get("villages-village").data, host.records);
  const send = (submissionId: string, text: string) =>
    host.app.inject({
      method: "POST",
      url: "/api/villages/rooms/turn",
      payload: {
        sessionId: "browser",
        submissionId,
        mode: "chat",
        expectedSceneRevision: host.scene().sceneRevision,
        ...sceneChatDraft(text, "do"),
      },
    });
  const seal = "A folded slip peeks out from under the bench.";
  const words = "Ask for the lavender parcel.";
  try {
    await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
    let reply: object[] = [{ kind: "room", text: seal }];
    let calls = 0;
    host.model.chatComplete = async (messages) => {
      calls++;
      assert(!messages.some(({ content }) => /inscription|readable object/.test(content)));
      return { content: JSON.stringify({ scene: reply }), finishReason: "stop" };
    };
    const placed = await send("leave-paper", "I tuck a blank slip under the bench.");
    assert.equal(placed.statusCode, 200, placed.body);
    const saved = world();
    const paper = saved.continuity.versions.find((row) => row.room && row.text === seal)!;
    assert(paper && !paper.room?.inscription);
    assert(saved.episodes.records.at(-1)?.segments.some((line) => line.content === seal));
    reply = [{ kind: "room", text: "The bench is bare again.", replace: paper.rootId, remove: true }];
    const removals = await Promise.all([
      send("remove-paper", "I take the slip."),
      send("second-claim", "I reach for it."),
    ]);
    assert.deepEqual(removals.map(({ statusCode }) => statusCode).sort(), [200, 409]);
    assert.equal(calls, 2);
    const settled = world();
    assert(
      !Object.values(settled.continuity.records.find((row) => row.id === paper.rootId)!.heads).some(
        (head) => head.current,
      ),
    );
    reply = [{ kind: "writing", text: seal, inscription: words }];
    const retired = await send("retired-writing", 'I write "' + words + '" on a slip and tuck it under the bench.');
    assert.equal(retired.statusCode, 502, retired.body);
    assert.equal(calls, 3);
    assert.equal(world().episodes.records.length, settled.episodes.records.length);
    const oldWorld = world();
    assert(!oldWorld.continuity.versions.some((row) => row.room?.inscription));
    const [, captured] = Object.entries(host.scene().operation!.checkpoints).find(([key]) =>
      key.startsWith("writing-request:"),
    )!;
    const { plainRoomResults, ...legacy } = (captured as { readset: NarrationReadset }).readset;
    assert.equal(plainRoomResults, true);
    const content = JSON.stringify({ scene: reply });
    const { value: raw } = decodeTaggedSceneReply(content, legacy);
    assert(raw);
    const accepted = acceptNarration(
      oldWorld,
      { readset: legacy, raw, responseDigest: memoryHash([content, "stop"]) },
      "retired-writing",
      legacy.capturedAt,
    );
    assert(!accepted.held && accepted.episode);
    assert(oldWorld.continuity.versions.some((row) => row.room?.inscription));
    assert(!accepted.episode.segments.some((line) => line.content.includes(words)));
  } finally {
    await host.stop();
  }
});

await runCase("packaged-scene/first-contact", async () => {
  const host = await packagedSceneServer({ rawCompletion: true });
  const early = "Keep the letter, Mara.";
  const greeting = "Morning. Have you seen the courier?";
  const question = "Which bunch is freshest?";
  const overheard = "Mara, could you take the basket?";
  const preferenceQuestion = "Which bunch would you pick for yourself?";
  const preference = "I like the small, peppery leaves for lunch.";
  const inventedPreference = "I want the whole stall to myself.";
  let calls = 0;
  host.model.chatComplete = async (messages) => {
    calls++;
    const reminder = messages.at(-1)!.content;
    if (calls === 1)
      return {
        content: JSON.stringify({
          beats: [
            { parts: [{ visible: "A greens seller can be seen through the far window." }] },
            { who: "mara", parts: [{ words: "I will." }] },
          ],
        }),
        finishReason: "stop",
      };
    if (calls === 3) {
      assert(messages.some(({ content }) => content.includes("Met by player.")));
      assert(reminder.includes("Present speakers:") && reminder.includes("Emil"));
      const world = fixtureVillageState(host.records.get("villages-village").data, host.records);
      const seller = Object.values(world.worldPlaces.npcs).find((npc) => npc.name === "Emil")!;
      assert(reminder.includes("{spoken:N} cites the player’s utterance"));
      assert(messages.some(({ content }) => content.includes("attached part supplies its evidence")));
      const desire = { owner: seller.id, for: [seller.id], class: "desire" };
      return {
        content: JSON.stringify({
          beats: [
            {
              who: seller.id,
              parts: [
                {
                  words: preference,
                  keep: [
                    { ...desire, text: preference },
                    { ...desire, text: inventedPreference, source: [{ spoken: 1 }] },
                  ],
                },
              ],
            },
          ],
        }),
        finishReason: "stop",
      };
    }
    assert(messages.some(({ content }) => content.includes("In player-facing narration you may name an NPC")));
    assert(reminder.includes("cite the player’s description of that person"));
    return {
      content: JSON.stringify({
        beats: [
          {
            who: {
              name: "Emil",
              label: "Vendor",
              characterization: "A greens seller.",
              firstContact: { input: "the fellow weighing greens" },
            },
            parts: [{ visible: "The greens seller looks up from his crates." }],
          },
          { who: "Emil", parts: [{ words: "The courier went east." }] },
          {
            who: "Emil",
            parts: [
              {
                visible: "He points to a small bunch.",
                keep: { class: "information", for: ["Emil"], source: [{ spoken: 2 }] },
              },
            ],
          },
        ],
      }),
      finishReason: "stop",
    };
  };
  try {
    await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
    const request = (id: string, draft: ReturnType<typeof sceneDraftMessage>) => ({
      method: "POST" as const,
      url: "/api/villages/rooms/turn",
      payload: {
        sessionId: "browser",
        mode: "chat",
        submissionId: id,
        expectedSceneRevision: host.scene().sceneRevision,
        ...draft,
      },
    });
    const before = await host.app.inject(
      request("before-first-contact", sceneChatDraft('"Earlier, we hid the letter."')),
    );
    assert.equal(before.statusCode, 200, before.body);
    const glimpse = fixtureVillageState(host.records.get("villages-village").data, host.records).episodes.records.at(
      -1,
    )!;
    assert(glimpse.segments.some((line) => line.content.includes("far window")));
    assert(!glimpse.commandReceipts.some((receipt) => receipt.admission));
    const turn = request(
      "meet-the-seller",
      sceneDraftMessage([
        { kind: "say", text: JSON.stringify(early) + " I wonder whether the fellow weighing greens saw the key." },
        { kind: "do", text: 'I fold the note labeled "for no one" and step beside the fellow weighing greens.' },
        { kind: "say", text: JSON.stringify(greeting) + " I hope this works." },
        { kind: "do", text: "I straighten my coat." },
        { kind: "say", text: JSON.stringify(question) + " " + JSON.stringify(overheard) },
      ]),
    );
    for (const reply of [await host.app.inject(turn), await host.app.inject(turn)])
      assert.equal(reply.statusCode, 200, reply.body);
    assert.equal(calls, 2);
    const world = fixtureVillageState(host.records.get("villages-village").data, host.records);
    const ep = readAcceptedEpisode(world.episodes.records.at(-1)!, world.seed);
    const receipt = ep.commandReceipts.find((r) => r.admission)!;
    const actor = continuityActor(world, receipt.targetId)!;
    const seen = actorEpisodeView(ep, world.continuity, actor, world.episodes)!;
    assert.deepEqual(
      seen.input.map((line) => line.text),
      [greeting, question, overheard],
    );
    assert.equal(ep.segments[1].speakerId, actor.id);
    assert.equal(ep.segments[1].name, "Emil");
    assert(!ep.commandReceipts.some(({ kind }) => kind === "npc-introduction"));
    assert.equal(world.worldPlaces.npcs[actor.id].label, "Vendor");
    const publicScene = await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
    assert.equal(publicScene.statusCode, 200, publicScene.body);
    const active = publicScene.json().session;
    assert.equal(active.lines.find((line: { speakerId: string }) => line.speakerId === actor.id)?.name, "Emil");
    assert.equal(active.participants.find((p: { characterId: string }) => p.characterId === actor.id)?.name, "Emil");
    const people = await host.app.inject({
      method: "GET",
      url: "/api/villages/npcs?scope=" + villageWorldScope(world),
    });
    assert.equal(people.statusCode, 200, people.body);
    const seller = people.json().items.find((p: { characterId: string }) => p.characterId === actor.id);
    assert.deepEqual([seller.name, seller.role], ["Emil", "Vendor"]);
    let historyReads = 0;
    const queries = createSceneQueryService({
      villagesDocuments: () => host.documents,
      readSession: async () => host.scene(),
      readVillageState: async () => {
        historyReads++;
        return fixtureVillageState(host.records.get("villages-village").data, host.records);
      },
    });
    const poll = () => queries.projectSceneResponse({ ...host.scene() });
    for (let i = 0; i < 2; i++) assert((await poll()).participants.some((p) => p.name === "Emil"));
    assert.equal(historyReads, 1, "an unchanged Scene reuses its public captions");
    assert.equal(ep.segments[2].performedBy, actor.id);
    assert.equal(ep.rejectedEffects, undefined);
    assert.equal(actorEpisodeView(world.episodes.records.at(-2)!, world.continuity, actor, world.episodes), null);
    assert.deepEqual(
      actorEpisodeView(ep, world.continuity, continuityActor(world, "mara")!, world.episodes)!.input.map(
        (line) => line.text,
      ),
      [early, greeting, question, overheard],
    );
    const tampered = structuredClone(ep);
    tampered.commandReceipts.find((r) => r.admission)!.admission!.firstContact!.spoken = [1, 3];
    assert.throws(() => readAcceptedEpisode(tampered, world.seed), /committed receipt/);
    const wrongWitness = structuredClone(ep);
    const unaddressed = wrongWitness.grounding.find((source) => source.unitId === "input" && source.excerpt === early)!;
    unaddressed.perceptions.push({ actorId: actor.id, channel: "words", text: early });
    assert.throws(() => readAcceptedEpisode(wrongWitness, world.seed), /precedes its admitted introduction/);
    const next = await host.app.inject(request("already-present", sceneChatDraft(JSON.stringify(preferenceQuestion))));
    assert.equal(next.statusCode, 200, next.body);
    const later = fixtureVillageState(host.records.get("villages-village").data, host.records);
    const last = later.episodes.records.at(-1)!;
    await poll();
    assert.equal(historyReads, 2, "a committed turn invalidates cached captions");
    assert.equal(last.commandReceipts.filter((r) => r.admission).length, 0);
    assert.equal(last.segments.find((line) => line.speakerId === actor.id)?.name, "Emil");
    assert.deepEqual(
      actorEpisodeView(last, later.continuity, actor, later.episodes)!.input.map((line) => line.text),
      [preferenceQuestion],
    );
    assert.deepEqual(
      last.rejectedEffects?.map((effect) => effect.reason),
      ["Memory: private state needs its owner's evidence"],
    );
    const recalledBy = (id: string) =>
      generationActorViews(later.continuity, later.episodes, [continuityActor(later, id)!], later.foundedAt);
    assert(recalledBy(actor.id).some(({ version }) => version.class === "motivation" && version.text === preference));
    for (const id of [actor.id, "mara", "player"])
      assert(!recalledBy(id).some(({ version }) => version.text === inventedPreference));
    for (const id of ["mara", "player"]) {
      const heard = actorEpisodeView(last, later.continuity, continuityActor(later, id)!, later.episodes);
      assert(heard?.segments.some((part) => part.text === preference));
      assert(!recalledBy(id).some(({ version }) => version.class === "motivation" && version.text === preference));
    }
    assert.equal(calls, 3);
    const memories = (state: typeof world) =>
      generationActorViews(state.continuity, state.episodes, [actor], state.foundedAt).map((row) => row.version.text);
    assert(memories(world).some((text) => text.includes(greeting)));
    const repair = async (path: string, payload?: Record<string, unknown>) => {
      const res = await host.app.inject({
        method: payload ? "POST" : "GET",
        url: "/api/villages" + path,
        ...(payload ? { payload } : {}),
      });
      assert.equal(res.statusCode, 200, res.body);
      return res.json();
    };
    await repair("/rooms/end", { sessionId: "browser", expectedSceneRevision: host.scene().sceneRevision });
    const options = await repair("/repair/records?topic=world&section=scenes");
    const target = options.records.find((row: { summary: string }) => row.summary === greeting);
    assert(target);
    const review = await repair("/repair/review", {
      recordId: target.id,
      action: "correct",
      operationId: "correct-first-contact",
      values: { text: "I asked about the post instead." },
      knowers: [],
      expectedRecord: target.token,
    });
    await repair("/repair/apply", { id: review.id, token: review.token });
    const repaired = fixtureVillageState(host.records.get("villages-village").data, host.records);
    const recall = actorEpisodeView(ep, repaired.continuity, actor, repaired.episodes)!;
    assert(!recall.input.some((row) => row.text === greeting));
    assert(recall.input.some((row) => row.text === question));
    assert(!recall.segments.some((row) => row.text === ep.segments[1].content));
    assert(!memories(repaired).some((text) => text.includes(greeting)));
  } finally {
    await host.stop();
  }
});
