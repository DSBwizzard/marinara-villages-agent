// Test cases: packaged-scene/ordinary, packaged-scene/invitation, packaged-scene/revoked, packaged-scene/refused, packaged-scene/banned, packaged-scene/escort-ban, packaged-scene/strict-reply, packaged-scene/narration-and-speech, packaged-scene/first-contact, packaged-scene/lasting-room
import { memoryHash } from "../packages/villages/src/server/domain/rules/memory-integrity.js";
import { repairableSceneLines } from "../packages/villages/src/server/domain/rules/scene-line-repair.js";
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
      ? "I changed my mind. Maybe some other time?"
      : "  *I privately think about the silver key.* I ask, “Tea?”\n  🪑  ";
    host.model.chatComplete = async (messages: any[]) => {
      calls++;
      const header = messages.findIndex(({ content }) => content === "## Current player submission");
      assert(header > 0);
      const last = messages[header + 1].content;
      const submission = invited ? last : last.slice(last.indexOf("\n") + 1);
      if (calls === 1 && !invited) {
        const notes = JSON.stringify(["  *I privately think about the silver key.* I ask, ", "\n  🪑  "]);
        assert(messages[header - 1].content.includes(notes));
        assert.equal(submission, "“Tea?”");
        assert(messages.filter((row) => /silver key|🪑/.test(row.content)).length === 1);
      } else if (calls === 1) {
        assert.equal(submission, "Request entry during visitor hours — The Mill / Workshop (this visit)");
        assert(!messages.some((row) => row.content.includes(message)));
        const prompt = messages.map((row) => row.content).join("\n");
        assert.match(prompt, /asks the resident for one visit/);
        assert.equal(header, messages.length - 3);
        assert(
          messages
            .at(-1)
            .content.includes(
              "[grant access] = you choose to offer the player permission to enter The Mill / Workshop for this visit",
            ),
        );
        assert.match(messages.at(-1).content, /\[keep closed\].*conditions, different terms/u);
        assert.match(messages.at(-1).content, /Stop before travel or entry\. The player confirms\./u);
        assert.doesNotMatch(prompt, /Scoped native access authority|management handover/);
        return {
          content: "[grant access] Yes, you can use the workshop now.",
          finishReason: "stop",
        };
      } else assert.deepEqual(JSON.parse(submission), [{ private: "Why?" }]);
      if (calls === 2)
        assert(
          messages.every((row) => !row.content.includes(message)),
          "a previous raw draft is not model-facing history",
        );
      return {
        finishReason: "stop",
        content: calls === 1 ? "Tea sounds good." : "It is a quiet way to spend the afternoon.",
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
      const expected = invited ? "Request entry during visitor hours — The Mill / Workshop (this visit)" : message;
      assert.equal(turn.message, expected);
      assert.equal(turn.acceptance.status, "applied");
      const input = saved.lines.find((line) => line.inputOf === turn.id)!;
      assert.equal(input.content, expected);
      assert.equal(input.kind, "input");
      assert.deepEqual(input.heardBy, []);
      if (invited) {
        assert(host.scene().submissions.at(-1)?.accessRequest?.zoneId === "workshop");

        const url = "/api/villages/rooms/browser/offers";
        const { token } = (await host.app.inject({ method: "GET", url }))
          .json()
          .offers.find((o: { permission?: true }) => o.permission);
        const confirm = await host.app.inject({ method: "POST", url, payload: { token, act: "accept" } });
        assert.equal(confirm.statusCode, 200, confirm.body);
        await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
      }
      const world = fixtureVillageState(host.records.get("villages-village").data, host.records);
      const episode = world.episodes.records.find((episode) => episode.id === turn.episodeId)!;
      assert.equal(episode.privateInput, expected);
      if (invited) assert(!JSON.stringify(episode.grounding).includes(message));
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
  const attempt = "I lay a board on the empty table.";
  let calls = 0;
  host.model.chatComplete = async (messages: { content: string }[]) => {
    calls++;
    assert(messages.some(({ content }) => content.includes("[room]")));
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
        message: attempt,
        sceneAction: { kind: "room", operation: "change" },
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
  const send = (submissionId: string, message: string, target?: string) =>
    host.app.inject({
      method: "POST",
      url: "/api/villages/rooms/turn",
      payload: {
        sessionId: "browser",
        submissionId,
        mode: "chat",
        expectedSceneRevision: host.scene().sceneRevision,
        message,
        targetId: "",
        sceneAction: { kind: "room", operation: "change", ...(target ? { target } : {}) },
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
    const options = await host.app.inject({ method: "GET", url: "/api/villages/rooms/browser/room-actions" });
    assert.equal(options.statusCode, 200, options.body);
    const target = options.json().details.find(({ text }: { text: string }) => text === seal)?.id;
    assert(target);
    const removals = await Promise.all([
      send("remove-paper", "I take the slip.", target),
      send("second-claim", "I reach for it.", target),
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
    const retired = await host.app.inject({
      method: "POST",
      url: "/api/villages/rooms/turn",
      payload: {
        sessionId: "browser",
        submissionId: "retired-writing",
        mode: "chat",
        expectedSceneRevision: host.scene().sceneRevision,
        ...sceneChatDraft('I write "' + words + '" on a slip and tuck it under the bench.', "do"),
      },
    });
    assert.equal(retired.statusCode, 502, retired.body);
    assert.equal(calls, 3);
    assert.equal(world().episodes.records.length, settled.episodes.records.length);
    const oldWorld = world();
    assert(!oldWorld.continuity.versions.some((row) => row.room?.inscription));
    const [, captured] = Object.entries(host.scene().operation!.checkpoints).find(([key]) =>
      key.startsWith("writing-request:"),
    )!;
    const { scenePassage, ...legacy } = (captured as { readset: NarrationReadset }).readset;
    assert(scenePassage);
    const content = JSON.stringify({ scene: reply });
    const oldReadset = {
      ...legacy,
      namedSpeechActions: true as const,
      normalizedSceneHeaders: 2 as const,
      sceneReplyContract: true as const,
      writerBeats: 5 as const,
      taggedSceneReply: true as const,
      authoritativeSceneBeats: true as const,
      orderedSceneBeats: 2 as const,
      actorBeatParts: true as const,
      witnessedSceneNarration: true as const,
      decisionBeats: true as const,
      lastingRoomBeats: true as const,
    };
    const { value: raw, issue } = decodeTaggedSceneReply(content, oldReadset);
    assert(raw, JSON.stringify([issue, Object.keys(oldReadset)]));
    const accepted = acceptNarration(
      oldWorld,
      { readset: oldReadset, raw, responseDigest: memoryHash([content, "stop"]) },
      "retired-writing",
      legacy.capturedAt,
    );
    assert(!accepted.held && accepted.episode, JSON.stringify(accepted.rejected));
    assert(oldWorld.continuity.versions.some((row) => row.room?.inscription));
    assert(!accepted.episode.segments.some((line) => line.content.includes(words)));
  } finally {
    await host.stop();
  }
});

await runCase("packaged-scene/first-contact", async () => {
  const host = await packagedSceneServer({ rawCompletion: true });
  const world = () => fixtureVillageState(host.records.get("villages-village").data, host.records);
  const known = () => Object.values(world().worldPlaces.npcs).find((npc) => npc.name === "Emil");
  const greeting = "Did you see the courier?";
  const send = (id: string, payload: object) =>
    host.app.inject({
      method: "POST",
      url: "/api/villages/rooms/turn",
      payload: {
        sessionId: "browser",
        mode: "chat",
        targetId: "",
        submissionId: id,
        expectedSceneRevision: host.scene().sceneRevision,
        ...payload,
      },
    });
  const content = (scene: object[]) => ({ content: JSON.stringify({ scene }), finishReason: "stop" });
  let calls = 0;
  host.model.chatComplete = async (messages) => {
    calls++;
    const prompt = messages.map(({ content }) => content).join("\n");
    if (calls === 1) {
      assert(!prompt.includes("Introduce at most one supporting NPC"));
      return { content: "A greens seller can be seen through the far window.", finishReason: "stop" };
    }
    if (calls === 2) {
      assert(prompt.includes("Introduce at most one supporting NPC"));
      return content([
        {
          kind: "visible",
          who: { name: "Emil", label: "Vendor", characterization: "A greens seller." },
          text: "The greens seller looks up from his crates.",
        },
        { kind: "speech", who: "Emil", text: "Good morning." },
      ]);
    }
    const seller = known();
    assert(seller && prompt.includes(seller.id));
    return { content: "Emil: “The courier went east.”", finishReason: "stop" };
  };
  try {
    await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
    const glimpse = await send("glimpse", sceneChatDraft('"Keep the letter, Mara."'));
    assert.equal(glimpse.statusCode, 200, glimpse.body);
    assert.equal(known(), undefined);
    const earlier = world().episodes.records.at(-1)!;
    const approach = { message: "I walk over to the greens seller.", sceneAction: { kind: "approach" } };
    for (const response of [await send("approach", approach), await send("approach", approach)])
      assert.equal(response.statusCode, 200, response.body);
    assert.equal(calls, 2);
    const first = world();
    const seller = known()!;
    const actor = continuityActor(first, seller.id)!;
    const meeting = first.episodes.records.at(-1)!;
    assert(seller && actor);
    assert.equal(seller.label, "Vendor");
    assert(meeting.commandReceipts.some((receipt) => receipt.admission?.npc.id === seller.id));
    assert.equal(actorEpisodeView(earlier, first.continuity, actor, first.episodes), null);
    assert.deepEqual(actorEpisodeView(meeting, first.continuity, actor, first.episodes)?.input, []);
    const next = await send("greeting", sceneChatDraft(JSON.stringify(greeting)));
    assert.equal(next.statusCode, 200, next.body);
    assert.equal(calls, 3);
    const later = world();
    const episode = later.episodes.records.at(-1)!;
    const seen = actorEpisodeView(episode, later.continuity, actor, later.episodes)!;
    assert.deepEqual(
      seen.input.map(({ text }) => text),
      [greeting],
    );
    assert(episode.segments.some(({ speakerId, name }) => speakerId === seller.id && name === "Emil"));
    assert(!episode.commandReceipts.some((receipt) => receipt.admission));
  } finally {
    await host.stop();
  }
});
