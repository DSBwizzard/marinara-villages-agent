import assert from "node:assert/strict";
import { packagedSceneServer } from "./fixtures/packaged-scene-server.fixture.ts";
import { fixtureVillageState } from "./helpers/village-storage.fixture.ts";
import { sceneDraftMessage } from "../packages/villages/src/shared/helpers/scene-composer.ts";

const host = await packagedSceneServer({ rawCompletion: true });
try {
  const api = (method, url, payload) => host.app.inject({ method, url: "/api/villages" + url, payload });
  const world = () => fixtureVillageState(host.records.get("villages-village").data, host.records);
  let script,
    calls = 0,
    packet = "";
  host.model.chatComplete = async (messages) => {
    calls++;
    packet = messages.map((m) => m.content).join("\n");
    return { content: typeof script === "function" ? script(packet) : script, finishReason: "stop" };
  };
  const turn = async (id, text, reply, expectedStatus = 200, retry) => {
    script = reply;
    const before = calls;
    const result = await api("POST", "/rooms/turn", {
      ...sceneDraftMessage([{ kind: "say", text }]),
      mode: "chat",
      sessionId: "browser",
      submissionId: id,
      expectedSceneRevision: host.scene().sceneRevision,
      ...retry,
    });
    assert.equal(calls, before + 1, id);
    assert.equal(result.statusCode, expectedStatus, result.body);
    return world().episodes.records.find((e) => e.submissionId === id);
  };
  assert.equal((await api("GET", "/rooms/active")).statusCode, 200);
  const terms = "You can borrow my brass key until tomorrow.";
  await turn(
    "offer",
    '"What would you lend me?"',
    "[mara]: " +
      JSON.stringify({ words: terms }) +
      "\n[keep]: " +
      JSON.stringify({
        class: "commitment",
        for: ["mara", "player"],
        text: "You can have my house.",
        offer: { proposer: "mara", participants: ["mara", "player"] },
        source: [{ segment: 1, act: "offer" }],
      }),
  );
  const root = () => world().continuity.records.find((row) => row.offer);
  assert.equal(world().continuity.versions.find((v) => v.id === root().offer.termsVersionId).text, terms);
  const rejected = await turn(
    "reply",
    '"No, keep it."',
    (prompt) => {
      const rows = prompt
        .split("\n")
        .filter((s) => s.startsWith('{"privateContinuity"'))
        .flatMap((s) => JSON.parse(s).privateContinuity);
      const selected = rows.find((row) => row.offer && row.text === terms);
      assert.ok(selected);
      return (
        '[mara]: {"words":"I hear you."}' +
        "\n[keep]: " +
        JSON.stringify({
          replace: selected.id,
          for: ["player", "mara"],
          accept: "player",
          source: [{ spoken: 1, act: "accept" }],
        })
      );
    },
    502,
  );
  assert.equal(rejected, undefined);
  const changes = await api("GET", "/rooms/browser/changes");
  assert.ok(changes.json().unresolved.some((entry) => entry.submissionId === "reply" && entry.status === "held"));
  assert.deepEqual(
    root().offer.events.map((e) => e.act),
    ["offer"],
  );
  const held = (await api("GET", "/rooms/browser/operations/reply")).json().operation;
  assert.equal(held.input.message, '"No, keep it."');
  await api("GET", "/rooms/active");
  await turn("fresh-send", held.input.message, '[mara]: {"words":"I hear you."}', 200);
  const choices = await api("GET", "/rooms/browser/offers");
  assert.equal(choices.statusCode, 200, choices.body);
  const [choice] = choices.json().offers;
  assert.equal(choice?.terms, terms, JSON.stringify(choices.json()));
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await api("POST", "/rooms/browser/offers", { token: choice.token, act: "accept" });
    assert.equal(result.statusCode, 200, result.body);
    assert.deepEqual(result.json().offers, []);
  }
  assert.deepEqual(
    root().offer.events.map((e) => e.act),
    ["offer", "accept"],
  );
  assert.equal(calls, 3);
  await turn("later", '"Good afternoon."', '[mara]: {"words":"Good afternoon."}');
  assert.ok(packet.includes('"state":"accepted"'));
} finally {
  await host.stop();
}
