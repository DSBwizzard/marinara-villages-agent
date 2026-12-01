import type { AcceptedEpisode } from "../models/episode-model.js";
import type { VillageState } from "../models/world.js";
import { continuityActor } from "./continuity-actors.js";
import { continuityHolderKey, protectContinuity } from "./continuity.js";
import { episodeUnit } from "../decoding/episode-codec.js";
import { episodeSpeechEvidence } from "./episode-sources.js";
import { badRequest, notFound } from "./errors.js";
import { memoryHash } from "./memory-integrity.js";
import { addRepairMemory } from "./repair-memory.js";

const repairSource = (episode: AcceptedEpisode, lineId: string) => {
  const speech = episodeSpeechEvidence(episode, lineId);
  return speech?.perceptions.some((row) => row.actorId === "player" && row.channel === "words") ? speech : undefined;
};

function repairIdentity(episode: AcceptedEpisode, lineId: string, actor: { id: string; incarnation: string }) {
  return "scene-correction-" + memoryHash([episode.id, lineId, actor.id, actor.incarnation]).slice(0, 32);
}

export function sceneLineCorrections(state: VillageState, sceneId: string, episodes = state.episodes.records) {
  const result = new Map<string, string>();
  const player = continuityActor(state, "player");
  if (!player) return result;
  const holderKey = continuityHolderKey(player);
  for (const episode of episodes) {
    if (
      episode.sceneId !== sceneId ||
      !episode.actors.some((actor) => actor.id === "player" && actor.incarnation === player.incarnation)
    )
      continue;
    for (const line of episode.segments) {
      const identity = repairIdentity(episode, line.id, player);
      const rootId = state.continuity.receipts[identity]?.roots[0];
      if (!rootId) continue;
      const versionId = state.continuity.records.find((row) => row.id === rootId)?.protection[holderKey]?.repair
        ?.versionId;
      const version = state.continuity.versions.find((row) => row.id === versionId);
      if (version) result.set(line.id, version.text);
    }
  }
  return result;
}

export function repairableSceneLines(state: VillageState, sceneId: string, episodes: AcceptedEpisode[]) {
  const player = continuityActor(state, "player");
  if (!player) return [];
  const corrections = sceneLineCorrections(state, sceneId, episodes);
  return episodes.flatMap((episode) =>
    episode.sceneId === sceneId &&
    episode.actors.some((actor) => actor.id === "player" && actor.incarnation === player.incarnation)
      ? episode.segments.flatMap((line) =>
          repairSource(episode, line.id) ? [{ episode, line, correction: corrections.get(line.id) ?? "" }] : [],
        )
      : [],
  );
}

export function repairSceneLine(state: VillageState, target: string, text: string, operationId: string, at: string) {
  const [episodeId, ...lineParts] = target.split(":");
  const lineId = lineParts.join(":");
  const episode = state.episodes.records.find((row) => row.id === episodeId && row.sceneId);
  const player = continuityActor(state, "player");
  const source = episode && repairSource(episode, lineId);
  if (
    !episode ||
    !source ||
    !player ||
    !episode.actors.some((actor) => actor.id === "player" && actor.incarnation === player.incarnation)
  )
    throw notFound("That Scene line is unavailable.");
  if (!text.trim()) throw badRequest("Enter a short historical correction.");
  const correction = text.trim();
  const evidence = episodeUnit(episode, lineId);
  for (const actor of episode.actors) {
    const holder = continuityActor(state, actor.id);
    if (
      holder?.incarnation !== actor.incarnation ||
      !source.perceptions.some((row) => row.actorId === actor.id && row.channel === "words")
    )
      continue;
    const identity = repairIdentity(episode, lineId, actor);
    const key = continuityHolderKey(holder);
    const rootId = state.continuity.receipts[identity]?.roots[0];
    if (!rootId) {
      const created = addRepairMemory(state, identity, actor.id, correction, at);
      state.continuity.records.find((row) => row.id === created)!.protection[key].sourceUnits.push(evidence);
      continue;
    }
    const record = state.continuity.records.find((row) => row.id === rootId)!;
    state.continuity = protectContinuity(
      state.continuity,
      { id: rootId, recordRevision: record.revision, heads: { [key]: record.heads[key].revision } },
      [holder],
      "scene-correction-revision-" + memoryHash([operationId, identity]).slice(0, 32),
      at,
      { text: correction },
    );
  }
}
