import type { ContinuityVersion } from "../models/continuity-model.js";
import type { AcceptedEpisode } from "../models/episode-model.js";
import { continuityHolderKey, continuitySourceUnit } from "./continuity.js";
import { positionedEpisodeLines } from "./episode-sources.js";
import type { gmEpisodeView } from "./episodes.js";
import type { RecallPriority } from "./recall-priority.js";

type ProjectedHistory = NonNullable<ReturnType<typeof gmEpisodeView>>;

export function witnessedMoment(
  episode: AcceptedEpisode,
  view: ProjectedHistory,
  id: string | readonly string[],
  zoneId: string | undefined,
  recall?: RecallPriority,
) {
  const peers = typeof id === "string" ? [id] : id;
  type Moment = {
    text: string;
    direct: boolean;
    segments: ProjectedHistory["segments"];
    groundedInput: ProjectedHistory["groundedInput"];
  };
  const moments: Moment[] = [];
  const together = new Set<string>();
  if (zoneId)
    for (const { line, positions } of positionedEpisodeLines(episode)) {
      const zone = positions.get("player");
      if (zone === zoneId && peers.some((peer) => zone === positions.get(peer)) && zone === line.zoneId)
        together.add(line.id);
    }
  for (const line of view.segments) {
    if (zoneId && !together.has(line.id)) continue;
    const channel = line.perceivedBy.player;
    if (
      !("text" in line) ||
      !line.text ||
      (channel !== "sight" && channel !== "words") ||
      !peers.some((peer) => line.perceivedBy[peer] === channel)
    )
      continue;
    moments.push({
      text: line.text,
      direct: peers.includes(line.speakerId) || channel === "sight",
      segments: [line],
      groundedInput: [],
    });
  }
  for (const input of view.groundedInput) {
    if (!peers.includes(input.for) || (input.channel !== "words" && input.channel !== "sight")) continue;
    const positions = episode.grounding.find((source) => source.id === input.id)?.positions;
    const inputZone = positions ? positions.player : episode.actors.find((actor) => actor.id === "player")?.zoneId;
    const peerZone = positions ? positions[input.for] : episode.actors.find((actor) => actor.id === input.for)?.zoneId;
    if (zoneId && (inputZone !== zoneId || peerZone !== zoneId)) continue;
    const matching = view.groundedInput.filter(
      (other) => other.id === input.id && other.text === input.text && other.channel === input.channel,
    );
    if (matching.some((other) => other.for === "player"))
      moments.push({ text: input.text, direct: true, segments: [], groundedInput: matching });
  }
  const ranked = moments
    .map((moment) => ({ moment, score: recall?.(moment.text, 1, zoneId ? undefined : true) ?? 0 }))
    .sort((a, b) => b.score - a.score || Number(b.moment.direct) - Number(a.moment.direct));
  const best = ranked[0];
  // An earlier meeting supplies context on its own. A topical excerpt needs its own relevance score.
  if (!best || (typeof id === "string" && !zoneId && best.score <= 0)) return;
  const { groundedInput } = best.moment;
  const segments = [...best.moment.segments];
  if (typeof id === "string" || !segments.length || !peers.includes(segments[0].speakerId))
    return { ...view, segments, groundedInput, letters: [] };
  // Keep the single witnessed lead-in. Several submissions have no reliable link to an individual answer.
  const speaker = segments[0].speakerId;
  const originalIndex = episode.segments.findIndex((line) => line.id === segments[0].id);
  const nextId = originalIndex < 0 ? undefined : episode.segments[originalIndex + 1]?.id;
  const next = view.segments.find((line) => line.id === nextId);
  if (
    best.score > 0 &&
    next?.speakerId === speaker &&
    ranked.some(({ moment, score }) => score > 0 && moment.segments[0] === next)
  )
    segments.push(next);
  const prompts = view.groundedInput.filter(
    (input) =>
      input.for === speaker &&
      input.channel === "words" &&
      view.groundedInput.some(
        (row) =>
          row.id === input.id && row.for === "player" && row.channel === input.channel && row.text === input.text,
      ),
  );
  const prompt = prompts.length === 1 ? prompts[0] : undefined;
  return {
    ...view,
    segments,
    groundedInput: prompt
      ? view.groundedInput.filter(
          (row) => row.id === prompt.id && row.channel === prompt.channel && row.text === prompt.text,
        )
      : [],
    letters: [],
  };
}

/** Automatic callbacks leave appointment terms to the calendar. Topical recall uses the original witness view. */
export function incidentalHistory<T extends { episode: AcceptedEpisode; view: ProjectedHistory }>(
  candidates: T[],
  versions: readonly ContinuityVersion[],
) {
  const appointmentUnits = new Map<string, Set<string>>();
  for (const version of versions) {
    if (version.agenda?.kind !== "offer") continue;
    for (const source of version.sources) {
      if (source.kind !== "speech" || (source.act !== "offer" && source.act !== "accept")) continue;
      const units = appointmentUnits.get(source.episodeId) ?? new Set<string>();
      units.add(source.unitId === "input" ? continuitySourceUnit(source) : source.unitId);
      appointmentUnits.set(source.episodeId, units);
    }
  }
  const incidental = candidates.map((row) => {
    const units = appointmentUnits.get(row.episode.id);
    if (!units) return row;
    const inputs = new Set(
      row.episode.grounding
        .filter((source) => source.unitId === "input" && units.has(continuitySourceUnit(source)))
        .map((source) => source.id),
    );
    return {
      ...row,
      view: {
        ...row.view,
        segments: row.view.segments.filter((line) => !units.has(line.id)),
        groundedInput: row.view.groundedInput.filter((input) => !inputs.has(input.id)),
      },
    };
  });
  return { incidental, appointmentUnits };
}

export function lastSharedEncounter(
  candidates: { episode: AcceptedEpisode; view: ProjectedHistory; index: number }[],
  current: { sceneId: string; zoneId: string; ids: readonly string[]; after: number; sharedPlaceId?: string },
  holderKeys: Set<string>,
  recall?: RecallPriority,
) {
  const exchanges = candidates.filter(
    ({ episode }) =>
      episode.sceneId && (episode.segments.length || episode.grounding.some((source) => source.unitId === "input")),
  );
  const previous = current.ids.map((id) => {
    const zones = new Map<AcceptedEpisode, { encounter?: string; end?: string }>();
    function sharedZones(episode: AcceptedEpisode) {
      let cached = zones.get(episode);
      if (cached) return cached;
      const player = episode.actors.find((actor) => actor.id === "player");
      const peer = episode.actors.find((actor) => actor.id === id);
      cached = {};
      zones.set(episode, cached);
      if (
        !player ||
        !peer ||
        ![player, peer].every((actor) => holderKeys.has(continuityHolderKey({ kind: "actor", ...actor })))
      )
        return cached;
      cached.encounter = cached.end = player.zoneId === peer.zoneId ? player.zoneId : undefined;
      for (const { positions } of positionedEpisodeLines(episode)) {
        const zone = positions.get("player");
        cached.end = zone && zone === positions.get(id) ? zone : undefined;
        if (cached.end) cached.encounter = cached.end;
      }
      return cached;
    }
    let i = exchanges.length - 1;
    while (
      i >= 0 &&
      exchanges[i].episode.sceneId === current.sceneId &&
      exchanges[i].index > current.after &&
      sharedZones(exchanges[i].episode).end === current.zoneId
    )
      i--;
    while (i >= 0 && !sharedZones(exchanges[i].episode).encounter) i--;
    if (i < 0) return [];
    const meeting = exchanges[i].episode,
      zone = sharedZones(meeting).encounter!;
    const views: ProjectedHistory[] = [];
    for (; i >= 0 && views.length < 3; i--) {
      const { episode, view } = exchanges[i];
      if (episode.sceneId !== meeting.sceneId || sharedZones(episode).encounter !== zone) break;
      const excerpt = current.sharedPlaceId ? view : witnessedMoment(episode, view, id, zone, recall);
      if (excerpt) views.push(excerpt);
    }
    return views;
  });
  // Share the budget between returning speakers, and publish each source unit once.
  const selected = new Map<string, ProjectedHistory>();
  for (let i = 0; i < 3; i++)
    for (const views of previous) {
      const view = views[i];
      if (!view) continue;
      const existing = selected.get(view.id);
      if (!existing) selected.set(view.id, view);
      else {
        for (const line of view.segments)
          if (!existing.segments.some((other) => other.id === line.id)) existing.segments.push(line);
        for (const input of view.groundedInput)
          if (!existing.groundedInput.some((other) => other.id === input.id && other.for === input.for))
            existing.groundedInput.push(input);
      }
    }
  return [...selected.values()].map((view) => {
    const original = candidates.find((row) => row.view.id === view.id)!.view;
    const lines = new Set(view.segments.map((line) => line.id));
    return {
      ...view,
      segments: original.segments.filter((line) => lines.has(line.id)),
      groundedInput: view.groundedInput.sort((a, b) => (a.range?.start ?? 0) - (b.range?.start ?? 0)),
    };
  });
}
