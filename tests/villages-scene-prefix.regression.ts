// Test cases: scene-prefix/short-speaker-captions, scene-prefix/current-native-context, scene-prefix/ordinary-budget, scene-prefix/prose-crossings, scene-prefix/inline-speech, scene-prefix/returning-resident, scene-prefix/duplicate-captions, scene-prefix/shared-npc, scene-prefix/long-recall
import { archivedSceneCapture, replayArchivedScene } from "./helpers/archived-scene.fixture.js";
import { sceneDraftMessage } from "../packages/villages/src/shared/helpers/scene-composer.js";
import { sceneChatDraft } from "./helpers/tagged-scene.fixture.js";
import assert from "node:assert/strict";
import { mock } from "node:test";
import { runCase } from "../scripts/test-cases.mjs";
import { packagedSceneServer } from "./fixtures/packaged-scene-server.fixture.js";
import { sceneSpeakerDirectory } from "../packages/villages/src/server/domain/rules/tagged-scene-reply.js";
import { fixtureVillageState } from "./helpers/village-storage.fixture.js";
import { configureSceneCostWorld } from "./fixtures/scene-cost.fixture.js";
import { seedFoundingCircumstances } from "../packages/villages/src/server/domain/rules/founding-circumstances.js";
import { retainNativeFact } from "../packages/villages/src/server/domain/rules/native-continuity.js";
import { continuityActor } from "../packages/villages/src/server/domain/rules/continuity-actors.js";
import { continuityHolderKey, protectContinuity } from "../packages/villages/src/server/domain/rules/continuity.js";

await runCase("scene-prefix/current-native-context", async () => {
  const prefixes: { content: string }[][] = [],
    frames: string[] = [],
    calendars: string[] = [];
  mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-09T10:00:00.000Z") });
  try {
    for (const [summary, change] of [
      ["Mist hides the far bank.", ""],
      ["The mist has lifted.", ""],
      ["The mist has lifted.", "policy"],
      ["The mist has lifted.", "movement"],
      ["The mist has lifted.", "protected"],
    ]) {
      const host = await packagedSceneServer({
        configure(world, now) {
          configureSceneCostWorld(world, now, "ordinary");
          world.setting = "AUTHORED RIVERSIDE SETTING";
          world.worldRules = "AUTHORED WORLD RULE";
          world.playerBackground = "AUTHORED PRIVATE BACKSTORY";
          if (change === "policy") world.venues[0].access!.managerIds = ["player"];
          if (change === "protected") {
            const holder = continuityActor(world, "mara")!;
            retainNativeFact(
              world,
              {
                id: "private-greeting",
                kind: "initialization",
                targetId: "mara",
                revision: 1,
                text: "PRIVATE FORGOTTEN OBSERVATORY GREETING.",
                witnesses: ["mara"],
              },
              now,
              { class: "perspective", owner: holder },
            );
            const record = world.continuity.records.at(-1)!,
              key = continuityHolderKey(holder);
            world.continuity = protectContinuity(
              world.continuity,
              { id: record.id, recordRevision: record.revision, heads: { [key]: record.heads[key].revision } },
              [holder],
              "forget-private-greeting",
              now,
              { forget: true },
            );
          }
          seedFoundingCircumstances(
            world,
            [
              {
                id: "mist",
                revision: 1,
                scope: "village",
                title: "River mist",
                summary,
                status: "active",
                targets: [],
                updatedAt: now,
              },
            ],
            ["mara", "player"],
            now,
          );
        },
        configureScene(scene) {
          if (change !== "movement") return;
          scene.zoneId = "exterior";
          for (const row of scene.accompanying ?? []) row.zoneId = "exterior";
          for (const row of scene.sceneAttendance!.occupants) row.zoneId = "exterior";
        },
      });
      let calls = 0;
      host.model.chatComplete = async (messages: any[]) => {
        calls++;
        const prefix = messages.slice(0, messages.findLastIndex((row) => row.cacheBreakpoint) + 1),
          stable = JSON.stringify(prefix),
          changing = messages
            .slice(prefix.length)
            .map((row) => row.content)
            .join("\n");
        prefixes.push(prefix);
        assert.equal(changing.includes("[memories]"), change !== "protected");
        assert(
          stable.includes("Write the public scene directly") && !changing.includes("Write the public scene directly"),
        );
        assert(!stable.includes("[memories]"));
        const frame = messages.find((row) => row.content.includes("## Current Scene reference"));
        assert.equal(frame?.role, "user");
        assert(!frame.cacheBreakpoint);
        frames.push(frame.content.split("\n").find((line: string) => line.startsWith('{"venue":')));
        assert(!stable.includes("Resident routes [N,"));
        assert(!changing.includes("Resident routes [N,"));
        for (const authored of ["AUTHORED RIVERSIDE SETTING", "AUTHORED WORLD RULE", "AUTHORED DESCRIPTION END mara"])
          assert(stable.includes(authored), authored + " belongs in the authored prefix");
        assert(!stable.includes(summary), "live circumstances cannot invalidate authored identity caching");
        assert(changing.includes(summary));
        assert(!stable.includes("Relevant Projects:"));
        assert(!changing.includes("Relevant Projects:"));
        assert(!stable.includes("AUTHORED PRIVATE BACKSTORY"));
        assert(!changing.includes("AUTHORED PRIVATE BACKSTORY"));
        const activeContinuity = messages
          .flatMap((row) => row.content.split("\n"))
          .filter((line: string) => line.startsWith('{"privateContinuity":'))
          .map((line: string) => JSON.parse(line));
        assert(!JSON.stringify(activeContinuity).includes("PRIVATE FORGOTTEN OBSERVATORY GREETING"));
        const packet = messages
          .flatMap((row) => row.content.split("\n"))
          .filter((line: string) => line.startsWith('{"venue":'))
          .map((line: string) => JSON.parse(line))[0];
        assert(packet?.calendar.time, "the writer sees the admitted local clock");
        assert.equal(packet.calendar.instant, undefined);
        assert(packet.calendar.outdoorLight);
        calendars.push(packet.calendar.time);
        assert.equal(packet.calendar.date.length, 10);
        assert.equal(packet.protections, undefined);
        assert(!changing.includes("Omit personal memories and feeling changes"));
        assert(!changing.includes("PRIVATE FORGOTTEN OBSERVATORY GREETING."));
        assert(!changing.includes("Scoped native access authority"));
        return {
          content: "Mara: “Morning.”",
          finishReason: "stop",
        };
      };
      try {
        const active = await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
        assert.equal(active.statusCode, 200, active.body);
        const answer = await host.app.inject({
          method: "POST",
          url: "/api/villages/rooms/turn",
          payload: {
            sessionId: "browser",
            submissionId: "f1111111-1111-4111-8111-111111111111",
            ...sceneChatDraft('"Hello."'),
            mode: "chat",
            targetId: "",
            expectedSceneRevision: host.scene().sceneRevision,
          },
        });
        assert.equal(answer.statusCode, 200, change + ": " + answer.body);
        const saved = fixtureVillageState(host.records.get("villages-village").data, host.records);
        const episode = saved.episodes.records.find(
          (row) => row.submissionId === "f1111111-1111-4111-8111-111111111111",
        )!;
        assert(episode);
        const proofs = episode.grounding.filter((row) => row.kind === "knowledge" && row.excerpt === summary);
        assert.deepEqual(proofs.map((row) => row.perceptions.map((p) => p.actorId)).sort(), [["mara"], ["player"]]);
        assert.equal(calls, 1);
        assert.equal(host.scene().submissions.at(-1)!.acceptance.status, "applied");
      } finally {
        await host.stop();
      }
      mock.timers.tick(60000);
    }
    assert.deepEqual(prefixes[0], prefixes[1]);
    assert.notEqual(calendars[0], calendars[1], "the admitted clock can change independently of the authored prefix");
    for (const prefix of prefixes.slice(2, 4)) assert.deepEqual(prefix.slice(0, 2), prefixes[0].slice(0, 2));
    assert.notEqual(frames[3], frames[0], "the current Zone still changes the Scene reference");
    assert.deepEqual(prefixes[4][0], prefixes[1][0], "Forget keeps authored identity stable");
    assert.deepEqual(prefixes[4][1], prefixes[1][1]);
    assert(!prefixes[1][1].content.includes("[memories]"));

    const group = await packagedSceneServer({
      configure(world, now) {
        configureSceneCostWorld(world, now, "multi-resident");
      },
    });
    const groupPrefixes: { role: string; content: string }[][] = [];
    let purchases = 0;
    group.model.chatComplete = async (messages: any[]) => {
      purchases++;
      groupPrefixes.push(
        messages
          .slice(0, messages.findLastIndex((row) => row.cacheBreakpoint) + 1)
          .map(({ role, content }) => ({ role, content })),
      );
      return {
        content: "Bryn: “Morning.”",
        finishReason: "stop",
      };
    };
    try {
      for (const [submissionId, message] of [
        ["f2222222-2222-4222-8222-222222222222", '"Hello."'],
        ["f3333333-3333-4333-8333-333333333333", '"Good morning."'],
        ["f4444444-4444-4444-8444-444444444444", '"Mara, please remember this: I knit."'],
      ]) {
        const active = await group.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
        assert.equal(active.statusCode, 200, active.body);
        const answer = await group.app.inject({
          method: "POST",
          url: "/api/villages/rooms/turn",
          payload: {
            sessionId: "browser",
            submissionId,
            ...sceneChatDraft(message),
            mode: "chat",
            targetId: "",
            expectedSceneRevision: group.scene().sceneRevision,
          },
        });
        assert.equal(answer.statusCode, 200, answer.body);
      }
      assert.equal(purchases, 3);
      assert.deepEqual(
        groupPrefixes[1].slice(0, groupPrefixes[0].length),
        groupPrefixes[0],
        "a new speaker cannot reorder the same cached cast",
      );
      assert(groupPrefixes[1].some(({ content }) => content.includes("Witnessed Scene transcript")));
      assert(groupPrefixes[1].at(-1)?.role === "assistant");
      assert(groupPrefixes[1].at(-1)?.content.includes("Morning."));
      assert(groupPrefixes[1].at(-2)?.role === "user");
      assert(groupPrefixes[1].at(-2)?.content.endsWith('Player: "Hello."'));
      assert.deepEqual(
        groupPrefixes[2].slice(0, groupPrefixes[1].length),
        groupPrefixes[1],
        "an exact disclosure keeps the authored and witnessed message prefix",
      );
    } finally {
      await group.stop();
    }
  } finally {
    mock.timers.reset();
  }
});

await runCase("scene-prefix/duplicate-captions", async () => {
  const cast = ["mara", "bryn"];
  const host = await packagedSceneServer({
    rawCompletion: true,
    configure(world, now) {
      configureSceneCostWorld(world, now, "multi-resident");
      for (const resident of world.villagers) resident.cardSnapshot.name = "Robin";
    },
    configureScene(scene) {
      scene.activeIds = cast;
      scene.participants = cast.map((characterId) => ({ characterId, name: "Robin", doing: "Talking" }));
      scene.sceneAttendance!.occupants = scene.participants.map((p) => ({ ...p, zoneId: "common" }));
    },
  });
  host.resources.listCharacters = async () =>
    cast.map((id) => ({ id, revision: 1, data: { id, name: "Robin", description: "A resident." } }));
  const thought = "I hope neither of them recognizes my scarf.";
  let calls = 0;
  host.model.chatComplete = async (messages) => {
    if (++calls === 2) {
      assert(!messages.some(({ content }) => content.includes(thought)));
      assert(
        !messages.some(({ content }) => content.includes("Profile name:")),
        "ambiguous speakers need their supplied labels",
      );
      assert(!messages.some(({ role, content }) => role === "assistant" && content.includes("the wren is back.")));
      assert(
        !messages.some(({ content }) => content.includes("the wren is back.")),
        "the reply guided by a private thought is playback only",
      );
    }
    return { content: "Robin notices the wren is back.", finishReason: "stop" };
  };
  try {
    await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
    for (const message of [thought, '"Which bird?"']) {
      const turn = await host.app.inject({
        method: "POST",
        url: "/api/villages/rooms/turn",
        payload: {
          sessionId: "browser",
          submissionId: "same-name-" + calls,
          mode: "chat",
          targetId: "",
          expectedSceneRevision: host.scene().sceneRevision,
          ...sceneChatDraft(message),
        },
      });
      assert.equal(turn.statusCode, 200, turn.body);
    }
    assert.equal(calls, 2);
  } finally {
    await host.stop();
  }
});

await runCase("scene-prefix/shared-npc", async () => {
  const id = "npc:basket-maker";
  const host = await packagedSceneServer({
    rawCompletion: true,
    configure(world, now) {
      configureSceneCostWorld(world, now, "multi-resident");
      for (const resident of world.villagers) resident.cardSnapshot.name = "Robin";
      world.worldPlaces.npcs[id] = {
        id,
        revision: 1,
        name: "Emil",
        label: "Basket maker",
        characterization: "Mends baskets.",
        facts: [],
        associations: [{ placeId: "mill", role: "Basket maker" }],
        availability: "",
        disabled: false,
        source: "fixture",
        updatedAt: now,
      };
    },
    configureScene(scene) {
      scene.activeIds = [id, "mara", "bryn"];
      scene.participants = scene.activeIds.map((characterId) => ({
        characterId,
        name: characterId === id ? "Emil" : "Robin",
        doing: "Mending baskets",
      }));
      scene.sceneAttendance!.occupants = scene.participants.map((p) => ({ ...p, zoneId: "common" }));
      scene.accompanying = scene.activeIds.map((characterId) => ({ characterId, zoneId: "common" }));
    },
  });
  host.resources.listCharacters = async () =>
    ["mara", "bryn"].map((id) => ({ id, revision: 1, data: { id, name: "Robin", description: "A resident." } }));
  const thought = "I wonder if the handle will hold.";
  let calls = 0;
  host.model.chatComplete = async (messages) => {
    if (++calls === 2) {
      assert(!messages.some(({ content }) => content.includes(thought)));
      assert(!messages.some(({ content }) => content.includes("This one is willow.")));
    }
    if (calls === 2) return { content: "Robin turns the basket over.\nEmil: “Yes, ash.”", finishReason: "stop" };
    if (calls === 3) {
      assert(messages.some(({ content }) => content.includes("Yes, ash.")));
    }
    return { content: "Emil: “This one is willow.”", finishReason: "stop" };
  };
  try {
    await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
    for (const message of [thought, '"What about the next one?"', '"And the handle?"']) {
      const res = await host.app.inject({
        method: "POST",
        url: "/api/villages/rooms/turn",
        payload: {
          sessionId: "browser",
          submissionId: "basket-" + calls,
          mode: "chat",
          targetId: "",
          expectedSceneRevision: host.scene().sceneRevision,
          ...sceneChatDraft(message),
        },
      });
      assert.equal(res.statusCode, 200, res.body);
      assert.equal(res.json().session.lines.at(-1).speakerId, calls === 1 ? "__venue_scene__" : id);
    }
    assert.equal(calls, 3);
  } finally {
    await host.stop();
  }
});

// Player input is identical to the packaged baseline used to size the shared Scene contract.
await runCase("scene-prefix/ordinary-budget", async () => {
  mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-09T10:00:00.000Z") });
  try {
    for (const solo of [true, false]) {
      const host = await packagedSceneServer({
        rawCompletion: true,
        configure(world) {
          world.spontaneousEvents = false;
          if (solo) world.villagers = [];
        },
        configureScene(scene) {
          if (solo) {
            scene.zoneId = "exterior";
            scene.area = "outside";
            scene.activeIds = [];
            scene.participants = [];
            scene.sceneAttendance!.occupants = [];
            scene.accompanying = [];
          }
        },
      });
      let calls = 0;
      host.model.chatComplete = async (messages) => {
        calls++;
        const chars = messages.reduce((total, row) => total + row.content.length, 0);
        assert(chars <= (solo ? 5000 : 6500), "ordinary prompt size was " + chars);
        const content = messages.map((row) => row.content).join("\n");
        assert.equal(messages[0].content.includes("their own voice"), !solo);
        assert.equal(messages[0].content.includes("Never invent what the player did"), !solo);
        assert(!content.includes("Stay with a personal exchange"));
        assert(!content.includes('attach choice:"agenda"'));
        assert(!content.includes('For a lasting change use kind:"room"'));
        assert(!content.includes("Open resident proposals"));
        assert(!content.includes("Introduce at most one supporting NPC"));
        return {
          content: "Loose flour falls from the edge of the bench.",
          finishReason: "stop",
        };
      };
      try {
        await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
        const input = solo
          ? sceneDraftMessage([{ kind: "do", text: "I clean flour off the bench." }])
          : sceneDraftMessage([
              { kind: "say", text: '"How is the mill today?"' },
              { kind: "do", text: "I brush flour off the bench and sit." },
            ]);
        const answer = await host.app.inject({
          method: "POST",
          url: "/api/villages/rooms/turn",
          payload: {
            sessionId: "browser",
            submissionId: "ordinary-size",
            mode: "chat",
            targetId: "",
            expectedSceneRevision: host.scene().sceneRevision,
            ...input,
          },
        });
        assert.equal(answer.statusCode, 200, answer.body);
        assert.equal(calls, 1);
      } finally {
        await host.stop();
      }
    }
  } finally {
    mock.timers.reset();
  }
});

await runCase("scene-prefix/returning-resident", async () => {
  mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-09T10:00:00.000Z") });
  const queries: string[] = [];
  let offline = false;
  const host = await packagedSceneServer({
    rawCompletion: true,
    configure(world, now) {
      configureSceneCostWorld(world, now, "ordinary");
      world.spontaneousEvents = false;
    },
    embeddings: {
      spaceId: "local:Xenova/all-MiniLM-L6-v2:q8:mean:normalized:v1",
      embed: async (texts) => {
        queries.push(texts[0]);
        if (offline) throw new Error("Local search unavailable");
        // Only the two modeled topics have a semantic match. A neutral
        // question and unrelated player lines must not share a unit vector.
        return texts.map((text) =>
          /sunny site|pastry stall/iu.test(text)
            ? [0, 0, 1]
            : /leav|left|tomorrow/iu.test(text)
              ? [1, 0, 0]
              : [0, 0, 0],
        );
      },
    },
  });
  const captures: string[] = [],
    liveReplies: string[][] = [];
  host.model.chatComplete = async (messages) => {
    const content = messages.map(({ content }) => content).join("\n");
    captures.push(content);
    liveReplies.push(messages.filter((m) => m.role === "assistant").map((m) => m.content));
    if (captures.length === 1)
      return {
        content:
          'The sunny site sounds right for your pie stand.\n\n[memories]: {"memories":[{"owner":"mara","about":"player","perspective":"I trust them.","source":[{"spoken":1}]}]}',
        finishReason: "stop",
      };
    if (captures.length === 2) {
      assert(!content.includes("Resident routes"));
      return {
        content:
          'Mara counts on her fingers.\n\n"I\'ll come back tomorrow after I finish my shift."\n\nShe nods.\n\n"No fixed hour."',
        finishReason: "stop",
      };
    }
    return { content: "I take mine plain.", finishReason: "stop" };
  };
  const send = async (session: { id: string; sceneRevision: number }, submissionId: string, text: string) => {
    const response = await host.app.inject({
      method: "POST",
      url: "/api/villages/rooms/turn",
      payload: {
        sessionId: session.id,
        submissionId,
        mode: "chat",
        targetId: "",
        expectedSceneRevision: session.sceneRevision,
        ...sceneChatDraft('"' + text + '"'),
      },
    });
    assert.equal(response.statusCode, 200, response.body);
    return response.json().session;
  };
  try {
    const start = (await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" })).json().session;
    const talked = await send(start, "pie-owner", "I am weighing sites for my pie stand.");
    const left = await send(talked, "prior-departure", "Please leave me here.");
    assert(host.scene().activeIds.includes("mara"));
    const ending = await host.app.inject({
      method: "POST",
      url: "/api/villages/rooms/end",
      payload: { sessionId: start.id, expectedSceneRevision: left.sceneRevision },
    });
    assert.equal(ending.statusCode, 200, ending.body);
    mock.timers.setTime(Date.parse("2026-11-10T10:00:00.000Z"));
    const entry = await host.app.inject({
      method: "POST",
      url: "/api/villages/rooms",
      payload: { venueId: "mill", zoneId: "common" },
    });
    assert.equal(entry.statusCode, 200, entry.body);
    const returned = entry.json().session;
    assert(returned.activeIds.includes("mara"));
    const tea = await send(returned, "present-at-tea", "How do you take your tea?");
    assert(tea.lines.some((line: { speakerId: string; content: string }) => line.content === "I take mine plain."));
    const teaRequest = captures[2];
    assert.deepEqual(liveReplies[2], []);
    assert(teaRequest.includes("2026-11-10"));
    for (const stale of [
      "Please leave me here.",
      "finish my shift.",
      "No fixed hour.",
      "pie stand",
      "I trust them.",
      "Earlier exchange",
    ])
      assert(!teaRequest.includes(stale), "An unrelated new visit replayed " + stale);
    assert(teaRequest.includes('"id":"mara"'));
    assert(!teaRequest.includes("Mara leaves."));
    let latest = await send(
      tea,
      "exact-older-quote",
      "Why did you leave last time, and when did you say you'd be back?",
    );
    assert(captures[3].includes("I'll come back tomorrow after I finish my shift."));
    assert.equal(liveReplies[3].length, 1);
    assert(liveReplies[3][0].includes("I take mine plain."));
    assert(captures[3].includes("Earlier exchange") && captures[3].includes("2026-11-09"));
    assert(captures[3].includes("No fixed hour."));
    assert(captures[3].includes('Player: "How do you take your tea?"'));
    const noRecalledNotes = (prompt: string) => {
      assert.equal(prompt.split("[memories]").length, 2);
      assert(!prompt.includes('"memories":['));
      assert(!prompt.includes('"owner":"mara","about":"player","perspective"'));
    };
    noRecalledNotes(captures[3]);
    assert.equal(captures.length, 4);
    for (let n = 1; n <= 4; n++) latest = await send(latest, "cup-" + n, "Tea sample number " + n + ".");

    // Four exchanges fit. A callback must earn the fourth slot, keeping the latest three intact.
    const fit = host.model.fitContext;
    host.model.fitContext = (messages, options) => {
      const result = fit(messages, options);
      const rows = messages.filter((row) => row.role === "assistant").length;
      const recalled = messages.some((row) => row.content.includes("sunny site"));
      if (rows + Number(recalled) > 4) return { ...result, messages: [], trimmed: true };
      return result;
    };
    latest = await send(latest, "pressure-plain", "Another cup?");
    assert(!captures[8].includes("sunny site"));
    latest = await send(latest, "pressure-recall", "Which site sounded right for the pie stand?");
    const recovered = captures[9];
    assert.equal(captures.length, 10);
    assert.equal(recovered.split("The sunny site sounds right for your pie stand.").length, 2);
    assert(recovered.includes("I am weighing sites for my pie stand."));
    assert(recovered.includes("2026-11-09"));
    noRecalledNotes(recovered);
    assert(!recovered.includes("I'll come back tomorrow after I finish my shift."));
    for (const recent of ["Tea sample number 3.", "Tea sample number 4.", "Another cup?"])
      assert(recovered.includes(recent) && recovered.indexOf(recent) < recovered.indexOf("sunny site"));

    // Let the exact wording fall out. The reply to the paraphrase never repeats the answer.
    for (let n = 5; n <= 9; n++) latest = await send(latest, "cup-" + n, "Tea sample number " + n + ".");
    const topic = "Which spot would suit my pastry stall?";
    const follow = "Could you say more?";
    queries.length = 0;
    latest = await send(latest, "pressure-meaning", "Mara, " + topic);
    latest = await send(latest, "pressure-follow", follow);
    assert(queries.includes(topic + "\nTea sample number 9."));
    assert(queries.includes(follow + "\n" + topic));
    for (const request of captures.slice(-2)) {
      assert(request.includes("Mara, " + topic));
      assert.equal(request.split("The sunny site sounds right for your pie stand.").length, 2);
      noRecalledNotes(request);
    }
    latest = await send(latest, "pressure-reset", "More tea?");
    offline = true;
    await send(latest, "pressure-word", "Weighing?");
    assert(captures.at(-1)!.includes("The sunny site sounds right for your pie stand."));
  } finally {
    await host.stop();
    mock.timers.reset();
  }
});

await runCase("scene-prefix/long-recall", async () => {
  mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-09T10:00:00.000Z") });
  const captures: string[] = [];
  let refusedTrade = false;
  let largestBatch = 0;
  let distinctExchanges = 0;
  const queries: string[] = [];
  let comparedCue = false;
  const host = await packagedSceneServer({
    rawCompletion: true,
    configure(world, now) {
      configureSceneCostWorld(world, now, "ordinary");
      world.spontaneousEvents = false;
    },
    embeddings: {
      spaceId: "local:Xenova/all-MiniLM-L6-v2:q8:mean:normalized:v1",
      embed: async (texts) => {
        if (captures.length < 32) throw new Error("Cold index");
        queries.push(texts[0]);
        largestBatch = Math.max(largestBatch, texts.length);
        if (texts[0].startsWith("Which view"))
          distinctExchanges = texts.slice(1).filter((t) => t.includes("\n\n")).length;
        return texts.map((text) => {
          if (text.startsWith("What was the forecast")) return [0, 1];
          if (text.includes("storm should ease") && !text.includes("try then")) {
            comparedCue = true;
            return [0.3, 0.95];
          }
          if (text.startsWith("Which view") || text.includes("harbour at dawn")) return [1, 0];
          return [0, 0];
        });
      },
    },
  });
  const fit = host.model.fitContext;
  host.model.fitContext = (messages, options) => {
    const result = fit(messages, options);
    if (captures.length === 36 && messages.some((row) => row.content.includes("harbour at dawn"))) {
      if (messages.filter((row) => row.role === "assistant").length === 11) refusedTrade = true;
      return { ...result, messages: [], trimmed: true };
    }
    if (captures.length >= 32 && messages.filter((row) => row.role === "assistant").length > 14)
      return { ...result, messages: [], trimmed: true };
    return result;
  };
  host.model.chatComplete = async (messages) => {
    const i = captures.push(messages.map(({ content }) => content).join("\n"));
    return {
      content: i === 1 ? "I drew the harbour at dawn." : i === 2 ? "We can try then." : "Cup " + i + " tastes fine.",
      finishReason: "stop",
    };
  };
  const send = async (session: { id: string; sceneRevision: number }, submissionId: string, text: string) => {
    const response = await host.app.inject({
      method: "POST",
      url: "/api/villages/rooms/turn",
      payload: {
        sessionId: session.id,
        submissionId,
        mode: "chat",
        targetId: "",
        expectedSceneRevision: session.sceneRevision,
        ...sceneChatDraft((submissionId === "answer" ? "I dread the fair. " : "") + '"' + text + '"'),
      },
    });
    assert.equal(response.statusCode, 200, response.body);
    return response.json().session;
  };
  try {
    const start = (await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" })).json().session;
    let latest = await send(start, "sketch", "How did your day begin?");
    latest = await send(latest, "weather", "The storm should ease around noon.");
    for (let n = 3; n < 32; n++) latest = await send(latest, "sample-" + n, "Tea sample number " + n + ".");
    latest = await send(latest, "change", "Back to work.");
    // Only the reply carries the first fact. Only the player cue matches the second.
    latest = await send(latest, "answer", "Which view did you sketch?");
    assert(queries.some((query) => query.startsWith("Which view")));
    assert(!queries.some((query) => query.includes("dread the fair")));
    assert.equal(distinctExchanges, 24);
    assert(comparedCue);
    assert(captures[32].includes('Player: "How did your day begin?"\n\nScene reply\nI drew the harbour at dawn.'));
    assert(!captures[32].includes("We can try then."));
    latest = await send(latest, "cue", "What was the forecast?");
    assert(captures[33].includes("We can try then."));
    latest = await send(latest, "next", "More tea?");
    latest = await send(latest, "again", "Sugar?");
    assert(!captures[35].includes("harbour at dawn") && !captures[35].includes("storm should ease"));
    // If even a trade fails, keep the original recent transcript.
    await send(latest, "refuse", "Harbour?");
    assert(refusedTrade);
    assert(!captures[36].includes("harbour at dawn"));
    assert.equal(largestBatch, 25);
    for (const content of captures.slice(32)) {
      assert(!content.includes("Tea sample number 24."));
      assert(content.includes("Tea sample number 25."));
      assert(content.includes("Back to work."));
    }
  } finally {
    await host.stop();
    mock.timers.reset();
  }
});

await runCase("scene-prefix/short-speaker-captions", async () => {
  const actor = "2aa482ab-fa33-4aa6-bf82-3b726866ea79";
  const other = "5cf166de-4a30-4869-bb78-131f1aed15c2";
  const name = "Tavi North";
  const replies = [
    'Tavi: "Oh. You mean tomorrow?"',
    "She steadies her mug against the chipped sill.",
    'Tavi North: "Yes. I would be glad to come."',
    "She draws a wobbly circle in the condensation.",
    'Tavi: "Would you bring the blue lantern?"',
    "[impression]: That last question sounds easier for her.",
  ].join("\n\n");
  const first = await packagedSceneServer({
    rawCompletion: true,
    configure(world) {
      const resident = world.villagers[0];
      resident.characterId = actor;
      resident.cardSnapshot.id = actor;
      resident.cardSnapshot.name = name;
    },
    configureScene(scene) {
      scene.activeIds = [actor];
      scene.participants = [{ characterId: actor, name, doing: "Keeping warm", zoneId: "common" }];
      scene.sceneAttendance!.occupants = structuredClone(scene.participants);
      scene.accompanying = [];
    },
  });
  try {
    first.resources.listCharacters = async () => [{ id: actor, revision: 1, data: { name } }];
    const active = await first.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
    assert.equal(active.statusCode, 200, active.body);
    const captured = first.scene();
    assert.equal(sceneSpeakerDirectory(captured, {}, []).shortCaption("Tavi"), actor);
    const collision = { characterId: other, name: "Tavi Reed", doing: "Reading", zoneId: "exterior" };
    const twoPresent = {
      ...captured,
      activeIds: [actor, other],
      participants: [...captured.participants, collision],
    };
    assert.equal(sceneSpeakerDirectory(twoPresent, {}, []).shortCaption("Tavi"), undefined);
    const offstage = { ...twoPresent, activeIds: [actor] };
    assert.equal(sceneSpeakerDirectory(offstage, {}, []).shortCaption("Tavi"), undefined);
    assert.equal(sceneSpeakerDirectory(offstage, {}, []).resolveAlias(name)?.id, actor);
    const namedId = {
      ...captured,
      activeIds: ["tavi"],
      participants: [{ ...captured.participants[0], characterId: "tavi" }],
      sceneAttendance: {
        ...captured.sceneAttendance!,
        occupants: [{ ...captured.sceneAttendance!.occupants[0], characterId: "tavi" }],
      },
    };
    assert.equal(sceneSpeakerDirectory(namedId, {}, []).shortCaption("Tavi"), "tavi");

    let calls = 0;
    first.model.chatComplete = async (messages) => {
      calls++;
      assert(messages.some(({ content }) => content.includes("Tavi North")));
      return { content: replies, finishReason: "stop" };
    };
    const route = "/api/villages/rooms/turn";
    const payload = {
      sessionId: "browser",
      submissionId: "short-caption-date",
      mode: "chat",
      targetId: "",
      expectedSceneRevision: captured.sceneRevision,
      ...sceneChatDraft('"Would you like to come with me tomorrow?"'),
    };
    const response = await first.app.inject({ method: "POST", url: route, payload });
    assert.equal(response.statusCode, 200, response.body);
    assert.equal(calls, 1);
    const world = fixtureVillageState(first.records.get("villages-village").data, first.records);
    const episode = world.episodes.records.find((entry) => entry.submissionId === payload.submissionId)!;
    assert.deepEqual(
      episode.segments.map(({ kind, content }) => [kind, content]),
      [
        ["dialogue", "Oh. You mean tomorrow?"],
        ["narration", "She steadies her mug against the chipped sill."],
        ["dialogue", "Yes. I would be glad to come."],
        ["narration", "She draws a wobbly circle in the condensation."],
        ["dialogue", "Would you bring the blue lantern?"],
        ["narration", "That last question sounds easier for her."],
      ],
    );
    assert(episode.segments.filter((line) => line.kind === "dialogue").every((line) => line.speakerId === actor));
    for (const line of episode.segments.slice(0, -1))
      assert.deepEqual(line.heardBy.toSorted(), [actor, "player"].sort());
    assert(episode.segments.at(-1)!.narratorOnly);
    const duplicate = await first.app.inject({ method: "POST", url: route, payload });
    assert.equal(duplicate.statusCode, 200, duplicate.body);
    assert.equal(calls, 1);

    const reloaded = await packagedSceneServer({
      records: new Map(structuredClone([...first.records])),
      rawCompletion: true,
    });
    try {
      reloaded.resources.listCharacters = first.resources.listCharacters;
      reloaded.model.chatComplete = async (messages) => {
        calls++;
        const request = messages.map(({ content }) => content).join("\n");
        for (const line of [
          "Oh. You mean tomorrow?",
          "Yes. I would be glad to come.",
          "Would you bring the blue lantern?",
        ])
          assert(request.includes(line));
        assert(!request.includes("That last question sounds easier for her."));
        return { content: 'Tavi: "Yes, and I asked for a lantern."', finishReason: "stop" };
      };
      const active = await reloaded.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
      assert.equal(active.statusCode, 200, active.body);
      const followup = await reloaded.app.inject({
        method: "POST",
        url: route,
        payload: {
          ...payload,
          submissionId: "short-caption-followup",
          expectedSceneRevision: reloaded.scene().sceneRevision,
          ...sceneChatDraft('"What did we say earlier?"'),
        },
      });
      assert.equal(followup.statusCode, 200, followup.body);
      assert.equal(calls, 2);
    } finally {
      await reloaded.stop();
    }
  } finally {
    await first.stop();
  }
});

await runCase("scene-prefix/inline-speech", async () => {
  const host = await packagedSceneServer({ rawCompletion: true });

  const replies = [
    'Mara taps one knuckle against the bench. [mara]: "The pie stand belongs to you."',
    '[mara]: "The sign said: [mara]: quoted words. [mara]: \\"Keep the brackets.\\" [move 1]"',
    'Mara sets down her cup. [unknown-id]: "These words have no known speaker."',
    '[impression]: I keep this thought private. [mara]: "No one can hear this."\nThe thought continues. [mara]: "This is still private."',
    'The sign reads ‘Keep quiet. [mara]: "Come in."’ The mill keeps turning.',
    "[unknown]: Yes, I can hear you. [mara] She straightens up. [mara]: I want to get it right.\n\nShe nods at the latch. [mara]: Is that the ordinary way here?",
    '[mara]: "Steady the near end." She waits, watching the gap. "Set it down now."',
    '[mara]: "One step."\n[action mara]: Espera en la puerta.\n[mara]: "Another step."',
    '[mara]: "Listen." Espera. "Unlabelled words."',
    '[mara]: "Mind the latch." Eve speaks. "These are Eve’s words."',
    '[mara] [to player]: "The public words." She whispers beside you. "These are private words."',
    '[mara]: "The latch is loose." She whispers to you. "A private continuation."',
    '[mara]: "Start here." She speaks quietly enough for only you to catch it. "Quiet continuation."',
    '[mara]: "See here." She writes it on a slip of paper. "Writing continuation."',
    "[unknown]: ‘The first line of a quote.\n[mara]: Still in the quotation.\nThe quote closes.’\n[mara]: This is a new answer.",
    "A dog rubs against the table.\nMara sets the kettle down. [mara]: Yes, come back when the tables are cleared.",
    "[impression]: The window catches her reflection. “Only from here,” she says where you can hear.\nShe turns back to the counter.",
    'The sign reads "The first line of the sign.\n[mara]: This remains sign text.\nThe sign ends here."\n[mara]: The sign is from the mill.',
    "The sign reads: “Closed for winter.”\nMara: “Come back in spring.”\nShe pockets the key.",
    "[mara]: Give me a moment.\nUnknown: “The ledger is hidden.”\nUnknown: “Read [move 2].”",
    "Private: “For our ears only.”\nMara:“The key is under the mat.”\n[mara]: The door is open.",
    "[impression]: The letters are faint.\nMara: “These words belong to the sign.”",
    '[mara]: "The split reed is here." Mara adjusts the basket. [speaker mara]: "Use the blue twine."',
    '[mara]: "In the open." She tells Eve alone, "Under the lid."\n[mara]: "The counter is ready."',
    '[impression]: "Leave the spare key." [speaker mara]: "The drawer is private."\n[mara]: "There is tea."',
    "Mara:“The kettle is ready.”",
    '[mara]: "The plaque reads: [speaker mara]: KEEP AWAY." [speaker mara]: "It faces the yard."',
  ];
  try {
    await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
    const scene = host.scene(),
      world = fixtureVillageState(host.records.get("villages-village").data, host.records);
    for (const [i, content] of replies.entries()) {
      const op = "inline-speech-" + i;
      const capture = archivedSceneCapture(world, scene, '"Do you want to talk about the pie stand?"', op);
      replayArchivedScene(world, scene, capture, op, content);
    }
    assert(scene.lines.some((line) => line.content === "Mara taps one knuckle against the bench."));
    assert(scene.lines.some((line) => line.speakerId === "mara" && line.content === '"The pie stand belongs to you."'));
    assert(scene.lines.some((line) => line.speakerId === "mara" && line.content.includes("[move 1]")));
    assert.equal(scene.zoneId, "common");
    assert(scene.lines.some((line) => line.content === "Mara sets down her cup."));
    assert(!scene.lines.some((line) => line.content.includes("no known speaker")));
    assert(
      !scene.lines.some(
        (line) => line.speakerId === "mara" && /no one can hear this|this is still private/iu.test(line.content),
      ),
    );
    assert(scene.lines.some((line) => line.content.includes("The sign reads")));
    assert(!scene.lines.some((line) => line.speakerId === "mara" && line.content.includes("Come in.")));
    const recovered = scene.lines.filter(
      (line) => line.content === "I want to get it right." || line.content === "Is that the ordinary way here?",
    );
    assert.deepEqual(
      recovered.map(({ speakerId, content }) => [speakerId, content]),
      [
        ["mara", "I want to get it right."],
        ["mara", "Is that the ordinary way here?"],
      ],
    );
    assert(scene.lines.some((line) => line.speakerId === "mara" && line.content.includes("Steady the near end.")));
    assert(!scene.lines.some((line) => /Set it down now|Unlabelled words/u.test(line.content)));
    const explicit = scene.lines.filter((line) => /One step|Espera en la puerta|Another step/u.test(line.content));
    assert.deepEqual(
      explicit.map((line) => line.kind),
      ["dialogue", "narration", "dialogue"],
    );
    assert(
      !scene.lines.some(({ content }) =>
        /Yes, I can hear you|Eve’s words|These are private words|A private continuation|Quiet continuation|Writing continuation|Still in the quotation|remains sign text/u.test(
          content,
        ),
      ),
    );
    assert(scene.lines.some(({ content }) => content === "This is a new answer."));
    assert(scene.lines.some(({ content }) => content === "The sign is from the mill."));
    assert(scene.lines.some((line) => line.narratorOnly && line.content === "The sign reads: “Closed for winter.”"));
    assert(scene.lines.some((line) => line.speakerId === "mara" && line.content === "“Come back in spring.”"));
    assert(
      !scene.lines.some(
        (line) => line.speakerId === "mara" && /pockets the key|belong to the sign/u.test(line.content),
      ),
    );
    assert(
      !scene.lines.some((line) => line.speakerId === "mara" && /ledger is hidden|Read \[move 2\]/u.test(line.content)),
    );
    assert(!scene.lines.some((line) => line.content.includes("The key is under the mat.")));
    assert(
      scene.lines.some(
        (line) => line.speakerId === "mara" && line.content === "Yes, come back when the tables are cleared.",
      ),
    );
    const viewpoint = scene.lines.find((line) => line.content.includes("The window catches her reflection."));
    assert(viewpoint?.narratorOnly);
    assert(viewpoint.content.includes("she says where you can hear."));
    assert.deepEqual(viewpoint.heardBy, ["player"]);
    const preserved = scene.lines.filter(({ content }) =>
      /split reed|adjusts the basket|blue twine|counter is ready|There is tea|kettle is ready|faces the yard/u.test(
        content,
      ),
    );
    assert.deepEqual(
      preserved.map(({ kind, speakerId, content }) => [kind, speakerId ?? null, content]),
      [
        ["dialogue", "mara", '"The split reed is here."'],
        ["dialogue", "mara", '"Use the blue twine."'],
        ["dialogue", "mara", '"The counter is ready."'],
        ["dialogue", "mara", '"There is tea."'],
        ["dialogue", "mara", "“The kettle is ready.”"],
        ["dialogue", "mara", '"It faces the yard."'],
      ],
    );
    assert(
      !scene.lines.some(
        ({ speakerId, content }) => speakerId === "mara" && /drawer is private|Under the lid/u.test(content),
      ),
    );
    assert(!scene.lines.some(({ content }) => content === "Mara adjusts the basket."));
    assert(!scene.lines.some(({ content }) => content.includes("Under the lid.")));
  } finally {
    await host.stop();
  }
});

await runCase("scene-prefix/prose-crossings", async () => {
  const host = await packagedSceneServer({
    rawCompletion: true,
    configure(world, now) {
      configureSceneCostWorld(world, now, "ordinary");
      world.spontaneousEvents = false;
    },
  });
  try {
    await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
    const current = host.scene(),
      world = fixtureVillageState(host.records.get("villages-village").data, host.records);
    for (const [index, expected] of ["common", "exterior", "exterior", "common", "exterior", null, null].entries()) {
      const op = "prose-crossing-" + index;
      const readset = archivedSceneCapture(world, current, '"Would you like to talk?"', op);
      const move = (to: string | null) => {
        const index = readset.sceneCrossings!.findIndex((r) => r.actorId === "mara" && r.to === to && !r.after);
        assert(index >= 0, "expected route to " + to);
        return "[move " + (index + 1) + "]";
      };
      const content = [
        () =>
          "1.[mara]: Try Juniper Steps.\n\n2. [speaker]: mara: Three strokes.\n\n[action] mara: Mara sets the chalk down.\n\n[Mara] “Fern.”\n\n[speaker]: The chalk is on the bench.\n\n\u200b 3. \u200b[memories]: {invalid\nThis continuation is private.",
        () => "[mara]: I can talk from the Entrance.\n\n" + move("exterior"),
        () =>
          "A floorboard creaks overhead.\n\nMara: “I can hear you from here.”\n\n[action] mara: Mara lifts the crate.",
        () => "[speaker:mara]: I will be back in the room.\n\n" + move("common"),
        () => "[mara]: I will give you a little quiet.\n\n" + move("exterior"),
        () => "[mara]: See you tomorrow.\n\n" + move(null),
        () => "The room is quiet.",
      ][index]!();
      const decoded = replayArchivedScene(world, current, readset, op, content);
      assert.equal(current.zoneId, "common");
      const position = current.departedIds?.includes("mara")
        ? null
        : (current.accompanying?.find(({ characterId }) => characterId === "mara")?.zoneId ??
          current.sceneAttendance?.occupants.find(({ characterId }) => characterId === "mara")?.zoneId);
      assert.equal(position, expected, "Settled position after Send " + (index + 1));

      if (index === 2) {
        const floor = current.lines.find((line) => line.content === "A floorboard creaks overhead.");
        assert(floor?.narratorOnly);
        assert.deepEqual(floor.heardBy, ["player"]);
        assert(
          current.lines.some((line) => line.speakerId === "mara" && line.content.includes("I can hear you from here.")),
        );
      }
      if (index === 0) {
        assert(decoded.repaired);
        assert.equal(decoded.issue, "invalid_private_record");
      }
      assert(!current.lines.some((line) => line.content.includes("This continuation is private.")));
      assert(!current.lines.some((line) => line.content.includes("Mara lifts the crate.")));
    }
    assert(current.lines.some((line) => line.content === "Try Juniper Steps." && line.speakerId === "mara"));
    assert(current.lines.some((line) => line.content === "Three strokes."));
    assert(current.lines.some((line) => line.content === "“Fern.”" && line.speakerId === "mara"));
    assert(
      current.lines.some((line) => line.content === "Mara sets the chalk down." && line.performedBy === "mara"),
      "A supplied resident ID binds the visible action without becoming part of playback",
    );
    assert(current.lines.some((line) => line.content === "The chalk is on the bench." && line.speakerId === "mara"));
  } finally {
    await host.stop();
  }
});
