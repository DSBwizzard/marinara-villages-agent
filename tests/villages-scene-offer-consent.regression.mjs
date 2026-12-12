import assert from "node:assert/strict";
import { packagedSceneServer } from "./fixtures/packaged-scene-server.fixture.ts";
import { fixtureVillageState } from "./helpers/village-storage.fixture.ts";
import { sceneDraftMessage } from "../packages/villages/src/shared/helpers/scene-composer.ts";

const mara = (words, keep) => JSON.stringify({ beats: [{ who: "mara", parts: [{ words, keep }] }] });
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
      ...(["offer", "offer-scarf"].includes(id)
        ? { message: text, targetId: "", sceneAction: { kind: "room", operation: "change" } }
        : retry?.sceneAction
          ? { message: text, targetId: retry.sceneAction.actorId }
          : sceneDraftMessage([{ kind: "say", text }])),
      mode: "chat",
      sessionId: "browser",
      submissionId: id,
      expectedSceneRevision: host.scene().sceneRevision,
      ...retry,
    });
    assert.equal(calls, before + 1, id + result.body.slice(0, 300));
    assert.equal(
      result.statusCode,
      expectedStatus,
      result.body + " " + JSON.stringify(host.scene().submissions.at(-1)?.acceptance),
    );
    return world().episodes.records.find((e) => e.submissionId === id);
  };
  assert.equal((await api("GET", "/rooms/active")).statusCode, 200);
  const terms = "You can borrow my brass key until tomorrow.";
  await turn(
    "offer",
    "I clear a spot on the hook for a spare key.",
    mara(terms, {
      class: "commitment",
      for: ["mara", "player"],
      text: "You can have my house.",
      offer: { proposer: "mara", participants: ["mara", "player"] },
      source: [{ segment: 1, act: "offer" }],
    }),
  );
  const root = () => world().continuity.records.find((row) => row.offer);
  const offered = await api("GET", "/rooms/browser/offers");
  assert.equal(offered.statusCode, 200, offered.body);
  const [offeredKey] = offered.json().offers;
  assert.equal(offeredKey?.terms, terms);
  await turn(
    "defer-key",
    "Can I ask you later?",
    (prompt) => {
      assert(prompt.includes('"offer","already signed"'));
      assert(prompt.includes('["withdraw","question","defer"]'));
      assert(!prompt.includes("choose its fitted offer ID"));
      return JSON.stringify({
        beats: [{ who: "mara", parts: [{ words: "You can ask me again then.", choice: "proposal 1 defer" }] }],
      });
    },
    200,
    { sceneAction: { kind: "offer", actorId: "mara", token: offeredKey.token } },
  );
  assert.equal(world().continuity.versions.find((v) => v.id === root().offer.termsVersionId).text, terms);
  const rejected = await turn(
    "reply",
    '"No, keep it."',
    (prompt) => {
      assert(!prompt.includes("choose its fitted offer ID"));
      return mara("I hear you.", {
        replace: root().id,
        for: ["player", "mara"],
        accept: "player",
        source: [{ spoken: 1, act: "accept" }],
      });
    },
    502,
  );
  assert.equal(rejected, undefined);
  assert.equal(host.scene().operation.status, "interrupted");
  assert.deepEqual(
    root().offer.events.map((e) => e.act),
    ["offer"],
  );
  assert.equal(host.scene().operation.input.message, '"No, keep it."');
  await api("GET", "/rooms/active");
  await turn("fresh-send", '"No, keep it."', "I hear you.", 200);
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
  assert.equal(calls, 4);
  await turn("later", '"Good afternoon."', "Good afternoon.");
  assert(!packet.includes("proposal 1 agree"));
  assert.equal(root().offer.events.at(-1).act, "accept");
  const scarf = "You may borrow my wool scarf.";
  await turn(
    "offer-scarf",
    "I make space for a scarf on the peg.",
    mara(scarf, {
      class: "commitment",
      for: ["mara", "player"],
      text: scarf,
      offer: { proposer: "mara", participants: ["mara", "player"] },
      source: [{ segment: 1, act: "offer" }],
    }),
  );
  const [before] = (await api("GET", "/rooms/browser/offers")).json().offers;
  assert.equal(before.terms, scarf);
  await turn(
    "withdraw-scarf",
    "Is it still available?",
    JSON.stringify({
      beats: [{ who: "mara", parts: [{ words: "I need it myself today.", choice: "proposal 1 withdraw" }] }],
    }),
    200,
    { sceneAction: { kind: "offer", actorId: "mara", token: before.token } },
  );
  assert.deepEqual((await api("GET", "/rooms/browser/offers")).json().offers, []);
  assert.equal((await api("POST", "/rooms/browser/offers", { token: before.token, act: "accept" })).statusCode, 409);
  assert(world().continuity.records.some((r) => r.offer?.events.some((e) => e.act === "withdraw" && e.by === "mara")));
} finally {
  await host.stop();
}
