// Test cases: scene-retry/published, scene-retry/startup, scene-retry/replace, scene-retry/unrelated-during-generation, scene-retry/history-changed, scene-retry/history-race, scene-retry/attendance, scene-retry/duplicate, scene-retry/whisper, scene-retry/draft, scene-retry/recover-save, scene-retry/restart-save, scene-retry/receipt-restart
import { continuityActor } from "../packages/villages/src/server/domain/rules/continuity-actors.js";
import { actorEpisodeView } from "../packages/villages/src/server/domain/rules/episodes.js";
import { createVillageRepository } from "../packages/villages/src/server/adapters/storage/village-repository.js";
import { retainNativeFact } from "../packages/villages/src/server/domain/rules/native-continuity.js";
import { createVenueOperationContext } from "../packages/villages/src/server/adapters/operations/operation-context-service.js";
import { configureVenueOperationContext } from "../packages/villages/src/server/adapters/operations/operation-context.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { runCase } from "../scripts/test-cases.mjs";
import { packagedSceneServer } from "./fixtures/packaged-scene-server.fixture.js";
import { editFixtureScene, fixtureVillageState } from "./helpers/village-storage.fixture.js";
import { sceneChatDraft } from "./helpers/tagged-scene.fixture.js";

for (const phase of ["published", "startup"] as const) {
  await runCase("scene-retry/" + phase, async () => {
    let host = await packagedSceneServer();
    const active = async () =>
      (await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" })).json().session;
    const post = (path: string, payload: object) =>
      host.app.inject({ method: "POST", url: "/api/villages/rooms/" + path, payload });
    const state = () => fixtureVillageState(host.records.get("villages-village").data, host.records);
    try {
      const scene = await active();
      const first = {
        sessionId: scene.id,
        submissionId: randomUUID(),
        mode: "chat",
        ...sceneChatDraft('"What do you keep here?"'),
        expectedSceneRevision: scene.sceneRevision,
      };
      host.model.chatComplete = async () => ({
        content: "Mara smiles. “I always keep ginger tea in the mill.”",
        finishReason: "stop",
        usage: { inputTokens: 10, outputTokens: 10 },
      });
      const saved = await post("turn", first);
      assert.equal(saved.statusCode, 200, saved.body);
      const episode = structuredClone(state().episodes.records.find((row) => row.submissionId === first.submissionId));
      assert(episode);
      assert.equal(host.scene().submissions.at(-1)!.acceptance.status, "applied");
      assert(saved.json().session.retryReply?.token);

      if (phase === "startup") {
        // A restart may still find an admitted alternate request from a previous installation.
        editFixtureScene(host.records.get("villages-venue-visit-browser"), host.records, (stored) => {
          stored.operation = {
            ...stored.operation!,
            kind: "retry",
            id: "interrupted-alternate",
            token: randomUUID(),
            attemptId: randomUUID(),
            status: "interrupted",
            stage: "turn-reply",
            error: "Response unavailable",
            input: {},
            snapshot: null,
            attempts: { "turn-reply:0": { status: "dispatching" } },
            checkpoints: {},
            checkpointClaims: {},
          };
        });
      }
      const records = host.records;
      await host.stop();
      host = await packagedSceneServer({ records });
      const current = await active();
      if (phase === "published") assert(current.retryReply?.token);
      if (phase === "startup") assert(host.scene().generationReceipts?.some((row) => row.outcome === "unknown"));
      const obsolete = await post("retry", { sessionId: scene.id, requestId: randomUUID(), token: randomUUID() });
      assert([400, 409].includes(obsolete.statusCode), obsolete.body);
      assert.deepEqual(
        state().episodes.records.find((row) => row.id === episode.id),
        episode,
      );
      assert.equal((await post("turn", first)).statusCode, 200);
      assert.equal(host.calls(), 0);
      const next = await post("turn", {
        ...first,
        submissionId: randomUUID(),
        ...sceneChatDraft('"Thanks for telling me."'),
        expectedSceneRevision: (await active()).sceneRevision,
      });
      assert.equal(next.statusCode, 200, next.body);
      assert.equal(host.calls(), 1);
      assert.deepEqual(
        state().episodes.records.find((row) => row.id === episode.id),
        episode,
      );
      assert.equal(host.scene().submissions.length, 2);
    } finally {
      await host.stop();
    }
  });
}
await runCase("scene-retry/replace", async () => {
  let h = await packagedSceneServer({ rawCompletion: true });
  const active = async () => (await h.app.inject("/api/villages/rooms/active")).json().session;
  const state = () => fixtureVillageState(h.records.get("villages-village").data, h.records);
  const send = async () =>
    h.app.inject({
      method: "POST",
      url: "/api/villages/rooms/turn",
      payload: {
        sessionId: "browser",
        mode: "chat",
        expectedSceneRevision: (await active()).sceneRevision,
        submissionId: randomUUID(),
        ...sceneChatDraft('"Is it safe with you?"'),
      },
    });
  const retry = (payload: object) => h.app.inject({ method: "POST", url: "/api/villages/rooms/retry", payload });
  const scores = async () => {
    const q = await h.app.inject("/api/villages/relationships");
    const { score, romanticInterest } = q.json().profiles.find((p: { characterId: string }) => p.characterId === "mara")
      .scores[0];
    return [score, romanticInterest];
  };
  const request = async () => ({
    sessionId: "browser",
    token: (await active()).retryReply?.token,
    requestId: randomUUID(),
  });
  const warm = '\n[memories]: {"owner":"mara","warmth":"warmer","romance":"grows"}';
  let prompt = "",
    calls = 0;
  let answer = "Mara smiles. “The ginger is safe.”" + warm;
  const reply = async (m: { content: string }[]) => {
    calls++;
    prompt ||= JSON.stringify(m);
    assert.equal(JSON.stringify(m), prompt);
    return { content: answer, finishReason: "stop" };
  };
  try {
    h.model.chatComplete = reply;
    const first = await send();
    assert.equal(first.statusCode, 200, first.body.slice(0, 300));
    assert.deepEqual(await scores(), [3, 1]);
    const firstId = h.scene().submissions.at(-1)!.episodeId;
    const replacement = await request();
    assert(replacement.token);
    answer = "Mara sighs. “Only the cherries.”" + warm;
    const newer = await retry(replacement);
    assert.equal(newer.statusCode, 200, newer.body);
    assert.equal(newer.json().saved, true);
    assert.deepEqual(await scores(), [3, 1]);
    assert.equal((await retry(replacement)).json().saved, true);
    assert.equal(calls, 2);
    assert(!state().episodes.records.some((x) => x.id === firstId));
    const again = await request();
    assert(again.token && again.token !== replacement.token);
    answer = "Mara steps aside.\n\nMara: “See the apples?”";
    const changed = await retry(again);
    assert.equal(changed.statusCode, 200, changed.body);
    assert.deepEqual(await scores(), [0, 0]);
    const rejected = await request();
    answer = "{invalid";
    assert.equal((await retry(rejected)).statusCode, 409);
    assert.equal(calls, 4);
    const records = h.records;
    await h.stop();
    h = await packagedSceneServer({ rawCompletion: true, records });
    const snapshot = await active();
    assert(snapshot.lines.some((l: { content: string }) => l.content.includes("apples")));
    assert(!JSON.stringify(snapshot.lines).match(/ginger|cherries/));
    const data = state(),
      ep = data.episodes.records.at(-1)!;
    for (const id of ["mara", "player"]) {
      const words = JSON.stringify(
        actorEpisodeView(ep, data.continuity, continuityActor(data, id)!, data.episodes)?.segments,
      );
      assert(words.includes("apples") && !words.match(/ginger|cherries/));
    }
    h.model.chatComplete = async (m) => {
      const text = m.map((x) => x.content).join("\n");
      assert(text.includes("apples") && !text.match(/ginger|cherries/));
      return { content: "Mara nods.", finishReason: "stop" };
    };
    assert.equal((await send()).statusCode, 200);
    assert.equal((await retry({ ...again, requestId: randomUUID() })).statusCode, 409);
  } finally {
    await h.stop();
  }
});
const alternate = "Mara waves. “Welcome!”";
async function fixture() {
  const host = await packagedSceneServer();
  const repository = createVillageRepository(() => host.documents as never);
  const state = () => fixtureVillageState(host.records.get("villages-village").data, host.records);
  const responses: unknown[] = [];
  const prompts: string[] = [];
  host.model.chatComplete = async (messages: unknown[]) => {
    prompts.push(JSON.stringify(messages));
    const next = responses.shift();
    assert(next, "unexpected purchase");
    const result = await (typeof next === "function" ? next() : next);
    return {
      content: typeof result === "string" ? result : JSON.stringify(result),
      finishReason: "stop",
      usage: { inputTokens: 10, outputTokens: 10 },
    };
  };
  const get = (suffix = "/active") => host.app.inject({ method: "GET", url: "/api/villages/rooms" + suffix });
  const post = (suffix: string, payload: object) =>
    host.app.inject({ method: "POST", url: "/api/villages/rooms" + suffix, payload });
  const active = async () => {
    const response = await get();
    assert.equal(response.statusCode, 200, response.body);
    return response.json().session;
  };
  const send = async (response: unknown = "Mara grins. “I like ginger.”", message = '"You like ginger?"') => {
    const scene = await active();
    responses.push(response);
    const result = await post("/turn", {
      mode: "chat",
      sessionId: "browser",
      submissionId: randomUUID(),
      ...sceneChatDraft(message),
      expectedSceneRevision: scene.sceneRevision,
    });
    assert.equal(result.statusCode, 200, result.body + JSON.stringify(host.scene().submissions.at(-1)?.acceptance));
    return result.json().session;
  };
  const latest = () => host.scene().submissions.at(-1)!;
  const body = (scene: any) => {
    assert(scene.retryReply, JSON.stringify({ record: host.records.get("villages-village").data.sceneRetry, scene }));
    return {
      sessionId: "browser",
      token: scene.retryReply.token,
      requestId: randomUUID(),
    };
  };
  const retry = async (scene: any, next: unknown = alternate) => {
    responses.push(next);
    const result = await post("/retry", body(scene));
    assert.equal(result.statusCode, 200, result.body);
    assert.equal(result.json().saved, true);
    return active();
  };
  const changeHistory = () =>
    repository.mutateAuthority(
      (world) => {
        retainNativeFact(
          world,
          {
            id: randomUUID(),
            kind: "initialization",
            targetId: "mara",
            revision: 1,
            text: "Mara likes pears.",
            witnesses: ["mara"],
          },
          new Date().toISOString(),
        );
      },
      { memories: true },
    );
  return {
    ...host,
    repository,
    state,
    responses,
    prompts,
    get,
    post,
    active,
    send,
    latest,
    body,
    retry,
    changeHistory,
  };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;
const test = (name: string, work: (f: Fixture) => Promise<void>) =>
  runCase("scene-retry/" + name, async () => {
    const f = await fixture();
    const release = configureVenueOperationContext(createVenueOperationContext(() => ({ debug() {} }) as never));
    try {
      await work(f);
    } finally {
      release();
      await f.stop();
    }
  });

await test("unrelated-during-generation", async (f) => {
  const first = await f.send();
  await f.retry(first, async () => {
    await f.repository.mutateAuthority((world) => {
      world.name = "The renamed Village";
    });
    return alternate;
  });
  assert.equal(f.state().name, "The renamed Village");
});
await test("history-changed", async (f) => {
  const first = await f.send();
  await f.changeHistory();
  assert.equal((await f.active()).retryReply, undefined);
  const result = await f.post("/retry", f.body(first));
  assert.equal(result.statusCode, 409, result.body);
  assert.match(result.body, /Memories or exchanges changed/);
  assert.equal(f.prompts.length, 1);
});
await test("history-race", async (f) => {
  const first = await f.send(),
    id = f.latest().episodeId;
  f.responses.push(async () => {
    await f.changeHistory();
    return alternate;
  });
  const result = await f.post("/retry", f.body(first));
  assert.equal(result.statusCode, 409, result.body);
  assert.match(result.body, /Memories or exchanges changed/);
  assert.equal(f.latest().episodeId, id);
  assert.equal(f.prompts.length, 2);
  await f.send();
});
await test("attendance", async (f) => {
  const first = await f.send(),
    id = f.latest().episodeId;
  f.responses.push(async () => {
    await f.repository.mutateAuthority((world) => {
      world.villagers[0].agenda!.activeDay!.blocks[0].zoneId = "exterior";
    });
    return alternate;
  });
  const result = await f.post("/retry", f.body(first));
  assert.equal(result.statusCode, 409, result.body);
  assert.match(result.body, /Scene changed/);
  assert.equal(f.latest().episodeId, id);
});
await test("duplicate", async (f) => {
  const request = f.body(await f.send());
  let complete!: (value: unknown) => void;
  let dispatch!: () => void;
  const started = new Promise<void>((resolve) => {
    dispatch = resolve;
  });
  f.responses.push(
    () =>
      new Promise((resolve) => {
        complete = resolve;
        dispatch();
      }),
  );
  const a = f.post("/retry", request);
  await started;
  const b = f.post("/retry", request);
  complete(alternate);
  for (const result of await Promise.all([a, b])) assert.equal(result.statusCode, 200, result.body);
  assert.equal(f.prompts.length, 2);
});
await test("whisper", async (f) => {
  const scene = await f.active();
  f.responses.push("“Yes, ginger.”");
  const result = await f.post("/turn", {
    sessionId: "browser",
    mode: "chat",
    submissionId: randomUUID(),
    targetId: "mara",
    sceneAction: { kind: "whisper", actorId: "mara" },
    ...sceneChatDraft('"Did you say ginger?"'),
    expectedSceneRevision: scene.sceneRevision,
  });
  assert.equal(result.statusCode, 200, result.body);
  const next = await f.retry(result.json().session, "“No, cinnamon.”");
  assert.equal(f.prompts[0], f.prompts[1]);
  const words = next.lines.find((l: { content: string }) => l.content.includes("cinnamon"));
  assert(words);
  const saved = f.scene().lines.find((l) => l.content.includes("cinnamon"))!;
  assert.deepEqual([...saved.heardBy].sort(), ["mara", "player"]);
});
await test("draft", async (f) => {
  const first = await f.send();
  editFixtureScene(f.records.get("villages-venue-visit-browser"), f.records, (stored) => {
    stored.operation!.stage = "draft";
    stored.operation!.error = "Your draft is ready.";
  });
  assert.equal((await f.active()).retryReply, undefined);
  assert.equal((await f.post("/retry", f.body(first))).statusCode, 409);
  assert.equal(f.prompts.length, 1);
});
for (const mode of ["recover-save", "restart-save"] as const)
  await test(mode, async (f) => {
    const first = await f.send(),
      original = f.latest().episodeId;
    const retry = f.body(first);
    let refused = false;
    const update = f.documents.update;
    f.documents.update = async (input) => {
      if (!refused && input.id === "villages-repair-control" && input.data.pending) {
        refused = true;
        throw Error("fixture could not save the journal intent");
      }
      return update(input);
    };
    const create = f.documents.create;
    f.documents.create = async (input) => {
      if (!refused && input.id === "villages-repair-control" && input.data.pending) {
        refused = true;
        throw Error("fixture could not create the journal intent");
      }
      return create(input);
    };
    f.responses.push(alternate);
    assert.equal((await f.post("/retry", retry)).statusCode, 500);
    assert(refused);
    assert.equal(f.latest().episodeId, original);
    assert.equal(f.state().episodes.records.at(-1)!.id, original);

    f.documents.update = update;
    f.documents.create = create;
    const held = await f.active();
    assert.equal(held.retryReply?.resumeRequestId, retry.requestId);
    assert.equal(held.retryReply?.token, retry.token);
    if (mode === "recover-save") {
      assert.equal((await f.post("/retry", { ...retry, requestId: randomUUID() })).statusCode, 409);
      const late = await f.post("/turn", {
        sessionId: "browser",
        submissionId: randomUUID(),
        mode: "chat",
        ...sceneChatDraft('"A late message"'),
        expectedSceneRevision: first.sceneRevision,
      });
      assert.equal(late.statusCode, 409, late.body);
      const completed = await f.post("/retry", retry);
      assert.equal(completed.statusCode, 200, completed.body);
      assert(completed.json().saved);
      assert.notEqual(f.latest().episodeId, original);
      assert.equal(f.prompts.length, 2);
    } else {
      const records = structuredClone(f.records);
      const resumed = await packagedSceneServer({ records });
      try {
        const scene = (await resumed.app.inject("/api/villages/rooms/active")).json().session;
        assert.equal(resumed.calls(), 0);
        assert.notEqual(resumed.scene().submissions.at(-1)!.episodeId, original);
        assert(scene.lines.some((l: { content: string }) => l.content.includes("Welcome!")));
      } finally {
        await resumed.stop();
      }
    }
  });
await test("receipt-restart", async (f) => {
  const first = await f.send();
  const retry = f.body(first);
  const original = f.latest().episodeId;
  const update = f.documents.update;
  let snapshot: typeof f.records | undefined;
  f.documents.update = async (input) => {
    const op = input.data.operation;
    if (
      !snapshot &&
      input.id === "villages-venue-visit-browser" &&
      op?.kind === "retry" &&
      Object.values(op.attempts).some((v: any) => v.status === "complete")
    )
      snapshot = structuredClone(f.records);
    return update(input);
  };
  f.responses.push(alternate);
  assert.equal((await f.post("/retry", retry)).statusCode, 200);
  assert(snapshot);
  const resumed = await packagedSceneServer({ records: snapshot });
  try {
    const session = (await resumed.app.inject("/api/villages/rooms/active")).json().session;
    assert.equal(resumed.calls(), 0);
    assert.notEqual(resumed.scene().submissions.at(-1)!.episodeId, original);
    assert(session.lines.some((l: { content: string }) => l.content.includes("Welcome!")));
  } finally {
    await resumed.stop();
  }
});
