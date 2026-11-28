import { findCardCharacter } from "./visitors.js";
import { compactSceneExchange, projectEpisodeRecall } from "./episode-recall.js";
import { readOnlyRoomContext } from "./continuity-context.js";
import type { ContinuityEvidence, ContinuityHolder, ContinuityTarget } from "../models/continuity-model.js";
import type { AcceptedEpisode } from "../models/episode-model.js";
import type { NarrationReadset } from "../models/narration-model.js";
import { narrationResidenceContext } from "./narration-residence.js";
import { narrationPlaceContext } from "./narration-place.js";
import type { VenueScene } from "../models/scene-model.js";
import type { VillageState, VillageVenue } from "../models/world.js";
import { coerceSession } from "../decoding/scene-codec.js";
import { episodeSourceGraph } from "../decoding/episode-codec.js";
import { continuityActor } from "./continuity-actors.js";
import {
  CONTINUITY_TEXT_BYTES,
  continuityHolderKey,
  continuityKnowledge,
  continuityProtectionUnits,
  continuitySourceUnit,
  continuityVersionUnit,
  continuityViews,
  continuityGuidesHolder,
  continuityConstraints,
  continuityProtectionFingerprint,
} from "./continuity.js";
import { relationshipAttitudes, selectActorContinuity, selectRoomContinuity } from "./continuity-retrieval.js";
import { appendHistoryWithin, selectEpisodeHistory } from "./episodes.js";
import { memoryHash, memoryRequire } from "./memory-integrity.js";
import {
  asksForRecallQuote,
  estimatedTextTokens,
  recallTerms,
  sceneQuoteScore,
  sceneQuoteTerms,
  type RecallRanking,
} from "./text-recall.js";
import { hasWritingEvidence, type VenueWritingBlock } from "./venue-writing.js";
import { projectSpeechContexts, projectSpeechPrompt } from "./project-interpretation.js";
import { sceneContinuityView } from "./scene-continuity.js";
import { narrationAccessScopes } from "./narration-access.js";
import { capturedSceneCalendar } from "./scene-calendar.js";
import {
  circumstanceRoomOrigins,
  episodeContextActors,
  episodeContextRooms,
  sceneEpisodeId,
} from "./episode-sources.js";
import { capturePlaceContext, npcProfile } from "./places.js";
import { npcEncounterIndex } from "./npc-encounters.js";
import { offerSceneNarrative } from "./scene-narrative.js";
import { nativeCircumstanceRoots } from "./native-continuity.js";
import { sceneRepairOffers } from "./narration-circumstance.js";
import { sceneSpriteSelection } from "./sprite-expressions.js";
import { contactPosition } from "./venue-contact.js";

type Part = {
  block: VenueWritingBlock;
  targets: ContinuityTarget[];
  sources: Record<string, ContinuityEvidence>;
  provenance: Record<string, string[]>;
  episodeIds: string[];
  offered: NarrationReadset["offered"];
  sharedLoreWords?: string[];
  plainRecall?: true;
  readOnly?: true;
  openOffer?: true;
};

function sharedLoreWords(
  episode: AcceptedEpisode,
  view: ReturnType<typeof selectEpisodeHistory>["episodes"][number],
  audience: string[],
) {
  const heard = new Map<string, Set<string>>();
  for (const row of view.groundedInput) {
    if (row.channel !== "words") continue;
    const key = JSON.stringify([row.id, row.text]);
    if (!heard.has(key)) heard.set(key, new Set());
    heard.get(key)!.add(row.for);
  }
  return [
    ...view.groundedInput.flatMap((row) =>
      row.for === "player" &&
      row.channel === "words" &&
      audience.every((id) => heard.get(JSON.stringify([row.id, row.text]))?.has(id))
        ? [row.text]
        : [],
    ),
    ...view.segments.flatMap((line) =>
      "text" in line &&
      typeof line.text === "string" &&
      line.kind !== "narration" &&
      line.kind !== "input" &&
      audience.every((id) => line.perceivedBy[id] === "words") &&
      episode.segments.some((source) => source.id === line.id && !source.contactHidden && !source.contactReport)
        ? [line.text]
        : [],
    ),
  ];
}

/** An ordinary callback can show the matching words. Native decisions and grounded inputs keep their full context. */
function callbackView(
  episode: AcceptedEpisode,
  view: ReturnType<typeof selectEpisodeHistory>["episodes"][number],
  input: string,
) {
  if (
    episode.commandReceipts.length ||
    episode.grounding.length ||
    episode.continuityVersionIds.length ||
    view.letters?.length ||
    view.segments.some((line) => line.projections.length)
  )
    return view;
  const quote = asksForRecallQuote(input);
  const terms = quote ? sceneQuoteTerms(input) : [...new Set(recallTerms(input))];
  const lines = view.segments.filter((line) => "text" in line).filter((line) => line.kind === "dialogue" && line.text);
  if (lines.length <= 2) return view;
  const scores = lines.map((line) => {
    if (quote) {
      if (line.perceivedBy.player !== "words") return 0;
      return sceneQuoteScore(
        terms,
        episode.segments.find((saved) => saved.id === line.id)?.name ?? line.speakerId,
        line.text,
      );
    }
    const words = new Set(recallTerms(line.text));
    return terms.filter((term) => words.has(term)).length;
  });
  const strongest = Math.max(...scores);
  if (!strongest) return view;
  const index = scores.indexOf(strongest);
  const start = index === 0 || (scores[index + 1] ?? -1) >= scores[index - 1] ? index : index - 1;
  return { ...view, segments: lines.slice(start, start + 2) };
}

export function narrationProtectionFingerprint(state: VillageState, holders: ContinuityHolder[]) {
  return continuityProtectionFingerprint(
    state.continuity,
    [...new Map(holders.map((holder) => [continuityHolderKey(holder), holder])).entries()]
      .sort(([a], [b]) => a.localeCompare(b, "en"))
      .map(([, holder]) => holder),
  );
}

function mergeTargets(targets: ContinuityTarget[]) {
  const rows = new Map<string, ContinuityTarget>();
  for (const target of targets) {
    const prior = rows.get(target.id);
    memoryRequire(!prior || prior.recordRevision === target.recordRevision, "conflicting fitted continuity revision");
    rows.set(target.id, { ...target, heads: { ...prior?.heads, ...target.heads } });
  }
  return [...rows.values()];
}

/** Native circumstances only: a request checkpoint never duplicates the growing Scene transcript. */
function sourceScene(scene: VenueScene) {
  const snapshot = coerceSession({
    version: 5,
    id: scene.id,
    sceneRevision: scene.sceneRevision,
    villageSeed: scene.villageSeed,
    placeId: scene.placeId,
    placeName: scene.placeName,
    zoneId: scene.zoneId,
    area: scene.area,
    privateOwnerId: scene.privateOwnerId,
    privateAccessOwnerId: scene.privateAccessOwnerId,
    startedAt: scene.startedAt,
    openingGatheringId: scene.openingGatheringId,
    visitorIntroduction: scene.visitorIntroduction,
    lastActivityAt: scene.lastActivityAt,
    status: scene.status,
    participants: scene.participants,
    activeIds: scene.activeIds,
    sceneAttendance: scene.sceneAttendance,
    departedIds: scene.departedIds,
    accompanying: scene.accompanying,
    doorwayContacts: scene.doorwayContacts,
    accessPreviousZones: scene.accessPreviousZones,
    enteredFromZoneId: scene.enteredFromZoneId,
    trespass: scene.trespass,
    actorTrespasses: scene.actorTrespasses,
    movementAgreements: scene.movementAgreements,
    trespassEncounterKeys: scene.trespassEncounterKeys,
    trespassReaction: scene.trespassReaction,
  });
  snapshot.contactGeneration = scene.contactGeneration && structuredClone(scene.contactGeneration);
  return snapshot;
}

/** Complete private entries and exchanges; aliases become authority only if their entire block survives fitting. */
export function narrationContinuityContext(
  state: VillageState,
  scene: VenueScene,
  venue: VillageVenue,
  operationId: string,
  input: string,
  at: string,
  separateRecallFromEvidence = false,
  distinguishNpcMeetings = false,
  semantic?: RecallRanking["semantic"],
) {
  memoryRequire(state.seed === scene.villageSeed && scene.zoneId, "Scene continuity scope changed");
  const episodeId = sceneEpisodeId(state.seed, scene.id, operationId);
  const actors = [
    ...new Set([
      "player",
      ...(scene.sceneAttendance?.occupants ?? []).map((row) => row.characterId),
      ...scene.activeIds,
    ]),
  ]
    .filter((id) => !scene.departedIds?.includes(id))
    .map((id) => {
      const holder = continuityActor(state, id);
      memoryRequire(holder, "captured Scene actor no longer has an identity");
      const captured = scene.continuity && findCardCharacter(scene.continuity.facts, id);
      memoryRequire(!captured || captured.incarnation === holder.incarnation, "captured resident incarnation changed");
      return holder;
    });
  memoryRequire(actors.length <= 32, "the complete Scene witness roster exceeds the retained episode bound");
  const writerIds = scene.contactGeneration?.actorIds ?? scene.activeIds;
  const captured = sceneContinuityView(state, scene);
  const loreAudience = ["player", ...writerIds];
  const actorIds = actors.map(({ id }) => id);
  const sceneHolders = actors
    .filter((holder) => holder.id === "player" || writerIds.includes(holder.id))
    .sort((a, b) => a.id.localeCompare(b.id, "en"));
  const history = selectEpisodeHistory(state.episodes, state.continuity, sceneHolders, input, 256_000, scene.id, {
    placeId: scene.placeId,
    ranking: { semantic },
  });
  const episodesById = new Map(state.episodes.records.map((episode) => [episode.id, episode]));
  const priorShared: (typeof history.episodes)[number][] = [];
  if (scene.status !== "opening" && writerIds.length) {
    for (const view of [...(history.linkedEpisodes?.values() ?? [])].reverse()) {
      if (!view.sceneId || view.sceneId === scene.id || priorShared.some((prior) => prior.sceneId === view.sceneId))
        continue;
      const shared = history.sharedEpisode?.(view.id);
      if (shared) priorShared.push(shared);
      if (priorShared.length === 2) break;
    }
  }
  const prior = priorShared[0];
  const recentViews = [
    ...(prior ? [history.previousSharedEpisode?.(prior.id), prior].filter((view) => view !== undefined) : []),
    ...history.episodes.slice(-2),
  ];
  const recent = recentViews.flatMap((view) => {
    const words = sharedLoreWords(episodesById.get(view.id)!, view, loreAudience);
    return words.length ? [{ id: view.id, words }] : [];
  });
  const recentWords = recent
    .flatMap((row) => row.words)
    .join("\n")
    .slice(-2400);
  const recentEpisodeIds = new Set(recent.map((row) => row.id));
  const recentNpcIds = [
    ...new Set(
      recentViews.flatMap((episode) =>
        episode.segments.flatMap((line) =>
          line.perceivedBy.player === "words" && state.worldPlaces.npcs[line.speakerId] ? [line.speakerId] : [],
        ),
      ),
    ),
  ];
  const npcArrivals = (excluded: readonly string[] = []) =>
    Object.values(capturePlaceContext(state, scene.placeId, actorIds, input, excluded, recentNpcIds).npcs).filter(
      ({ id }) => !actorIds.includes(id),
    );
  const arrivalLimit = 4;
  const shortlist = npcArrivals().slice(0, arrivalLimit);
  const metNpcs = distinguishNpcMeetings && shortlist.length ? npcEncounterIndex(state) : undefined;
  if (metNpcs && shortlist.every(({ id }) => metNpcs.has(id))) {
    const unfamiliar = npcArrivals([...metNpcs.keys()])[0];
    if (unfamiliar) shortlist.splice(arrivalLimit - 1, 1, unfamiliar);
  }
  const npcCandidates = shortlist.map((npc) => ({
    npc,
    holder: continuityActor(state, npc.id)!,
    met: metNpcs?.has(npc.id),
  }));
  const holders = [...sceneHolders, ...npcCandidates.map((row) => row.holder)].sort((a, b) =>
    a.id.localeCompare(b.id, "en"),
  );
  const room: Extract<ContinuityHolder, { kind: "room" }> = {
    kind: "room",
    placeId: scene.placeId,
    zoneId: scene.zoneId,
  };
  const views = holders.flatMap((holder) =>
    continuityViews(
      state.continuity,
      holder,
      at,
      continuityProtectionUnits(state.continuity, holder, episodeSourceGraph(state.episodes.records, holder)),
    ),
  );
  // Required entries have no heuristic token ceiling; the Engine must fit them intact before purchase.
  const capacity = Buffer.byteLength(JSON.stringify(state.continuity)) * 2 + 1024;
  const circumstances = (state.narrative?.situations ?? [])
    .filter(
      (row) =>
        row.status === "active" &&
        (row.scope === "village" ||
          row.targets.some((target) => target.venueId === scene.placeId && target.zoneId === scene.zoneId)),
    )
    .map((situation) => {
      const episode = state.episodes.records.findLast((episode) =>
        episode.commandReceipts.some(
          (receipt) =>
            receipt.kind === "circumstance" &&
            receipt.targetId === situation.id &&
            receipt.revision === situation.revision &&
            (receipt.circumstance?.summary ?? receipt.text) === situation.summary,
        ),
      );
      memoryRequire(episode, "current circumstance has no canonical continuity source");
      const receipt = episode.commandReceipts.find(
        (receipt) =>
          receipt.kind === "circumstance" &&
          receipt.targetId === situation.id &&
          receipt.revision === situation.revision &&
          (receipt.circumstance?.summary ?? receipt.text) === situation.summary,
      )!;
      const roots = episode.continuityVersionIds
        .map((id) => state.continuity.versions.find((version) => version.id === id)!)
        .filter((version) =>
          version.sources.some((source) => source.episodeId === episode.id && source.committedReceiptId === receipt.id),
        )
        .map((version) => version.rootId);
      return { situation, episode, receipt, roots };
    });
  const circumstanceRoots = new Set(circumstances.flatMap(({ roots }) => roots));
  const requiredRoots = nativeCircumstanceRoots(state, at, views, { placeId: scene.placeId, zoneId: scene.zoneId });
  const recallQuery = input;
  const speech = /^\s*(?:"([^"\r\n]*)"|“([^“”\r\n]*)”)\s*$/du.exec(input);
  const speechRange = speech?.indices?.[1] ?? speech?.indices?.[2];
  const spoken = speech?.[1] ?? speech?.[2] ?? "";
  const mentionEnd = spoken.indexOf(",");
  const mention = mentionEnd > 0 ? spoken.slice(0, mentionEnd).trim().toLocaleLowerCase("en-US") : "";
  const namedReminder = scene.participants.some(({ name }) => name.toLocaleLowerCase("en-US") === mention);
  const rememberStart = (speechRange?.[0] ?? 0) + (namedReminder ? mentionEnd + 1 : 0);
  const remember =
    separateRecallFromEvidence && speechRange
      ? /^\s*(?:please\s+)?remember\s+this(?:\s+for\s+(?<qualification>[^:\r\n]{1,60}))?\s*:\s*(?<fact>\S[^\r\n]*?)\s*$/diu.exec(
          input.slice(rememberStart, speechRange[1]),
        )
      : null;
  const fact = remember?.groups?.fact?.replace(/[.!]+$/u, "").trimEnd();
  const factRange = remember?.indices?.groups?.fact;
  const local = actors.filter(
    ({ id }) => scene.activeIds.includes(id) && id !== "player" && contactPosition(scene, id) === scene.zoneId,
  );
  const targetId = scene.contactGeneration?.targetId;
  const onlyListener = local.length === 1 ? local[0] : undefined;
  const onlyListenerAddressed =
    onlyListener &&
    scene.participants.some(
      ({ characterId, name }) => characterId === onlyListener.id && name.toLocaleLowerCase("en-US") === mention,
    );
  const recipientId =
    local.find(({ id }) => id === targetId)?.id ??
    (remember && onlyListener && (onlyListenerAddressed || (!mention && !remember.groups?.qualification))
      ? onlyListener.id
      : undefined);
  const clarifyMemoryRecipient = !!fact && !recipientId && local.length > 1;
  // shortcut: gate only a single quoted “remember this:” fact until mixed-intent speech has a structured input.
  const requestedMemory =
    fact &&
    factRange &&
    !clarifyMemoryRecipient &&
    !/[.!?"“”]/u.test(fact) &&
    Buffer.byteLength("Player said: " + fact) < CONTINUITY_TEXT_BYTES &&
    local.some(({ id }) => !recipientId || id === recipientId)
      ? {
          start: rememberStart + factRange[0],
          end: rememberStart + factRange[0] + fact.length,
          ...(recipientId ? { recipientId } : {}),
        }
      : undefined;
  const memoryChange = !!requestedMemory;
  const readOnlyRecall = separateRecallFromEvidence;
  const opening = scene.status === "opening";
  const actorSelection = selectActorContinuity(state.continuity, state.episodes, holders, at, {
    query: recallQuery,
    bytes: capacity,
    identity: (id) => continuityActor(state, id),
    requiredIds: [...requiredRoots].filter((id) => views.some((view) => view.id === id)),
    includeExtraInitiative: opening,
    recentEpisodeIds,
    ranking: { recent: recentWords, semantic },
    semanticHolders: new Set(sceneHolders.map(continuityHolderKey)),
  });
  const repairs = sceneRepairOffers(state, scene, room, at);
  const roomSelection = selectRoomContinuity(state.continuity, state.episodes, room, at, {
    query: input,
    bytes: capacity,
    requiredIds: [],
    preferredIds: repairs.flatMap((repair) => repair.entries),
    wholeRoom: false,
    viewers: new Set(loreAudience),
  });
  const parts: Part[] = [];
  let alias = 0;
  const sourceAlias = () => "h:" + ++alias;
  const emptyPart = (): Omit<Part, "block"> => ({
    targets: [],
    sources: {},
    provenance: {},
    episodeIds: [],
    offered: [],
  });
  const relationships = relationshipAttitudes(state.continuity, holders);
  if (relationships.length)
    parts.push({
      ...emptyPart(),
      block: {
        text: JSON.stringify({ relationships }),
        evidenceId: "relationship-attitudes",
        optional: "memory",
        pruningPriority: 1,
      },
    });
  // Raw witness views are larger than the rendered transcript. Fit the model-facing
  // transcript below, with a separate ceiling on raw projection work.
  const transcriptBudget = 6_144;
  const recallBudget = 750;
  const episodeOrder = new Map(state.episodes.records.map((row, index) => [row.id, index]));
  const contextScopes = new Map(
    [...actors, ...npcCandidates.map((row) => row.holder)].map((holder) => [holder.id, holder.incarnation]),
  );
  const historyPart = (view: (typeof history.episodes)[number], transcript: boolean, sharedOnly = false): Part => {
    let localAlias = 0;
    const exchangeNumber = episodeOrder.get(view.id)! + 1,
      episode = state.episodes.records[exchangeNumber - 1],
      offeredView = transcript || sharedOnly ? view : callbackView(episode, view, recallQuery),
      { interaction, ...recall } = projectEpisodeRecall(
        state,
        episode,
        offeredView,
        sceneHolders,
        actors,
        transcript ? contextScopes : new Map(contextScopes),
        sharedOnly ? undefined : () => `h:${exchangeNumber}.${++localAlias}`,
        offeredView === view && !sharedOnly ? undefined : new Set(offeredView.segments.map((line) => line.id)),
      ),
      compact = compactSceneExchange(interaction, recall.sources, exchangeNumber, transcript);
    const text = JSON.stringify({
      interaction: transcript ? compact.exchange : { ...compact.exchange, at: interaction.at },
      ...(transcript ? {} : { earlierRecall: true }),
      ...(offeredView === view ? {} : { excerpt: true }),
    });
    return {
      ...emptyPart(),
      ...recall,
      sources: compact.sources,
      sharedLoreWords: sharedLoreWords(episode, offeredView, loreAudience),
      block: {
        text,
        evidenceId: "episode-context:" + view.id,
        optional: "history",
        ...(transcript ? { transcript: true, transcriptAt: interaction.at, transcriptAudience: compact.audience } : {}),
      },
    };
  };
  const transcript = appendHistoryWithin(
    history.episodes.map((view) => historyPart(view, true)),
    transcriptBudget,
    (part) => estimatedTextTokens(part.block.text),
  );
  const transcriptIds = new Set(transcript.map((part) => part.episodeIds[0]));
  parts.push(...transcript);
  const returningIds = new Set(npcCandidates.map(({ npc }) => npc.id));
  const lastNpcExchange = [...(history.linkedEpisodes?.values() ?? [])].findLast((episode) =>
    episode.segments.some((line) => returningIds.has(line.speakerId) && line.perceivedBy.player === "words"),
  );
  const recallCandidates =
    scene.visitEvent && opening
      ? []
      : [...(history.recallCandidates ?? []), ...(lastNpcExchange ? [lastNpcExchange] : [])];
  const requiredKey = (target: ContinuityTarget, holderKey: string) =>
    actorSelection.required.some((row) => row.id === target.id && Object.hasOwn(row.heads, holderKey));
  for (const { npc, met } of npcCandidates)
    parts.push({
      ...emptyPart(),
      block: {
        text: JSON.stringify({
          [met ? "npcReturnCandidate" : "npcArrivalCandidate"]: {
            id: npc.id,
            profile: npcProfile(npc),
            ...(met !== undefined ? { metByPlayer: met } : {}),
            presence:
              "If their arrival is plausible, use this exact ID with npc.admit. Use witnessed history and private continuity only for this character. They can speak or hear after the player observes their arrival.",
          },
        }),
        evidenceId: "npc-candidate:" + npc.id,
      },
    });
  const emitted = new Set<string>();
  for (const { situation, episode, receipt, roots: rootIds } of circumstances) {
    const roots = new Set(rootIds);
    const groups = new Map<
      string,
      { text: string; knownFor: { actorId: string; source: string }[]; part: Omit<Part, "block"> }
    >();
    for (const view of views.filter((view) => roots.has(view.id))) {
      const key = continuityHolderKey(view.holder),
        source = continuityKnowledge(view, state.seed, episodeId),
        ref = sourceAlias();
      const groupId = JSON.stringify([view.id, view.version.text]);
      const group = groups.get(groupId) ?? { text: view.version.text, knownFor: [], part: emptyPart() };
      group.knownFor.push({ actorId: view.holder.kind === "actor" ? view.holder.id : "", source: ref });
      group.part.sources[ref] = source;
      if (view.current && view.holder.kind === "actor" && view.holder.id !== "player")
        group.part.offered.push({ holder: view.holder, ids: [view.id] });
      (group.part.provenance[key] ??= []).push(continuitySourceUnit(source));
      group.part.targets.push({
        id: view.id,
        recordRevision: view.recordRevision,
        heads: { [key]: view.headRevision },
      });
      group.part.episodeIds.push(episode.id, ...view.version.sources.map((source) => source.episodeId));
      groups.set(groupId, group);
    }
    for (const [key, group] of groups)
      parts.push({
        ...group.part,
        block: {
          text: JSON.stringify({
            currentCircumstance: {
              id: situation.id,
              scope: situation.scope,
              targets: situation.targets,
              text: group.text,
              knownFor: group.knownFor,
            },
          }),
          evidenceId: "circumstance-context:" + memoryHash([episode.id, receipt.id, key]),
        },
      });
    if (!groups.size) {
      const source = episode.grounding.find((source) => source.committedReceiptId === receipt.id)!;
      memoryRequire(source, "current circumstance has no native evidence");
      const unit = continuitySourceUnit(source),
        owners = [
          ...new Map(
            [...actors, room, ...circumstanceRoomOrigins(episode, receipt, episodesById)].map((holder) => [
              continuityHolderKey(holder),
              holder,
            ]),
          ).values(),
        ];
      if (
        owners.some((holder) =>
          continuityProtectionUnits(state.continuity, holder, episodeSourceGraph(state.episodes.records, holder)).has(
            unit,
          ),
        )
      )
        continue;
      parts.push({
        ...emptyPart(),
        episodeIds: [episode.id],
        provenance: Object.fromEntries(owners.map((holder) => [continuityHolderKey(holder), [unit]])),
        block: {
          text: JSON.stringify({
            privateWorldCircumstance: {
              id: situation.id,
              scope: situation.scope,
              targets: situation.targets,
              text: receipt.text,
              knowledge: "GM context only; no character audience",
            },
          }),
          evidenceId: "circumstance-context:" + memoryHash([episode.id, receipt.id]),
        },
      });
    }
  }
  const sharedPrivate = new Map<string, { part: Part; holders: { for: string; source: string }[] }>();
  const actorRefs = new Map(
    actorSelection.packet.entries
      .filter((entry) => !circumstanceRoots.has(entry.id))
      .map((entry) => [JSON.stringify([entry.for, entry.id]), sourceAlias()]),
  );
  const modelMemory = <T extends { offer?: (typeof actorSelection.packet.entries)[number]["offer"] }>(entry: T) =>
    readOnlyRecall && entry.offer
      ? {
          ...entry,
          offer: { ...entry.offer, contributions: entry.offer.contributions.map(({ by, act }) => ({ by, act })) },
        }
      : entry;
  for (const entry of actorSelection.packet.entries) {
    if (circumstanceRoots.has(entry.id)) continue;
    const holder = holders.find((row) => row.id === entry.for)!,
      key = continuityHolderKey(holder);
    if (emitted.has(JSON.stringify([key, entry.id]))) continue;
    const root = entry.parent ?? entry.id;
    const related = actorSelection.packet.entries.filter(
      (row) => row.for === entry.for && (row.id === root || row.parent === root),
    );
    memoryRequire(
      related.some((row) => row.id === root),
      "fitted continuity facet lost its complete parent",
    );
    const requiredRows = related.filter((row) =>
      actorSelection.required.some((target) => target.id === row.id && Object.hasOwn(target.heads, key)),
    );
    const group = requiredRows.length
      ? requiredRows.includes(entry)
        ? requiredRows
        : [entry]
      : opening
        ? related
        : related.slice(0, 2);
    const part = emptyPart(),
      entries = group
        .filter((row) => !emitted.has(JSON.stringify([key, row.id])))
        .map((row) => {
          emitted.add(JSON.stringify([key, row.id]));
          const view = views.find((view) => view.id === row.id && continuityHolderKey(view.holder) === key)!;
          const source = continuityKnowledge(view, state.seed, episodeId),
            ref = actorRefs.get(JSON.stringify([row.for, row.id]))!;
          part.sources[ref] = source;
          (part.provenance[key] ??= []).push(continuitySourceUnit(source));
          part.targets.push({ id: view.id, recordRevision: view.recordRevision, heads: { [key]: view.headRevision } });
          for (const episode of state.episodes.records)
            if (episode.continuityVersionIds.includes(view.version.id)) part.episodeIds.push(episode.id);
          part.episodeIds.push(...view.version.sources.map((source) => source.episodeId));
          if (row.current && holder.id !== "player" && continuityGuidesHolder(view))
            part.offered.push({ holder, ids: [row.id] });
          return {
            ...row,
            id: ref,
            ...(row.parent ? { parent: actorRefs.get(JSON.stringify([row.for, row.parent])) ?? row.parent } : {}),
          };
        });
    if (!entries.length) continue;
    const required = part.targets.some((target) => requiredKey(target, key));
    const plainRecall =
      !required &&
      entries.every(
        (row) =>
          (row.class === "experience" || row.class === "information") &&
          !row.current &&
          !row.owner &&
          !row.parent &&
          !row.offer &&
          !row.closed,
      );
    const packet: Part = {
      ...part,
      ...(entries.some((row) => row.offer?.state === "offered" && !row.closed) ? { openOffer: true } : {}),
      ...(plainRecall ? { plainRecall: true as const } : {}),
      block: {
        text: JSON.stringify(
          readOnlyRecall && plainRecall
            ? {
                recalledFacts: entries.map(({ id: _alias, for: actor, ...meaning }) => ({
                  ...meaning,
                  knownBy: [actor],
                })),
              }
            : { privateContinuity: entries.map(modelMemory) },
        ),
        evidenceId: "actor-context:" + parts.length,
        ...(!required ? { optional: "memory" as const } : {}),
      },
    };
    if (!required && group.length === 1 && entries.length === 1 && !entries[0].parent) {
      const { for: actor, id: source, ...meaning } = entries[0];
      const meaningKey = JSON.stringify([entry.id, meaning]);
      const knower = { for: actor, source };
      const prior = sharedPrivate.get(meaningKey);
      if (prior) {
        prior.holders.push(knower);
        prior.part.block.text = JSON.stringify(
          readOnlyRecall && prior.part.plainRecall
            ? { recalledFacts: [{ ...meaning, knownBy: prior.holders.map(({ for: actor }) => actor) }] }
            : { privateContinuity: [{ id: prior.holders[0].source, ...modelMemory(meaning), holders: prior.holders }] },
        );
        prior.part.sources[source] = part.sources[source];
        prior.part.provenance[key] = part.provenance[key];
        prior.part.targets.push(...part.targets);
        prior.part.offered.push(...part.offered);
        prior.part.episodeIds.push(...part.episodeIds);
        continue;
      }
      sharedPrivate.set(meaningKey, { part: packet, holders: [knower] });
    }
    parts.push(packet);
  }
  for (const entry of roomSelection.packet.entries) {
    const target = roomSelection.supplied.find((row) => row.id === entry.id)!;
    const versionId = state.continuity.records.find((row) => row.id === entry.id)!.heads[continuityHolderKey(room)]
      .versionId;
    const required = roomSelection.required.some((row) => row.id === entry.id);
    parts.push({
      ...emptyPart(),
      targets: [target],
      provenance: { [continuityHolderKey(room)]: [continuityVersionUnit(versionId)] },
      block: {
        text: JSON.stringify({ roomEntry: entry }),
        evidenceId: "room-context:" + entry.id,
        ...(!required ? { optional: "memory" as const } : {}),
      },
    });
  }
  for (const repair of repairs)
    parts.push({
      ...emptyPart(),
      block: {
        text: JSON.stringify({ repair }),
        evidenceId: "repair-context:" + repair.id,
        optional: "memory",
        requiresEvidence: repair.entries.map((id) => ["room-context:" + id]),
      },
    });
  parts.push({
    ...emptyPart(),
    block: {
      text: JSON.stringify({
        roomContinuity: {
          placeId: room.placeId,
          zoneId: room.zoneId,
          total: roomSelection.packet.total,
          complete: !roomSelection.packet.partial && roomSelection.required.length === roomSelection.packet.total,
          selection:
            !roomSelection.packet.partial && roomSelection.required.length === roomSelection.packet.total
              ? "complete"
              : "selective; omitted entries remain current",
        },
      }),
    },
  });
  const projectWorld = captured;
  const participants = new Set(["player", ...writerIds]);
  const recentProjectIds = new Set(
    recentViews.flatMap((view) => {
      if (!recentEpisodeIds.has(view.id)) return [];
      const episode = episodesById.get(view.id)!;
      return episode.commandReceipts.flatMap((receipt) => {
        if (receipt.kind !== "project" || !receipt.witnesses.includes("player")) return [];
        const project = projectWorld.projects.find((row) => row.id === receipt.targetId);
        const proof = project?.lifecycle?.spokenProofs.find(
          (row) =>
            row.sessionId === episode.sceneId &&
            row.submissionId === episode.submissionId &&
            participants.has(row.speakerId),
        );
        const sourceUnits = episode.dependencies["native:" + receipt.id] ?? [];
        return proof &&
          episode.grounding.some(
            (source) =>
              source.unitId === proof.lineId &&
              sourceUnits.includes(continuitySourceUnit(source)) &&
              source.perceptions.some((row) => row.actorId === "player" && row.channel === "words"),
          ) &&
          view.segments.some(
            (line) =>
              line.id === proof.lineId &&
              line.perceivedBy.player === "words" &&
              line.perceivedBy[proof.speakerId] === "words",
          )
          ? [receipt.targetId]
          : [];
      });
    }),
  );
  const projects = projectSpeechContexts(projectWorld, writerIds, recentWords, input, scene.placeId, recentProjectIds);
  const projectCandidates = projects.map((project) => {
    const record = projectWorld.projects.find((row) => row.id === project.projectId)!;
    return { id: project.projectId, title: record.title, phase: project.phase, venueId: record.venueId };
  });
  if (projectCandidates.length)
    parts.push({
      ...emptyPart(),
      block: { text: JSON.stringify({ projectCandidates }), evidenceId: "project-candidates", optional: "memory" },
    });
  for (const project of projects)
    parts.push({
      ...emptyPart(),
      block: {
        text: projectSpeechPrompt(projectWorld, [project]),
        evidenceId: "project-context:" + project.projectId,
        optional: "memory",
      },
    });
  const retained = new Set([...parts.filter((part) => !part.block.optional), ...transcript]);
  const asksForQuote = asksForRecallQuote(recallQuery);
  const queryTerms = new Set(recallTerms(recallQuery));
  const sharedPart = (view: (typeof history.episodes)[number], count: number, focus = false): Part => {
    const dialogue = view.segments.filter(({ kind }) => kind === "dialogue");
    const lines = dialogue.length ? dialogue : view.segments;
    const matches = focus
      ? lines.map((line) =>
          "text" in line && line.text ? new Set(recallTerms(line.text).filter((term) => queryTerms.has(term))).size : 0,
        )
      : [];
    const start = focus ? Math.max(0, matches.indexOf(Math.max(...matches))) : 0;
    return {
      ...historyPart({ ...view, segments: lines.slice(start, start + count) }, false, true),
      readOnly: true,
    };
  };
  const sizeOf = (parts: Part[]) => parts.reduce((total, part) => total + estimatedTextTokens(part.block.text), 0);
  const sharedWindows = asksForQuote
    ? []
    : priorShared.map((view) => {
        const previous = history.previousSharedEpisode?.(view.id);
        const anchor = sharedPart(view, 2);
        if (previous) {
          const neighbor = sharedPart(previous, 1);
          for (const lead of [anchor, sharedPart(view, 1)]) {
            const pair = [neighbor, lead];
            if (sizeOf(pair) <= recallBudget / 2) return pair;
          }
        }
        return [anchor];
      });
  const latestShared = history.linkedEpisodes?.get(priorShared[0]?.id);
  const matchingSharedTerms = new Set(
    sharedWindows[0]
      ?.at(-1)
      ?.sharedLoreWords.flatMap(recallTerms)
      .filter((term) => queryTerms.has(term)),
  );
  const scopedExcerpt =
    latestShared &&
    matchingSharedTerms.size >= 2 &&
    callbackView(episodesById.get(latestShared.id)!, latestShared, recallQuery) !== latestShared;
  const ordinaryRecall = readOnlyRecall && !opening && !asksForQuote && !memoryChange && !scopedExcerpt;
  // Keep a small recent conversation together when a precise ranked excerpt does not take precedence.
  const recentConversation = ordinaryRecall
    ? sharedWindows.find(
        (window) => window.some((part) => part.sharedLoreWords?.length) && sizeOf(window) <= recallBudget / 2,
      )
    : undefined;
  let recallTokens = 0;
  let recallBudgetDrops = 0;
  const takeRecall = (part: Part) => {
    const tokens = estimatedTextTokens(part.block.text);
    if (recallTokens + tokens > recallBudget) {
      recallBudgetDrops++;
      return false;
    }
    recallTokens += tokens;
    retained.add(part);
    return true;
  };
  const optional = parts.filter((part) => part.block.optional === "memory");
  const actorFact = (part: Part) => part.block.evidenceId?.startsWith("actor-context:");
  const words = new Set(
    transcript.flatMap((part) =>
      Object.values(part.sources).flatMap((source) =>
        source.kind === "speech"
          ? source.perceptions
              .filter((row) => row.channel === "words")
              .map((row) => JSON.stringify([row.actorId, row.text]))
          : [],
      ),
    ),
  );
  const editingMemory = memoryChange;
  const facts = optional.filter(
    (part) =>
      actorFact(part) &&
      (opening ||
        editingMemory ||
        !part.plainRecall ||
        !Object.values(part.sources).every((source) => words.has(JSON.stringify([source.actorId, source.excerpt])))),
  );
  const linkedRecall = () => {
    const fittedTargets = [...retained].flatMap((part) => part.targets);
    const linked = new Map<string, (typeof history.episodes)[number]>();
    for (const { id, heads } of fittedTargets)
      for (const view of views) {
        if (view.id !== id || view.holder.kind !== "actor" || !Object.hasOwn(heads, continuityHolderKey(view.holder)))
          continue;
        const holderId = view.holder.id;
        for (const source of view.version.sources) {
          const episode = history.linkedEpisodes?.get(source.episodeId);
          if (!episode || transcriptIds.has(episode.id) || linked.has(episode.id)) continue;
          const hasUnit =
            episode.groundedInput.some(
              (row) => row.for === holderId && row.id === source.id && row.text === source.excerpt,
            ) ||
            episode.segments.some(
              (line) =>
                line.id === source.unitId &&
                (line.perceivedBy[holderId] === "words" || line.perceivedBy[holderId] === "sight"),
            ) ||
            episode.letters?.some((row) => row.id === source.unitId && row.knownBy.includes(holderId));
          if (hasUnit) linked.set(episode.id, episode);
          if (linked.size >= 2) return [...linked.values()];
        }
      }
    return [...linked.values()];
  };
  const fittedRecallIds = new Set(transcriptIds);
  const recallLanes = new Map<string, "recent" | "ranked" | "linked">();
  const takeHistory = (window: Part[], lane: "recent" | "ranked" | "linked", prioritize = false) => {
    const fresh = window.filter((part) => !fittedRecallIds.has(part.episodeIds[0]));
    if (!fresh.length) return false;
    if (recallTokens + sizeOf(fresh) > recallBudget) {
      recallBudgetDrops += fresh.length;
      return false;
    }
    for (const part of fresh) {
      const related = (prioritize ? fresh : window).filter((other) => other !== part);
      if (lane === "recent") part.block.pruningPriority = 1;
      // The Engine prunes ordinary history before optional facts. Keep this competing evidence in the fact tier.
      if (prioritize) {
        part.block.optional = "memory";
        part.block.pruningPriority = 2;
      }
      // Linked context follows the anchor through Engine fitting. A recent two-turn excerpt fits as a unit.
      if (lane === "recent" || part.readOnly)
        part.block.requiresEvidence = related.map((other) => [other.block.evidenceId!]);
      takeRecall(part);
      parts.push(part);
      fittedRecallIds.add(part.episodeIds[0]);
      recallLanes.set(part.block.evidenceId!, lane);
    }
    return true;
  };
  const tryOlder = (linksFirst = false) => {
    const links = scene.visitEvent && opening ? [] : linkedRecall();
    const direct = recallCandidates.filter(({ id }) => history.directRecallIds?.has(id));
    let attempted = 0;
    for (const view of new Set(
      linksFirst ? [...direct, ...links, ...recallCandidates] : [...recallCandidates, ...links],
    )) {
      if (fittedRecallIds.has(view.id)) continue;
      if (attempted++ === 8) break;
      const part = historyPart(view, false);
      const lane = links.includes(view) ? "linked" : "ranked";
      const previous = !opening && !asksForQuote ? history.previousSharedEpisode?.(view.id) : undefined;
      if (previous && takeHistory([sharedPart(previous, 1), part], lane)) return true;
      if (takeHistory([part], lane)) return true;
    }
    return false;
  };
  const recalledQuote = (opening || asksForQuote) && tryOlder();
  const projectShortlist = optional.find((part) => part.block.evidenceId === "project-candidates");
  if (projectShortlist) takeRecall(projectShortlist);
  let rankedConversation = false;
  if (recentConversation && takeHistory(recentConversation, "recent")) {
    const direct = recallCandidates.filter(({ id }) => history.directRecallIds?.has(id) && !fittedRecallIds.has(id));
    // Let another relevant conversation supply evidence when the latest one was inconclusive.
    for (const candidate of [
      ...direct.filter(({ sceneId }) => sceneId !== prior?.sceneId && sceneId !== scene.id),
      ...direct.filter(({ sceneId }) => sceneId === prior?.sceneId || sceneId === scene.id),
    ].slice(0, 8)) {
      const view = history.sharedEpisode?.(candidate.id);
      if (!view) continue;
      const episode = episodesById.get(view.id)!;
      if (
        !sharedLoreWords(episode, view, loreAudience)
          .flatMap(recallTerms)
          .some((term) => queryTerms.has(term))
      )
        continue;
      const anchor = sharedPart(view, 1, true);
      const previous = history.previousSharedEpisode?.(view.id);
      const pair = previous ? [sharedPart(previous, 1), anchor] : [anchor];
      rankedConversation =
        (sizeOf(pair) <= recallBudget / 2 && takeHistory(pair, "ranked", true)) ||
        (sizeOf([anchor]) <= recallBudget / 2 && takeHistory([anchor], "ranked", true));
      if (rankedConversation) break;
    }
  }
  let count = 0;
  for (const part of facts) {
    if (recalledQuote && readOnlyRecall && part.plainRecall) continue;
    if (takeRecall(part) && ++count === (recalledQuote ? 1 : 2) && !opening) break;
  }
  if (!opening && !recalledQuote && !rankedConversation) tryOlder(!asksForQuote);
  for (const window of sharedWindows) if (window !== recentConversation) takeHistory(window, "recent");
  for (const part of optional) if (part !== projectShortlist && !actorFact(part)) takeRecall(part);
  const evidenceIds = new Set([...retained].map((part) => part.block.evidenceId));
  const bounded = parts
    .filter((part) => retained.has(part) && hasWritingEvidence(part.block, evidenceIds))
    .map((part): Part => (readOnlyRecall && part.plainRecall ? { ...part, readOnly: true } : part));
  const provenanceKeys = [...new Set(bounded.flatMap((part) => Object.keys(part.provenance)))];
  const references = episodeContextActors({ actors, room }, provenanceKeys);
  const roomReferences = episodeContextRooms({ actors, room }, provenanceKeys);
  const protections = continuityConstraints(state.continuity, [
    ...new Map(
      [...actors, room, ...npcCandidates.map((row) => row.holder), ...references].map((holder) => [
        continuityHolderKey(holder),
        holder,
      ]),
    ).values(),
  ]);
  const codeRequestedMemory =
    requestedMemory?.recipientId &&
    fact &&
    !/[*_[\]()`:]|^['‘]|\b(?:privately|to myself|in my head)\b/iu.test(fact) &&
    !protections.length &&
    !continuityConstraints(state.continuity, roomReferences).length;
  return {
    episodeId,
    actors,
    presentation: sceneSpriteSelection(scene, captured),
    npcCandidates,
    circumstance: offerSceneNarrative(
      state,
      scene,
      "circumstance-" + memoryHash([state.seed, scene.id, operationId]).slice(0, 32),
      new Date(at),
    ),
    calendar: capturedSceneCalendar({ startedAt: at }, state.timeZone),
    holders,
    room,
    repairs,
    at,
    memoryChange,
    requestedMemory,
    clarifyMemoryRecipient,
    codeRequestedMemory,
    parts: bounded,
    recall: {
      scopeFilteredCount: history.scopeFilteredCount ?? 0,
      rankedCount: recallCandidates.length,
      budgetDrops: recallBudgetDrops,
      lanes: recallLanes,
    },
    recentLore: bounded
      .filter((part) => part.sharedLoreWords)
      .sort((a, b) => episodeOrder.get(a.episodeIds[0])! - episodeOrder.get(b.episodeIds[0])!)
      .flatMap((part) => (part.sharedLoreWords ?? []).map((text) => ({ text, evidenceId: part.block.evidenceId! })))
      .filter(({ text }) => text.length <= 4000)
      .slice(-6),
    projects: projects.filter((project) => evidenceIds.has("project-context:" + project.projectId)),
    access: narrationAccessScopes(captured, ["player", ...writerIds]),
    residence: narrationResidenceContext(captured, ["player", ...writerIds]),
    places: narrationPlaceContext(captured, ["player", ...writerIds]),
    protections,
    roomReferences: readOnlyRoomContext(state, roomReferences),
    source: {
      seed: state.seed,
      episodeId,
      operationId,
      input,
      actors,
      visitorTrips: captured.visitors?.flatMap((person) =>
        person.trip && actors.some((actor) => actor.id === person.characterId)
          ? [{ characterId: person.characterId, arrivedAt: person.trip.arrivedAt, leavesAt: person.trip.leavesAt }]
          : [],
      ),
      scene: sourceScene(scene),
      venue: structuredClone(venue),
      historical: {},
    } satisfies NarrationReadset["source"],
  };
}

/** Called after Engine fitting, never before: only surviving evidence may be cited, changed or counted as offered. */
export function fittedNarrationReadset(
  state: VillageState,
  context: ReturnType<typeof narrationContinuityContext>,
  evidenceIds: string[],
): NarrationReadset {
  const parts = context.parts.filter((part) => evidenceIds.includes(part.block.evidenceId!));
  const citable = parts.filter((part) => !part.readOnly);
  const historical = Object.assign({}, ...citable.map((part) => part.sources)) as Record<string, ContinuityEvidence>;
  const readOnlyKnowledge = parts.filter((part) => part.readOnly).flatMap((part) => Object.values(part.sources));
  // Reserve the remaining episode slots for 32 keeps, 16 command proofs and their native receipts.
  memoryRequire(
    Object.values(historical).filter((source) => source.kind === "knowledge").length + readOnlyKnowledge.length <=
      1024 - 32 * 8 - 16 * 8 - 16,
    "required continuity evidence exceeds the retained request bound before generation",
  );
  const provenance: Record<string, string[]> = {};
  for (const part of parts)
    for (const [holder, units] of Object.entries(part.provenance))
      provenance[holder] = [...new Set([...(provenance[holder] ?? []), ...units])];
  const offered = new Map<string, NarrationReadset["offered"][number]>();
  for (const part of parts)
    for (const row of part.offered) {
      const key = continuityHolderKey(row.holder),
        prior = offered.get(key);
      offered.set(key, { holder: row.holder, ids: [...new Set([...(prior?.ids ?? []), ...row.ids])] });
    }
  const rooms = episodeContextRooms({ actors: context.actors, room: context.room }, Object.keys(provenance));
  const protectedRoots = [
    ...new Set([...context.protections, ...continuityConstraints(state.continuity, rooms)].map((row) => row.id)),
  ];
  const subjectIds = new Set([
    ...state.villagers.map((row) => row.characterId),
    ...context.actors.map((row) => row.id),
    ...context.npcCandidates.map((row) => row.npc.id),
    ...citable.flatMap((part) =>
      part.targets.flatMap((target) =>
        Object.keys(target.heads).flatMap((key) => {
          const record = state.continuity.records.find((row) => row.id === target.id)!,
            version = state.continuity.versions.find((row) => row.id === record.heads[key]?.versionId);
          return [...(version?.about.map((row) => row.id) ?? []), ...(record.owner ? [record.owner.id] : [])];
        }),
      ),
    ),
  ]);
  const subjects = [...subjectIds].flatMap((id) => {
    const actor = continuityActor(state, id);
    return actor ? [{ id: actor.id, incarnation: actor.incarnation }] : [];
  });
  memoryRequire(
    subjects.length <= 256,
    "required subject identity scope exceeds the retained request bound before generation",
  );
  const references = episodeContextActors({ actors: context.actors, room: context.room }, Object.keys(provenance));
  const candidates = context.npcCandidates.filter((row) => evidenceIds.includes("npc-candidate:" + row.npc.id));
  return {
    format: 1,
    setupAt: state.setupAt,
    capturedAt: context.at,
    calendar: context.calendar,
    sceneRevision: context.source.scene.sceneRevision,
    continuityRevision: state.continuity.revision,
    presentation: context.presentation,
    source: { ...context.source, historical, subjects },
    ...(readOnlyKnowledge.length ? { readOnlyKnowledge } : {}),
    ...(context.requestedMemory ? { requestedMemory: context.requestedMemory } : {}),
    ...(context.codeRequestedMemory ? { codeRequestedMemory: true as const } : {}),
    admission: {
      seed: state.seed,
      // The Scene request ID is local to one visit. Common continuity uses its Episode identity.
      operationId: context.episodeId,
      episodeId: context.episodeId,
      at: context.at,
      actors: context.actors.map(({ id, incarnation }) => ({ id, incarnation })),
      subjects,
      room: context.room,
      continuityRevision: state.continuity.revision,
      sourceActors: Object.fromEntries(
        [...new Set(parts.flatMap((part) => part.episodeIds))].map((id) => [
          id,
          state.episodes.records
            .find((row) => row.id === id)!
            .actors.map(({ id, incarnation }) => ({ id, incarnation })),
        ]),
      ),
      supplied: mergeTargets(citable.flatMap((part) => part.targets)),
      protectedRoots,
      protectionFingerprint: narrationProtectionFingerprint(state, [
        ...context.actors,
        context.room,
        ...candidates.map((row) => row.holder),
        ...references,
        ...rooms,
      ]),
      provenance,
    },
    offered: [...offered.values()].filter((row) => context.actors.some((actor) => actor.id === row.holder.id)),
    circumstance: context.circumstance,
    repairs: context.repairs.filter(
      (repair) =>
        evidenceIds.includes("repair-context:" + repair.id) &&
        repair.entries.every((id) => evidenceIds.includes("room-context:" + id)),
    ),
    npcCandidates: candidates.map(({ npc, holder, met }) => ({
      npc,
      incarnation: holder.incarnation,
      offered: offered.get(continuityHolderKey(holder))?.ids ?? [],
      ...(met !== undefined ? { met } : {}),
    })),
    projects: context.projects.filter((project) => evidenceIds.includes("project-context:" + project.projectId)),
    access: context.access,
    residence: context.residence,
    places: context.places,
  };
}
