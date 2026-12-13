import { villageSettings } from "../packages/villages/src/server/domain/rules/world-snapshot.js";
import { packagedSceneServer } from "./fixtures/packaged-scene-server.fixture.js";
import { sceneChatDraft } from "./helpers/tagged-scene.fixture.js";
import { createVillageRepository } from "../packages/villages/src/server/adapters/storage/village-repository.js";
import { knownBedrooms } from "../packages/villages/src/server/domain/rules/bedroom-knowledge.js";
import assert from "node:assert/strict";
import {
  defaultVillageState,
  coerceVillageState,
} from "../packages/villages/src/server/domain/decoding/village-codec.js";
import { venueFixture } from "./helpers/venues.fixture.js";
import { assertResidenceAgreement } from "../packages/villages/src/server/domain/rules/residence-agreement.js";
import {
  requestResidenceMove,
  completeResidenceMove,
} from "../packages/villages/src/server/domain/rules/residence-move.js";
import {
  evaluateZoneAccess,
  managesAccess,
  applyAccessCommand,
} from "../packages/villages/src/server/domain/rules/venue-access.js";
import { synchronizeVenueZones } from "../packages/villages/src/server/domain/rules/venue-zones.js";
import { newSetupVenue } from "../packages/villages/src/client/features/founding/FoundingPanels.js";
import { reconcileFoundingHome } from "../packages/villages/src/client/features/founding/founding-homes.js";
const at = new Date("2026-11-23T10:00:00Z");
const policy = {
  mode: "permission-required" as const,
  managerIds: ["a"],
  memberIds: ["a", "guest"],
  memberRoles: [],
  inviterIds: ["guest"],
  visitorHours: "always" as const,
  accompanied: false,
};
function fixture() {
  const state = defaultVillageState();
  state.timeZone = "UTC";
  state.villagers = ["a", "b", "c"].map((id) => ({
    characterId: id,
    incarnation: id,
    cardSnapshot: { id, name: id, capturedAt: at.toISOString(), revision: 1, sourceStatus: "available" },
    addedAt: at.toISOString(),
    agenda: null,
    letterFontId: "lora",
  })) as any;
  const home = venueFixture({
    id: "home",
    name: "Cafe",
    residentIds: ["a", "b"],

    privateSpaces: [
      {
        id: "bed",
        name: "Upstairs bedroom",
        ownerId: "a",
        description: "Two beds",
        image: null,
        access: structuredClone(policy),
      },
    ],
    destinations: { a: { sleep: "bed" }, b: { sleep: "other", work: "floor" } },
    spaces: [
      { id: "other", name: "Other bedroom", description: "A room", image: null },
      { id: "floor", description: "Tables", image: null },
    ],
  });
  home.access!.managerIds = ["a"];
  home.knownSleepDestinations = { a: "bed", b: "other" };
  const inn = venueFixture({
    id: "inn",
    name: "Inn",

    spaces: [{ id: "room", description: "A bedroom", image: null }],
  });
  state.venues = [home, inn];
  return { state, home, inn };
}
function approve(state: ReturnType<typeof fixture>["state"], actor: string) {
  const move = state.residences.find((row) => row.characterId === actor)!;
  move.status = "moving";
  for (const id of move.agreement!.requiredIds) move.agreement!.approvals[id] = true;
  return move;
}
{
  const { state, home } = fixture();
  const zone = home.zones!.find((row) => row.id === "bed")!;
  const physical = structuredClone(zone);
  requestResidenceMove(state, "b", home.id, "player", "bed", "same", at);
  approve(state, "b");
  assert.equal(completeResidenceMove(state, "b", true, at), true);
  assert.deepEqual(home.destinations!.b, { sleep: "bed", work: "floor" });
  assert.deepEqual(home.residentIds, ["a", "b"]);
  assert.equal("residenceCapacity" in home, false);
  assert.deepEqual(zone, physical, "Changing bedrooms preserves physical room and access policy");
  assert.equal(evaluateZoneAccess(home, zone, "b", { at }).allowed, true);
  assert.equal(managesAccess(home, zone.id, "b"), true, "Roommates control their shared bedroom");
  assert.equal(home.knownSleepDestinations!.b, "bed");
  home.access!.bans.push({
    id: "ban",
    zoneId: "bed",
    visitorId: "b",
    issuerId: "a",
    active: true,
    issuedAt: at.toISOString(),
    sourceLineIds: [],
  });
  assert.equal(evaluateZoneAccess(home, zone, "b", { at }).allowed, false, "Bans still apply to sleepers");
}
{
  const { state, home } = fixture();
  assert.doesNotThrow(() => requestResidenceMove(state, "c", home.id, "player", "bed", "share", at));
}

{
  const { state, home } = fixture();
  home.destinations!.b = { home: "bed", sleep: "bed", work: "floor" };
  requestResidenceMove(state, "b", home.id, "player", "other", "leave-bedroom", at);
  approve(state, "b");
  assert.equal(completeResidenceMove(state, "b", true, at), true);
  assert.equal(
    home.destinations!.b.home,
    "other",
    "Home follows the agreed bedroom when the prior private home becomes inaccessible",
  );
  assert.equal(home.destinations!.b.work, "floor");
}

{
  const { state, home } = fixture();

  requestResidenceMove(state, "c", home.id, "player", "bed", "stale", at);
  const move = approve(state, "c");
  home.destinations!.b.sleep = "bed";
  assert.throws(
    () => assertResidenceAgreement(state, move),
    /changed/,
    "A new co-sleeper invalidates captured consent",
  );
  assert.equal(completeResidenceMove(state, "c", true, at), false);
  assert.equal(move.status, "pending");
  assert.deepEqual(move.agreement!.approvals, {});
}
{
  const { state, home, inn } = fixture();

  home.destinations!.b.sleep = "bed";
  home.access!.managerIds = ["c"];
  requestResidenceMove(state, "a", inn.id, "player", "room", "leave", at);
  approve(state, "a");
  assert.equal(completeResidenceMove(state, "a", true, at), true);
  synchronizeVenueZones(home);
  const bed = home.zones!.find((row) => row.id === "bed")!;
  assert.equal(bed.ownerId, undefined);
  assert.equal(evaluateZoneAccess(home, bed, "b", { at }).allowed, true);
  assert.equal(
    managesAccess(home, bed.id, "c"),
    false,
    "A departing room manager does not automatically hand private control to a Venue manager",
  );
  assert.equal(evaluateZoneAccess(home, bed, "c", { at }).allowed, false);
  assert.deepEqual(bed.access!.memberIds, ["guest"]);
  assert.deepEqual(bed.access!.inviterIds, ["guest"]);
  assert.equal(home.archivedPrivateSpaces?.length ?? 0, 0, "Keep an occupied room live");
  home.destinations!.c = { work: "floor" };
  const before = structuredClone(bed.access);
  requestResidenceMove(state, "c", home.id, "player", "bed", "arrive", at);
  approve(state, "c");
  assert.equal(completeResidenceMove(state, "c", true, at), true);
  assert.deepEqual(home.destinations!.c, { work: "floor", sleep: "bed" });
  assert.equal(managesAccess(home, "bed", "c"), true);
  assert.deepEqual(bed.access, before, "Another sleeper does not replace existing access policy");
}
{
  const { state, home, inn } = fixture();
  inn.access!.managerIds = ["c"];
  requestResidenceMove(state, "b", inn.id, "villager", "room", "hidden", at);
  approve(state, "b");
  assert.equal(completeResidenceMove(state, "b", true, at), true);
  assert.equal(home.knownSleepDestinations!.b, "other", "Unknown moves preserve prior player knowledge");
  requestResidenceMove(state, "b", home.id, "player", "bed", "known", at);
  approve(state, "b");
  assert.equal(completeResidenceMove(state, "b", true, at), true);
  assert.equal(inn.knownSleepDestinations?.b, undefined);
  assert.equal(home.knownSleepDestinations!.b, "bed");
  const saved = coerceVillageState(JSON.parse(JSON.stringify(state)));
  assert.equal(saved.venues.find((row) => row.id === home.id)!.knownSleepDestinations!.b, "bed");
}
{
  const { home } = fixture();
  assert.throws(
    () =>
      applyAccessCommand(
        home,
        {
          action: "destinations",
          operationId: "bypass",
          expectedRevision: home.access!.revision,
          zoneId: null,
          visitorId: "b",
          sleep: "bed",
        },
        "b",
        at.toISOString(),
        ["a", "b", "c", "player"],
      ),
    /Propose sleeping/,
  );
  assert.equal(home.destinations!.b.sleep, "other");
}
{
  const draft = newSetupVenue("bedroom-only", 0.5, 0.5, false);
  draft.residentIds = ["a", "b"];

  draft.spaces = [];
  draft.privateSpaces = [
    {
      id: "bed",
      name: "Bedroom",
      ownerId: "a",
      description: "Two beds",
      image: null,
      connectedTo: ["exterior"],
      access: structuredClone(policy),
    },
  ];
  draft.destinations = { a: { sleep: "bed" }, b: { sleep: "bed" } };
  const next = reconcileFoundingHome(draft);
  assert.equal(next.destinations!.b.sleep, "bed", "Explicit shared bedroom survives every Founding patch");
  const remaining = reconcileFoundingHome(next, ["b"]);
  assert.equal(remaining.destinations!.b.sleep, "bed");
  assert.deepEqual(
    remaining.privateSpaces![0].access!.managerIds,
    [],
    "Removing the room steward grants no new authority",
  );
  assert.deepEqual(remaining.privateSpaces![0].access!.memberIds, ["guest"]);
  assert.deepEqual(remaining.privateSpaces![0].access!.inviterIds, ["guest"]);
  const moved = reconcileFoundingHome({
    ...next,
    spaces: [{ id: "new-bedroom", description: "A room", image: null, connectedTo: ["exterior"] }],
    destinations: { ...next.destinations, b: { home: "bed", sleep: "new-bedroom" } },
  });
  assert.equal(
    moved.destinations!.b.home,
    "new-bedroom",
    "Founding updates an inaccessible former home after a bedroom change",
  );
}
{
  const { state, home } = fixture();
  home.destinations!.b.sleep = "bed";
  const view = villageSettings(state, { name: "Player", description: "", personaId: "", missing: false }, null);
  const projected = view.venues.find((row) => row.id === "home")!;
  assert.deepEqual(
    projected.destinations!.b,
    { sleep: "other" },
    "Profiles use learned arrangements, not unseen canonical changes",
  );
  assert.equal((projected as any).knownSleepDestinations, undefined);
}
{
  const { state, home } = fixture();
  for (const id of ["d", "e", "f"])
    state.villagers.push({
      ...structuredClone(state.villagers[0]),
      characterId: id,
      incarnation: id,
      cardSnapshot: { ...state.villagers[0].cardSnapshot!, id, name: id },
    });
  for (const id of ["b", "c", "d", "e", "f"]) {
    requestResidenceMove(state, id, home.id, "player", ["b", "c"].includes(id) ? "bed" : "other", "share-" + id, at);
    const move = approve(state, id);
    assertResidenceAgreement(state, move);
    assert.equal(completeResidenceMove(state, id, true, at), true);
  }
  const saved = coerceVillageState(JSON.parse(JSON.stringify(state)));
  const shared = saved.venues.find((row) => row.id === home.id)!;
  assert.equal(shared.residentIds!.length, 6);
  assert.deepEqual(
    shared.residentIds!.map((id) => shared.destinations![id].sleep),
    ["bed", "bed", "bed", "other", "other", "other"],
  );
  const { villagePresence } = await import("../packages/villages/src/server/domain/rules/village-projections.js");
  const { agendaFixture } = await import("./helpers/agenda.fixture.js");
  for (const actor of saved.villagers)
    actor.agenda = agendaFixture({
      generatedAt: at.toISOString(),
      day: [
        {
          venueId: home.id,
          zoneId: shared.destinations![actor.characterId].sleep,
          activity: "Sleeping",
          startMinute: 0,
          endMinute: 1440,
          flexible: true,
        },
      ],
    });
  const present = [...villagePresence(saved, 600, at).values()];
  assert.equal(
    present.filter((row) => row.id === home.id).length,
    6,
    "A Venue can house six residents across its rooms",
  );
  for (const zoneId of ["bed", "other"])
    assert.equal(present.filter((row) => row.id === home.id && row.zoneId === zoneId).length, 3);
}
{
  let host = await packagedSceneServer({
    rawCompletion: true,
    configure(world) {
      const home = world.venues[0];
      home.occupancy.residentCharacterId = "mara";
      home.residentIds = ["mara"];
      home.destinations = { mara: { sleep: "common" } };
      home.knownSleepDestinations = {};
    },
  });
  const words = "The bench in the Common is my bed. Has been for years.";
  let calls = 0;
  const request = async (path: string, payload?: Record<string, unknown>) => {
    const response = await host.app.inject({
      method: payload ? "POST" : "GET",
      url: "/api/villages" + path,
      ...(payload ? { payload } : {}),
    });
    assert.equal(response.statusCode, 200, response.body);
    return response.json();
  };
  const world = () => createVillageRepository(() => host.documents as never).readAuthority({ memories: true });
  const shown = async () =>
    (await request("/")).settings.venues.find((v: { id: string }) => v.id === "mill")?.destinations?.mara?.sleep;
  try {
    host.model.chatComplete = async (messages) => {
      calls++;
      assert(messages.every(({ content }) => !content.includes('choice:"bedroom"')));
      if (calls === 2) assert(messages.some(({ content }) => content.includes(words)));
      return {
        content: words,
        finishReason: "stop",
      };
    };
    const send = async (submissionId: string) =>
      request("/rooms/turn", {
        sessionId: "browser",
        submissionId,
        mode: "chat",
        expectedSceneRevision: (await request("/rooms/active")).session.sceneRevision,
        ...(submissionId === "shared"
          ? { message: "Where do you sleep?", targetId: "mara", sceneAction: { kind: "whisper", actorId: "mara" } }
          : sceneChatDraft('"Where do you sleep?"')),
      });
    await send("unmarked");
    assert.equal(await shown(), undefined);
    const spoken = await send("shared");
    const before = await world();
    const episode = before.episodes.records.at(-1)!;
    assert.equal(episode.bedroomDisclosures, undefined);
    assert.equal(await shown(), undefined);
    const privateMove = structuredClone(before);
    // Only legacy attributed speech can support a saved bedroom disclosure.
    const legacyEpisode = privateMove.episodes.records.at(-1)!;
    assert.equal(legacyEpisode.segments[0].kind, "narration");
    legacyEpisode.bedroomDisclosures = [{ lineId: episode.segments[0].id, venueId: "mill", zoneId: "common" }];
    assert.equal(knownBedrooms(privateMove).get("mara"), undefined);
    Object.assign(legacyEpisode.segments[0], { kind: "whisper", speakerId: "mara", targetId: "player" });
    assert.equal(knownBedrooms(privateMove).get("mara")?.zoneId, "common");
    privateMove.venues[0].destinations!.mara.sleep = "other";
    assert.equal(knownBedrooms(privateMove).get("mara")?.zoneId, "common");
    privateMove.villagers[0].incarnation += "-replacement";
    assert.equal(knownBedrooms(privateMove).get("mara"), undefined);
    const formal = structuredClone(before);
    formal.villagers[0].homeKnowledgeRevision = "later-approved-move";
    formal.venues[0].knownSleepDestinations = { mara: "other" };
    assert.equal(knownBedrooms(formal).get("mara")?.zoneId, "other");
    await request("/rooms/end", { sessionId: "browser", expectedSceneRevision: host.scene().sceneRevision });
    const records = host.records;
    await host.stop();
    host = await packagedSceneServer({ records, rawCompletion: true });
    assert.equal(await shown(), undefined);
    const options = await request("/repair/records?topic=world&section=scenes");
    const record = options.records.find(
      (row: { summary: string; id: string }) => row.summary === words && row.id.includes(episode.id),
    );
    assert(record);
    const correction = "Mara was describing the innkeeper's bed.";
    const review = await request("/repair/review", {
      recordId: record.id,
      action: "correct",
      operationId: "bedroom-test-correction",
      knowers: [],
      values: { text: correction },
      expectedRecord: record.token,
    });
    await request("/repair/apply", { id: review.id, token: review.token });
    assert.equal(await shown(), undefined);
    const history = await request(
      "/rooms/browser/history?" + new URLSearchParams({ scope: spoken.session.playback.scope }),
    );
    assert(
      history.lines.some(
        (line: { content: string; correction?: string }) => line.content === words && line.correction === correction,
      ),
    );
    assert.equal(calls, 2);
  } finally {
    await host.stop();
  }
}
console.log("Shared bedrooms: consent, access, preservation, knowledge and Founding passed.");
