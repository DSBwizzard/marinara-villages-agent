import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createVillageRepository } from "../packages/villages/src/server/adapters/storage/village-repository.js";
import { worldRepairRecords } from "../packages/villages/src/server/domain/rules/repair-records.js";
import { packagedSceneServer } from "./fixtures/packaged-scene-server.fixture.js";
import { sceneChatDraft } from "./helpers/tagged-scene.fixture.js";

const host = await packagedSceneServer({
  rawCompletion: true,
  configure(world, now) {
    const mara = world.villagers[0]!;
    world.visitors = [
      {
        ...mara,
        characterId: "guest",
        incarnation: "guest:visiting",
        cardSnapshot: { ...mara.cardSnapshot, id: "guest", name: "Guest" },
        visitsEnabled: true,
        firstMetAt: now,
        visitsRevision: "enabled",
      },
    ];
    world.venues[0]!.access!.managerIds = ["player", "mara"];
  },
});
const repo = createVillageRepository(() => host.documents as never);
const world = () => repo.readAuthority({ memories: true });
const send = (url: string, payload: object) => host.app.inject({ method: "POST", url: "/api/villages" + url, payload });
try {
  const before = await world();
  const old = before.venues[0]!.access!;
  const room = before.venues[0]!.zones!.find((row) => row.id === "common")!;
  const repair = worldRepairRecords(before, false);
  const fields = (kind: string, ...ids: string[]) => {
    const row = repair.find((r) => r.id === JSON.stringify([kind, ...ids]));
    assert(row);
    return row.fields.map((field) => field.key);
  };
  assert(!fields("management", "mill").includes("manager:guest"));
  assert(!fields("access", "mill", "common").includes("manager:guest"));
  assert(fields("access", "mill", "common").includes("member:guest"));
  assert(!fields("zone-details", "mill", "common").includes("controller:guest"));

  for (const command of [
    { action: "venue-policy", zoneId: null, managerIds: ["guest"] },
    { action: "zone-policy", zoneId: room.id, policy: { ...room.access, managerIds: ["guest"] } },
  ]) {
    const response = await send("/venues/mill/access", {
      ...command,
      expectedRevision: old.revision,
      operationId: randomUUID(),
    });
    assert.equal(response.statusCode, 400, response.body);
    assert.match(response.body, /Visitors can stay as guests/);
    assert.deepEqual((await world()).venues[0]!.access, old);
  }

  const active = await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
  assert.equal(active.statusCode, 200, active.body);
  for (const who of ["guest", "player"]) {
    let calls = 0;
    host.model.chatComplete = async () => {
      calls++;
      return {
        content: JSON.stringify({
          beats: [
            {
              who: "mara",
              parts: [
                {
                  words: "I can leave the mill in your hands.",
                  choice: "handover",
                  terms: { venue: "mill", managerIds: [who] },
                },
              ],
            },
          ],
        }),
        finishReason: "stop",
      };
    };
    const result = await send("/rooms/turn", {
      sessionId: "browser",
      submissionId: randomUUID(),
      mode: "chat",
      ...sceneChatDraft('"Who will run the mill?"'),
      expectedSceneRevision: host.scene().sceneRevision,
    });
    assert.equal(calls, 1, result.body);
    const saved = (await world()).venues[0]!.access!;
    assert.equal(result.statusCode, 502, result.body);
    assert.deepEqual(saved, old);
    assert(!host.scene().lines.some((row) => row.content.includes("leave the mill")));
  }
  const handover = await send("/venues/mill/access", {
    action: "venue-policy",
    zoneId: null,
    managerIds: ["player"],
    expectedRevision: old.revision,
    operationId: "manager-handover",
  });
  assert.equal(handover.statusCode, 200, handover.body);
  const state = await world();
  const invitation = await send("/venues/mill/access", {
    action: "invite",
    visitorId: "guest",
    zoneId: "common",
    duration: "visit",
    accompanied: false,
    outsideHours: false,
    visitTiming: "next",
    expectedRevision: state.venues[0]!.access!.revision,
    operationId: "invite-guest",
  });
  assert.equal(invitation.statusCode, 200, invitation.body);
  const asGuest = await world();
  assert(
    asGuest.venues[0]!.access!.permissions.some(
      (grant) => grant.visitorId === "guest" && grant.zoneId === "common" && !grant.revoked,
    ),
  );
  assert.deepEqual(asGuest.venues[0]!.access!.managerIds, ["player"]);
  const snapshot = await host.app.inject({ method: "GET", url: "/api/villages/" });
  const promotion = await send("/visitors/guest/move-in", { scope: snapshot.json().worldScope });
  assert.equal(promotion.statusCode, 200, promotion.body);
  const resident = await world();
  assert(resident.villagers.some((r) => r.characterId === "guest" && r.incarnation === "guest:visiting"));
  assert(!resident.visitors?.some((r) => r.characterId === "guest"));
  const appoint = await send("/venues/mill/access", {
    action: "venue-policy",
    zoneId: null,
    managerIds: ["guest"],
    operationId: "appoint-resident",
    expectedRevision: resident.venues[0]!.access!.revision,
  });
  assert.equal(appoint.statusCode, 200, appoint.body);
  assert.deepEqual((await world()).venues[0]!.access!.managerIds, ["guest"]);
} finally {
  await host.stop();
}
