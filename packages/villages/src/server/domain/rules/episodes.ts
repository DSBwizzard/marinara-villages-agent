import type { ContinuityCollection, ContinuityHolder } from "../models/continuity-model.js";
import type { AcceptedEpisode, EpisodeCollection } from "../models/episode-model.js";
import {
  episodeSourceGraph,
  episodeSourceGraphs,
  episodeUnit,
  readAcceptedEpisode,
} from "../decoding/episode-codec.js";
import {
  continuityHolderKey,
  continuityProtectionUnits,
  continuitySourceUnit,
  actorContinuityEvidence,
} from "./continuity.js";
import { episodeSpeechEvidence, episodeContextActors, episodeContextRooms } from "./episode-sources.js";
import { memoryHash, memoryRequire } from "./memory-integrity.js";
import { recallTerms } from "./text-recall.js";
import { sceneQuotedPassage } from "./scene-quoted-passage.js";
import type { RecallPriority } from "./recall-priority.js";
import { incidentalHistory, lastSharedEncounter } from "./shared-encounter-recall.js";
import { assertMailHistory, episodeMailEvidence } from "./mail-evidence.js";

export const emptyEpisodes = (): EpisodeCollection => ({ format: 1, revision: 0, records: [] });

/** Publication belongs to the same Village CAS as the retained writes and native receipts. */
export function appendEpisode(collection: EpisodeCollection, raw: AcceptedEpisode, seed: string): EpisodeCollection {
  const episode = readAcceptedEpisode(raw, seed);
  const prior = collection.records.find((row) => row.id === episode.id || row.operationId === episode.operationId);
  if (prior) {
    memoryRequire(memoryHash(prior) === memoryHash(episode), "accepted episode identity reused");
    return collection;
  }
  episodeSourceGraph([...collection.records, episode]);
  assertMailHistory([...collection.records, episode]);
  return { format: 1, revision: collection.revision + 1, records: [...collection.records, episode] };
}

function blockedUnits(continuity: ContinuityCollection, holder: ContinuityHolder, graph: Map<string, Set<string>>) {
  return continuityProtectionUnits(continuity, holder, graph);
}
function protectedUnit(episode: AcceptedEpisode, unitId: string, blocked: Set<string>) {
  return blocked.has(episodeUnit(episode, unitId));
}

/** Only a generated output that used a holder's protected source can transfer that protection to other holders. */
export function protectedGenerationSources(
  continuity: ContinuityCollection,
  history: EpisodeCollection,
  scope: "all" | "room" = "all",
) {
  // Room holders retain authority over shared physical records. Personal roots can protect later Room prose.
  const sources =
    scope === "all"
      ? continuity
      : {
          ...continuity,
          records: continuity.records.filter(
            (record) => !Object.values(record.heads).some(({ holder }) => holder.kind === "room"),
          ),
        };
  const protectedHolders = new Map<string, ContinuityHolder>();
  for (const record of sources.records)
    for (const [key, protection] of Object.entries(record.protection))
      if (protection.sourceUnits.length) protectedHolders.set(key, record.heads[key].holder);
  const blocked = new Set<string>();
  if (!protectedHolders.size) return blocked;
  const graphs = episodeSourceGraphs(history.records);
  const scoped = new Map(
    [...protectedHolders].map(([key, holder]) => [
      key,
      blockedUnits(sources, holder, graphs.get(key) ?? graphs.get("")!),
    ]),
  );
  for (const episode of history.records)
    for (const [key, dependencies] of Object.entries(episode.holderDependencies ?? {})) {
      const own = scoped.get(key);
      if (!own) continue;
      for (const [output, sources] of Object.entries(dependencies))
        if (sources.some((source) => own.has(source))) blocked.add(episodeUnit(episode, output));
    }
  // Once a generated output carries the protected source, later generated uses can cross further holders.
  for (const source of blocked)
    for (const graph of graphs.values()) for (const descendant of graph.get(source) ?? []) blocked.add(descendant);
  return blocked;
}
function admitted(episode: AcceptedEpisode, holder: Extract<ContinuityHolder, { kind: "actor" }>) {
  return episode.actors.some((actor) => actor.id === holder.id && actor.incarnation === holder.incarnation);
}
export function recentSharedEpisodes(
  collection: EpisodeCollection,
  holders: Extract<ContinuityHolder, { kind: "actor" }>[],
) {
  const player = holders.find((holder) => holder.id === "player");
  const pairs = player
    ? holders.filter((holder) => holder !== player).map((holder) => [player, holder])
    : holders.flatMap((holder, i) => holders.slice(i + 1).map((other) => [holder, other]));
  return [
    ...new Set(
      (pairs.length ? pairs : holders.map((holder) => [holder])).flatMap((pair) =>
        collection.records
          .filter((episode) => pair.every((holder) => admitted(episode, holder)))
          .slice(-2)
          .toReversed(),
      ),
    ),
  ];
}

/** The original input is deliberately absent; only consequential grounded excerpts can enter this view. */
export function actorEpisodeView(
  episode: AcceptedEpisode,
  continuity: ContinuityCollection,
  holder: Extract<ContinuityHolder, { kind: "actor" }>,
  history: EpisodeCollection,
) {
  assertEpisodeScope(episode, history);
  return projectActorEpisode(
    episode,
    holder,
    blockedUnits(continuity, holder, episodeSourceGraph(history.records, holder)),
  );
}

/** Directory/history reads share one protection graph for the entire actor view. */
export function actorEpisodeViews(
  history: EpisodeCollection,
  continuity: ContinuityCollection,
  holder: Extract<ContinuityHolder, { kind: "actor" }>,
) {
  const blocked = blockedUnits(continuity, holder, episodeSourceGraph(history.records, holder));
  return history.records.map((episode) => ({ episode, view: projectActorEpisode(episode, holder, blocked) }));
}
// Previously an appended player report could be recorded as public even during a
// Whisper. Keep the original transcript, but never recall that copy as evidence.
export function obsoleteWhisperReport(episode: AcceptedEpisode, line: AcceptedEpisode["segments"][number]) {
  return (
    line.kind === "narration" &&
    line.performedBy === "player" &&
    line.delivery !== "whisper" &&
    ((episode.segments.length > 1 &&
      episode.segments.every(
        (other) =>
          other.id === line.id ||
          other.delivery === "whisper" ||
          (other.kind === "whisper" && other.targetId === "player"),
      )) ||
      episode.grounding.some((source) => privateListener(episode, source)))
  );
}
function projectActorEpisode(
  episode: AcceptedEpisode,
  holder: Extract<ContinuityHolder, { kind: "actor" }>,
  blocked: Set<string>,
) {
  if (!admitted(episode, holder)) return null;
  const input = episode.grounding.flatMap((source) => {
    if (source.unitId !== "input" || source.kind === "context" || blocked.has(continuitySourceUnit(source))) return [];
    const own = source.actorId === holder.id;
    if ((source.kind === "private" || source.kind === "self") && !own) return [];
    const perception = source.perceptions.find((row) => row.actorId === holder.id);
    return perception || own
      ? [
          {
            id: source.id,
            text: perception?.text ?? source.excerpt,
            channel: perception?.channel ?? (source.kind === "speech" ? "words" : "private"),
            ...(source.range ? { range: source.range } : {}),
          },
        ]
      : [];
  });
  const segments = episode.segments.flatMap((line) => {
    if (line.narratorOnly || obsoleteWhisperReport(episode, line)) return [];
    const withheld = protectedUnit(episode, line.id, blocked);
    if (line.kind === "narration" || withheld) {
      const sources = episode.grounding.filter(
        (source) =>
          source.unitId === line.id &&
          !blocked.has(continuitySourceUnit(source)) &&
          (!(source.kind === "private" || source.kind === "self") || source.actorId === holder.id) &&
          source.perceptions.some((row) => row.actorId === holder.id),
      );
      if (sources.length)
        return sources.map((source) => {
          const perception = source.perceptions.find((row) => row.actorId === holder.id)!;
          return {
            id: line.id,
            speakerId: line.kind === "narration" ? "__venue_scene__" : line.speakerId,
            kind: line.kind,
            text: perception.text,
            channel: perception.channel,
          };
        });
      if (withheld) return [];
      if (line.soundOnly?.characterIds.includes(holder.id) || (holder.id === "player" && line.soundOnly?.player))
        return [
          {
            id: line.id,
            speakerId: "__venue_scene__",
            kind: line.kind,
            text: line.soundOnly.text,
            channel: "sound-only",
          },
        ];
      return [];
    }
    if (line.heardBy.includes(holder.id) || line.speakerId === holder.id)
      return [
        {
          id: line.id,
          speakerId: line.speakerId,
          kind: line.kind,
          text: line.content,
          channel: "words",
        },
      ];
    if (line.soundOnly?.characterIds.includes(holder.id) || (holder.id === "player" && line.soundOnly?.player))
      return [
        {
          id: line.id,
          speakerId: "__venue_scene__",
          kind: "narration",
          text: line.soundOnly!.text,
          channel: "sound-only",
        },
      ];
    return [];
  });
  const letters = episode.commandReceipts.flatMap((receipt) => {
    const mail = receipt.mail;
    if (!mail || !receipt.witnesses.includes(holder.id)) return [];
    const id = "mail:" + mail.sourceHash;
    if (protectedUnit(episode, id, blocked)) return [];
    return [{ id, fromId: mail.from.id, toId: mail.to.id, at: mail.at, text: receipt.text, channel: "words" as const }];
  });
  return { id: episode.id, sceneId: episode.sceneId, at: episode.capturedAt, input, segments, letters };
}

/** Private GM chronology is distinct from every resident's eligible evidence. */
export function gmEpisodeView(
  episode: AcceptedEpisode,
  continuity: ContinuityCollection,
  holders: Extract<ContinuityHolder, { kind: "actor" }>[],
  history: EpisodeCollection,
) {
  assertEpisodeScope(episode, history);
  return projectGmEpisode(
    episode,
    holders,
    gmProtections(history, continuity, holders, [
      ...episode.actors.map((actor) => ({ kind: "actor" as const, ...actor })),
      ...episodeContextActors(episode),
    ]),
    new Set(
      [...(episode.room ? [episode.room] : []), ...episodeContextRooms(episode)].flatMap((room) => [
        ...blockedUnits(continuity, room, episodeSourceGraph(history.records, room)),
      ]),
    ),
    protectedGenerationSources(continuity, history),
  );
}
function gmProtections(
  history: EpisodeCollection,
  continuity: ContinuityCollection,
  holders: Extract<ContinuityHolder, { kind: "actor" }>[],
  references: Extract<ContinuityHolder, { kind: "actor" }>[],
) {
  const keys = new Set(continuity.records.flatMap((record) => Object.keys(record.protection))),
    actual = new Set(holders.map(continuityHolderKey));
  const scopes = new Map([...holders, ...references].map((holder) => [continuityHolderKey(holder), holder]));
  return new Map(
    [...scopes].map(([key, holder]) => [
      key,
      actual.has(key) || keys.has(key)
        ? blockedUnits(continuity, holder, episodeSourceGraph(history.records, holder))
        : new Set<string>(),
    ]),
  );
}
function assertEpisodeScope(episode: AcceptedEpisode, history: EpisodeCollection) {
  const owned = history.records.find((row) => row.id === episode.id);
  memoryRequire(
    owned && (owned === episode || memoryHash(owned) === memoryHash(episode)),
    "episode is outside the supplied history scope",
  );
}

export function recallEpisodeSpeech(
  episode: AcceptedEpisode,
  lineId: string,
  continuity: ContinuityCollection,
  holder: Extract<ContinuityHolder, { kind: "actor" }>,
  history: EpisodeCollection,
) {
  const view = actorEpisodeView(episode, continuity, holder, history);
  const source = episodeSpeechEvidence(episode, lineId);
  if (!source || !view?.segments.some((line) => line.id === lineId)) return;
  const projected = actorContinuityEvidence(source, holder.id);
  return view.segments.some(
    (line) =>
      line.id === lineId && line.text === projected.excerpt && line.channel === projected.perceptions[0]?.channel,
  )
    ? projected
    : undefined;
}

export function recallEpisodeMail(
  episode: AcceptedEpisode,
  unitId: string,
  continuity: ContinuityCollection,
  holder: Extract<ContinuityHolder, { kind: "actor" }>,
  history: EpisodeCollection,
) {
  const view = actorEpisodeView(episode, continuity, holder, history),
    source = episodeMailEvidence(episode, unitId);
  return source && view?.letters.some((letter) => letter.id === unitId)
    ? actorContinuityEvidence(source, holder.id)
    : undefined;
}
// Early portrait exchanges could consist solely of a visible nod. Protect
// a reply-only, one-recipient input independently of how the GM answered.
export function privateListener(episode: AcceptedEpisode, source: AcceptedEpisode["grounding"][number]) {
  if (source.unitId !== "input" || source.kind !== "speech" || source.actorId !== "player") return;
  const id = source.perceptions.length === 1 ? source.perceptions[0].actorId : undefined;
  if (!id || id === "player") return;
  if (
    episode.inputForReplyOnly ||
    (episode.segments.length &&
      episode.segments.every((line) => line.kind === "whisper" && line.speakerId === id && line.targetId === "player"))
  )
    return id;
}

function projectGmEpisode(
  episode: AcceptedEpisode,
  holders: Extract<ContinuityHolder, { kind: "actor" }>[],
  protections: Map<string, Set<string>>,
  roomProtection: Set<string>,
  generationProtection: Set<string>,
) {
  const relevant = holders.filter((holder) => admitted(episode, holder));
  if (!relevant.length) return null;
  // Mail and background work share this projection. A player's copy must
  // never carry a private exchange into another resident's context.
  const privateLine = (line: AcceptedEpisode["segments"][number]) =>
    line.kind === "whisper" || line.delivery === "whisper";
  const sharedByHolders = (line: AcceptedEpisode["segments"][number]) =>
    relevant.length === holders.length &&
    relevant.every((actor) => line.heardBy.includes(actor.id)) &&
    relevant.some((actor) => actor.id !== "player");
  if (episode.segments.length && episode.segments.every(privateLine) && !episode.segments.every(sharedByHolders))
    return null;
  const privateInputs = new Set(
    episode.grounding.flatMap((source) => {
      const listener = privateListener(episode, source);
      if (!listener) return [];
      return relevant.length === holders.length &&
        relevant.some((actor) => actor.id === listener) &&
        relevant.every((actor) => actor.id === listener || actor.id === "player")
        ? []
        : [source.id];
    }),
  );
  const blocked = relevant.map((holder) => protections.get(continuityHolderKey(holder))!);
  const referenceHolders = [
    ...episode.actors.map((actor) => ({ kind: "actor" as const, ...actor })),
    ...episodeContextActors(episode),
  ];
  const referenceProtection = referenceHolders.map((holder) => protections.get(continuityHolderKey(holder))!);
  const inputProtected =
    blocked.some((units) => protectedUnit(episode, "input", units)) || protectedUnit(episode, "input", roomProtection);
  const views = relevant.map((holder, index) => ({
    holder,
    view: projectActorEpisode(episode, holder, blocked[index])!,
  }));
  const letters = episode.commandReceipts.flatMap((receipt) => {
    if (!receipt.mail) return [];
    const id = "mail:" + receipt.mail.sourceHash;
    if (
      protectedUnit(episode, id, generationProtection) ||
      protectedUnit(episode, id, roomProtection) ||
      referenceProtection.some((units) => protectedUnit(episode, id, units))
    )
      return [];
    const knownBy = views
      .filter((row) => row.view.letters.some((letter) => letter.id === id))
      .map((row) => row.holder.id);
    return knownBy.length
      ? [
          {
            id,
            fromId: receipt.mail.from.id,
            toId: receipt.mail.to.id,
            at: receipt.mail.at,
            text: receipt.text,
            knownBy,
          },
        ]
      : [];
  });
  if (episode.commandReceipts.some((receipt) => receipt.mail) && !letters.length) return null;
  const view = {
    id: episode.id,
    sceneId: episode.sceneId,
    at: episode.capturedAt,
    gmPrivateInput:
      inputProtected || privateInputs.size || episode.inputForReplyOnly
        ? { withheld: true }
        : { text: episode.privateInput },
    groundedInput: views.flatMap(({ holder, view }) =>
      view.input.filter((row) => !privateInputs.has(row.id)).map((row) => ({ ...row, for: holder.id })),
    ),
    ...(letters.length ? { letters } : {}),
    segments: episode.segments.flatMap((line) => {
      // An impression remains in playback. Only independently sourced character knowledge carries forward.
      if (line.narratorOnly || obsoleteWhisperReport(episode, line) || (privateLine(line) && !sharedByHolders(line)))
        return [];
      if (protectedUnit(episode, line.id, roomProtection) || protectedUnit(episode, line.id, generationProtection))
        return [];
      const perceived = views.flatMap((row) =>
        row.view.segments
          .filter((segment) => segment.id === line.id)
          .map((segment) => ({ for: row.holder.id, text: segment.text, channel: segment.channel })),
      );
      const full = perceived.filter((row) => row.text === line.content && row.channel !== "sound-only");
      // GM-visible narration supplies context, never an implicit resident observation.
      const narrator =
        line.kind === "narration" &&
        !privateLine(line) &&
        !line.contactHidden &&
        !protectedUnit(episode, line.id, roomProtection) &&
        !blocked.some((units) => protectedUnit(episode, line.id, units)) &&
        !referenceProtection.some((units) => protectedUnit(episode, line.id, units));
      if (!perceived.length && !narrator) return [];
      return [
        {
          id: line.id,
          speakerId: full.length || narrator ? line.speakerId : "__venue_scene__",
          kind: line.kind,
          ...(full.length ? { text: line.content } : narrator ? { gmOnlyText: line.content } : {}),
          perceivedBy: Object.fromEntries(full.map((row) => [row.for, row.channel])),
          projections: perceived.filter((row) => !full.includes(row)),
        },
      ];
    }),
  };
  return (!inputProtected && episode.privateInput.length > 0) ||
    view.groundedInput.length ||
    view.segments.length ||
    letters.length
    ? view
    : null;
}

/** Replay whole-exchange boundaries so ordinary growth never changes the head of a fitting transcript. */
export function appendHistoryWithin<T>(rows: readonly T[], budget: number, weight: (row: T) => number): T[] {
  let window: T[] = [],
    used = 0,
    previousSize = 0;
  for (const row of rows) {
    const size = weight(row);
    if (size > budget) continue;
    if (used + size > budget) {
      const overlap = previousSize + size <= budget;
      window = overlap ? window.slice(-1) : [];
      used = overlap ? previousSize : 0;
    }
    window.push(row);
    used += size;
    previousSize = size;
  }
  return window;
}

/** Keep one continuous chronological stretch. An oversized row is a boundary. */
export function historySuffixStart<T>(rows: readonly T[], budget: number, weight: (row: T) => number): number {
  let start = rows.length;
  while (start > 0) {
    const size = weight(rows[start - 1]);
    if (size > budget) break;
    budget -= size;
    start--;
  }
  return start;
}

/** Start on a stable boundary when it preserves the three most recent fitting rows. */
export function historyPressureBoundary<T>(
  rows: readonly T[],
  firstFit: number,
  ordinal: (row: T) => number | undefined,
): number {
  if (!firstFit) return firstFit;
  // Long replies can consume several older rows per Send. Prefer a wider boundary
  // only when an entire block of eight recent exchanges will still fit.
  for (const size of [8, 4]) {
    const last = Math.min(firstFit + size - 1, rows.length - (size === 8 ? 8 : 3));
    for (let start = firstFit; start <= last; start++) {
      const position = ordinal(rows[start]);
      if (position !== undefined && position % size === 0) return start;
    }
  }
  return firstFit;
}

export type InvitationRecall =
  | { id: string; incarnation: string; activity: string; at: string }
  | { contacts: ReadonlyMap<string, string>; at: string };

/** Select complete exchanges locally; an earlier callback can use a witnessed excerpt. */
export function selectEpisodeHistory(
  collection: EpisodeCollection,
  continuity: ContinuityCollection,
  holders: Extract<ContinuityHolder, { kind: "actor" }>[],
  query: string | InvitationRecall | { at: string; correspondence: true },
  bytes: number,
  sceneId?: string,
  recall?: RecallPriority,
  present?: {
    zoneId: string;
    ids: readonly string[];
    alone?: boolean;
    conversationThrough?: string;
    sharedRoom?: boolean;
    whisperPlayer?: string;
  },
  sceneSpeakers?: ReadonlySet<string>,
  sceneContextWindow?: number | null,
) {
  memoryRequire(Number.isSafeInteger(bytes) && bytes >= 0, "invalid episode context budget");
  const holderKeys = new Set(holders.map(continuityHolderKey));
  const after = sceneId
    ? collection.records.findLastIndex((episode) => {
        if (episode.sceneId !== sceneId) return false;
        if (episode.id === present?.conversationThrough) return true;
        if (!present?.alone) return false;
        const player = episode.actors.find((actor) => actor.id === "player");
        return (
          episode.actors.some((actor) => actor.id !== "player" && actor.zoneId === player?.zoneId) ||
          episode.segments.some((line) => line.kind === "dialogue" && line.heardBy.includes("player")) ||
          episode.grounding.some(
            (source) =>
              source.kind === "speech" &&
              source.unitId === "input" &&
              source.perceptions?.some((p) => p.actorId !== "player" && p.channel === "words"),
          )
        );
      })
    : -1;
  const eligible = collection.records.flatMap((episode, index) =>
    episode.actors.some((actor) => holderKeys.has(continuityHolderKey({ kind: "actor", ...actor })))
      ? [{ episode, index }]
      : [],
  );
  const protections = gmProtections(
    collection,
    continuity,
    holders,
    eligible.flatMap(({ episode }) => [
      ...episode.actors.map((actor) => ({ kind: "actor" as const, ...actor })),
      ...episodeContextActors(episode),
    ]),
  );
  const generationProtection = protectedGenerationSources(continuity, collection);
  const roomProtections = new Map<string, Set<string>>();
  const heardPlayerSpeech = new Set<string>();
  const candidates = eligible.flatMap(({ episode, index }) => {
    if (typeof query !== "string" && (episode.capturedAt > query.at || episode.acceptedAt > query.at)) return [];
    const view = projectGmEpisode(
      episode,
      holders,
      protections,
      new Set(
        [...(episode.room ? [episode.room] : []), ...episodeContextRooms(episode)].flatMap((room) => {
          const key = continuityHolderKey(room);
          let blocked = roomProtections.get(key);
          if (!blocked) {
            blocked = blockedUnits(continuity, room, episodeSourceGraph(collection.records, room));
            roomProtections.set(key, blocked);
          }
          return [...blocked];
        }),
      ),
      generationProtection,
    );
    if (!view) return [];
    if (typeof query !== "string") {
      view.segments = view.segments.filter((line) => !("gmOnlyText" in line));
      if (!view.segments.length && !view.groundedInput.length && !view.letters?.length) return [];
    }
    let priorWhisper = false;
    if (sceneSpeakers) {
      // Only a private follow-up uses the recipient's view of a whisper. The
      // player's own copy of an answer must not reach another portrait or a Room.
      const listener =
        present?.whisperPlayer &&
        holders.length === 1 &&
        episode.actors.some((actor) => actor.id === "player" && actor.incarnation === present.whisperPlayer)
          ? holders[0].id
          : undefined;
      view.segments = view.segments.filter((row) => {
        const line = episode.segments.find((item) => item.id === row.id);
        if (row.kind !== "whisper" && line?.delivery !== "whisper") return true;
        if (line?.kind === "narration")
          return !!listener && line.targetId === listener && row.perceivedBy[listener] === "sight";
        return (
          !!listener &&
          row.speakerId === listener &&
          line?.targetId === "player" &&
          row.perceivedBy[listener] === "words"
        );
      });
      const heard = new Set(
        view.groundedInput
          .filter((row) => row.channel === "words" && row.for !== "player" && sceneSpeakers.has(row.for))
          .map((row) => row.id),
      );
      const unheard = new Set<string>();
      for (const source of episode.grounding) {
        if (source.unitId !== "input" || source.kind !== "speech") continue;
        const privateInput = privateListener(episode, source);
        if (heard.has(source.id) && (!privateInput || listener === privateInput)) {
          heardPlayerSpeech.add(continuitySourceUnit(source));
          if (privateInput) priorWhisper = true;
        } else unheard.add(source.id);
      }
      view.groundedInput = view.groundedInput.filter((row) => !unheard.has(row.id));
      if (!view.segments.length && !view.groundedInput.length && !view.letters?.length) return [];
    }
    const prose =
      recall &&
      [
        ...view.groundedInput
          .filter(({ channel }) => channel === "words" || channel === "sight")
          .map(({ text }) => text),
        ...view.segments.flatMap((segment) => [
          "text" in segment ? segment.text : "",
          ...segment.projections.filter(({ channel }) => channel !== "private").map(({ text }) => text),
        ]),
        ...(view.letters ?? []).map(({ text }) => text),
      ]
        .filter(Boolean)
        .join("\n");
    return [
      {
        index,
        episode,
        view,
        priorWhisper,
        bytes: !sceneId || episode.sceneId === sceneId ? Buffer.byteLength(JSON.stringify(view)) : 0,
        score: prose ? (recall?.(prose, episode.sceneId === sceneId && index > after ? 3 : 1) ?? 0) : 0,
      },
    ];
  });
  if (sceneId) {
    const incidental = incidentalHistory(candidates, continuity.versions);
    // The live conversation belongs to this Scene and ends on a recorded
    // separation. A familiar room or the same audience cannot reopen it.
    const current = candidates.filter(({ episode, index }) => episode.sceneId === sceneId && index > after);
    const ordinal =
      present?.sharedRoom || present?.whisperPlayer
        ? new Map(current.map(({ view }, index) => [view.id, index]))
        : new Map(
            collection.records
              .slice(after + 1)
              .filter((episode) => episode.sceneId === sceneId)
              .map((episode, index) => [episode.id, index]),
          );
    const firstFit = sceneContextWindow === null ? historySuffixStart(current, bytes, (row) => row.bytes) : 0;
    const sceneWindow =
      sceneContextWindow === undefined
        ? appendHistoryWithin(current, bytes, (row) => row.bytes)
        : current.slice(
            sceneContextWindow === null
              ? historyPressureBoundary(current, firstFit, (row) => ordinal.get(row.view.id))
              : 0,
          );
    const sceneIds = new Set(sceneWindow.map((row) => row.view.id));
    const recalled = candidates.filter(({ score }) => score > 0).sort((a, b) => b.score - a.score || b.index - a.index);
    const sharedWords = ({ view }: (typeof candidates)[number]) =>
      view.segments.some(
        ({ perceivedBy }) =>
          perceivedBy.player === "words" &&
          Object.entries(perceivedBy).some(([id, channel]) => id !== "player" && channel === "words"),
      ) ||
      view.letters?.some(({ knownBy }) => knownBy.includes("player") && knownBy.some((id) => id !== "player")) ||
      view.groundedInput.some(
        (row) =>
          row.for !== "player" &&
          row.channel === "words" &&
          view.groundedInput.some(
            (other) => other.for === "player" && other.id === row.id && other.channel === "words",
          ),
      );

    return {
      // A witnessed contribution need not have produced a private reaction.
      correspondence:
        present?.sharedRoom && holders.length === 2
          ? candidates.filter(({ view }) => view.letters?.length).map(({ episode, view }) => ({ episode, view }))
          : [],
      sceneSources: new Map(incidental.filter(({ episode }) => episode.sceneId).map(({ view }) => [view.id, view])),
      whisperRecall: candidates
        .filter(({ priorWhisper, view }) => priorWhisper && !sceneIds.has(view.id))
        .map(({ view }) => view),
      incidentalSharedRecall: incidental
        .toReversed()
        .filter(sharedWords)
        .map((row) => row.view),
      encounterRecall:
        present?.ids.length && !present.sharedRoom
          ? lastSharedEncounter(incidental, { sceneId, ...present, after }, holderKeys, recall)
          : [],
      heardPlayerSpeech,
      partial: sceneWindow.length < candidates.length,
      omitted: candidates.length - sceneWindow.length,
      bytes: sceneWindow.reduce((total, row) => total + row.bytes, 0),
      sceneWindow: sceneIds,
      episodes: sceneWindow.map((row) => row.view),
      ordinal,
      recallCandidates: recalled.map((row) => row.view),
      sharedRecall: candidates
        .toReversed()
        .filter(sharedWords)
        .map((row) => row.view),
    };
  }
  const shared = recentSharedEpisodes(collection, holders)
    .map((episode) => candidates.find((row) => row.episode.id === episode.id))
    .filter((row) => row !== undefined)
    .sort((a, b) => b.index - a.index);
  const recent = candidates.slice(-2),
    rest = candidates.slice(0, -2).sort((a, b) => b.score - a.score || b.index - a.index);
  // A pending invitation identifies the sender, never an additional witness.
  // Preserve their intervening words so an old offer cannot skip a later qualification.
  const sender = new Set<(typeof candidates)[number]>();
  const priority: typeof candidates = [];
  const requiresLatest = new Map<(typeof candidates)[number], typeof candidates>();
  if (typeof query !== "string" && holders.length === 1 && "contacts" in query) {
    // A run of private actions can crowd out every conversation with a less
    // frequent companion. Keep recent context, then cover different speakers.
    priority.push(...recent.toReversed());
    const listener = holders[0]!.id;
    const latest = new Map<string, (typeof candidates)[number]>();
    for (const row of candidates.toReversed()) {
      for (const line of row.view.segments) {
        const id = line.speakerId;
        if (
          line.kind !== "dialogue" ||
          !id ||
          id === listener ||
          line.perceivedBy[listener] !== "words" ||
          !row.episode.actors.some((a) => a.id === id && a.incarnation === query.contacts.get(id))
        )
          continue;
        const last = latest.get(id);
        latest.set(id, row);
        if (last) {
          if (last !== row) {
            const required = requiresLatest.get(row) ?? [];
            if (!required.includes(last)) required.push(last);
            requiresLatest.set(row, required);
          }
          continue;
        }
        priority.push(row);
      }
    }
  } else if (typeof query !== "string" && holders.length === 1 && "activity" in query) {
    const terms = new Set(recallTerms(query.activity).filter((word) => word.length > 1));
    let matched = false;
    for (const row of candidates.toReversed()) {
      if (!row.episode.actors.some((a) => a.id === query.id && a.incarnation === query.incarnation)) continue;
      const speech = row.view.segments.filter(
        (s) => s.kind === "dialogue" && s.speakerId === query.id && s.perceivedBy[holders[0]!.id] === "words",
      );
      if (!speech.length) continue;
      sender.add(row);
      if (matched) continue;
      priority.push(row);
      matched = speech.some(
        (s) =>
          "text" in s &&
          !sceneQuotedPassage(s.text) &&
          new Set(recallTerms(s.text).filter((word) => terms.has(word))).size >= 2,
      );
    }
    if (!matched) priority.splice(1);
    priority.unshift(...recent.slice(-1));
  }
  const selected: typeof candidates = [];
  let used = 0,
    senderFull = false;
  for (const row of [...priority, ...shared, ...recent.toReversed(), ...rest]) {
    if (selected.includes(row) || (senderFull && sender.has(row))) continue;
    // An oversized correction must not leave the old words looking current.
    if (requiresLatest.get(row)?.some((latest) => !selected.includes(latest))) continue;
    if (used + row.bytes > bytes) {
      if (sender.has(row)) senderFull = true;
      continue;
    }
    selected.push(row);
    used += row.bytes;
  }
  return {
    heardPlayerSpeech,
    partial: selected.length < candidates.length,
    omitted: candidates.length - selected.length,
    bytes: used,
    sceneWindow: new Set<string>(),
    episodes: selected.sort((a, b) => a.index - b.index).map((row) => row.view),
  };
}
