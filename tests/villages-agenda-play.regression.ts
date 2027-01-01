import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mock } from "node:test";
import { packagedSceneServer } from "./fixtures/packaged-scene-server.fixture.js";
import { agendaFixture } from "./helpers/agenda.fixture.js";
import { sceneChatDraft } from "./helpers/tagged-scene.fixture.js";
import { fixtureVillageState } from "./helpers/village-storage.fixture.js";

// Exercise the packaged routes with a failed planner and a separate working Scene writer.
mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-21T12:00:00Z") });
try {
  for (const action of ["move-in", "renew", "fallback", "regenerate"] as const) {
    const automatic = action === "renew" || action === "fallback";
    const host = await packagedSceneServer({
      rawCompletion: true,
      configure(world, now) {
        world.backgroundPace = "off";
        const resident = world.villagers[0]!;
        if (action === "move-in") {
          world.visitors = [
            {
              ...resident,
              characterId: "guest",
              incarnation: "guest:arrival",
              cardSnapshot: { ...resident.cardSnapshot, id: "guest", name: "Guest" },
              visitsEnabled: true,
              firstMetAt: now,
              visitsRevision: "enabled",
            },
          ];
        } else {
          resident.agenda = agendaFixture({
            generatedAt: now,
            calendarVersion: 1,
            starterWeekFrom: "2026-12-14",
            starterWeekThrough: automatic ? "2026-12-20" : "2026-12-27",
            plannedDays: {
              "2026-12-22": [
                { startMinute: 0, endMinute: 1440, venueId: "", activity: "Polish the table", flexible: true },
              ],
            },
          });
        }
      },
    });
    const request = async (path: string, payload?: object) => {
      const result = await host.app.inject({ method: payload ? "POST" : "GET", url: "/api/villages/" + path, payload });
      assert.equal(result.statusCode, 200, action + " " + path + " " + result.body.slice(0, 240));
      return result.json();
    };
    let plans = 0,
      turns = 0;
    host.model.chatComplete = async (messages: any[], options?: any) => {
      if (messages.some(({ content }) => content === "## Current player submission")) {
        turns++;
        return { content: "A breeze rattles the shutters.", finishReason: "stop" };
      }
      const packet = JSON.parse(messages.at(-1).content);
      assert.equal(packet.residents.length, 1);
      assert.equal(typeof packet.residents[0].characterCard, "object");
      if (automatic || action === "move-in") {
        assert.equal(packet.residents[0].week.length, 2);
        assert.equal(packet.residents[0].days, undefined);
      } else assert.equal(packet.residents[0].days[0].length, 2);
      assert.equal(options.reasoningEffort, "none");
      plans++;
      if (action === "fallback") return { content: '{"plans":[}', finishReason: "stop" };
      return { content: "", finishReason: "length" };
    };
    const saved = () => fixtureVillageState(host.records.get("villages-village").data, host.records);
    try {
      if (action === "move-in") await request("visitors/guest/move-in", { scope: (await request("")).worldScope });
      else if (action === "regenerate") await request("agendas/mara/regenerate", { actionId: randomUUID() });
      else await request("background/presence", { sessionId: "agenda-failure", visible: true });
      const settled = () =>
        [...host.records.values()].some(
          (row) =>
            row.kind === "background-work" &&
            row.data.kind === (automatic ? "weekly-agenda" : "agenda") &&
            row.data.status === (automatic ? "completed" : "failed"),
        );
      for (let i = 0; i < 150 && (!settled() || saved().villagers.some((p) => p.agenda?.personalizationPending)); i++)
        await new Promise((resolve) => setTimeout(resolve, 20));
      assert.ok(settled(), action);
      if (automatic) {
        assert.equal(saved().villagers[0]!.agenda?.weeklyThrough, "2026-12-27");
        assert.equal((await request("background/catchup")).agenda, null);
        const page = await request("debug/weekly-planner?date=2026-12-21");
        const events = page.events.filter((e: any) => e.title === "Basic Agenda");
        assert.equal(events.length, 1);
        assert.deepEqual(events[0].people, ["mara"]);
        assert.match(events[0].facts.join(" "), /existing commitments/);
        assert.equal(page.activity.mara.decisions, 0);
      }
      const expected = action === "regenerate" ? 1 : 2;
      assert.equal(plans, expected, action);
      if (action === "move-in") {
        const agenda = saved().villagers.find((p) => p.characterId === "guest")?.agenda;
        assert.equal(agenda?.personalizationPending, false);
        assert.equal(agenda?.starterWeekThrough, "2026-12-27");
      }
      const { worldId, revision } = await request("clock");
      await request("clock/advance", { worldId, revision, actionId: randomUUID(), milliseconds: 1800000 });
      const { session } = await request("rooms/active");
      const result = await request("rooms/turn", {
        sessionId: session.id,
        submissionId: randomUUID(),
        expectedSceneRevision: session.sceneRevision,
        mode: "chat",
        targetId: "",
        ...sceneChatDraft("I open the window.", "do"),
      });
      assert.ok(
        result.session.lines.some((line: { content: string }) => line.content.includes("shutters")),
        action,
      );
      assert.equal(turns, 1);
      assert.equal(plans, expected, "Playing never repurchases the failed week");
      if (action === "regenerate")
        assert.equal(saved().villagers[0]!.agenda?.plannedDays?.["2026-12-22"]?.[0]?.activity, "Polish the table");
    } finally {
      await host.stop();
    }
  }
} finally {
  mock.timers.reset();
}
