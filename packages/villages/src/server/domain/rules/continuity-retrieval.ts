import { authoredClaims, relevantAuthoredHead } from "./authored-relationships.js";
import type {
  ContinuityCollection,
  ContinuityEvidence,
  ContinuityHolder,
  ContinuityTarget,
  ContinuityVersion,
  ContinuityView,
} from "../models/continuity-model.js";
import type { EpisodeCollection } from "../models/episode-model.js";
import { episodeSourceGraph } from "../decoding/episode-codec.js";
import {
  completeObservedMeaning,
  observedMemorySources,
  continuityHolderKey,
  continuitySourceUnit,
  continuityGuidesHolder,
  isNpcMotiveFacet,
  npcMemoryClass,
  witnessedMemoryText,
  continuityProtectionUnits,
  continuityViews,
  continuityVersionUnit,
  latestPerspectives,
  isDirectionalPerspective,
  relationshipKey,
} from "./continuity.js";
import { memoryHash, memoryRequire } from "./memory-integrity.js";
import type { RecallPriority } from "./recall-priority.js";
import { recallTerms } from "./text-recall.js";
import { protectedGenerationSources, recentSharedEpisodes } from "./episodes.js";

export function rankRecallText<T>(rows: T[], query: string, prose: (row: T) => string) {
  const terms = new Set(recallTerms(query)),
    frequencies = new Map<string, number>();
  const documents = rows.map((row, index) => {
    const tokens = recallTerms(prose(row)),
      counts = new Map<string, number>();
    for (const term of tokens) counts.set(term, (counts.get(term) ?? 0) + 1);
    for (const term of counts.keys()) frequencies.set(term, (frequencies.get(term) ?? 0) + 1);
    return { row, index, counts, length: tokens.length, score: 0, specificity: 0, uniqueMatch: false };
  });
  const average = documents.reduce((sum, row) => sum + row.length, 0) / Math.max(1, rows.length);
  for (const row of documents) {
    // Rare words help allocate a cold search slot. They are not evidence of a match.
    for (const term of row.counts.keys()) row.specificity += 1 / frequencies.get(term)!;
    row.specificity /= Math.max(1, row.counts.size);
    for (const term of terms) {
      const frequency = row.counts.get(term) ?? 0,
        count = frequencies.get(term) ?? 0;
      if (frequency && count === 1 && term.length > 1) row.uniqueMatch = true;
      if (frequency)
        row.score +=
          (Math.log(1 + (rows.length - count + 0.5) / (count + 0.5)) * frequency * 2.2) /
          (frequency + 1.2 * (0.25 + (0.75 * row.length) / Math.max(1, average)));
    }
  }
  return documents.sort((a, b) => b.score - a.score || b.index - a.index);
}

/** A private reflection can accompany a witnessed trigger. It cannot
 * stand in for the subject's words or deed, or testify to their meaning. */
export function supportedSceneReaction(view: ContinuityView, witnessed: (unit: string) => boolean) {
  const { version } = view;
  const events = version.sources.filter((s) => s.kind !== "self");
  const subject = version.about[0]?.id;
  return events.length > 0 && events.every((s) => s.actorId === subject && witnessed(continuitySourceUnit(s)));
}

// The Episode that saved the reaction owns it. Citation order is supplied by
// the writer and can begin with a historical exchange or a self reflection.
export function sceneReactionEpisodes(views: ContinuityView[], episodes: EpisodeCollection) {
  const reactions = new Set(
    views.filter((v) => v.version.relationship && !v.repaired && !v.version.administrative).map((v) => v.version.id),
  );
  const result = new Map<string, string>();
  if (reactions.size)
    for (const episode of episodes.records) {
      if (!episode.sceneId) continue;
      for (const id of episode.continuityVersionIds) if (reactions.has(id)) result.set(id, episode.id);
    }
  return result;
}

// Some older saves copied a speaker's words into the listener's view.
export function copiedSpeech({ version, repaired }: ContinuityView) {
  return (
    !!version.relationship &&
    !repaired &&
    !version.administrative &&
    version.sources.every((s) => s.kind === "self" || (s.kind === "speech" && s.actorId === version.about[0]?.id)) &&
    version.text === witnessedMemoryText(version.sources)
  );
}

/** Current attitude is private GM context for its owner, not a source of in-world knowledge. */
export function relationshipAttitudes(
  collection: ContinuityCollection,
  actors: Extract<ContinuityHolder, { kind: "actor" }>[],
  views: ContinuityView[],
  provenance: Record<string, string[]>,
  episodes: EpisodeCollection,
  historical: Record<string, ContinuityEvidence>,
  owners = actors,
  sharedDialogue = false,
) {
  const byId = sharedDialogue ? new Map(episodes.records.map((episode) => [episode.id, episode])) : undefined;
  const witnesses = new Map<string, Set<string>>();
  for (const proof of Object.values(historical)) {
    if (proof.kind !== "speech" && proof.kind !== "observation") continue;
    // Joint resident meetings render only their own shared dialogue.
    // No gesture or private line may reach them through a reaction.
    if (
      byId &&
      (proof.kind !== "speech" ||
        !byId
          .get(proof.episodeId)
          ?.segments.some(
            (line) =>
              line.id === proof.unitId &&
              line.kind === "dialogue" &&
              line.speakerId === proof.actorId &&
              line.content === proof.excerpt,
          ))
    )
      continue;
    const unit = continuitySourceUnit(proof);
    const heard = witnesses.get(unit) ?? new Set<string>();
    for (const p of proof.perceptions)
      if ((p.channel === "words" || p.channel === "sight") && p.text === proof.excerpt) heard.add(p.actorId);
    witnesses.set(unit, heard);
  }
  const reactions = sceneReactionEpisodes(views, episodes);
  return relationshipViews(
    collection,
    actors,
    views.filter((v) => !copiedSpeech(v)),
    owners,
  ).flatMap(({ owner, view, ...row }) => {
    if (view) {
      if (
        reactions.has(view.version.id) &&
        !supportedSceneReaction(view, (unit) => {
          const heard = witnesses.get(unit);
          return sharedDialogue ? actors.every((actor) => heard?.has(actor.id)) : !!heard?.has(owner.id);
        })
      )
        return [];
      const units = (provenance[continuityHolderKey(owner)] ??= []);
      const unit = continuityVersionUnit(view.version.id);
      if (!units.includes(unit)) units.push(unit);
    }
    return [row];
  });
}

/** Retain the exact eligible head until each consumer has bound its own evidence. */
export function relationshipViews(
  collection: ContinuityCollection,
  actors: Extract<ContinuityHolder, { kind: "actor" }>[],
  views: ContinuityView[],
  owners = actors,
) {
  const perspectives = latestPerspectives(collection);
  const eligible = new Map(views.map((v) => [v.version.id, v]));
  return owners
    .filter((owner) => owner.id !== "player")
    .flatMap((owner) =>
      actors.flatMap((subject) => {
        if (owner.id === subject.id) return [];
        const key = relationshipKey(owner, subject);
        const current = perspectives.get(key);
        if (!current?.text || (current.id && !eligible.has(current.id))) return [];
        return [
          {
            for: owner.id,
            about: subject.id,
            perspective: current.text,
            owner,
            view: current.id ? eligible.get(current.id) : undefined,
          },
        ];
      }),
    )
    .sort((a, b) => Number(b.about === "player") - Number(a.about === "player"))
    .slice(0, 16);
}

function targets(views: ContinuityView[]): ContinuityTarget[] {
  const result = new Map<string, ContinuityTarget>();
  for (const view of views) {
    const target = result.get(view.id) ?? { id: view.id, recordRevision: view.recordRevision, heads: {} };
    target.heads[continuityHolderKey(view.holder)] = view.headRevision;
    result.set(view.id, target);
  }
  return [...result.values()];
}
const roomEntry = (view: ContinuityView) => ({
  id: view.id,
  text: view.version.text,
  ...(view.version.room?.inscription ? { readable: true } : {}),
  ...(view.version.room?.visibility === "concealed" ? { concealed: true, knownBy: view.roomKnownBy ?? [] } : {}),
  ...(view.version.room?.expiresAt ? { expiresAt: view.version.room.expiresAt } : {}),
});

type RoomState = Pick<import("../models/world.js").VillageState, "continuity" | "episodes" | "narrative">;

// Follow consecutive receipts back from the live condition. A later edit to a
// Room entry is its own observation, even if it uses the same words.
export function partialRepairRoots(
  episodes: EpisodeCollection,
  room: Extract<ContinuityHolder, { kind: "room" }>,
  offer: { id: string; revision: number; entries: string[] },
  views: ContinuityView[],
  finished = false,
) {
  const versions = new Map(
    views
      .filter((v) => !v.repaired && v.version.room?.visibility === "observable" && !v.version.room.expiresAt)
      .map((v) => [v.id, v.version.id]),
  );
  const done = new Set<string>();
  let revision = offer.revision,
    finalEpisode: string | undefined;
  for (let i = episodes.records.length - 1; i >= 0 && revision > 1; i--) {
    const episode = episodes.records[i];
    if (episode.room?.placeId !== room.placeId || episode.room.zoneId !== room.zoneId) continue;
    for (const receipt of episode.commandReceipts.toReversed()) {
      if (receipt.kind !== "condition-repair" || receipt.targetId !== offer.id) continue;
      if (finished && !finalEpisode) {
        // Editing the remedy after completion advances the condition without
        // changing what the final visit replaced. Active work still needs an exact match.
        if (receipt.partialRepair || receipt.revision > revision) return done;
        revision = receipt.revision;
        finalEpisode = episode.id;
      } else {
        if (!receipt.partialRepair || receipt.revision !== revision) return done;
        const part = receipt.repairEntries?.[0];
        if (
          episode.id !== finalEpisode &&
          part &&
          offer.entries.includes(part) &&
          episode.continuityVersionIds.includes(versions.get(part) ?? "")
        )
          done.add(part);
      }
      revision--;
    }
  }
  return done;
}

export function currentRoomViews(
  { continuity: collection, episodes, narrative }: RoomState,
  holder: Extract<ContinuityHolder, { kind: "room" }>,
  at: string,
) {
  const key = continuityHolderKey(holder);
  if (!collection.records.some((record) => record.heads[key])) return [];
  const blocked = collection.records.some((record) => record.protection[key]?.sourceUnits.length)
    ? continuityProtectionUnits(collection, holder, episodeSourceGraph(episodes.records, holder))
    : new Set<string>();
  const current = continuityViews(collection, holder, at, blocked);
  // Earlier stages still belong to their Episodes. The final visit owns
  // today's description of this job. Reopening it restores all its targets.
  const earlier = new Set<string>();
  for (const condition of narrative?.conditions ?? []) {
    const entries = condition.repairEntries;
    if (
      !condition.clearedAt ||
      !entries ||
      entries.length < 2 ||
      condition.venueId !== holder.placeId ||
      condition.zoneId !== holder.zoneId
    )
      continue;
    for (const id of partialRepairRoots(episodes, holder, { ...condition, entries }, current, true)) earlier.add(id);
  }
  return current.filter((v) => !earlier.has(v.id)).sort((a, b) => a.version.room!.order - b.version.room!.order);
}

export function roomParagraphs(text: string): string[] {
  return text.split(/\r?\n(?:[^\S\r\n]*\r?\n)+/u).filter((paragraph) => paragraph.trim());
}

export function generationRoomViews(state: RoomState, holder: Extract<ContinuityHolder, { kind: "room" }>, at: string) {
  const protectedSources = protectedGenerationSources(state.continuity, state.episodes, "room");
  return currentRoomViews(state, holder, at).filter(
    ({ version }) => !protectedSources.has(continuityVersionUnit(version.id)),
  );
}

/** A solo slot fits one current writing the scheduled Villager has never read in this form. */
export function unreadRoomWriting(
  state: Pick<import("../models/world.js").VillageState, "continuity" | "episodes" | "processedActionIds" | "seed">,
  room: Extract<ContinuityHolder, { kind: "room" }>,
  reader: { id: string; incarnation: string },
  at: string,
) {
  const all = generationRoomViews(state, room, at);
  const current = all.filter((view) => view.version.room?.inscription);
  if (!current.length) return;
  const readVersions = new Set(
    state.episodes.records
      .filter((ep) => ep.actors.some((a) => a.id === reader.id && a.incarnation === reader.incarnation))
      .flatMap((ep) =>
        ep.commandReceipts.flatMap((r) => (r.targetId === reader.id && r.reading ? [r.reading.versionId] : [])),
      ),
  );
  const settled = new Set(
    state.episodes.records.flatMap((episode) => (episode.opportunity ? [episode.opportunity.id] : [])),
  );
  const known = new Set(
    state.continuity.versions.filter((v) => readVersions.has(v.id)).map((v) => memoryHash(v.room?.inscription)),
  );
  for (const view of current) {
    const writing = view.version.room!.inscription;
    if (known.has(memoryHash(writing))) continue;
    const opportunityId =
      "discovery-" + memoryHash([state.seed, reader.id, reader.incarnation, view.id, writing]).slice(0, 32);
    if (!settled.has(opportunityId) && !state.processedActionIds.includes(opportunityId))
      return {
        id: view.id,
        opportunityId,
        supplied: targets([view]),
        packet: { total: all.length, partial: all.length > 1, entries: [roomEntry(view)] },
      };
  }
}

/** Resolve the current physical writing only when its exact fitted Room entry is still available. */
export function roomReadingReceipt(
  state: RoomState,
  holder: Extract<ContinuityHolder, { kind: "room" }>,
  supplied: ContinuityTarget[],
  read: {
    id: string;
    reader: string;
    entry: string;
    line: import("../models/scene-model.js").VenueLine;
    sources: import("../models/continuity-model.js").ContinuityEvidence[];
    at: string;
  },
) {
  const { id, reader, entry, line, sources, at } = read;
  const [seen] = sources;
  memoryRequire(
    line.kind === "narration" &&
      line.performedBy === reader &&
      line.zoneId === holder.zoneId &&
      sources.length === 1 &&
      seen.unitId === line.id &&
      seen.kind === "observation" &&
      seen.positions?.[reader] === holder.zoneId &&
      seen.perceptions.some((person) => person.actorId === reader && person.channel === "sight"),
    "reading needs its local performer and observed action",
  );
  const view = generationRoomViews(state, holder, at).find((row) => row.id === entry);
  const target = supplied.find((row) => row.id === entry);
  const writing = view?.version.room?.inscription;
  memoryRequire(
    view &&
      writing &&
      target &&
      target.recordRevision === view.recordRevision &&
      target.heads[continuityHolderKey(holder)] === view.headRevision,
    "the fitted writing has changed",
  );
  const original = state.episodes.records.find((row) => row.id === writing.episodeId);
  const words = original?.privateInput.slice(writing.start, writing.end);
  memoryRequire(
    original?.room &&
      continuityHolderKey(original.room) === continuityHolderKey(holder) &&
      original.privateInput.length >= writing.end &&
      words &&
      memoryHash(words) === writing.digest,
    "the original written words are unavailable",
  );
  return {
    id,
    kind: "room-reading" as const,
    targetId: reader,
    revision: view.recordRevision,
    witnesses: [reader],
    text: words,
    reading: { versionId: view.version.id, lineId: line.id },
  };
}

/** The read names a fitted version. An earlier accepted change in this reply invalidates that choice. */
export function checkReadingOrder(
  collection: ContinuityCollection,
  reading: { versionId: string; lineId: string },
  lines: { id: string }[],
  roomChanges: { target?: ContinuityTarget; moment?: { index: number } }[],
) {
  const version = collection.versions.find((row) => row.id === reading.versionId);
  const index = lines.findIndex((line) => line.id === reading.lineId);
  memoryRequire(
    version &&
      index >= 0 &&
      !roomChanges.some(
        (change) => change.target?.id === version.rootId && change.moment && change.moment.index <= index,
      ),
    "the writing changed before this reading",
  );
}

/** Every current entry stays stored; only complete selected entries become legal mutation targets. */
export function selectRoomContinuity(
  state: RoomState,
  holder: Extract<ContinuityHolder, { kind: "room" }>,
  at: string,
  request: {
    query: string;
    bytes: number;
    requiredIds: string[];
    preferredIds?: string[];
    wholeRoom: boolean;
    recall?: RecallPriority;
    withheldVersions?: ReadonlySet<string>;
  },
) {
  memoryRequire(Number.isSafeInteger(request.bytes) && request.bytes > 0, "invalid room context budget");
  const current = generationRoomViews(state, holder, at);
  const all = current.filter((view) => view.repaired || !request.withheldVersions?.has(view.version.id));
  const required = new Set(
    request.wholeRoom ? all.map((row) => row.id) : [...request.requiredIds, ...(all[0] ? [all[0].id] : [])],
  );
  memoryRequire(
    [...required].every((id) => all.some((row) => row.id === id)),
    "required room entry is unavailable",
  );
  const selected = all.filter((row) => required.has(row.id));
  const packet = () => ({
    partial: selected.length < current.length,
    total: current.length,
    entries: selected.toSorted((a, b) => a.version.room!.order - b.version.room!.order).map(roomEntry),
  });
  const size = () => Buffer.byteLength(JSON.stringify(packet()));
  memoryRequire(size() <= request.bytes, "required room context does not fit before generation");
  const preferred = new Set(request.preferredIds);
  const ranked = all
    .map((row) => ({
      row,
      relevance: request.recall?.(row.version.text, preferred.has(row.id) ? 2 : 1) ?? 0,
    }))
    .sort(
      (a, b) =>
        Number(preferred.has(b.row.id)) - Number(preferred.has(a.row.id)) ||
        b.relevance - a.relevance ||
        b.row.version.at.localeCompare(a.row.version.at) ||
        a.row.id.localeCompare(b.row.id),
    );
  for (const { row } of ranked.filter(({ row }) => !selected.includes(row)).slice(0, 12)) {
    selected.push(row);
    if (size() > request.bytes) selected.pop();
  }
  return {
    packet: packet(),
    supplied: targets(selected),
    required: targets(selected.filter((row) => required.has(row.id))),
    bytes: size(),
  };
}

function actorEntry(
  view: ContinuityView,
  identity: (id: string) => { incarnation: string } | undefined,
  episodes: ReadonlyMap<string, EpisodeCollection["records"][number]>,
) {
  const version = view.version;
  const pastSubjects = version.about
    .filter((subject) => identity(subject.id)?.incarnation !== subject.incarnation)
    .map((subject) => subject.id);
  const unavailableParties =
    view.offer?.participants
      .filter((party) => identity(party.id)?.incarnation !== party.incarnation)
      .map((party) => party.id) ?? [];
  return {
    id: view.id,
    for: view.holder.kind === "actor" ? view.holder.id : "",
    text: version.text,
    class: version.class,
    ...(version.agenda ? { agenda: version.agenda } : {}),
    ...(!view.repaired &&
    view.holder.kind === "actor" &&
    completeObservedMeaning(version.class, version.text, version.sources)
      ? {
          evidence: observedMemorySources(version.sources).map((source) => {
            const author =
              source.actorId && episodes.get(source.episodeId)?.actors.find((actor) => actor.id === source.actorId);
            return {
              kind: source.perceptions[0]?.channel === "sound-only" ? "sound-only" : source.kind,
              ...(source.actorId ? { by: source.actorId } : {}),
              ...(author && identity(author.id)?.incarnation !== author.incarnation ? { past: true } : {}),
            };
          }),
        }
      : {}),
    ...(view.owner ? { owner: view.owner.id } : {}),
    ...(view.owner && identity(view.owner.id)?.incarnation !== view.owner.incarnation ? { pastOwner: true } : {}),
    ...(view.current ? { current: true } : {}),
    ...(version.about.length ? { about: version.about.map((row) => row.id) } : {}),
    ...(version.wishDeed && view.holder.kind === "actor" && view.owner?.id === view.holder.id && { wishDeed: true }),
    ...(pastSubjects.length ? { pastSubjects } : {}),
    ...(version.parentId ? { parent: version.parentId, facet: version.facet } : {}),
    ...(version.closed ? { closed: version.closed.reason } : {}),
    ...(view.offer
      ? {
          offer: {
            ...view.offer,
            proposer: view.offer.proposer.id,
            participants: view.offer.participants.map((party) => party.id),
            ...(unavailableParties.length ? { unavailableParties } : {}),
          },
        }
      : {}),
  };
}

export function unavailableEvidenceVersions(
  collection: ContinuityCollection,
  episodes: EpisodeCollection,
  readers: Extract<ContinuityHolder, { kind: "actor" }>[],
  heard?: ReadonlySet<string>,
) {
  const unheard = new Set<string>();
  const anchors = new Map<string, string>();
  const generatedFrom = new Map<string, string[][]>();
  for (const episode of episodes.records) {
    const absentReadings = new Set(
      episode.commandReceipts
        .filter(
          (receipt) =>
            receipt.reading &&
            !readers.some(
              (reader) =>
                reader.id === receipt.targetId &&
                episode.actors.some((actor) => actor.id === reader.id && actor.incarnation === reader.incarnation),
            ),
        )
        .map((receipt) => receipt.id),
    );
    for (const source of episode.grounding) {
      const unit = continuitySourceUnit(source);
      if (source.committedReceiptId && absentReadings.has(source.committedReceiptId)) unheard.add(unit);
      if (source.kind === "knowledge") anchors.set(unit, source.unitId);
      if (source.kind === "speech" && source.unitId === "input" && heard && !heard.has(unit)) unheard.add(unit);
    }
    for (const entries of Object.values(episode.holderDependencies ?? {})) {
      for (const [output, units] of Object.entries(entries)) {
        if (!output.startsWith("version:")) continue;
        const id = output.slice("version:".length);
        const groups = generatedFrom.get(id) ?? [];
        groups.push(units);
        generatedFrom.set(id, groups);
      }
    }
  }
  const withheld = new Set<string>();
  for (const version of collection.versions.toSorted((a, b) => a.createdRevision - b.createdRevision)) {
    const direct = version.sources.some((source) =>
      source.kind === "knowledge" ? withheld.has(source.unitId) : unheard.has(continuitySourceUnit(source)),
    );
    // A verbatim witnessed account has its own evidence. Freeform summaries can also
    // inherit words from the writing context, even if the writer cited something else.
    const inherited =
      !completeObservedMeaning(version.class, version.text, version.sources) &&
      generatedFrom
        .get(version.id)
        ?.some((units) => units.some((unit) => unheard.has(unit) || withheld.has(anchors.get(unit) ?? "")));
    if (direct || inherited) {
      withheld.add(version.id);
      unheard.add(continuityVersionUnit(version.id));
    }
  }
  return withheld;
}

// A resident's deferred next step expires after seven days. Keep the
// historical account, Wishes, their facets and administrative corrections.
export function elapsedIntention(v: ContinuityVersion, actor: string, episodes: EpisodeCollection, at: string) {
  return (
    v.class === "motivation" &&
    !v.administrative &&
    !v.parentId &&
    Date.parse(at) - Date.parse(v.at) >= 7 * 86400000 &&
    v.sources.some(
      (s) =>
        s.kind === "self" &&
        s.actorId === actor &&
        episodes.records.some(
          (ep) =>
            ep.id === s.episodeId &&
            ep.opportunity?.kind === "routine" &&
            ep.opportunity.id.startsWith("initiative-") &&
            !ep.opportunity.id.startsWith("initiative-answer-"),
        ),
    )
  );
}

// Facets cannot outlive their parent's visibility to the same holder.
function withoutRoots(views: ContinuityView[], hidden: (view: ContinuityView) => boolean) {
  const key = (v: ContinuityView, id: string) => JSON.stringify([continuityHolderKey(v.holder), id]);
  const blocked = new Set(views.filter(hidden).map((v) => key(v, v.id)));
  return blocked.size
    ? views.filter(
        (v) => !blocked.has(key(v, v.id)) && !(v.version.parentId && blocked.has(key(v, v.version.parentId))),
      )
    : views;
}

/** Protect generated descendants across evidence holders without changing their historical playback. */
export function generationActorViews(
  collection: ContinuityCollection,
  episodes: EpisodeCollection,
  holders: Extract<ContinuityHolder, { kind: "actor" }>[],
  at: string,
  npcs?: Readonly<Record<string, unknown>>,
  withheld?: ReadonlySet<string>,
) {
  const lineage = protectedGenerationSources(collection, episodes);
  let views = holders.flatMap((holder) =>
    continuityViews(
      collection,
      holder,
      at,
      new Set([
        ...lineage,
        ...continuityProtectionUnits(collection, holder, episodeSourceGraph(episodes.records, holder)),
      ]),
    ),
  );
  // An approach belongs to the holder's own current pursuit. Keep the
  // record for playback without directing future choices after closure.
  const pursuing = new Set(
    views
      .filter((v) => v.current && !v.version.closed && v.version.class === "desire")
      .map((v) => JSON.stringify([continuityHolderKey(v.holder), v.id])),
  );
  const wishes = new Set(collection.versions.filter((v) => v.class === "desire").map((v) => v.rootId));
  views = views.map((view) =>
    view.current &&
    !view.repaired &&
    view.holder.kind === "actor" &&
    (elapsedIntention(view.version, view.holder.id, episodes, at) ||
      (view.version.facet === "approach" &&
        view.version.parentId &&
        wishes.has(view.version.parentId) &&
        !pursuing.has(JSON.stringify([continuityHolderKey(view.holder), view.version.parentId]))))
      ? { ...view, current: false }
      : view,
  );
  if (withheld?.size) views = withoutRoots(views, (view) => !view.repaired && withheld.has(view.version.id));
  const directions = new Set(collection.versions.filter(isDirectionalPerspective).map((v) => v.rootId));
  if (directions.size) {
    const current = new Set([...latestPerspectives(collection).values()].filter((v) => v.text).map((v) => v.id));
    views = withoutRoots(
      views,
      (v) =>
        directions.has(v.id) &&
        !!v.owner &&
        continuityHolderKey(v.owner) === continuityHolderKey(v.holder) &&
        !current.has(v.version.id),
    );
  }
  return npcs ? eligibleActorRecall(views, npcs, collection) : views;
}

/** Keep canonical knowledge proofs for eligible accounts and withhold an unsupported historical summary and its facets. */
export function eligibleActorRecall(
  views: ContinuityView[],
  npcs: Readonly<Record<string, unknown>>,
  collection: ContinuityCollection,
) {
  const withheld = new Set<string>();
  for (const { owner, holder, version, repaired, id } of views)
    if (
      holder.kind === "actor" &&
      owner &&
      owner.id !== holder.id &&
      Object.hasOwn(npcs, owner.id) &&
      !repaired &&
      !version.administrative &&
      (isNpcMotiveFacet(collection, version.parentId) ||
        ((version.class === "desire" || version.class === "motivation") &&
          witnessedMemoryText(version.sources) !== version.text))
    )
      withheld.add(JSON.stringify([continuityHolderKey(holder), id]));
  if (!withheld.size) return views;
  return views.filter(({ id, holder, version }) => {
    const key = continuityHolderKey(holder);
    return (
      !withheld.has(JSON.stringify([key, id])) &&
      !(version.parentId && withheld.has(JSON.stringify([key, version.parentId])))
    );
  });
}

function npcRecallView(view: ContinuityView, npcs?: Readonly<Record<string, unknown>>): ContinuityView {
  if (!view.owner || !npcs || !Object.hasOwn(npcs, view.owner.id)) return view;
  const own = view.holder.kind === "actor" && view.holder.id === view.owner.id;
  const kind = npcMemoryClass(view.version.class, true, own);
  if (kind === view.version.class) return view;
  if (own) return { ...view, version: { ...view.version, class: kind } };
  return {
    ...view,
    current: false,
    version: { ...view.version, class: kind, about: [], closed: undefined, parentId: undefined, facet: undefined },
  };
}

/** Local standing, fair initiative and recall share a bounded envelope and the same private projection. */
export function selectActorContinuity(
  collection: ContinuityCollection,
  episodes: EpisodeCollection,
  holders: Extract<ContinuityHolder, { kind: "actor" }>[],
  at: string,
  request: {
    query: string;
    bytes: number;
    requiredIds: string[];
    identity: (id: string) => { incarnation: string } | undefined;
    optionalBytes?: number;
    requiredOfferHolders?: ReadonlyMap<string, ReadonlySet<string>>;
    supportsOffer?: (parties: string[]) => boolean;
    includeExtraInitiative?: boolean;
    prioritizeWishes?: { wishId?: string; sharedDialogue?: boolean };
    wishFocus?: ReadonlyMap<string, string>;
    views?: ContinuityView[];
    supportingNpcs?: Readonly<Record<string, unknown>>;
    recall?: RecallPriority;
  },
) {
  memoryRequire(Number.isSafeInteger(request.bytes) && request.bytes > 0, "invalid actor context budget");
  const informalOffers = new Set<string>();
  const views = request.views ?? generationActorViews(collection, episodes, holders, at, request.supportingNpcs);
  const sourceEpisodes = new Map(episodes.records.map((episode) => [episode.id, episode]));
  // Never offer a Scene reaction twice, as private guidance and also
  // as an editable Memory with a knowledge citation for its freeform text.
  const reactions = sceneReactionEpisodes(views, episodes);
  const all = withoutRoots(views, (v) => reactions.has(v.version.id))
    .map((v) => npcRecallView(v, request.supportingNpcs))
    .map((view) => {
      if (
        view.offer?.state === "offered" &&
        request.supportsOffer?.(view.offer.participants.map(({ id }) => id)) === false
      ) {
        informalOffers.add(view.id);
        return { ...view, offer: undefined, current: false };
      }
      return view;
    });
  const actionableTargets = (views: ContinuityView[]) => targets(views.filter(({ id }) => !informalOffers.has(id)));
  const recent = new Set(recentSharedEpisodes(episodes, holders).flatMap((episode) => episode.continuityVersionIds));
  const roots = authoredClaims(collection, episodes).claims;
  const participants = new Set(holders.map((holder) => holder.id));
  const required = all.filter(
    (row) =>
      request.requiredIds.includes(row.id) ||
      (row.holder.kind === "actor" && request.requiredOfferHolders?.get(row.id)?.has(row.holder.id)) ||
      (row.current && row.offer?.state === "offered" && recent.has(row.version.id)) ||
      (row.current &&
        row.version.facet === "boundary" &&
        (!row.version.about.length ||
          row.version.about.some((subject) =>
            holders.some((holder) => holder.id === subject.id && holder.incarnation === subject.incarnation),
          ))),
  );
  memoryRequire(
    request.requiredIds.every((id) => all.some((row) => row.id === id)),
    "required continuity entry is unavailable",
  );
  for (const row of [...required])
    if (row.version.parentId) {
      const parent = all.find(
        (other) =>
          other.id === row.version.parentId && continuityHolderKey(other.holder) === continuityHolderKey(row.holder),
      );
      memoryRequire(parent, "required continuity parent is unavailable");
      if (!required.includes(parent)) required.push(parent);
    }
  const selected = [...required];
  const optionalBytes = request.optionalBytes ?? request.bytes;
  const entry = (view: ContinuityView) => ({
    ...actorEntry(view, request.identity, sourceEpisodes),
    // Incidental aims stay private to their holders. Joint dialogue can only
    // use an explicitly admitted aim for broader changes.
    ...(request.prioritizeWishes?.sharedDialogue &&
    view.version.class === "desire" &&
    view.id !== request.prioritizeWishes.wishId
      ? { privateOnly: true }
      : {}),
    ...(request.prioritizeWishes && holders.length === 1 && view.current && view.version.class === "desire"
      ? { wishUpdatedAt: view.version.at }
      : {}),
    ...(roots.has(view.id) &&
    !view.version.administrative &&
    view.version.sources.some(
      (source) => source.kind === "native" && source.committedReceiptId?.startsWith("starting-history:"),
    )
      ? { asOf: "arrival" as const }
      : {}),
  });
  const packet = () => ({
    partial: selected.length < all.length,
    entries: selected.map(entry),
  });
  const size = () => Buffer.byteLength(JSON.stringify(packet()));
  memoryRequire(size() <= request.bytes, "required actor continuity does not fit before generation");
  const take = (row: ContinuityView, minimum = false) => {
    if (selected.includes(row)) return;
    const group = [row];
    if (row.version.parentId) {
      const parent = all.find(
        (other) =>
          other.id === row.version.parentId && continuityHolderKey(other.holder) === continuityHolderKey(row.holder),
      );
      memoryRequire(parent || !minimum, "required initiative parent is unavailable");
      if (!parent) return;
      if (!selected.includes(parent)) group.unshift(parent);
    }
    selected.push(...group);
    if (size() > (minimum ? request.bytes : optionalBytes)) {
      memoryRequire(!minimum, "minimum resident initiative does not fit before generation");
      selected.splice(-group.length);
    }
  };
  const lastOffered = new Map<string, number>();
  const initiativeHolders = holders.filter((holder) => holder.id !== "player");
  const created = new Map<string, number>(),
    versions = new Map(collection.versions.map((version) => [version.id, version]));
  (initiativeHolders.length ? episodes.records : []).forEach((episode, sequence) => {
    for (const id of episode.continuityVersionIds) {
      const rootId = versions.get(id)?.rootId;
      if (rootId && !created.has(rootId)) created.set(rootId, sequence + 1);
    }
    for (const offer of episode.offered)
      for (const id of offer.ids)
        lastOffered.set(JSON.stringify([continuityHolderKey(offer.holder), id]), sequence + 1);
  });
  const fair: ContinuityView[] = [],
    surplus: ContinuityView[] = [];
  for (const holder of initiativeHolders) {
    const key = continuityHolderKey(holder);
    const current = all
      .filter((row) => continuityHolderKey(row.holder) === key && row.current && continuityGuidesHolder(row))
      .sort(
        (a, b) =>
          (lastOffered.get(JSON.stringify([key, a.id])) ?? created.get(a.id) ?? 0) -
            (lastOffered.get(JSON.stringify([key, b.id])) ?? created.get(b.id) ?? 0) || a.id.localeCompare(b.id),
      );
    const available = current.filter((row) => !selected.includes(row));
    const first =
      available[0] ?? current[0] ?? all.find((row) => row.current && continuityHolderKey(row.holder) === key);
    if (first) {
      take(first, true);
      fair.push(first);
    }
    if (available[1] && request.includeExtraInitiative !== false) surplus.push(available[1]);
  }
  // Fit one open goal per participant after everyone's guaranteed initiative.
  // Optional recall can shrink all the way to zero under the input ceiling.
  if (request.prioritizeWishes)
    for (const holder of initiativeHolders) {
      const eligible = all.filter(
        (row) =>
          row.current &&
          row.version.class === "desire" &&
          !row.version.closed &&
          !row.version.parentId &&
          continuityHolderKey(row.holder) === continuityHolderKey(holder) &&
          row.owner?.id === holder.id &&
          row.owner.incarnation === holder.incarnation,
      );
      const wish = eligible.find((v) => v.id === request.prioritizeWishes?.wishId) ?? eligible[0];
      if (wish) take(wish);
      if (request.prioritizeWishes.sharedDialogue && wish && wish.id === request.prioritizeWishes.wishId) {
        const incidental = eligible.find((v) => v !== wish && !selected.includes(v));
        if (incidental) take(incidental);
      }
    }
  for (const holder of initiativeHolders) {
    const foreground = all.find(
      (row) =>
        continuityHolderKey(row.holder) === continuityHolderKey(holder) &&
        row.current &&
        continuityGuidesHolder(row) &&
        row.version.facet === "attention",
    );
    if (foreground) take(foreground);
  }
  // Give a bounded share to the latest relationships involving those present. Older saves
  // can have non-current information heads, which still need editable Scene targets.
  let relationshipBytes = Math.min(1800, Math.floor(request.bytes / 5));
  const relevant = all.filter((row) => relevantAuthoredHead(roots, row, participants));
  const recentRelationships = relevant.toSorted((a, b) => a.version.createdRevision - b.version.createdRevision);
  const shared = Map.groupBy(
    all.filter((row) => roots.has(row.id)),
    (row) => row.id,
  );
  let includedRelationship = false;
  for (const { row } of rankRecallText(recentRelationships, request.query, (row) => row.version.text)) {
    const group = shared.get(row.id);
    if (!group) continue;
    shared.delete(row.id);
    const meanings = new Set(
      group.map((view) => {
        const { for: _actor, ...meaning } = entry(view);
        return JSON.stringify(meaning);
      }),
    );
    const cost = Array.from(meanings).reduce((sum, text) => sum + Buffer.byteLength(text), 0) + group.length * 32;
    const allowance = includedRelationship ? relationshipBytes : Math.min(request.bytes, 3200);
    if (cost > allowance) continue;
    const before = selected.length;
    selected.push(...group.filter((view) => !selected.includes(view)));
    if (size() > optionalBytes) {
      selected.length = before;
      continue;
    }
    relationshipBytes -= cost;
    includedRelationship = true;
    required.push(...group.filter((view) => !required.includes(view)));
  }
  for (const row of surplus) take(row);
  // A resident planning alone needs recent interpretations even when their
  // subjects are elsewhere. Use the existing optional budget after fair turns.
  if (holders.length === 1 && initiativeHolders.length && request.includeExtraInitiative !== false) {
    const personal = all
      .filter((r) => r.current && !r.version.closed && r.owner?.id === holders[0].id && continuityGuidesHolder(r))
      .sort((a, b) => b.version.createdRevision - a.version.createdRevision);
    for (const kind of ["desire", "perspective", "motivation"]) {
      for (const row of personal.filter((r) => r.version.class === kind).slice(0, 3)) take(row);
    }
  }
  for (const holder of request.includeExtraInitiative === false ? initiativeHolders : []) {
    const focus = request.wishFocus?.get(holder.id);
    const desire = all.find(
      (row) =>
        continuityHolderKey(row.holder) === continuityHolderKey(holder) &&
        (!focus || row.id === focus) &&
        row.current &&
        row.version.class === "desire" &&
        continuityGuidesHolder(row),
    );
    if (desire) take(desire);
  }
  const ranked = all
    .map((row) => {
      const relevant = row.version.about.some((subject) =>
        holders.some((holder) => subject.id === holder.id && subject.incarnation === holder.incarnation),
      );
      const active =
        row.current && !row.version.closed && (row.version.class === "commitment" || row.offer?.state === "offered");
      const text = [row.version.text, ...row.version.sources.map((source) => source.excerpt)].join("\n");
      return { row, relevant, active, score: request.recall?.(text, relevant || active ? 2 : 1) ?? 0 };
    })
    .sort(
      (a, b) =>
        Number(b.active) - Number(a.active) ||
        b.score - a.score ||
        Number(b.relevant) - Number(a.relevant) ||
        b.row.version.at.localeCompare(a.row.version.at) ||
        b.row.version.createdRevision - a.row.version.createdRevision ||
        a.row.id.localeCompare(b.row.id),
    );
  for (const { row } of ranked
    .filter(({ row, active, relevant, score }) => !selected.includes(row) && (active || relevant || score > 0))
    .slice(0, 32))
    take(row);
  const recentThreshold = Date.parse(at) - 7 * 86_400_000;
  for (const { row } of ranked
    .filter(
      ({ row }) =>
        !selected.includes(row) &&
        (row.version.class === "information" || row.version.class === "experience") &&
        Date.parse(row.version.at) >= recentThreshold,
    )
    .slice(0, 8))
    take(row);
  return {
    packet: packet(),
    supplied: actionableTargets(selected),
    required: actionableTargets([
      ...required,
      ...fair,
      ...fair.flatMap((row) =>
        row.version.parentId
          ? all.filter(
              (parent) =>
                parent.id === row.version.parentId &&
                continuityHolderKey(parent.holder) === continuityHolderKey(row.holder),
            )
          : [],
      ),
    ]),
    authored: roots,
    fair: actionableTargets(fair),
    offered: holders
      .filter((holder) => holder.id !== "player")
      .map((holder) => ({
        holder,
        ids: selected
          .filter(
            (row) =>
              row.current &&
              continuityGuidesHolder(row) &&
              continuityHolderKey(row.holder) === continuityHolderKey(holder),
          )
          .map((row) => row.id),
      }))
      .filter((row) => row.ids.length > 0),
    bytes: size(),
    eligible: all.length,
  };
}
