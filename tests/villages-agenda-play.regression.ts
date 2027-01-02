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
      if (plans === 2) {
        assert.match(messages[0].content, /previous answer/);
        assert.doesNotMatch(messages[0].content, /"times"|"when"|project/);
        assert.equal(messages[0].content.includes('"setup"'), action === "move-in");
      }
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

  // The same completed answer can meet a busy resident's needs, or leave an
  // open week nearly empty. Exercise the packaged worker, including restart.
  for (const mode of ["busy", "repeat", "sparse", "clipped", "fit", "empty-first", "one-gap", "spread"] as const) {
    const host = await packagedSceneServer({
      rawCompletion: true,
      configure(world, now) {
        world.backgroundPace = "off";
        const fixed =
          mode === "busy" || mode === "one-gap"
            ? Array.from({ length: mode === "busy" ? 6 : 5 }, (_, d) => "2026-12-" + (21 + d))
            : [];
        world.villagers[0]!.agenda = agendaFixture({
          calendarVersion: 1,
          generatedAt: now,
          starterWeekFrom: "2026-12-14",
          starterWeekThrough: "2026-12-20",
          repairedDays: fixed,
          plannedDays: Object.fromEntries(
            fixed.map((date) => [
              date,
              [
                {
                  startMinute: 0,
                  endMinute: 1440,
                  venueId: "",
                  purpose: "repair",
                  activity: "Keep the light burning",
                  essential: true,
                },
              ],
            ]),
          ),
        });
      },
    });
    const jobFor = (rows: typeof host.records) =>
      [...rows.values()].find((r) => r.kind === "background-work" && r.data.kind === "weekly-agenda")?.data;
    const saved = (rows: typeof host.records) =>
      fixtureVillageState(rows.get("villages-village").data, rows).villagers[0]!.agenda!;
    const labels = (rows: typeof host.records) =>
      Object.values(saved(rows).plannedDays ?? {})
        .flat()
        .map((b) => b.activity);
    const waitFor = async (rows: typeof host.records) => {
      for (let i = 0; i < 150 && jobFor(rows)?.status !== "completed"; i++)
        await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(jobFor(rows)?.status, "completed", mode + " " + jobFor(rows)?.error);
    };
    let checkpoint: typeof host.records | undefined;
    const update = host.documents.update;
    host.documents.update = async (input: any) => {
      const next = await update(input);
      if (mode === "sparse" && next?.data?.status === "failed" && next.data.failure?.stage === "agenda-coverage")
        checkpoint = structuredClone(host.records);
      return next;
    };
    let calls = 0;
    const fit = host.model.fitContext;
    host.model.fitContext = (messages, options) =>
      fit(mode === "fit" && calls === 1 ? messages.slice(1) : messages, options);
    host.model.chatComplete = async (messages) => {
      const packet = JSON.parse(messages.at(-1)!.content);
      calls++;
      if (mode === "spread")
        return {
          content: JSON.stringify({
            activities: [
              ...Array.from({ length: 6 }, (_, i) => ({
                label: i === 0 ? "Tend the violets" : "Paint " + i,
                date: "2026-12-" + (21 + i),
              })),
              { label: "Rest", kind: "nap", minutes: 30, date: "2026-12-27" },
              { label: "Fold the letter" },
            ],
          }),
          finishReason: "stop",
        };
      if (mode === "empty-first") {
        if (calls === 1) return { content: "", finishReason: "stop" };
        assert.match(messages[0]!.content, /previous answer/);
        assert.equal(packet.existing, undefined);
      }
      if (calls === 2 && mode !== "empty-first") {
        assert.deepEqual(packet.existing, ["Tend the violets"]);
        assert.doesNotMatch(messages[0]!.content, /"times"|"when"|project|previous answer/);
        if (mode === "one-gap") {
          assert.match(messages[0]!.content, /one new personal activity/);
          assert.deepEqual(
            packet.residents[0].calendar.filter((day: any) => day.free.length).map((day: any) => day.date),
            ["2026-12-26"],
          );
          return {
            content: JSON.stringify({ activities: [{ label: "Pick a ribbon", place: 0 }] }),
            finishReason: "stop",
          };
        }
        if (mode === "sparse") assert.match(messages[0]!.content, /6 dates with openings/);
        if (mode === "clipped") return { content: '{"activities":[', finishReason: "length" };
        return {
          content: JSON.stringify({ activities: [{ label: "Choose a pot", date: "2026-12-25" }] }),
          finishReason: "stop",
        };
      }
      return {
        content: JSON.stringify({
          activities: [{ label: "Tend the violets", ...(mode === "repeat" ? { times: 7 } : { date: "2026-12-27" }) }],
        }),
        finishReason: "stop",
      };
    };
    try {
      const start = await host.app.inject({
        method: "POST",
        url: "/api/villages/background/presence",
        payload: { sessionId: "plan-" + mode, visible: true },
      });
      assert.equal(start.statusCode, 200);
      await waitFor(host.records);
      assert.equal(calls, mode === "busy" || mode === "spread" || mode === "fit" ? 1 : 2, mode);
      assert.equal(jobFor(host.records).requests, calls, mode);
      assert.equal(!!jobFor(host.records).automaticRetryUsed, mode !== "busy" && mode !== "spread", mode);
      if (mode === "spread") {
        const last = saved(host.records).plannedDays!["2026-12-27"]!;
        assert(last.some((b) => b.restKind === "nap"));
        assert(last.some((b) => b.activity === "Fold the letter"));
        assert.equal(labels(host.records).filter((l) => l === "Fold the letter").length, 1);
      }
      assert.equal(
        labels(host.records).filter((label) => label === "Tend the violets").length,
        mode === "repeat" ? 7 : 1,
        mode,
      );
      assert.equal(labels(host.records).includes("Choose a pot"), mode === "repeat" || mode === "sparse", mode);
      if (mode === "one-gap")
        assert(saved(host.records).plannedDays!["2026-12-26"]!.some((b) => b.activity === "Pick a ribbon"));
      assert.equal(saved(host.records).weeklyThrough, "2026-12-27");
      await host.app.inject("/api/villages/background/catchup");
      assert.equal(jobFor(host.records).requests, calls);
    } finally {
      await host.stop();
    }
    if (mode === "sparse") {
      assert(checkpoint);
      const restarted = await packagedSceneServer({ records: checkpoint });
      try {
        const retry = await restarted.app.inject({
          method: "POST",
          url: "/api/villages/background/retry",
          payload: {
            ...(await restarted.app.inject("/api/villages/background/catchup")).json().agenda.failure,
            actionId: randomUUID(),
          },
        });
        assert.equal(retry.statusCode, 200, retry.body);
        await waitFor(restarted.records);
        assert.equal(restarted.calls(), 0);
        assert(labels(restarted.records).includes("Tend the violets"));
      } finally {
        await restarted.stop();
      }
    }
  }
} finally {
  mock.timers.reset();
}
