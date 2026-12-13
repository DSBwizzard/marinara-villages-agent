// Test cases: scene-focused/availability, scene-focused/room, scene-focused/approach, scene-focused/offer
import assert from "node:assert/strict";
import { mock } from "node:test";
import { runCase } from "../scripts/test-cases.mjs";
import { packagedSceneServer } from "./fixtures/packaged-scene-server.fixture.js";
import { applyAccessCommand } from "../packages/villages/src/server/domain/rules/venue-access.js";
import { createVillageRepository } from "../packages/villages/src/server/adapters/storage/village-repository.js";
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
    let calls = 0;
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
      assert.equal(decision.choice, "agenda");
      assert.deepEqual(decision.terms, { free: true });
      const partial = prompt.split("\n").find((line) => line.startsWith("For no disclosure"))!;
      const privateAnswer = JSON.parse(partial.slice(partial.indexOf("{"), -1)).scene[0];
      assert.deepEqual(privateAnswer, { kind: "speech", who: "mara", text: "<answer>" });
      assert(prompt.includes("withheld answers omit choice and terms"));
      return {
        content: JSON.stringify({
          scene: [
            {
              kind: "speech",
              who: "mara",
              text: calls === 3 ? "I'm free from 10:01 through the rest of today." : "Ask me again after lunch.",
              ...(calls === 3 ? { choice: decision.choice, terms: decision.terms } : {}),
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
      focused.json().recordEvents.some((event: { text: string }) => event.text === "No new schedule details saved"),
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
    assert(exact.json().recordEvents.some((event: { text: string }) => event.text === "Schedule saved in People"));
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
      assert(prompt.includes('{"kind":"speech","who":"<speaker ID>","text":"<words>"}'));
      assert(!prompt.includes("one connection away"));
      assert(!prompt.includes("An adjacent resident can answer"));
      assert(!prompt.includes("Use replace with the fitted Room ID"));
      if (calls >= 2) {
        const example = prompt.split("\n").find((line) => line.startsWith("For any successful change"))!;
        const scene = JSON.parse(example.slice(example.indexOf("{"), example.lastIndexOf("}") + 1)).scene;
        assert.equal(!!scene[0].replace, calls === 4);
        scene[0].text = [
          "A narrow stool stands beneath the window.",
          "A cup sits on the bench.",
          "The stool is by the door.",
        ][calls - 2];
        return { content: JSON.stringify({ scene }), finishReason: "stop" };
      }
      return {
        content: JSON.stringify({ scene: [{ kind: "visible", text: "The bench stays where it is." }] }),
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
    assert(changed.json().recordEvents.some((event: { text: string }) => event.text === "Room entry added"));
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
    assert(moved.json().recordEvents.some((event: { text: string }) => event.text === "Room entry updated"));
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

await runCase("scene-focused/offer", async () =>
  exercise(async (host) => {
    const repo = createVillageRepository(() => host.documents as never);
    await repo.mutateAuthority((world) => {
      const venue = world.venues[0];
      venue.access!.managerIds = ["player"];
      applyAccessCommand(
        venue,
        {
          action: "work-propose",
          operationId: "counter-discussion",
          expectedRevision: venue.access!.revision,
          zoneId: null,
          characterId: "mara",
          terms: {
            characterId: "mara",
            activity: "Mind the counter",
            zoneId: "common",
            accessZoneIds: ["common"],
            days: ["Friday"],
            startMinute: 540,
            endMinute: 600,
          },
        },
        "player",
        world.setupAt,
        ["player", "mara"],
        [],
        ["mara"],
      );
    });
    const offers = async () => {
      const response = await host.app.inject({ method: "GET", url: "/api/villages/rooms/browser/offers" });
      assert.equal(response.statusCode, 200, response.body);
      return response.json().offers;
    };
    assert.deepEqual(await offers(), []);
    let calls = 0;
    host.model.chatComplete = async (messages) => {
      calls++;
      const prompt = messages.map(({ content }) => content).join("\n");
      assert.equal(prompt.includes("counter-discussion"), calls > 1);
      if (calls === 1) return { content: "Mara shakes her head. “Let’s talk later.”", finishReason: "stop" };
      return {
        content: JSON.stringify({
          scene: [
            {
              kind: "speech",
              who: "mara",
              text: calls === 2 ? "The offer is to mind the counter Friday, nine to ten." : "I agree to those hours.",
              choice: calls === 2 ? "proposal 1 present" : "proposal 1 agree",
            },
          ],
        }),
        finishReason: "stop",
      };
    };
    const ordinary = await send(host, "ordinary-offer", sceneChatDraft('"Was there an offer?"'));
    assert.equal(ordinary.statusCode, 200, ordinary.body);
    assert.deepEqual(await offers(), []);
    const presented = await send(host, "present", {
      targetId: "mara",
      message: "Could you tell me about the offer?",
      sceneAction: { kind: "offer", actorId: "mara" },
    });
    assert.equal(presented.statusCode, 200, presented.body);
    const saved = await repo.readAuthority({ memories: true });
    assert(saved.episodes.records.at(-1)?.arrangementDiscussions?.length);
    const [card] = await offers();
    assert(card?.terms.includes("Mind the counter"));
    const accepted = await send(host, "known", {
      targetId: "mara",
      message: "Are you happy to work those hours?",
      sceneAction: { kind: "offer", actorId: "mara", token: card.token },
    });
    assert.equal(accepted.statusCode, 200, accepted.body);
    const settled = await repo.readAuthority({ memories: true });
    assert(
      settled.venues[0].access?.work?.some(
        ({ characterId, activity }) => characterId === "mara" && activity === "Mind the counter",
      ),
    );
    assert.equal(calls, 3);
  }),
);
