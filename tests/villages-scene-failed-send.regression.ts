// Test cases: scene-failed-send/attendance, scene-failed-send/dispatch, scene-failed-send/unknown-outcome, scene-failed-send/before-submission, scene-failed-send/before-episode, scene-failed-send/after-episode
import assert from "node:assert/strict";
import { fixtureVillageState } from "./helpers/village-storage.fixture.js";
import { mock } from "node:test";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { runCase } from "../scripts/test-cases.mjs";
import { packagedSceneServer } from "./fixtures/packaged-scene-server.fixture.js";
import { agendaFixture } from "./helpers/agenda.fixture.js";

for (const phase of ["attendance", "dispatch"] as const) {
  await runCase("scene-failed-send/" + phase, async () => {
    // Load the real calendar subclass before installing the controlled wall clock.
    await import(pathToFileURL(resolve("packages/villages/server.mjs")).href);
    mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-02T11:44:00Z") });
    const later = () => mock.timers.setTime(Date.parse("2026-12-02T11:58:00Z"));
    const host = await packagedSceneServer({
      configure(world, now) {
        const blocks = [
          { startMinute: 0, endMinute: 705, venueId: "mill", zoneId: "common", activity: "Sort tools", flexible: true },
          {
            startMinute: 705,
            endMinute: 1440,
            venueId: world.venues[1].id,
            zoneId: "exterior",
            activity: "Take a rest",
            flexible: true,
          },
        ];
        world.villagers[0].agenda = agendaFixture({
          generatedAt: now,
          day: blocks,
          activeDay: { dateKey: "2026-12-02", weekday: "Wednesday", scheduleInformed: false, blocks },
        });
      },
    });
    try {
      const active = async () =>
        (await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" })).json().session;
      const before = await active();
      assert(before.activeIds.includes("mara"));
      const message = '"Walk with me?"';
      const draft = {
        message,
        mode: "chat",
        sessionId: before.id,
        composition: [{ kind: "say", end: message.length }],
      };
      const send = (id: string, revision: number, extra: object = {}) =>
        host.app.inject({
          method: "POST",
          url: "/api/villages/rooms/turn",
          payload: { ...draft, submissionId: id, expectedSceneRevision: revision, ...extra },
        });
      const purchase: string[] = [];
      host.model.chatComplete = async (messages) => {
        purchase.push(messages.map((m) => m.content).join("\n"));
        return {
          content:
            phase === "attendance" && purchase.length === 1
              ? "{broken"
              : JSON.stringify({ beats: [{ parts: [{ visible: "Rain taps against the window.", view: "scene" }] }] }),
          finishReason: "stop",
          usage: { inputTokens: 10, outputTokens: 10 },
        };
      };
      if (phase === "dispatch") {
        const prepare = host.model.fitContext;
        host.model.fitContext = (...args: Parameters<typeof prepare>) => {
          const fitted = prepare(...args);
          later();
          return fitted;
        };
      }
      const failed = await send("first-walk", before.sceneRevision);
      assert.equal(failed.statusCode, phase === "attendance" ? 502 : 409, failed.body);
      const calls = phase === "attendance" ? 1 : 0;
      assert.equal(purchase.length, calls);
      const original = structuredClone(host.scene().operation!);
      later();
      const current = await active();
      assert.deepEqual(current.activeIds, []);
      assert.equal(current.operation?.stage, "draft");
      const history = await host.app.inject({
        method: "GET",
        url: "/api/villages/rooms/browser/operations/first-walk",
      });
      assert.equal(history.json().operation.input.message, message);
      assert.deepEqual(history.json().operation.input.composition, draft.composition);
      assert(!host.scene().lines.some((line) => line.inputOf === "first-walk"));
      assert.equal((await send("stale-walk", before.sceneRevision)).statusCode, 409);
      const old = await send("obsolete-retry", current.sceneRevision, {
        replaceOfOperationId: original.id,
        retryOfAttemptId: original.attemptId,
      });
      assert.equal(old.statusCode, 409);
      assert.equal(purchase.length, calls);
      const published = await send("new-walk", current.sceneRevision);
      assert.equal(published.statusCode, 200, published.body);
      assert.equal(purchase.length, calls, "No resident heard the new Send. It needs no model call.");
      assert(host.scene().lines.some((line) => line.content === "Nobody answers."));
      const saved = host.scene().lines.filter((line) => line.inputOf === "new-walk");
      assert.equal(saved.length, 1);
      assert(!saved[0].heardBy.includes("mara"));
      assert.equal((await send("new-walk", current.sceneRevision)).statusCode, 200);
      assert.equal(purchase.length, calls, "No resident heard the new Send. It needs no model call.");
      assert.equal((await active()).retryReply, undefined);
      assert.equal(
        (await host.app.inject({ method: "POST", url: "/api/villages/rooms/retry", payload: { sessionId: before.id } }))
          .statusCode,
        404,
      );
    } finally {
      await host.stop();
      mock.timers.reset();
    }
  });
}

await runCase("scene-failed-send/unknown-outcome", async () => {
  const host = await packagedSceneServer();
  try {
    const active = async () =>
      (await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" })).json().session;
    const scene = await active();
    const message = '"Are you still here?"';
    const input = {
      sessionId: scene.id,
      expectedSceneRevision: scene.sceneRevision,
      message,
      composition: [{ kind: "say", end: message.length }],
      mode: "chat",
    };
    const post = (path: string, body: object) =>
      host.app.inject({ method: "POST", url: "/api/villages/rooms/" + path, payload: body });
    let calls = 0;
    host.model.chatComplete = async () => {
      calls++;
      throw new Error("Connection lost after dispatch");
    };
    assert.equal((await post("turn", { ...input, submissionId: "first" })).statusCode, 500);
    const op = host.scene().operation!;
    assert(Object.values(op.attempts).some((attempt) => attempt.status === "dispatching"));
    const replace = { replaceOfOperationId: op.id, retryOfAttemptId: op.attemptId };
    for (const [path, payload] of [
      ["turn", { ...input, submissionId: "fresh" }],
      ["turn", { ...input, ...replace, submissionId: "second" }],
      [
        "turn",
        {
          ...input,
          ...replace,
          composition: undefined,
          mode: "contact",
          targetId: "mara",
          contact: { kind: "call", boundaryZoneId: "common" },
          submissionId: "call",
        },
      ],
      ["leave", { sessionId: scene.id, expectedSceneRevision: scene.sceneRevision, ...replace, submissionId: "leave" }],
    ] as const) {
      const response = await post(path, payload);
      assert.equal(response.statusCode, 409, response.body);
      assert.equal(host.scene().operation?.id, op.id);
      assert.equal(calls, 1);
    }
    assert.equal((await active()).operation.status, "interrupted");
    assert.equal(host.scene().submissions.length, 0);
  } finally {
    await host.stop();
  }
});

for (const cut of ["before-submission", "before-episode", "after-episode"] as const) {
  await runCase("scene-failed-send/" + cut, async () => {
    let host = await packagedSceneServer();
    try {
      const url = "/api/villages/rooms/turn";
      const active = async () =>
        (await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" })).json().session;
      const current = await active();
      const message = '"Can we look at the tools?"';
      const input = {
        sessionId: current.id,
        submissionId: "bench",
        expectedSceneRevision: current.sceneRevision,
        mode: "chat",
        message,
        composition: [{ kind: "say", end: message.length }],
      };
      const submit = () => host.app.inject({ method: "POST", url, payload: input });
      let atCut: typeof host.records | undefined;
      const update = host.documents.update;
      host.documents.update = async (change) => {
        const reached =
          cut === "before-submission"
            ? change.id === "villages-venue-visit-browser" && change.data.submissionHistory?.count === 1
            : change.id === "villages-village" &&
              host.scene().submissions.some((row) => row.id === "bench" && row.acceptance.status === "pending");
        if (!atCut && reached) {
          if (cut === "after-episode") await update(change);
          atCut = structuredClone(host.records);
          throw new Error("Scene storage lost its connection");
        }
        return update(change);
      };
      assert((await submit()).statusCode >= 400);
      assert(atCut);
      assert.equal(host.calls(), 1);
      await host.stop();
      host = await packagedSceneServer({ records: atCut });
      await active();
      const recovered = await submit();
      assert.equal(recovered.statusCode, 200, recovered.body);
      const accepted = host
        .scene()
        .submissions.filter((row) => row.id === "bench" && row.acceptance.status === "applied");
      assert.equal(accepted.length, 1);
      const heard = host.scene().lines.filter((line) => line.inputOf === "bench");
      assert.equal(heard.length, 1);
      assert.deepEqual(heard[0].heardBy, [], "the raw player draft stays private");
      const world = fixtureVillageState(host.records.get("villages-village").data, host.records);
      const episodes = world.episodes.records.filter((row) => row.submissionId === "bench");
      assert.equal(episodes.length, 1);
      assert(
        episodes[0].segments.some(
          (segment) =>
            segment.content === "Mara says, “Hello there.”" &&
            segment.heardBy.includes("player") &&
            segment.heardBy.includes("mara"),
        ),
      );

      assert.equal(host.calls(), 0);
    } finally {
      await host.stop();
    }
  });
}
