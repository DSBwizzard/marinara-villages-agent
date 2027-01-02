// Test cases: scene-focused/availability, scene-focused/room, scene-focused/approach, scene-focused/appointment
import assert from "node:assert/strict";
import { mock } from "node:test";
import { runCase } from "../scripts/test-cases.mjs";
import { packagedSceneServer } from "./fixtures/packaged-scene-server.fixture.js";
import { createVillageRepository } from "../packages/villages/src/server/adapters/storage/village-repository.js";
import { flatSceneBeats } from "../packages/villages/src/server/domain/rules/flat-scene-reply.js";
import { archivedSceneCapture } from "./helpers/archived-scene.fixture.js";
import { sceneChatDraft } from "./helpers/tagged-scene.fixture.js";

async function exercise(work: (input: Awaited<ReturnType<typeof packagedSceneServer>>) => Promise<void>) {
  mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-09T10:00:00.000Z") });
  const host = await packagedSceneServer({ rawCompletion: true });
  try {
    const active = await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
    assert.equal(active.statusCode, 200, active.body);
    await work(host);
  } finally {
    await host.stop();
    mock.timers.reset();
  }
}

function send(host: Awaited<ReturnType<typeof packagedSceneServer>>, id: string, payload: object) {
  return host.app.inject({
    method: "POST",
    url: "/api/villages/rooms/turn",
    payload: {
      sessionId: "browser",
      submissionId: "focused-test-" + id,
      expectedSceneRevision: host.scene().sceneRevision,
      targetId: "",
      mode: "chat",
      ...payload,
    },
  });
}

await runCase("scene-focused/availability", async () =>
  exercise(async (host) => {
    const world = await createVillageRepository(() => host.documents as never).readAuthority({ memories: true });
    const captured = archivedSceneCapture(world, host.scene(), "When are you free?", "saved-inquiry");
    captured.source.scene.contactGeneration!.sceneAction = {
      kind: "availability",
      actorId: "mara",
      date: "2026-11-09",
    };
    captured.agendaOptions = [];
    captured.agendaAvailability = { mara: { "2026-11-09": [[601, 1440]] } };
    const words = "I'm free until midnight.";
    const answer = flatSceneBeats(
      { scene: [{ kind: "speech", who: "mara", text: words, choice: "agenda", terms: { free: true } }] },
      captured,
    );
    assert.deepEqual(
      answer?.[0].parts,
      [{ words, choice: "agenda", terms: { available: { date: "2026-11-09", startMinute: 601, endMinute: 1440 } } }],
      "A saved reply uses the availability terms offered when its request was admitted",
    );

    let calls = 0;
    let spoken = "";
    host.model.chatComplete = async (messages) => {
      calls++;
      const prompt = messages.map(({ content }) => content).join("\n");
      if (calls === 1) {
        assert(!prompt.includes('"choice":"agenda"'));
        return { content: "Mara smiles. “Ask me again after lunch.”", finishReason: "stop" };
      }
      assert(prompt.includes("availability inquiry for 2026-11-09"));
      const example = prompt.split("\n").find((line) => line.startsWith("Scene format: "))!;
      const decision = JSON.parse(example.slice("Scene format: ".length)).scene[0];
      assert.equal(decision.choice, undefined);
      assert.equal(decision.terms, undefined);
      assert.equal(decision.who, "mara");
      assert.equal(decision.kind, "speech");
      assert(prompt.includes("Use one speech entry"));
      const free = prompt.match(/(\[share \d+\]) "(free today from [^"]+)"/u);
      assert.ok(
        free,
        prompt
          .split("\n")
          .filter((line) => line.includes("[share"))
          .join("\n"),
      );
      spoken = free[2];
      return {
        content: JSON.stringify({
          scene: [
            {
              kind: "speech",
              who: "mara",
              text: calls === 3 ? "I’m " + free[1] + "." : "Ask me again after lunch.",
              ...(calls === 2 ? { choice: "agenda", terms: { free: true } } : {}),
            },
          ],
        }),
        finishReason: "stop",
      };
    };
    const ordinary = await send(host, "ordinary", sceneChatDraft('"When are you free?"'));
    assert.equal(ordinary.statusCode, 200, ordinary.body);
    const focused = await send(host, "inquiry", {
      targetId: "mara",
      message: "When are you free?",
      sceneAction: { kind: "availability", actorId: "mara", date: "2026-11-09" },
    });
    assert.equal(focused.statusCode, 200, focused.body);
    assert(
      !focused.json().recordEvents.some((event: { text: string }) => event.text === "No new schedule details saved"),
    );
    const afterVague = await createVillageRepository(() => host.documents as never).readAuthority({ memories: true });
    assert(!afterVague.continuity.versions.some(({ agenda }) => agenda?.kind === "told" && agenda.actorId === "mara"));
    assert.equal(calls, 2);
    const stale = await send(host, "date", {
      targetId: "mara",
      message: "Are you free?",
      sceneAction: { kind: "availability", actorId: "mara", date: "2026-12-31" },
    });
    assert.equal(stale.statusCode, 409, stale.body);
    assert.equal(calls, 2);
    const exact = await send(host, "exact", {
      targetId: "mara",
      message: "What is the full time you are free today?",
      sceneAction: { kind: "availability", actorId: "mara", date: "2026-11-09" },
    });
    assert.equal(exact.statusCode, 200, exact.body);
    assert.equal(host.scene().lines.at(-1)!.content, "I’m " + spoken + ".");
    assert(exact.json().recordEvents.some((event: { text: string }) => event.text === "Shared availability"));
    const repo = createVillageRepository(() => host.documents as never);
    const saved = await repo.readAuthority({ memories: true });
    assert(saved.continuity.versions.some(({ agenda }) => agenda?.kind === "told" && agenda.actorId === "mara"));
    assert.equal(calls, 3);
  }),
);

await runCase("scene-focused/room", async () =>
  exercise(async (host) => {
    let calls = 0;
    host.model.chatComplete = async (messages) => {
      calls++;
      assert(messages.some(({ content }) => content.includes("Resolve the attempted Room action")));
      const prompt = messages.map((row) => row.content).join("\n");
      assert(!prompt.includes("visible for action or surroundings"));
      assert(prompt.includes("first line with [room]"));
      assert(!prompt.includes("one connection away"));
      assert(!prompt.includes("An adjacent resident can answer"));
      assert(!prompt.includes("Use replace with the fitted Room ID"));
      if (calls >= 2) {
        assert.equal(prompt.includes("start with [remove]"), calls === 4);
        const result = [
          "A narrow stool stands beneath the window.",
          "A cup sits on the bench.",
          "The stool is by the door.",
        ][calls - 2];
        return { content: "[room] " + result, finishReason: "stop" };
      }
      return {
        content: "The bench stays where it is.",
        finishReason: "stop",
      };
    };
    const list = await host.app.inject({ method: "GET", url: "/api/villages/rooms/browser/room-actions" });
    assert.equal(list.statusCode, 200, list.body);
    assert.equal(calls, 0);
    const stale = await send(host, "room-stale", {
      message: "I try to move the bench.",
      sceneAction: { kind: "room", operation: "change", target: "stale" },
    });
    assert.equal(stale.statusCode, 409, stale.body);
    assert.equal(calls, 0);
    const reply = await send(host, "room-attempt", {
      message: "I try to install a stool.",
      sceneAction: { kind: "room", operation: "change" },
    });
    assert.equal(reply.statusCode, 200, reply.body);
    assert(reply.json().recordEvents.some((event: { text: string }) => event.text === "No Room change saved"));
    assert.equal(calls, 1);
    const changed = await send(host, "room-success", {
      message: "I set the stool under the window.",
      sceneAction: { kind: "room", operation: "change" },
    });
    assert.equal(changed.statusCode, 200, changed.body);
    assert(!changed.json().recordEvents.some((event: { text: string }) => event.text === "Room entry added"));
    const saved = await createVillageRepository(() => host.documents as never).readAuthority({ memories: true });
    assert(
      saved.continuity.versions.some((row) => row.room && row.text === "A narrow stool stands beneath the window."),
    );
    assert(!saved.continuity.versions.some((row) => row.room && row.text === "The bench stays where it is."));
    assert.equal(calls, 2);
    const add = await send(host, "room-add", {
      message: "I set a cup on the bench.",
      sceneAction: { kind: "room", operation: "change" },
    });
    assert.equal(add.statusCode, 200, add.body);
    const details = async (): Promise<{ text: string; id: string }[]> => {
      const result = await host.app.inject({ method: "GET", url: "/api/villages/rooms/browser/room-actions" });
      assert.equal(result.statusCode, 200, result.body);
      return result.json().details;
    };
    const target = (await details()).find((entry) => entry.text === "A narrow stool stands beneath the window.")!.id;
    const moved = await send(host, "room-move", {
      message: "I move the stool to the door.",
      sceneAction: { kind: "room", operation: "change", target },
    });
    assert.equal(moved.statusCode, 200, moved.body);
    assert(!moved.json().recordEvents.some((event: { text: string }) => event.text === "Room entry updated"));
    const current = (await details()).map((entry) => entry.text);
    assert(current.includes("A cup sits on the bench."));
    assert(current.includes("The stool is by the door."));
    assert(!current.includes("A narrow stool stands beneath the window."));
    assert.equal(calls, 4);
  }),
);

await runCase("scene-focused/approach", async () =>
  exercise(async (host) => {
    let calls = 0;
    host.model.chatComplete = async (messages) => {
      calls++;
      const prompt = messages.map(({ content }) => content).join("\n");
      assert.equal(prompt.includes("Introduce at most one supporting NPC"), calls === 2);
      if (calls === 1) return { content: "No one comes over.", finishReason: "stop" };
      return {
        content: JSON.stringify({ scene: [{ kind: "visible", text: "No one comes over." }] }),
        finishReason: "stop",
      };
    };
    const ordinary = await send(host, "ordinary", sceneChatDraft('"Hello?"'));
    assert.equal(ordinary.statusCode, 200, ordinary.body);
    const reply = await send(host, "approach", {
      message: "I approach the baker.",
      sceneAction: { kind: "approach" },
    });
    assert.equal(reply.statusCode, 200, reply.body);
    assert.equal(calls, 2);
  }),
);

await runCase("scene-focused/appointment", async () =>
  exercise(async (host) => {
    const action = { kind: "offer", actorId: "mara" };
    const attempt = (sceneAction: object, id: string) =>
      send(host, id, { targetId: "mara", message: "Does noon still suit you?", sceneAction });
    assert.equal((await attempt(action, "missing")).statusCode, 400);
    assert.equal((await attempt({ ...action, token: "a".repeat(64) }, "unknown")).statusCode, 409);
    assert.equal(host.calls(), 0);
    assert.equal(host.scene().submissions.length, 0);
  }),
);
