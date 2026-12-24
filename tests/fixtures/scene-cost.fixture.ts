import { sceneChatDraft } from "../helpers/tagged-scene.fixture.js";
import assert from "node:assert/strict";
import { runCase } from "../../scripts/test-cases.mjs";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { verifyPackage } from "../../scripts/verify-package.mjs";
import { packagedSceneServer } from "./packaged-scene-server.fixture.js";
import { fixtureVillageState } from "../helpers/village-storage.fixture.js";
import { initializeVenueAccess } from "../../packages/villages/src/server/domain/rules/venue-access.js";
import { defaultVenueSpace } from "../../packages/villages/src/server/domain/rules/venue-model.js";
import { continuityActor } from "../../packages/villages/src/server/domain/rules/continuity-actors.js";
import {
  continuityViews,
  continuityProtectionUnits,
  emptyContinuity,
} from "../../packages/villages/src/server/domain/rules/continuity.js";
import { retainNativeFact } from "../../packages/villages/src/server/domain/rules/native-continuity.js";
import { assertContinuityRetention } from "../../packages/villages/src/server/domain/rules/continuity-retention.js";
import { actorEpisodeView, emptyEpisodes } from "../../packages/villages/src/server/domain/rules/episodes.js";
import {
  narrationContinuityContext,
  fittedNarrationReadset,
} from "../../packages/villages/src/server/domain/rules/narration-context.js";
import { acceptNarration } from "../../packages/villages/src/server/domain/rules/narration-native.js";
import { applyAcceptedSceneDelta } from "../../packages/villages/src/server/domain/rules/scene-delta.js";
import { zoneEventScene } from "../../packages/villages/src/server/domain/rules/zone-events.js";
import { readEpisodes } from "../../packages/villages/src/server/domain/decoding/episode-codec.js";
import type { VillageState } from "../../packages/villages/src/server/domain/models/world.js";
import type { VenueScene } from "../../packages/villages/src/server/domain/models/scene-model.js";

export const sceneCostCases = [
  "ordinary",
  "greeting",
  "multi-resident",
  "mixed-input",
  "disclosure",
  "relationship",
  "wish-progress",
  "wish-fulfilled",
  "invitation",
  "refusal",
  "physical",
  "movement-privacy",
  "combined",
  "long-history",
  "rich-resident",
] as const;
export type SceneCostCase = (typeof sceneCostCases)[number];
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export function sceneCachePrefixes(messages: { role: string; content: string; cacheBreakpoint?: boolean }[]) {
  return messages.flatMap((row, index) => {
    if (!row.cacheBreakpoint) return [];
    const prefix = messages.slice(0, index + 1).map(({ role, content }) => [role, content]);
    return [{ messages: prefix.length, sha256: hash(prefix) }];
  });
}
const dialogue = (speakerId: string, text: string, id = "said") => ({ id, kind: "dialogue", speakerId, text });
const actorFor = (id: SceneCostCase) => (id === "rich-resident" ? "aqua" : "mara");

export function configureSceneCostWorld(world: VillageState, now: string, id: SceneCostCase) {
  const actor = actorFor(id),
    ids = ["multi-resident", "movement-privacy"].includes(id) ? [actor, "bryn"] : [actor];
  world.seed = "scene-cost:" + id;
  world.villagers = ids.map((characterId) => ({
    ...structuredClone(world.villagers[0]),
    characterId,
    incarnation: "scene-cost:" + characterId,
    cardSnapshot: {
      ...world.villagers[0].cardSnapshot,
      id: characterId,
      name: characterId,
      systemPrompt: characterId + " chooses independently and can refuse.",
      description:
        characterId +
        " restores wooden objects and treasures quiet company. She speaks plainly, notices specific details, and dislikes promises made casually. AUTHORED DESCRIPTION END " +
        characterId,
      personality: "Practical, patient, particular about consent, quietly playful with trusted company.",
      backstory:
        "A patient mentor taught her to repair an old mill. She hopes to share that care without deciding other people's lives for them.",
      scenario: "She lives in a small riverside village and is talking with a visitor at the mill.",
      appearance: "A canvas coat with carefully patched cuffs.",
      exampleDialogue: characterId + ": I can help you plan it. That isn't a promise to build it.",
      postHistoryInstructions: "Preserve " + characterId + "'s dry cadence and independent priorities.",
    },
  }));
  const venue = world.venues[0];
  venue.zones!.find((zone) => zone.id === "common")!.description = "A wooden bench stands against the wall.";
  initializeVenueAccess(venue);
  venue.access!.managerIds = [actor];
  const retain = (key: string, text: string, desire = false) => {
    const candidate =
      id === "rich-resident" ? { ...world, continuity: emptyContinuity(), episodes: emptyEpisodes() } : world;
    retainNativeFact(
      candidate,
      {
        id: key,
        kind: "initialization",
        targetId: actor,
        revision: 1,
        text,
        witnesses: [actor],
      },
      now,
      desire ? { class: "desire", owner: continuityActor(world, actor)! } : { class: "experience" },
    );
    if (candidate !== world) {
      // Independent founding facts share one fresh publication, validated together before storage.
      world.continuity.revision += candidate.continuity.revision;
      world.continuity.records.push(...candidate.continuity.records);
      world.continuity.versions.push(...candidate.continuity.versions);
      Object.assign(world.continuity.receipts, candidate.continuity.receipts);
      world.episodes.revision += candidate.episodes.revision;
      world.episodes.records.push(...candidate.episodes.records);
    }
  };
  if (id.startsWith("wish-")) retain("recipe", "I want to share my complete leek-soup recipe in conversation.", true);
  if (["invitation", "refusal", "movement-privacy"].includes(id)) {
    venue.zones!.find((zone) => zone.id === "common")!.connectedTo!.push("workshop");
    venue.zones!.push({
      ...defaultVenueSpace("other"),
      id: "workshop",
      name: "Workshop",
      kind: id === "movement-privacy" ? "public" : "restricted",
      connectedTo: ["common"],
      description: "A workbench stands beside the workshop window.",
      seen: true,
      access: {
        mode: id === "movement-privacy" ? "public" : "permission-required",
        managerIds: [actor],
        memberIds: [actor],
        memberRoles: [],
        inviterIds: [actor],
        visitorHours: "always",
        accompanied: false,
      },
    });
  }
  if (id === "rich-resident") {
    for (let index = 0; index < 1000; index++)
      retain("experience:" + index, "Earlier repair " + index + ": I learned to match the grain of old wooden boards.");
    for (let index = 0; index < 40; index++) {
      retain("desire:" + index, "I want to share an afternoon discussing craft " + index + ".", true);
      for (let event = 0; event < 30; event++)
        retain(
          "craft-history:" + index + ":" + event,
          "The earlier craft conversation " + index + " included detail " + event + ".",
        );
    }
    assertContinuityRetention(world.continuity, world.episodes);
  }
}

function seedConversation(world: VillageState, scene: VenueScene) {
  for (let index = 0; index < 201; index++) {
    const message = "Earlier question " + index + ": what do you notice in the wood?",
      text = index
        ? "Earlier conversation " + index + ": " + "We discussed the grain of the wooden bench. ".repeat(12)
        : "I prefer ginger tea when it is hot.",
      operationId = "cost-history:" + index,
      venue = world.venues[0],
      context = narrationContinuityContext(
        world,
        zoneEventScene(scene, venue),
        venue,
        operationId,
        message,
        scene.startedAt,
      ),
      readset = fittedNarrationReadset(
        world,
        context,
        context.parts.map((part) => part.block.evidenceId!),
      ),
      raw = {
        segments: [dialogue("mara", text)],
        ...(index === 0
          ? {
              keep: [
                {
                  for: ["mara", "player"],
                  class: "information",
                  text: "Mara prefers hot ginger tea.",
                  source: ["said"],
                },
              ],
            }
          : {}),
      },
      accepted = acceptNarration(world, { raw, readset, responseDigest: hash(raw) }, operationId, scene.startedAt);
    assert(!accepted.held && accepted.episode, JSON.stringify(accepted.rejected));
    const episode = accepted.episode;
    applyAcceptedSceneDelta(scene, episode);
    scene.lines.push(
      {
        id: "input:" + operationId,
        inputOf: operationId,
        role: "user",
        kind: "input",
        speakerId: "player",
        name: "Player",
        content: message,
        at: scene.startedAt,
        heardBy: [],
      },
      ...episode.segments,
    );
    scene.submissions.push({
      id: operationId,
      message,
      mode: "chat",
      targetId: "",
      at: scene.startedAt,
      requestFingerprint: hash(["chat", "", null, message]),
      acceptance: { status: "applied", rejected: [] },
      episodeId: episode.id,
      progressProcessedAt: scene.startedAt,
      replyLineIds: episode.segments.map((line) => line.id),
      activeIdsAtTurn: [...scene.activeIds],
      activeIdsAfterTurn: [...scene.activeIds],
    });
    scene.sceneRevision++;
    world.episodes = readEpisodes(world.episodes, world.seed);
  }
}

function response(id: SceneCostCase, messages: any[]) {
  const actor = actorFor(id),
    said = dialogue(actor, "I like the quiet here. What caught your attention today?"),
    disclosure = {
      id: "tea",
      for: [actor, "player"],
      class: "information",
      about: [actor],
      text: actor + " says she prefers hot ginger tea.",
      source: ["said"],
    },
    stance = {
      id: "stance",
      for: [actor],
      owner: actor,
      class: "perspective",
      about: ["player"],
      current: true,
      text: "I feel more at ease with Player after being listened to.",
      source: ["said", "self"],
    },
    cup = { room: "Mara sets her cup on the wooden bench." };
  switch (id) {
    case "ordinary":
      return { segments: [{ kind: "dialogue", speakerId: actor, text: "I prefer ginger tea when it is hot." }] };
    case "multi-resident":
      return {
        segments: [
          dialogue(actor, "I prefer the quieter bench."),
          dialogue("bryn", "Then I'll sit near the window.", "bryn"),
        ],
      };
    case "mixed-input":
      return { segments: [dialogue(actor, "Good morning. There's room on the bench.")] };
    case "disclosure":
      return { segments: [dialogue(actor, "I prefer ginger tea when it is hot.")], keep: [disclosure] };
    case "relationship":
      return { segments: [dialogue(actor, "Thank you for listening without promising for me.")], keep: [stance] };
    case "wish-progress":
    case "wish-fulfilled": {
      const packets = messages
        .flatMap((row) => row.content.split("\n"))
        .filter((row: string) => row.startsWith('{"privateContinuity":'))
        .map(JSON.parse);
      const desire = packets
        .flatMap((packet: any) => packet.privateContinuity)
        .find((row: any) => row.class === "desire");
      assert(desire, "the native current desire must actually be fitted before replacement");
      if (id === "wish-fulfilled")
        return {
          segments: [
            {
              kind: "dialogue",
              speakerId: actor,
              text: "My leek soup uses leeks, potatoes and broth, simmered until tender. That’s the whole recipe.",
            },
          ],
          keep: [{ for: [actor], replace: desire.id, retire: "fulfilled", source: [{ segment: 1 }] }],
        };
      return {
        segments: [dialogue(actor, "For my leek soup, start by slicing the leeks. I'll explain the rest next.")],
        keep: [
          {
            id: "recipe",
            for: [actor],
            owner: actor,
            class: "desire",
            replace: desire.id,
            text: "I still want to finish sharing my leek-soup recipe, after explaining how to slice the leeks.",
            current: true,
            source: ["said"],
          },
        ],
      };
    }
    case "invitation":
    case "refusal":
      return id === "invitation" ? "[grant access] You can use my Workshop now." : "[keep closed] I'd rather be alone.";
    case "physical":
      return { beats: [{ who: actor, parts: [cup] }] };
    case "movement-privacy":
      return "I can hear you from here.";
    case "combined":
      return {
        beats: [
          {
            who: actor,
            parts: [
              {
                words: "Thank you for listening. I prefer hot ginger tea.",
                keep: [
                  { ...disclosure, source: [{ segment: 1 }] },
                  { ...stance, source: [{ segment: 1 }, "self"] },
                ],
              },
              cup,
            ],
          },
        ],
      };
    default:
      return { segments: [said] };
  }
}

export async function runSceneCostFixtures(selected: readonly SceneCostCase[] = sceneCostCases) {
  const root = resolve(import.meta.dirname, "../.."),
    build = JSON.parse(await readFile(resolve(root, ".build-tmp/package-build.json"), "utf8")),
    packageProof = await verifyPackage(root, build.retainedArchivePath);
  assert.equal(packageProof.sha256, build.sha256);
  for (const input of build.inputs)
    assert.equal(
      createHash("sha256")
        .update(await readFile(resolve(root, input.path)))
        .digest("hex"),
      input.sha256,
      "Rebuild changed input: " + input.path,
    );
  const results = [];
  for (const id of selected)
    await runCase("scene-cost/" + id, async () => {
      const actor = actorFor(id),
        access = id === "invitation" || id === "refusal",
        // Structured evidence belongs to a Room attempt. Keep these separate from ordinary Say/Do costs.
        room = ["physical", "combined", "disclosure", "relationship", "wish-progress", "wish-fulfilled"].includes(id),
        message = access
          ? "Request entry during visitor hours — The Mill / Workshop (this visit)"
          : id === "greeting"
            ? ""
            : id === "mixed-input"
              ? '  I privately think ‘hidden key’, then say "Good morning." *waves*\n  '
              : id === "movement-privacy"
                ? '"Bryn, could you come into the Common room?"'
                : room
                  ? id.startsWith("wish-")
                    ? "I lay out the soup ingredients for us to cook together."
                    : id === "relationship"
                      ? "I make room for Mara beside me on the bench."
                      : "I clear a spot for Mara’s teacup on the bench."
                  : id === "long-history"
                    ? "Which tea did you prefer?"
                    : id === "rich-resident"
                      ? "How is the greenhouse repair going?"
                      : "How are you today?";
      const calls: {
        inputCharacters: number;
        inputBytes: number;
        estimatedInputTokens: number;
        cachePrefixes: ReturnType<typeof sceneCachePrefixes>;
        outputCharacters: number;
      }[] = [];
      const host = await packagedSceneServer({
        configure: (world, now) => configureSceneCostWorld(world, now, id),
        configureScene(scene, world) {
          const ids = world.villagers.map((resident) => resident.characterId);
          scene.activeIds = id === "multi-resident" ? ids : [actor];
          scene.participants = ids.map((characterId) => ({ characterId, name: characterId, doing: "Talking" }));
          scene.sceneAttendance!.occupants = scene.participants.map((person) => ({
            ...person,
            zoneId: id === "movement-privacy" && person.characterId === "bryn" ? "workshop" : "common",
          }));
          scene.accompanying = scene.sceneAttendance!.occupants.map(({ characterId, zoneId }) => ({
            characterId,
            zoneId,
          }));
          if (id === "movement-privacy") {
            scene.doorwayContacts = [{ characterId: "bryn", playerZoneId: "common", characterZoneId: "workshop" }];
            scene.activeIds.push("bryn");
          }
          if (id === "greeting") scene.status = "opening";
          if (id === "long-history") seedConversation(world, scene);
        },
      });
      host.model.chatComplete = async (messages: any[]) => {
        const answer = response(id, messages);
        const content =
            typeof answer === "string"
              ? answer
              : "segments" in answer && answer.segments && id !== "greeting" && !("keep" in answer)
                ? answer.segments.map((line) => line.text).join("\n\n")
                : JSON.stringify(answer),
          bytes = Buffer.byteLength(JSON.stringify(messages), "utf8");
        calls.push({
          inputCharacters: messages.reduce((sum, row) => sum + row.content.length, 0),
          inputBytes: bytes,
          estimatedInputTokens: Math.ceil(bytes / 4),
          cachePrefixes: sceneCachePrefixes(messages),
          outputCharacters: content.length,
        });
        assert(
          messages.some((row) =>
            row.content.includes("AUTHORED DESCRIPTION END " + (id === "movement-privacy" ? "bryn" : actor)),
          ),
          "Complete authored identity reaches the packaged writer",
        );
        if (id === "long-history")
          assert(
            JSON.stringify(messages).includes("ginger tea"),
            "the useful retained answer survives a long conversation without resending every utterance",
          );
        if (id === "rich-resident") {
          const entries = messages
            .flatMap((row) => row.content.split("\n"))
            .filter((line: string) => line.startsWith('{"privateContinuity":'))
            .flatMap((line: string) => JSON.parse(line).privateContinuity);
          const desires = entries.filter((row: any) => row.current && row.class === "desire");
          assert.equal(desires.length, 0, "private initiatives stay out of the shared ordinary transcript");
          assert(!JSON.stringify(messages).includes("I want to share an afternoon discussing craft"));
          assert(bytes < 200000, "rich continuity is selected rather than serializing its entire history");
        }
        return { content, finishReason: "stop" };
      };
      const started = performance.now();
      try {
        const active = await host.app.inject({ method: "GET", url: "/api/villages/rooms/active" });
        assert.equal(active.statusCode, 200, active.body);
        const url = id === "greeting" ? "/api/villages/rooms/greet" : "/api/villages/rooms/turn",
          payload =
            id === "greeting"
              ? { sessionId: "browser" }
              : {
                  sessionId: "browser",
                  submissionId: randomUUID(),
                  ...(access
                    ? {
                        message,
                        accessRequest: { actorId: actor, venueId: "mill", zoneId: "workshop", duration: "visit" },
                      }
                    : room
                      ? { message, sceneAction: { kind: "room", operation: "change" } }
                      : sceneChatDraft(
                          id === "mixed-input" || id === "movement-privacy" ? message : '"' + message + '"',
                        )),
                  mode: "chat",
                  ...(id === "movement-privacy" && { sceneAction: { kind: "address", actorId: "bryn" } }),
                  targetId: access ? actor : id === "movement-privacy" ? "bryn" : "",
                  expectedSceneRevision: host.scene().sceneRevision,
                },
          accepted = await host.app.inject({ method: "POST", url, payload });
        assert.equal(
          accepted.statusCode,
          200,
          id + ": " + accepted.body + " " + JSON.stringify(host.scene().submissions.at(-1)?.acceptance),
        );
        if (id === "invitation") {
          const url = "/api/villages/rooms/" + host.scene().id + "/offers";
          const { token } = (await host.app.inject({ method: "GET", url }))
            .json()
            .offers.find((o: { permission?: true }) => o.permission);
          const confirmed = await host.app.inject({ method: "POST", url, payload: { token, act: "accept" } });
          assert.equal(confirmed.statusCode, 200, confirmed.body);
        }
        const world = fixtureVillageState(host.records.get("villages-village").data, host.records),
          scene = host.scene(),
          turn = scene.submissions.at(-1)!,
          episode = world.episodes.records.find((row) => row.id === turn.episodeId)!,
          holder = continuityActor(world, actor)!,
          own = continuityViews(
            world.continuity,
            holder,
            new Date().toISOString(),
            continuityProtectionUnits(world.continuity, holder, new Map()),
          );
        assert.equal(turn.acceptance.status, "applied", id + ": " + JSON.stringify(turn.acceptance.rejected));
        assert(episode);
        assert.equal(
          turn.message,
          "message" in payload ? payload.message : message,
          "the exact original is retained without classification",
        );
        if (id === "mixed-input") {
          const input = scene.lines.find((line) => line.inputOf === turn.id)!;
          assert.equal(input.kind, "input");
          assert.equal(input.content, message);
          assert.deepEqual(input.heardBy, []);
          assert(!scene.lines.some((line) => line.role === "user" && line.kind === "dialogue"));
          assert(
            !JSON.stringify(actorEpisodeView(episode, world.continuity, holder, world.episodes)).includes("hidden key"),
          );
        }
        if (id === "disclosure" || id === "combined") {
          assert(own.some((row) => row.version.class === "information" && row.version.text.includes("ginger tea")));
          const player = continuityActor(world, "player")!;
          assert(
            continuityViews(
              world.continuity,
              player,
              turn.at,
              continuityProtectionUnits(world.continuity, player, new Map()),
            ).some((row) => row.version.text.includes("ginger tea")),
          );
        }
        if (id === "relationship" || id === "combined")
          assert(
            own.some(
              (row) =>
                row.current &&
                row.version.class === "perspective" &&
                episode.segments.some((line) => line.speakerId === actor && line.content === row.version.text),
            ),
          );
        if (id.startsWith("wish-")) {
          const desire = own.find((row) => row.version.class === "desire")!;
          assert(desire);
          assert.equal(desire.version.closed?.reason, id === "wish-fulfilled" ? "fulfilled" : undefined);
          assert.equal(desire.current, id !== "wish-fulfilled");
          if (id === "wish-fulfilled")
            assert.equal(desire.version.text, "I want to share my complete leek-soup recipe in conversation.");
        }
        if (id === "physical" || id === "combined")
          assert(
            continuityViews(
              world.continuity,
              { kind: "room", placeId: "mill", zoneId: "common" },
              turn.at,
              continuityProtectionUnits(
                world.continuity,
                { kind: "room", placeId: "mill", zoneId: "common" },
                new Map(),
              ),
            ).some((row) => row.version.text.includes("cup")),
          );
        if (id === "invitation" || id === "refusal") {
          assert.equal(scene.zoneId, "common", "access decisions never move Player");
          if (id === "invitation")
            assert(
              world.venues[0].access!.permissions.some(
                (row) => row.sceneId === scene.id && row.visitorId === "player" && !row.accompaniedBy,
              ),
            );
          else assert(!world.venues[0].access!.permissions.some((row) => row.visitorId === "player"));
        }
        if (id === "movement-privacy") {
          const across = scene.lines.find((line) => line.content === "I can hear you from here.")!;
          assert(across.heardBy.includes("player") && across.viaDoorway);
          assert(accepted.body.includes(across.content));
          assert.equal(
            scene.accompanying!.find((row) => row.characterId === "bryn")!.zoneId,
            "workshop",
            "A spoken request cannot move Bryn.",
          );
          assert.equal(episode.commandReceipts.length, 0);
        }
        if (id === "long-history") {
          assert.equal(scene.submissions.length, 202, "the long history consists of accepted native turns");
          assert(scene.lines.some((line) => line.content === "I prefer ginger tea when it is hot."));
          assert(
            world.episodes.records.some(
              (row) =>
                row.privateInput.startsWith("Earlier question 0:") &&
                row.segments.some((line) => line.content === "I prefer ginger tea when it is hot."),
            ),
            "the original interaction remains retained beyond the selected prompt context",
          );
        }
        if (id === "rich-resident") {
          assert(own.length >= 2240);
          assert.equal(own.filter((row) => row.current && row.version.class === "desire").length, 40);
        }
        assert.equal(calls.length, 1, id + " purchases one GM response");
        const replay = await host.app.inject({ method: "POST", url, payload });
        assert.equal(replay.statusCode, 200, replay.body);
        assert.equal(calls.length, 1, "replay makes no replacement request");
        assert.equal(host.scene().submissions.length, scene.submissions.length);
        results.push({
          id,
          path: "archive-identical-package-http",
          usageSource: "provider-free-mock",
          providerRequests: 0,
          mockedCompletions: calls.length,
          calls,
          providerUsage: null,
          providerCostUsd: null,
          providerLatencyMs: null,
          pipelineLatencyMs: Math.round(performance.now() - started),
          contractFailures: 0,
          replacements: 0,
          acceptedConsequencesChecked: true,
          replayRequests: 0,
          continuityRecords: world.continuity.records.length,
          continuityVersions: world.continuity.versions.length,
          nativeEpisodes: world.episodes.records.length,
        });
      } finally {
        await host.stop();
      }
    });
  return {
    format: 2,
    package: {
      archiveSha256: build.sha256,
      sourceRevision: build.sourceRevision,
      sourceDigest: build.sourceDigest,
      serverSha256: createHash("sha256")
        .update(await readFile(resolve(root, "packages/villages/server.mjs")))
        .digest("hex"),
    },
    measurement: "provider-free",
    disclaimer:
      "Input token estimates use UTF-8 bytes / 4 at the capability boundary. They are not provider usage, cache hits or cost-parity evidence.",
    results,
  };
}
