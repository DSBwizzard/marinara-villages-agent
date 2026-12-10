// Test cases: scene-prefix/current-native-context, scene-prefix/ordinary-budget, scene-prefix/prose-crossings
import { sceneDraftMessage } from "../packages/villages/src/shared/helpers/scene-composer.js";
import { sceneChatDraft } from "./helpers/tagged-scene.fixture.js";
import assert from "node:assert/strict";
import { mock } from "node:test";
import { runCase } from "../scripts/test-cases.mjs";
import { packagedSceneServer } from "./fixtures/packaged-scene-server.fixture.js";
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
        const frame = messages.find((row) => row.content.includes("## Current Scene reference"));
        assert.equal(frame?.role, "user");
        assert(!frame.cacheBreakpoint);
        frames.push(frame.content.split("\n").find((line: string) => line.startsWith('{"location":')));
        assert(!stable.includes("Resident routes [N,"));
        assert(changing.includes("Resident routes [N,"));
        for (const authored of [
          "AUTHORED RIVERSIDE SETTING",
          "AUTHORED WORLD RULE",
          "AUTHORED PRIVATE BACKSTORY",
          "AUTHORED DESCRIPTION END mara",
        ])
          assert(stable.includes(authored), authored + " belongs in the authored prefix");
        assert(!stable.includes(summary), "live circumstances cannot invalidate authored identity caching");
        assert(changing.includes(summary));
        assert(!stable.includes("Relevant Projects:"));
        assert(!changing.includes("Relevant Projects:"));
        assert(!changing.includes("AUTHORED PRIVATE BACKSTORY"));
        const activeContinuity = messages
          .flatMap((row) => row.content.split("\n"))
          .filter((line: string) => line.startsWith('{"privateContinuity":'))
          .map((line: string) => JSON.parse(line));
        assert(!JSON.stringify(activeContinuity).includes("PRIVATE FORGOTTEN OBSERVATORY GREETING"));
        const packet = messages
          .flatMap((row) => row.content.split("\n"))
          .filter((line: string) => line.startsWith('{"calendar":'))
          .map((line: string) => JSON.parse(line))[0];
        assert(packet?.calendar.time, "the writer sees the admitted local clock");
        assert.equal(packet.calendar.instant, undefined);
        assert(packet.calendar.outdoorLight);
        calendars.push(packet.calendar.time);
        assert.equal(packet.calendar.date.length, 10);
        assert.equal(packet.protections, undefined);
        assert.equal(changing.includes("Omit personal memories and feeling changes"), change === "protected");
        assert(!changing.includes("PRIVATE FORGOTTEN OBSERVATORY GREETING."));
        assert(!changing.includes("Scoped native access authority"));
        return {
          content: JSON.stringify({ beats: [{ who: "mara", parts: [{ words: "Morning." }] }] }),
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
            ...sceneChatDraft("Hello."),
            mode: "chat",
            targetId: "",
            expectedSceneRevision: host.scene().sceneRevision,
          },
        });
        assert.equal(answer.statusCode, 200, answer.body);
        assert.equal(calls, 1);
        assert.equal(host.scene().submissions.at(-1)!.acceptance.status, "applied");
      } finally {
        await host.stop();
      }
      mock.timers.tick(60000);
    }
    assert.deepEqual(prefixes[0], prefixes[1]);
    assert.notEqual(calendars[0], calendars[1], "the admitted clock can change independently of the authored prefix");
    for (const prefix of prefixes.slice(2)) assert.deepEqual(prefix.slice(0, 2), prefixes[0].slice(0, 2));
    assert.notEqual(frames[3], frames[0], "the current Zone still changes the Scene reference");
    assert.deepEqual(prefixes[4], prefixes[1], "native Forget protection stays outside the cached Scene frame");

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
        content: JSON.stringify({ beats: [{ who: "bryn", parts: [{ words: "Morning." }] }] }),
        finishReason: "stop",
      };
    };
    try {
      for (const [submissionId, message] of [
        ["f2222222-2222-4222-8222-222222222222", "Hello."],
        ["f3333333-3333-4333-8333-333333333333", "Good morning."],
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
        assert(!content.includes('attach choice:"agenda"'));
        assert(!content.includes('For a lasting change use kind:"room"'));
        assert(!content.includes("Open resident proposals"));
        assert(!content.includes("Introduce at most one supporting NPC"));
        return {
          content: JSON.stringify({
            scene: [{ kind: "visible", text: "Loose flour falls from the edge of the bench." }],
          }),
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

await runCase("scene-prefix/prose-crossings", async () => {
  const host = await packagedSceneServer({
    rawCompletion: true,
    configure(world, now) {
      configureSceneCostWorld(world, now, "ordinary");
      world.spontaneousEvents = false;
    },
  });
  const transcripts: string[][] = [];
  let reply = 0;
  host.model.chatComplete = async (messages) => {
    assert(messages.some((message) => message.content.includes("Write plain paragraphs.")));
    transcripts.push(
      messages.filter((message) => message.content.includes('{"interaction":')).map(({ content }) => content),
    );
    const routeText = messages.at(-1)?.content.match(/Resident routes [^:\n]+: (\[\[.*\]\])/u)?.[1];
    const routes: [number, string, string | null][] = routeText ? JSON.parse(routeText) : [];
    const move = (to: string | null) => {
      const row = routes.find(([, actor, destination]) => actor === "mara" && destination === to);
      assert(row, "Expected Mara's route to " + to);
      return "[move " + row[0] + "]";
    };
    const content = [
      () =>
        "1.[mara]: Try Juniper Steps.\n\n2. [speaker]: mara: Three strokes.\n\n[action] mara: Mara sets the chalk down.\n\n[Mara] “Fern.”\n\n[speaker]: The chalk is on the bench.\n\n\u200b 3. \u200b[memories]: {invalid\nThis continuation is private.",
      () => "[mara]: I can talk from the Entrance.\n\n" + move("exterior"),
      () => "[mara] [to Unlisted recipient]: I can hear you from here.\n\n[action] mara: Mara lifts the crate.",
      () => "[speaker:mara]: I will be back in the room.\n\n" + move("common"),
      () => "[mara]: I will give you a little quiet.\n\n" + move("exterior"),
      () => "[mara]: See you tomorrow.\n\n" + move(null),
      () => "The room is quiet.",
    ][reply++]!();
    return { content, finishReason: "stop" };
  };
  try {
    await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
    for (const [index, expected] of ["common", "exterior", "exterior", "common", "exterior", null, null].entries()) {
      const answer = await host.app.inject({
        method: "POST",
        url: "/api/villages/rooms/turn",
        payload: {
          sessionId: "browser",
          submissionId: "prose-crossing-" + index,
          mode: "chat",
          targetId: "",
          expectedSceneRevision: host.scene().sceneRevision,
          ...sceneChatDraft('"Would you like to talk?"'),
        },
      });
      assert.equal(answer.statusCode, 200, answer.body);
      const current = host.scene();
      assert.equal(current.zoneId, "common");
      const position = current.departedIds?.includes("mara")
        ? null
        : (current.accompanying?.find(({ characterId }) => characterId === "mara")?.zoneId ??
          current.sceneAttendance?.occupants.find(({ characterId }) => characterId === "mara")?.zoneId);
      assert.equal(position, expected, "Settled position after Send " + (index + 1));
      assert.equal(current.submissions.at(-1)?.acceptance.status, "applied");
      if (index === 0) {
        const diagnostic = current.submissions.at(-1)?.responseDiagnostics;
        assert.equal(diagnostic?.parseStatus, "salvaged");
        assert.equal(diagnostic?.replyIssue, "invalid_private_record");
      }
      assert(!current.lines.some((line) => line.content.includes("This continuation is private.")));
      assert(!current.lines.some((line) => line.content.includes("Mara lifts the crate.")));
    }
    assert.equal(reply, 7);
    assert(host.scene().lines.some((line) => line.content === "Try Juniper Steps." && line.speakerId === "mara"));
    assert(host.scene().lines.some((line) => line.content === "Three strokes."));
    assert(host.scene().lines.some((line) => line.content === "“Fern.”" && line.speakerId === "mara"));
    assert(
      host.scene().lines.some((line) => line.content === "Mara sets the chalk down." && line.performedBy === "mara"),
      "A supplied resident ID binds the visible action without becoming part of playback",
    );
    assert(
      host.scene().lines.some((line) => line.content === "The chalk is on the bench." && line.speakerId === "mara"),
    );
    assert(transcripts[1][0], "A witnessed exchange should enter the prefix");
    for (const next of transcripts.slice(2, 6)) assert.equal(next[0], transcripts[1][0]);
  } finally {
    await host.stop();
  }
});
