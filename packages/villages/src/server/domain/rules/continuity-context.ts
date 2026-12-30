import { fitOptionalRecall, RecallCapacityError } from "./recall-capacity.js";
import { knownCardCharacters } from "./visitors.js";
import type { VillageState } from "../models/world.js";
import type { ContinuityCapture, ContinuityEvidence, ContinuityHolder } from "../models/continuity-model.js";
import { episodeContextRooms } from "./episode-sources.js";
import { nativeCircumstanceRoots } from "./native-continuity.js";
import { continuityActor, supportsMutualOffer } from "./continuity-actors.js";
import {
  continuityConstraints,
  continuityHolderKey,
  continuityKnowledge,
  continuityProtectionFingerprint,
  continuitySourceUnit,
} from "./continuity.js";
import { selectEpisodeHistory, type InvitationRecall } from "./episodes.js";
import { projectEpisodeRecall } from "./episode-recall.js";
import {
  generationActorViews,
  unavailableEvidenceVersions,
  relationshipAttitudes,
  selectActorContinuity,
} from "./continuity-retrieval.js";
import { memoryHash, memoryRequire } from "./memory-integrity.js";
import type { RecallPriority } from "./recall-priority.js";

export const continuityContextScopeKey = (holders: (ContinuityHolder | { id: string; incarnation: string })[]) =>
  memoryHash(
    holders.map((holder) =>
      "kind" in holder && holder.kind === "room" ? holder : { id: holder.id, incarnation: holder.incarnation },
    ),
  );

/** Opaque historical scopes never reveal remote Room prose or establish current Room authority. */
export function readOnlyRoomContext(state: VillageState, rooms: Extract<ContinuityHolder, { kind: "room" }>[]) {
  return rooms.length
    ? {
        scopes: rooms.map((room) => ({
          placeId: room.placeId,
          zoneId: room.zoneId,
          protectedRoots: continuityConstraints(state.continuity, [room]).map((row) => row.id),
        })),
        rule: "Read-only historical ancestry; no current Room truth, attendance or mechanical authority. Do not reintroduce protected roots.",
      }
    : undefined;
}

// Compact only the scheduling receipts available to this particular witness.
// Original Episodes, repairs, evidence and ordinary Scene recall stay intact.
function meetingRecall(state: VillageState, views: ReturnType<typeof generationActorViews>) {
  const receipts = new Map(
    state.episodes.records.flatMap((e) =>
      e.commandReceipts.filter((c) => c.kind === "meeting").map((c) => [c.id, c] as const),
    ),
  );
  const latest = new Map<string, (typeof views)[number]>();
  const keys = new Map<(typeof views)[number], string>();
  const answered = new Set<string>();
  for (const view of views) {
    const v = view.version,
      source = v.sources[0];
    if (
      view.holder.kind !== "actor" ||
      view.current ||
      view.repaired ||
      v.administrative ||
      v.sources.length !== 1 ||
      source?.kind !== "native" ||
      !source.committedReceiptId
    )
      continue;
    const receipt = receipts.get(source.committedReceiptId);
    if (!receipt || receipt.text !== v.text || !receipt.targetId || !receipt.witnesses.includes(view.holder.id))
      continue;
    if (!receipt.id.endsWith(":attendance") && !receipt.id.endsWith(":invitation")) continue;
    const witness = continuityHolderKey(view.holder);
    // An accepted backup has a different plan ID. Only the answering receipt
    // in this witness's own recall supersedes their original proposed slot.
    if (receipt.id.startsWith("initiative-answer-") && receipt.id.endsWith(":invitation"))
      answered.add(JSON.stringify([witness, receipt.id.slice("initiative-answer-".length)]));
    const key = JSON.stringify([witness, receipt.targetId]);
    keys.set(view, key);
    const prior = latest.get(key);
    if (!prior || prior.version.createdRevision < v.createdRevision) latest.set(key, view);
  }
  return views.filter(
    (view) =>
      !keys.has(view) ||
      (latest.get(keys.get(view)!) === view &&
        !answered.has(JSON.stringify([continuityHolderKey(view.holder), view.version.sources[0]!.committedReceiptId]))),
  );
}

// Attach roles only to the exact, unrepaired account owned by this witness.
// The order of a receipt's witnesses says nothing about who answered.
function invitationRoles(state: VillageState, view: ReturnType<typeof generationActorViews>[number]) {
  const { version: v, holder } = view;
  const [source] = v.sources;
  if (
    holder.kind !== "actor" ||
    view.repaired ||
    v.administrative ||
    v.sources.length !== 1 ||
    source?.kind !== "native" ||
    source.excerpt !== v.text ||
    !source.committedReceiptId?.endsWith(":invitation")
  )
    return;
  const decision = state.eventAttempts?.decisions?.find(
    (d) =>
      d.kind === "reply" &&
      d.source?.opportunityId + ":invitation" === source.committedReceiptId &&
      d.source?.versions.includes(v.id),
  );
  if (
    !decision?.source ||
    decision.people.length !== 2 ||
    !decision.people.includes(holder.id) ||
    !["accept", "decline", "counter", "agreeCounter"].includes(decision.result)
  )
    return;
  const receipt = state.episodes.records
    .find((e) => e.id === source.episodeId)
    ?.commandReceipts.find((c) => c.id === source.committedReceiptId);
  if (
    receipt?.kind !== "meeting" ||
    receipt.text !== v.text ||
    !decision.people.every(
      (id) =>
        receipt.witnesses.includes(id) && continuityActor(state, id)?.incarnation === decision.source!.incarnations[id],
    )
  )
    return;
  const [offeredBy, answeredBy] = decision.people;
  return { offeredBy, answeredBy, answer: decision.result };
}
type MeetingRecall = {
  wishId?: string;
  requiredWishId?: string;
  sharedDialogue?: boolean;
  invitation?: InvitationRecall;
};

/** Capture common recall once for the offered actors; context holders are not an encounter witness roster. */
export function captureContinuityContext(
  state: VillageState,
  actorIds: string[],
  query: string,
  at: string,
  scope?: { placeId: string; zoneId: string } | "correspondence",
  recall?: RecallPriority,
  share?: number,
  compactMeetings: boolean | MeetingRecall = false,
): ContinuityCapture {
  memoryRequire(
    actorIds.length > 0 && actorIds.length <= 5 && new Set(actorIds).size === actorIds.length,
    "invalid continuity context actors",
  );
  const actors = actorIds.map((id) => continuityActor(state, id));
  memoryRequire(actors.every(Boolean), "continuity context actor is unavailable");
  const holders = actors.filter((actor) => actor !== undefined),
    // Both parties still belong to settlement and protection checks. Only the
    // writer's projections are available when composing a personal reply.
    witnesses = scope === "correspondence" ? holders.filter((h) => h.id !== "player") : holders,
    unavailable = unavailableEvidenceVersions(
      state.continuity,
      state.episodes,
      holders.filter((holder) => holder.id !== "player"),
    ),
    allViews = generationActorViews(state.continuity, state.episodes, holders, at, state.worldPlaces.npcs, unavailable),
    // Writing and reading a letter produce distinct versions. Keep both
    // settlement heads only while their eligible shared meaning still agrees.
    writerViews =
      scope === "correspondence"
        ? new Map(allViews.filter((v) => v.holder.kind === "actor" && v.holder.id !== "player").map((v) => [v.id, v]))
        : undefined,
    views = writerViews
      ? allViews.filter((v) => {
          const own = writerViews.get(v.id);
          return (
            own &&
            (own === v ||
              (v.offer?.state === own.offer?.state &&
                v.current === own.current &&
                v.version.class === own.version.class &&
                v.version.text === own.version.text &&
                !v.repaired &&
                !own.repaired &&
                (own.version.operationId === v.version.operationId ||
                  v.version.sources.some(
                    (source) =>
                      source.kind === "written" &&
                      own.version.sources.some((s) => s.kind === "written" && s.unitId === source.unitId),
                  ))))
          );
        })
      : compactMeetings
        ? meetingRecall(state, allViews)
        : allViews,
    requiredIds = [...nativeCircumstanceRoots(state, at, views, scope === "correspondence" ? undefined : scope)];
  if (typeof compactMeetings === "object" && compactMeetings.requiredWishId)
    requiredIds.push(compactMeetings.requiredWishId);
  const build = (optionalShare: number) => {
    const capture = assembleContinuityCapture(
      state,
      holders,
      views,
      requiredIds,
      query,
      at,
      recall,
      optionalShare,
      witnesses,
      compactMeetings ? (compactMeetings === true ? {} : compactMeetings) : undefined,
    );
    if (
      capture.subjects.length > 256 ||
      capture.prompt.entries.length > 256 ||
      capture.protectedRoots.length > 1024 ||
      capture.prompt.protections.length > 1024 ||
      Object.keys(capture.historical).length > 1024 ||
      Buffer.byteLength(JSON.stringify(capture)) > 160000
    )
      throw new RecallCapacityError("Memory: required continuity capture does not fit before generation");
    return capture;
  };
  return share === undefined ? fitOptionalRecall(build) : build(share);
}

function assembleContinuityCapture(
  state: VillageState,
  holders: Extract<ContinuityHolder, { kind: "actor" }>[],
  views: ReturnType<typeof generationActorViews>,
  requiredIds: string[],
  query: string,
  at: string,
  recall: RecallPriority | undefined,
  optionalShare: number,
  witnesses: typeof holders,
  prioritizeWishes?: MeetingRecall,
): ContinuityCapture {
  const selected = selectActorContinuity(state.continuity, state.episodes, holders, at, {
      views,
      supportingNpcs: state.worldPlaces.npcs,
      query,
      bytes: 24000,
      optionalBytes: 24000 * optionalShare,
      prioritizeWishes,
      requiredIds,
      identity: (id) => continuityActor(state, id),
      supportsOffer: (parties) => supportsMutualOffer(state, parties),
      recall,
    }),
    history = selectEpisodeHistory(
      state.episodes,
      state.continuity,
      witnesses,
      witnesses.length < holders.length ? { at, correspondence: true } : (prioritizeWishes?.invitation ?? query),
      12000 * optionalShare,
      undefined,
      recall,
    ),
    historical: Record<string, ContinuityEvidence> = {},
    provenance: Record<string, string[]> = {},
    sourceEpisodes = new Set<string>();
  let aliasIndex = 0;
  const sourceAlias = () => "h:" + aliasIndex++;
  const alias = (source: ContinuityEvidence, holder: (typeof holders)[number]) => {
    const ref = sourceAlias();
    historical[ref] = source;
    (provenance[continuityHolderKey(holder)] ??= []).push(continuitySourceUnit(source));
    if (source.kind !== "knowledge") sourceEpisodes.add(source.episodeId);
    return ref;
  };

  const entries = selected.packet.entries
    .filter((entry) => witnesses.some((h) => h.id === entry.for))
    .map((entry) => {
      const holder = holders.find((holder) => holder.id === entry.for)!,
        view = views.find(
          (view) => view.id === entry.id && continuityHolderKey(view.holder) === continuityHolderKey(holder),
        )!;
      for (const source of view.version.sources) sourceEpisodes.add(source.episodeId);
      const invitation = prioritizeWishes && invitationRoles(state, view);
      return {
        ...entry,
        ...(invitation ? { invitation } : {}),
        source: alias(continuityKnowledge(view, state.seed, "context-capture"), holder),
      };
    });
  const contextScopes = new Map(holders.map((holder) => [holder.id, holder.incarnation])),
    interactions = history.episodes.map((view) => {
      const episode = state.episodes.records.find((episode) => episode.id === view.id)!,
        recall = projectEpisodeRecall(state, episode, view, witnesses, holders, contextScopes, sourceAlias);
      Object.assign(historical, recall.sources);
      for (const [key, units] of Object.entries(recall.provenance))
        provenance[key] = [...new Set([...(provenance[key] ?? []), ...units])];
      for (const id of recall.episodeIds) sourceEpisodes.add(id);
      for (const evidence of Object.values(recall.sources)) sourceEpisodes.add(evidence.episodeId);
      return recall.interaction;
    }),
    references = [...contextScopes]
      .filter(([id]) => !holders.some((holder) => holder.id === id))
      .map(([id, incarnation]) => ({ kind: "actor" as const, id, incarnation })),
    renderedHistory = { ...history, episodes: interactions };
  const relationships = relationshipAttitudes(
    state.continuity,
    holders,
    views,
    provenance,
    state.episodes,
    historical,
    holders,
    prioritizeWishes?.sharedDialogue,
  );
  const subjects = [
      continuityActor(state, "player")!,
      ...knownCardCharacters(state).map((resident) => continuityActor(state, resident.characterId)!),
      ...holders,
      ...references,
    ]
      .filter((actor, index, all) => all.findIndex((other) => other.id === actor.id) === index)
      .map(({ id, incarnation }) => ({ id, incarnation })),
    rooms = episodeContextRooms({ actors: holders }, Object.keys(provenance)),
    protection = Object.fromEntries(
      holders.map((holder) => [
        continuityContextScopeKey([holder]),
        continuityProtectionFingerprint(state.continuity, [holder]),
      ]),
    );
  const scopes: ContinuityHolder[][] = [holders, [...holders, ...references], [...holders, ...references, ...rooms]];
  for (const from of holders)
    for (const to of holders) {
      if (from.id === to.id) continue;
      const pair = [from, to];
      scopes.push(
        pair,
        [...pair, ...rooms],
        [
          ...pair,
          ...[...holders, ...references].filter((actor) => actor.id !== from.id && actor.id !== to.id),
          ...rooms,
        ],
        [
          ...pair,
          ...[...holders, ...references].filter(
            (actor) => actor.id !== from.id && actor.id !== to.id && provenance[continuityHolderKey(actor)]?.length,
          ),
          ...rooms,
        ],
      );
    }
  for (const scope of scopes)
    protection[continuityContextScopeKey(scope)] = continuityProtectionFingerprint(state.continuity, scope);
  const protections = continuityConstraints(state.continuity, [...holders, ...references]);
  return {
    seed: state.seed,
    setupAt: state.setupAt,
    at,
    actors: holders.map(({ id, incarnation }) => ({ id, incarnation })),
    subjects,
    references: references.map(({ id, incarnation }) => ({ id, incarnation })),
    continuityRevision: state.continuity.revision,
    supplied: selected.supplied,
    protection,
    protectedRoots: [
      ...new Set([...protections, ...continuityConstraints(state.continuity, rooms)].map((row) => row.id)),
    ],
    historical,
    provenance,
    sourceActors: Object.fromEntries(
      [...sourceEpisodes].map((id) => [
        id,
        state.episodes.records
          .find((episode) => episode.id === id)!
          .actors.map(({ id, incarnation }) => ({ id, incarnation })),
      ]),
    ),
    offered: selected.offered,
    prompt: {
      entries,
      ...(relationships.length ? { relationships } : {}),
      history: { ...renderedHistory, roomReferences: readOnlyRoomContext(state, rooms) },
      protections,
    },
  };
}
