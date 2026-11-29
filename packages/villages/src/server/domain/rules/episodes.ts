import type { ContinuityCollection, ContinuityHolder } from "../models/continuity-model.js";
import type { AcceptedEpisode, EpisodeCollection } from "../models/episode-model.js";
import {
  descendantEpisodeBlocks,
  episodeProtectionUnits,
  episodeSourceGraph,
  episodeUnit,
  readAcceptedEpisode,
} from "../decoding/episode-codec.js";
import {
  continuityHolderKey,
  continuityProtectionUnits,
  continuitySourceUnit,
  continuityUnitBlocked,
  actorContinuityEvidence,
} from "./continuity.js";
import { episodeSpeechEvidence, episodeContextActors, episodeContextRooms } from "./episode-sources.js";
import { memoryHash, memoryRequire } from "./memory-integrity.js";
import { rankRecallText, recallTerms, type RecallRanking } from "./text-recall.js";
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
/** A disclosure retains the Repair scope of its actual origins, even when its listener changes. */
export function episodeLinkedEvidenceBlocked(
  episode: AcceptedEpisode,
  unitId: string,
  continuity: ContinuityCollection,
  history: EpisodeCollection,
) {
  return descendantEpisodeBlocks(continuity, history.records).has(episodeUnit(episode, unitId));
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
  return projectActorEpisode(episode, holder, episodeProtectionUnits(continuity, holder, history.records), (id) =>
    episodeLinkedEvidenceBlocked(episode, id, continuity, history),
  );
}

/** Directory/history reads share one protection graph for the entire actor view. */
export function actorEpisodeViews(
  history: EpisodeCollection,
  continuity: ContinuityCollection,
  holder: Extract<ContinuityHolder, { kind: "actor" }>,
) {
  const blocked = episodeProtectionUnits(continuity, holder, history.records);
  return history.records.map((episode) => ({
    episode,
    view: projectActorEpisode(episode, holder, blocked, (id) =>
      episodeLinkedEvidenceBlocked(episode, id, continuity, history),
    ),
  }));
}
function projectActorEpisode(
  episode: AcceptedEpisode,
  holder: Extract<ContinuityHolder, { kind: "actor" }>,
  blocked: Set<string>,
  linkedBlock: (unitId: string) => boolean,
) {
  if (!admitted(episode, holder)) return null;
  const input = episode.grounding.flatMap((source) => {
    if (
      source.unitId !== "input" ||
      source.kind === "context" ||
      continuityUnitBlocked(continuitySourceUnit(source), blocked)
    )
      return [];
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
    if (episode.withheldRecall?.includes(line.id) || linkedBlock(line.id)) return [];
    const withheld = protectedUnit(episode, line.id, blocked);
    if (line.kind === "narration" || withheld) {
      const sources = episode.grounding.filter(
        (source) =>
          source.unitId === line.id &&
          !continuityUnitBlocked(continuitySourceUnit(source), blocked) &&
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
    if (episode.withheldRecall?.includes(id) || protectedUnit(episode, id, blocked) || linkedBlock(id)) return [];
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
        ? episodeProtectionUnits(continuity, holder, history.records)
        : new Set<string>(),
    ]),
  );
}
function assertEpisodeScope(episode: AcceptedEpisode, history: EpisodeCollection) {
  const position = recallIndex(history.records).byId.get(episode.id);
  const owned = position === undefined ? undefined : history.records[position];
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
function projectGmEpisode(
  episode: AcceptedEpisode,
  holders: Extract<ContinuityHolder, { kind: "actor" }>[],
  protections: Map<string, Set<string>>,
  roomProtection: Set<string>,
) {
  const relevant = holders.filter((holder) => admitted(episode, holder));
  if (!relevant.length) return null;
  const blocked = relevant.map((holder) => protections.get(continuityHolderKey(holder))!);
  const referenceProtection = [
    ...episode.actors.map((actor) => ({ kind: "actor" as const, ...actor })),
    ...episodeContextActors(episode),
  ].map((holder) => protections.get(continuityHolderKey(holder))!);
  const inputProtected =
    blocked.some((units) => protectedUnit(episode, "input", units)) || protectedUnit(episode, "input", roomProtection);
  const linkedBlock = (id: string) => {
    const unit = episodeUnit(episode, id);
    return Object.entries(episode.holderDependencies ?? {}).some(
      ([key, links]) => links[id]?.length && (protections.get(key)?.has(unit) || roomProtection.has(unit)),
    );
  };
  const views = relevant.map((holder, index) => ({
    holder,
    view: projectActorEpisode(episode, holder, blocked[index], linkedBlock)!,
  }));
  const letters = episode.commandReceipts.flatMap((receipt) => {
    if (!receipt.mail) return [];
    const id = "mail:" + receipt.mail.sourceHash;
    if (
      episode.withheldRecall?.includes(id) ||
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
    gmPrivateInput: inputProtected ? { withheld: true } : { text: episode.privateInput },
    groundedInput: views.flatMap(({ holder, view }) => view.input.map((row) => ({ ...row, for: holder.id }))),
    ...(letters.length ? { letters } : {}),
    segments: episode.segments.flatMap((line) => {
      if (episode.withheldRecall?.includes(line.id) || protectedUnit(episode, line.id, roomProtection)) return [];
      const perceived = views.flatMap((row) =>
        row.view.segments
          .filter((segment) => segment.id === line.id)
          .map((segment) => ({ for: row.holder.id, text: segment.text, channel: segment.channel })),
      );
      const full = perceived.filter((row) => row.text === line.content && row.channel !== "sound-only");
      // GM-visible narration supplies context, never an implicit resident observation.
      const narrator =
        line.kind === "narration" &&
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

type RecallIndex = {
  byActor: Map<string, number[]>;
  byScene: Map<string, number[]>;
  byContext: Map<string, number[]>;
  byTerm: Map<string, number[]>;
  byId: Map<string, number>;
};
const recallIndexes = new WeakMap<AcceptedEpisode[], RecallIndex>();
const episodeTerms = new WeakMap<AcceptedEpisode, string[]>();

function recallIndex(records: AcceptedEpisode[]) {
  const cached = recallIndexes.get(records);
  if (cached) return cached;
  const result: RecallIndex = {
    byActor: new Map(),
    byScene: new Map(),
    byContext: new Map(),
    byTerm: new Map(),
    byId: new Map(),
  };
  const add = (map: Map<string, number[]>, key: string, index: number) => {
    const posting = map.get(key) ?? [];
    if (!posting.length) map.set(key, posting);
    posting.push(index);
  };
  for (const [index, episode] of records.entries()) {
    result.byId.set(episode.id, index);
    if (episode.sceneId) add(result.byScene, episode.sceneId, index);
    if (episode.room) add(result.byContext, "place:" + episode.room.placeId, index);
    for (const target of new Set(
      episode.commandReceipts.filter((row) => row.kind === "project").map((row) => row.targetId),
    ))
      add(result.byContext, "project:" + target, index);
    for (const actor of episode.actors) add(result.byActor, continuityHolderKey({ kind: "actor", ...actor }), index);
    let words = episodeTerms.get(episode);
    if (!words) {
      words = [
        ...new Set(
          recallTerms(
            [
              ...episode.grounding
                .filter((source) => source.kind !== "private" && source.kind !== "context")
                .flatMap((source) => source.perceptions.map(({ text }) => text)),
              ...episode.commandReceipts.filter(({ mail }) => mail).map(({ text }) => text),
              ...episode.segments
                .filter(({ id }) => !episode.withheldRecall?.includes(id))
                .flatMap((line) => [line.content, line.name, line.soundOnly?.text ?? ""]),
            ].join(" "),
          ),
        ),
      ];
      if (Object.isFrozen(episode)) episodeTerms.set(episode, words);
    }
    for (const word of words) add(result.byTerm, word, index);
  }
  if (Object.isFrozen(records)) recallIndexes.set(records, result);
  return result;
}

/** Stable identifiers and a bounded lexical shortlist select candidates. Scope is rechecked before scoring. */
function recallCandidates(
  records: AcceptedEpisode[],
  holders: Extract<ContinuityHolder, { kind: "actor" }>[],
  query: string,
  sceneId: string | undefined,
  linkedIds: readonly string[],
  contextIds: readonly string[],
) {
  const index = recallIndex(records);
  const result = new Set<number>();
  const applies = (position: number) => holders.some((holder) => admitted(records[position], holder));
  const add = (posting: readonly number[], limit: number) => {
    let matched = 0;
    for (let i = posting.length - 1; i >= 0 && i >= posting.length - 384 && matched < limit; i--) {
      if (!applies(posting[i])) continue;
      result.add(posting[i]);
      matched++;
    }
  };
  for (const id of linkedIds.slice(0, 32)) {
    const position = index.byId.get(id);
    if (position !== undefined && applies(position)) result.add(position);
  }
  if (sceneId) add(index.byScene.get(sceneId) ?? [], 96);
  for (const id of contextIds.slice(0, 16)) add(index.byContext.get(id) ?? [], 12);
  for (const holder of holders) add(index.byActor.get(continuityHolderKey(holder)) ?? [], 24);
  const postings = [...new Set(recallTerms(query))]
    .flatMap((term) => {
      const posting = index.byTerm.get(term);
      return posting ? [posting] : [];
    })
    .sort((a, b) => a.length - b.length)
    .slice(0, 12);
  for (const posting of postings) add(posting, 32);
  return [...result].sort((a, b) => a - b).map((index) => ({ index, episode: records[index] }));
}

/** Select complete exchanges locally; omission never means that an earlier event did not happen. */
export function selectEpisodeHistory(
  collection: EpisodeCollection,
  continuity: ContinuityCollection,
  holders: Extract<ContinuityHolder, { kind: "actor" }>[],
  query: string,
  bytes: number,
  sceneId?: string,
  linkedIds: readonly string[] = [],
  semantic?: RecallRanking["semantic"],
  contextIds: readonly string[] = [],
) {
  memoryRequire(Number.isSafeInteger(bytes) && bytes >= 0, "invalid episode context budget");
  const eligible = recallCandidates(collection.records, holders, query, sceneId, linkedIds, contextIds);
  const terms = new Set(recallTerms(query));
  const linked = new Set(linkedIds);
  const protections = gmProtections(
    collection,
    continuity,
    holders,
    eligible.flatMap(({ episode }) => [
      ...episode.actors.map((actor) => ({ kind: "actor" as const, ...actor })),
      ...episodeContextActors(episode),
    ]),
  );
  const roomProtections = new Map<string, Set<string>>();
  const candidates = eligible.flatMap(({ episode, index }) => {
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
    );
    if (!view) return [];
    return [{ index, episode, view, bytes: Buffer.byteLength(JSON.stringify(view)) }];
  });
  const prose = ({ view, episode }: (typeof candidates)[number]) => {
    const { groundedInput, segments, letters } = view;
    const witnessed = new Set(
      segments.filter(({ perceivedBy }) => Object.values(perceivedBy).includes("words")).map(({ id }) => id),
    );
    return [
      ...groundedInput
        .filter((source) => source.channel === "words" || source.channel === "sight")
        .map((source) => source.text),
      ...segments.flatMap((segment) => [
        "text" in segment ? segment.text : "",
        ...segment.projections.filter(({ channel }) => channel !== "private").map((projection) => projection.text),
      ]),
      ...(letters ?? []).map((letter) => letter.text),
      ...episode.segments.filter((line) => witnessed.has(line.id)).map((line) => line.name),
    ].join(" ");
  };
  const ranked = rankRecallText(candidates, [...terms].join(" "), prose, { semantic })
    .filter(({ score, row }) => score > 0 || linked.has(row.episode.id))
    .sort((a, b) => Number(linked.has(b.row.episode.id)) - Number(linked.has(a.row.episode.id)) || b.score - a.score)
    .map(({ row }) => row);
  if (sceneId) {
    const current = candidates.filter((row) => row.episode.sceneId === sceneId);
    const sceneWindow = appendHistoryWithin(current, bytes, (row) => row.bytes);
    const sceneIds = new Set(sceneWindow.map((row) => row.view.id));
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
      partial: sceneWindow.length < candidates.length,
      omitted: candidates.length - sceneWindow.length,
      bytes: sceneWindow.reduce((total, row) => total + row.bytes, 0),
      sceneWindow: sceneIds,
      episodes: sceneWindow.map((row) => row.view),
      recallCandidates: ranked.slice(0, 48).map((row) => row.view),
      sharedRecall: candidates
        .toReversed()
        .filter(sharedWords)
        .slice(0, 64)
        .map((row) => row.view),
    };
  }
  const shared = candidates
    .toReversed()
    .filter(({ episode }) => holders.length <= 1 || holders.filter((holder) => admitted(episode, holder)).length > 1)
    .slice(0, 2);
  const recent = candidates.slice(-2);
  const selected: typeof candidates = [];
  let used = 0;
  for (const row of [...ranked.slice(0, 2), ...shared, ...recent.toReversed(), ...ranked]) {
    if (!selected.includes(row) && used + row.bytes <= bytes) {
      selected.push(row);
      used += row.bytes;
    }
  }
  return {
    partial: selected.length < candidates.length,
    omitted: candidates.length - selected.length,
    bytes: used,
    sceneWindow: new Set<string>(),
    episodes: selected.sort((a, b) => a.index - b.index).map((row) => row.view),
  };
}
