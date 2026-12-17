import type { AcceptedEpisode } from "../models/episode-model.js";
import type { VillageState } from "../models/world.js";
import { continuityActor } from "./continuity-actors.js";
import { continuityHolderKey, continuitySourceUnit, protectContinuity } from "./continuity.js";
import { sceneInputLineId } from "./scene-input.js";
import { obsoleteWhisperReport } from "./episodes.js";
import { episodeSpeechEvidence } from "./episode-sources.js";
import { badRequest, notFound } from "./errors.js";
import { memoryHash } from "./memory-integrity.js";
import { addRepairMemory } from "./repair-memory.js";

function playerUtterances(episode: AcceptedEpisode) {
  const seen = new Set<string>();
  return episode.grounding.filter((source) => {
    if (
      source.unitId !== "input" ||
      source.actorId !== "player" ||
      source.kind !== "speech" ||
      !source.range ||
      !source.perceptions.some((p) => p.actorId === "player" && p.channel === "words")
    )
      return false;
    const unit = continuitySourceUnit(source);
    if (seen.has(unit)) return false;
    seen.add(unit);
    return true;
  });
}

function witnessedLines(episode: AcceptedEpisode) {
  return [
    ...episode.segments.flatMap((line) => {
      if (obsoleteWhisperReport(episode, line)) return [];
      const { id, name, content } = line;
      const speech = episodeSpeechEvidence(episode, id);
      const sources = speech
        ? [speech]
        : line.kind === "narration" && !line.contactHidden && !line.narratorOnly
          ? episode.grounding.filter(
              (row) => row.kind === "observation" && row.unitId === id && row.fingerprint === memoryHash(line),
            )
          : [];
      const witnesses = sources.flatMap((row) =>
        row.perceptions
          .filter(
            (p) =>
              (speech
                ? p.channel === "words"
                : p.channel === "sight" || (p.channel === "sound-only" && line.soundOnly?.text === content)) &&
              p.text === content,
          )
          .map((p) => p.actorId),
      );
      return witnesses.includes("player") ? [{ id, name, content, source: sources[0], witnesses }] : [];
    }),
    ...playerUtterances(episode).map((source) => ({
      id: source.id,
      name: "You",
      content: source.excerpt,
      source,
      witnesses: source.perceptions.filter((p) => p.channel === "words").map((p) => p.actorId),
    })),
  ];
}

function repairIdentity(episode: AcceptedEpisode, lineId: string, actor: { id: string; incarnation: string }) {
  const prefix = lineId === "reply" ? "scene-reply-correction-" : "scene-correction-";
  return prefix + memoryHash([episode.id, lineId, actor.id, actor.incarnation]).slice(0, 32);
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
    const reply = repairIdentity(episode, "reply", player);
    for (const line of witnessedLines(episode)) {
      const identity =
        line.id === episode.segments.at(-1)?.id && state.continuity.receipts[reply]
          ? reply
          : repairIdentity(episode, line.id, player);
      const rootId = state.continuity.receipts[identity]?.roots[0];
      if (!rootId) continue;
      const versionId = state.continuity.records.find((row) => row.id === rootId)?.protection[holderKey]?.repair
        ?.versionId;
      const version = state.continuity.versions.find((row) => row.id === versionId);
      if (version) {
        result.set(line.id, version.text);
        if (episode.sceneId && line.source.unitId === "input") {
          const key = sceneInputLineId(episode.sceneId, episode.submissionId);
          const note = "“" + line.content + "” — " + version.text;
          result.set(key, [result.get(key), note].filter(Boolean).join("\n"));
        }
      }
    }
  }
  return result;
}

export function repairableSceneLines(state: VillageState, sceneId: string, episodes: AcceptedEpisode[]) {
  const player = continuityActor(state, "player");
  if (!player) return [];
  const corrections = sceneLineCorrections(state, sceneId, episodes);
  return episodes.flatMap((episode) => {
    if (
      episode.sceneId !== sceneId ||
      !episode.actors.some((actor) => actor.id === "player" && actor.incarnation === player.incarnation)
    )
      return [];
    const grouped = !!state.continuity.receipts[repairIdentity(episode, "reply", player)];
    const lines = witnessedLines(episode);
    return lines
      .filter((line) => !grouped || line.id === episode.segments.at(-1)?.id || line.source.unitId === "input")
      .map(({ id, name, content, source }) => ({
        episode,
        line:
          grouped && source.unitId !== "input"
            ? { id: "reply", name, content: episode.segments.map((s) => s.content).join("\n\n") }
            : { id, name, content },
        correction: corrections.get(id) ?? "",
      }));
  });
}

// A reply-wide correction is safe only when each paragraph had the same audience.
export function publicSceneReply(state: VillageState, episode: AcceptedEpisode) {
  const player = continuityActor(state, "player");
  if (!player || !episode.actors.some((actor) => actor.id === "player" && actor.incarnation === player.incarnation))
    return;
  const lines = witnessedLines(episode).filter((line) => line.source.unitId !== "input");
  const first = lines[0];
  if (
    !first ||
    lines.length !== episode.segments.length ||
    episode.commandReceipts.length ||
    episode.segments.some(
      (line) =>
        (line.kind !== "narration" && line.kind !== "dialogue") ||
        line.presentation === "aside" ||
        line.targetId ||
        line.viaDoorway ||
        (line.delivery && line.delivery !== "ordinary"),
    ) ||
    lines.some(
      (line) =>
        line.witnesses.length !== first.witnesses.length || !first.witnesses.every((id) => line.witnesses.includes(id)),
    )
  )
    return;
  return lines;
}

export function repairSceneLine(state: VillageState, target: string, text: string, operationId: string, at: string) {
  const [episodeId, ...lineParts] = target.split(":");
  const selected = lineParts.join(":");
  const episode = state.episodes.records.find((row) => row.id === episodeId && row.sceneId);
  const player = continuityActor(state, "player");
  const reply = episode && selected === "reply" ? publicSceneReply(state, episode) : undefined;
  const line =
    selected === "reply" ? reply?.at(-1) : episode && witnessedLines(episode).find((row) => row.id === selected);
  if (
    !episode ||
    !line ||
    !player ||
    !episode.actors.some((actor) => actor.id === "player" && actor.incarnation === player.incarnation)
  )
    throw notFound("That Scene line is unavailable.");
  if (!text.trim()) throw badRequest("Enter a short historical correction.");
  const correction = text.trim();
  const evidence = continuitySourceUnit(line.source);
  // Correcting the source of an open offer retires those terms before anyone can sign or present them again.
  const withdrawn = new Set(
    episode.commandReceipts
      .filter(
        (receipt) =>
          (receipt.kind === "residence" || receipt.kind === "access") &&
          episode.dependencies["native:" + receipt.id]?.includes(evidence),
      )
      .map((receipt) => receipt.id),
  );
  if (withdrawn.size) {
    state.residences = state.residences.filter(
      (move) => move.status !== "pending" || !move.agreement || !withdrawn.has(move.agreement.requestId),
    );
    for (const venue of state.venues) {
      const access = venue.access;
      if (!access?.workOffers?.some((offer) => withdrawn.has(offer.id))) continue;
      access.workOffers = access.workOffers.filter((offer) => !withdrawn.has(offer.id));
      access.revision++;
    }
  }
  for (const actor of episode.actors) {
    const holder = continuityActor(state, actor.id);
    if (holder?.incarnation !== actor.incarnation || !line.witnesses.includes(actor.id)) continue;
    const identity = repairIdentity(episode, selected, actor);
    const key = continuityHolderKey(holder);
    const rootId = state.continuity.receipts[identity]?.roots[0];
    if (!rootId) {
      const created = addRepairMemory(state, identity, actor.id, correction, at);
      state.continuity.records
        .find((row) => row.id === created)!
        .protection[key].sourceUnits.push(...(reply ?? [line]).map((part) => continuitySourceUnit(part.source)));
      continue;
    }
    const record = state.continuity.records.find((row) => row.id === rootId)!;
    state.continuity = protectContinuity(
      state.continuity,
      { id: rootId, recordRevision: record.revision, heads: { [key]: record.heads[key].revision } },
      [holder],
      (reply ? "scene-reply-correction-" : "scene-correction-revision-") +
        memoryHash([operationId, identity]).slice(0, 32),
      at,
      { text: correction },
    );
  }
}
