import { personalDecisions } from "./personal-decisions.js";
import { personalOutcomes } from "../../../shared/contracts/relationships.js";
import { pendingMutualOffers } from "./scene-pending-proposals.js";
import { findCardCharacter } from "./visitors.js";
import { calendarAt, ZonedDate } from "../../../shared/helpers/zoned-date.js";
import { badRequest } from "./errors.js";
import {
  compactSceneExchange,
  projectEpisodeRecall,
  lastConversation,
  directCorrespondence,
  sharedSceneExchange,
  recalledContributions,
  type WitnessedContribution,
  activityRecall,
} from "./episode-recall.js";
import { witnessedMoment } from "./shared-encounter-recall.js";
import { readOnlyRoomContext } from "./continuity-context.js";
import type { ContinuityEvidence, ContinuityHolder, ContinuityTarget } from "../models/continuity-model.js";
import type { AcceptedEpisode } from "../models/episode-model.js";
import type { NarrationReadset } from "../models/narration-model.js";
import { narrationResidenceContext } from "./narration-residence.js";
import { narrationPlaceContext } from "./narration-place.js";
import type { VenueScene } from "../models/scene-model.js";
import type { VillageState, VillageVenue } from "../models/world.js";
import { coerceSession } from "../decoding/scene-codec.js";
import { passageSpeakerLabel, type ScenePassage } from "./scene-passage.js";
import { readPlayerIdentity } from "./player-identity.js";
import { episodeSourceGraph } from "../decoding/episode-codec.js";
import { continuityActor, supportsMutualOffer } from "./continuity-actors.js";
import {
  CONTINUITY_TEXT_BYTES,
  continuityHolderKey,
  continuityKnowledge,
  latestPerspectives,
  relationshipKey,
  continuityProtectionUnits,
  continuitySourceUnit,
  continuityVersionUnit,
  continuityGuidesHolder,
  continuityConstraints,
  continuityProtectionFingerprint,
} from "./continuity.js";
import {
  generationActorViews,
  rankRecallText,
  unavailableEvidenceVersions,
  relationshipViews,
  sceneReactionEpisodes,
  copiedSpeech,
  supportedSceneReaction,
  selectActorContinuity,
  selectRoomContinuity,
} from "./continuity-retrieval.js";
import { appendHistoryWithin, historyPressureBoundary, historySuffixStart, selectEpisodeHistory } from "./episodes.js";
import { memoryHash, memoryRequire } from "./memory-integrity.js";
import { estimatedTextTokens, recallTerms } from "./text-recall.js";
import type { RecallPriority } from "./recall-priority.js";
import { completeEvidence, type VenueWritingBlock } from "./venue-writing.js";
import { sceneContinuityView } from "./scene-continuity.js";
import { evaluateZoneAccess } from "./venue-access.js";
import { narrationAccessScopes } from "./narration-access.js";
import { sceneElapsed, capturedSceneCalendar } from "./scene-calendar.js";
import {
  positionedEpisodeLines,
  circumstanceRoomOrigins,
  episodeContextActors,
  episodeContextRooms,
  sceneEpisodeId,
} from "./episode-sources.js";
import { capturePlaceContext, npcProfile } from "./places.js";
import { namedNpcIds } from "./npc-index.js";
import { npcEncounterIndex } from "./npc-encounters.js";
import { offerSceneNarrative } from "./scene-narrative.js";
import { nativeCircumstanceRoots } from "./native-continuity.js";
import { sceneRepairOffers } from "./narration-circumstance.js";
import { sceneSpriteSelection } from "./sprite-expressions.js";
import { contactPosition } from "./venue-contact.js";
import { sceneSpeakerDirectory } from "./tagged-scene-reply.js";
import { sceneHearingAudience, scenePresentIds } from "./scene-record.js";
import { recalledAppointment, sceneAppointmentFacts } from "./agenda-overview.js";

type Part = {
  block: VenueWritingBlock;
  targets: ContinuityTarget[];
  sources: Record<string, ContinuityEvidence>;
  provenance: Record<string, string[]>;
  episodeIds: string[];
  offered: NarrationReadset["offered"];
  sharedLoreWords?: string[];
  passageReference?: true;
  contextKind?: "perspective" | "established";
  earlierWhisper?: true;
  witnessed?: ReadonlySet<string>;
  plainRecall?: true;
  readOnly?: true;
  uncitedTranscript?: true;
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
    conversationThrough: scene.conversationThrough,
    status: scene.status,
    participants: scene.participants,
    activeIds: scene.activeIds,
    sceneAttendance: scene.sceneAttendance,
    departedIds: scene.departedIds,
    accompanying: scene.accompanying,
    doorwayContacts: scene.doorwayContacts,
    accessPreviousZones: scene.accessPreviousZones,
    enteredFromZoneId: scene.enteredFromZoneId,
    arrival: scene.arrival,
    trespass: scene.trespass,
    actorTrespasses: scene.actorTrespasses,
    movementAgreements: scene.movementAgreements,
    companyRefusals: scene.companyRefusals,
    trespassEncounterKeys: scene.trespassEncounterKeys,
    unawareOccupants: scene.unawareOccupants,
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
  rememberFor?: string,
  recall?: RecallPriority,
  proposalSigners: string[] = [],
  recallInput = input,
  focusedActorId?: string,
  requiredRoomIds: string[] = [],
  sceneContextWindow?: number | null,
  dialogueOnlyHistory = false,
  passage?: ScenePassage,
) {
  memoryRequire(state.seed === scene.villageSeed && scene.zoneId, "Scene continuity scope changed");
  const episodeId = sceneEpisodeId(state.seed, scene.id, operationId);
  const actors = ["player", ...scenePresentIds(scene)].map((id) => {
    const holder = continuityActor(state, id);
    memoryRequire(holder, "captured Scene actor no longer has an identity");
    const captured = scene.continuity && findCardCharacter(scene.continuity.facts, id);
    memoryRequire(!captured || captured.incarnation === holder.incarnation, "captured resident incarnation changed");
    return holder;
  });
  memoryRequire(actors.length <= 32, "the complete Scene witness roster exceeds the retained episode bound");
  const writerIds =
    passage?.actors ?? (focusedActorId ? [focusedActorId] : (scene.contactGeneration?.actorIds ?? scene.activeIds));
  const captured = sceneContinuityView(state, scene);
  const loreAudience = ["player", ...writerIds];
  const actorIds = actors.map(({ id }) => id);
  const npcArrivals = (excluded: readonly string[] = []) =>
    Object.values(capturePlaceContext(state, scene.placeId, actorIds, recallInput, excluded, recall).npcs).filter(
      ({ id }) => !actorIds.includes(id),
    );
  const arrivalLimit = 4;
  const shortlist =
    (passage && !passage.meetLocal) || focusedActorId || (scene.status === "opening" && scene.visitEvent)
      ? []
      : npcArrivals().slice(0, arrivalLimit);
  // A focused public action still displays the local cast. Their introductions
  // do not make them participants in the selected character's private recall.
  const identityIds =
    focusedActorId && scene.contactGeneration?.sceneAction?.kind !== "whisper"
      ? actorIds.filter((id) => id !== "player" && contactPosition(scene, id) === scene.zoneId)
      : writerIds;
  const metNpcs =
    distinguishNpcMeetings && (shortlist.length || identityIds.some((id) => id.startsWith("npc:")))
      ? npcEncounterIndex(state)
      : undefined;
  if (metNpcs && shortlist.length && shortlist.every(({ id }) => metNpcs.has(id))) {
    const unfamiliar = npcArrivals([...metNpcs.keys()])[0];
    if (unfamiliar) shortlist.splice(arrivalLimit - 1, 1, unfamiliar);
  }
  const npcCandidates = shortlist.map((npc) => ({
    npc,
    holder: continuityActor(state, npc.id)!,
    met: metNpcs?.has(npc.id),
  }));
  const holders = [
    ...actors.filter((holder) => holder.id === "player" || writerIds.includes(holder.id)),
    ...npcCandidates.map((row) => row.holder),
  ].sort((a, b) => a.id.localeCompare(b.id, "en"));
  const room: Extract<ContinuityHolder, { kind: "room" }> = {
    kind: "room",
    placeId: scene.placeId,
    zoneId: scene.zoneId,
  };
  const action = scene.contactGeneration?.sceneAction;
  const publicRequest = !!focusedActorId && action?.kind !== "whisper";
  const localHistory = passage?.kind === "room" || publicRequest;
  const audience = [
    "player",
    ...(localHistory || passage?.kind === "doorway"
      ? sceneHearingAudience(scene)
          .filter(([, zone]) => zone === scene.zoneId)
          .map(([id]) => id)
      : writerIds),
  ].sort();
  const historyHolders =
    passage || publicRequest
      ? actors.filter(({ id }) => audience.includes(id))
      : action?.kind === "whisper"
        ? holders.filter(({ id }) => id === action.actorId)
        : holders;
  const sharedRoom = localHistory && writerIds.length > 0 && historyHolders.length === audience.length;
  const searchShared = sharedRoom && dialogueOnlyHistory && passage?.kind === "room" && !passage.privateGuidance;
  const localNames =
    passage?.meetLocal &&
    !writerIds.length &&
    audience.length === 1 &&
    !scene.unawareOccupants?.length &&
    npcCandidates.length
      ? namedNpcIds(state.worldPlaces, recallInput)
      : undefined;
  const returning =
    localNames?.size === 1
      ? npcCandidates.find(
          ({ npc, met }) => met && localNames.has(npc.id) && npc.associations.some((a) => a.placeId === scene.placeId),
        )
      : undefined;
  const history = selectEpisodeHistory(
    state.episodes,
    state.continuity,
    historyHolders,
    recallInput,
    256_000,
    scene.id,
    searchShared ? undefined : recall,
    {
      zoneId: scene.zoneId,
      ids: writerIds.filter((id) => contactPosition(scene, id) === scene.zoneId),
      alone: sceneHearingAudience(scene).length === 0,
      conversationThrough: scene.conversationThrough,
      sharedRoom,
      ...(action?.kind === "whisper" && !passage && { whisperPlayer: actors[0].incarnation }),
    },
    new Set(writerIds),
    sceneContextWindow,
  );
  const withheldVersions = unavailableEvidenceVersions(
    state.continuity,
    state.episodes,
    holders.filter((actor) => writerIds.includes(actor.id) && actor.id !== "player"),
    history.heardPlayerSpeech,
  );
  const views = generationActorViews(
    state.continuity,
    state.episodes,
    holders,
    at,
    state.worldPlaces.npcs,
    withheldVersions,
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
  const recallQuery = recallInput;
  const memoryChange = !!rememberFor;
  if (rememberFor) {
    if (!scene.activeIds.includes(rememberFor) || contactPosition(scene, rememberFor) !== scene.zoneId)
      throw badRequest("Choose someone in this Zone to receive the reminder.");
    if (!input.trim() || Buffer.byteLength("Player said: " + input.trim()) >= CONTINUITY_TEXT_BYTES)
      throw badRequest("That reminder is too long to save.");
  }
  const requestedMemory = rememberFor
    ? { start: input.length - input.trimStart().length, end: input.trimEnd().length, recipientId: rememberFor }
    : undefined;
  const readOnlyRecall = separateRecallFromEvidence;
  const opening = scene.status === "opening";
  const pendingOffers = proposalSigners.length ? pendingMutualOffers(state, views, proposalSigners, at) : [];
  const requiredOfferHolders = new Map(pendingOffers.map((offer) => [offer.id, new Set(offer.holders)]));
  // A rotating initiative slot is useful for the resident's own decisions.
  // It doesn't establish which of several private aims belongs in this Scene.
  const privateWhisper = action?.kind === "whisper" && !action.proposal;
  const voice = passage?.kind === "voice";
  const wishFocus = new Map<string, string>();
  const learnedWishes = new Map(
    views
      .filter(
        (v) =>
          passage?.kind === "room" &&
          v.holder.kind === "actor" &&
          v.holder.id === "player" &&
          v.version.class === "desire" &&
          v.current &&
          !v.repaired &&
          !v.version.closed,
      )
      .map((v) => [v.id, v]),
  );
  if (
    ((passage?.kind === "room" && !passage.privateGuidance && !scene.unawareOccupants?.length) ||
      privateWhisper ||
      voice) &&
    !continuityConstraints(state.continuity, [...actors, room]).length
  ) {
    for (const holder of holders) {
      if (
        !writerIds.includes(holder.id) ||
        (privateWhisper && holder.id !== action.actorId) ||
        !state.villagers.some((r) => r.characterId === holder.id)
      )
        continue;
      const choices = views.filter((view) => {
        const v = view.version;
        if (
          !view.current ||
          view.repaired ||
          v.class !== "desire" ||
          v.closed ||
          v.administrative ||
          v.parentId ||
          view.owner?.id !== holder.id ||
          view.owner.incarnation !== holder.incarnation ||
          continuityHolderKey(view.holder) !== continuityHolderKey(holder) ||
          v.about.some((a) => continuityActor(state, a.id)?.incarnation !== a.incarnation)
        )
          return false;
        const { wishPartner: partner, wishPlace: place } = v;
        if (voice) return partner === "personal" && !place && !v.wishDeed && !v.about.length;
        if (place && (place.placeId !== room.placeId || place.zoneId !== room.zoneId)) return false;
        return (
          typeof partner !== "object" ||
          holders.some(
            (h) =>
              h.id === partner.id &&
              h.incarnation === partner.incarnation &&
              (h.id === "player" || writerIds.includes(h.id)),
          )
        );
      });
      if (!choices.length) continue;
      if (choices.length === 1) {
        wishFocus.set(holder.id, choices[0].id);
        continue;
      }
      // A follow-up can refer to the aim the owner just voiced without repeating its words.
      const last = passage?.kind === "room" && sharedRoom ? history.episodes.at(-1) : undefined;
      const ranked = rankRecallText(choices, recallQuery, (v) => v.version.text)
        .map(({ row, score }) => ({
          row,
          score,
          meaning: recall?.(row.version.text, 1) ?? 0,
          situated: !!row.version.wishPlace || typeof row.version.wishPartner === "object",
          voiced:
            !!last &&
            [row, learnedWishes.get(row.id)].some((account) =>
              account?.version.sources.some(
                (s) =>
                  s.episodeId === last.id &&
                  s.kind === "speech" &&
                  s.actorId === holder.id &&
                  last.segments.some((line) => line.id === s.unitId && line.perceivedBy.player === "words"),
              ),
            ),
        }))
        .sort(
          (a, b) =>
            b.meaning - a.meaning ||
            b.score - a.score ||
            Number(b.situated) - Number(a.situated) ||
            Number(b.voiced) - Number(a.voiced),
        );
      const [first, second] = ranked;
      if (
        first.meaning !== second.meaning ||
        first.score !== second.score ||
        first.situated !== second.situated ||
        first.voiced !== second.voiced
      )
        wishFocus.set(holder.id, first.row.id);
    }
  }
  const actorSelection = selectActorContinuity(state.continuity, state.episodes, holders, at, {
    views,
    supportingNpcs: state.worldPlaces.npcs,
    requiredOfferHolders,
    wishFocus,
    query: recallQuery,
    bytes: capacity,
    identity: (id) => continuityActor(state, id),
    supportsOffer: (parties) => supportsMutualOffer(state, parties),
    requiredIds: [...requiredRoots].filter((id) => views.some((view) => view.id === id)),
    includeExtraInitiative: opening,
    recall,
  });
  const repairs = sceneRepairOffers(state, scene, room, at);
  const roomSelection = selectRoomContinuity(state, room, at, {
    query: recallInput,
    bytes: capacity,
    requiredIds: requiredRoomIds,
    preferredIds: repairs.flatMap((repair) => repair.entries),
    wholeRoom: false,
    withheldVersions,
    recall,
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
  // Mark only an observation underlying a visible, current Room entry. Neither a player's attempt nor a later claim can supply it.
  const visibleRooms = new Set(roomSelection.packet.entries.map((entry) => entry.id));
  const currentRoomVersions = new Set(
    state.continuity.records
      .filter((record) => visibleRooms.has(record.id) && !Object.keys(record.protection).length)
      .map((record) => record.heads[continuityHolderKey(room)].versionId),
  );
  const roomResults = new Set(
    state.continuity.versions
      .filter(
        (version) =>
          currentRoomVersions.has(version.id) && !version.administrative && version.room?.visibility === "observable",
      )
      .flatMap((version) =>
        version.sources
          .filter(
            (source) => source.kind === "observation" && source.unitId !== "input" && source.excerpt === version.text,
          )
          .map(continuitySourceUnit),
      ),
  );
  const provenance: Record<string, string[]> = {};
  const participants = focusedActorId ? holders.filter((h) => h.id === focusedActorId || h.id === "player") : holders;
  const opinionViews = views.filter((v) => !copiedSpeech(v));
  const reactions = sceneReactionEpisodes(views, state.episodes);
  const episodesById = new Map(state.episodes.records.map((episode) => [episode.id, episode]));
  const relationships = relationshipViews(state.continuity, participants, opinionViews);
  type Opinion = (typeof opinionViews)[number];
  const linked = new Map<string, { view: Opinion; absent?: Part }[]>();
  const bindSceneView = (view?: Opinion, absent?: Part) => {
    if (!view) return false;
    const id = reactions.get(view.version.id);
    if (!id) return false;
    const group = linked.get(id) ?? [];
    group.push({ view, absent });
    linked.set(id, group);
    return true;
  };
  const attitudes: string[][] = [];
  for (const row of relationships) {
    if (bindSceneView(row.view)) continue;
    attitudes.push([row.for, row.about, row.perspective]);
    if (row.view) (provenance[continuityHolderKey(row.owner)] ??= []).push(continuityVersionUnit(row.view.version.id));
  }
  const privatePair =
    writerIds.length === 1 &&
    (action?.kind === "whisper" ||
      sceneHearingAudience(scene).every(
        ([id, zone]) => zone !== scene.zoneId || id === writerIds[0] || id === "player",
      ));
  // The visitor can ask about someone who is elsewhere. Only the local speaker's
  // own account can guide this turn. Never extend the audience or transcript.
  const privateVisit =
    privatePair &&
    dialogueOnlyHistory &&
    passage?.kind === "room" &&
    !passage.privateGuidance &&
    !focusedActorId &&
    actors.length === 2 &&
    sceneHearingAudience(scene).every(([id]) => actorIds.includes(id));
  if (privateVisit) {
    const owner = actors.find((a) => a.id === writerIds[0]);
    if (owner && state.villagers.some((v) => v.characterId === owner.id)) {
      const subjects = state.villagers
        .filter((v) => v.characterId !== owner.id)
        .map((v) => continuityActor(state, v.characterId)!);
      const latest = latestPerspectives(state.continuity);
      const recent = subjects
        .flatMap((subject) => {
          const current = latest.get(relationshipKey(owner, subject));
          if (!current?.id || !current.text) return [];
          const view = opinionViews.find(
            (v) =>
              v.version.id === current.id &&
              v.current &&
              v.holder.kind === "actor" &&
              v.holder.id === owner.id &&
              !v.version.closed &&
              !v.repaired,
          );
          if (!view) return [];
          const name = findCardCharacter(state, subject.id)!.cardSnapshot.name;
          const score = recall?.(name + "\n" + current.text, 1) ?? 0;
          if (score <= 0 && Date.parse(at) - Date.parse(view.version.at) > 7 * 86400000) return [];
          return [{ name, score, view }];
        })
        .sort((a, b) => b.score - a.score || b.view.version.createdRevision - a.view.version.createdRevision)[0];
      if (recent) {
        const key = continuityHolderKey(owner);
        const { view, name } = recent;
        const part: Part = {
          ...emptyPart(),
          passageReference: true,
          contextKind: "perspective",
          uncitedTranscript: true,
          provenance: { [key]: [continuityVersionUnit(view.version.id)] },
          block: {
            text:
              "Private guidance for the resident alone. This person is elsewhere. Let the resident decide what to share if relevant. This cue alone gives the player no knowledge. Respect earlier disclosures. " +
              JSON.stringify({ for: owner.id, about: name, view: view.version.text }),
            evidenceId: "absent-perspective",
            optional: "memory",
            pruningPriority: 1,
          },
        };
        if (!bindSceneView(view, part)) parts.push(part);
      }
    }
  }
  if (privatePair && contactPosition(scene, writerIds[0]) === scene.zoneId) {
    const resident = writerIds[0];
    const { dating, units } = personalDecisions(state, resident);
    if (units.size) {
      // A committed private decision survives independently of optional
      // feelings. Only the two parties receive its dependency.
      parts.push({
        ...emptyPart(),
        passageReference: true,
        contextKind: "established",
        provenance: Object.fromEntries(
          actors
            .filter((a) => a.id === "player" || a.id === resident)
            .map((a) => [continuityHolderKey(a), [...units.values()]]),
        ),
        block: {
          evidenceId: "private-agreement",
          text: JSON.stringify({
            privateAgreement: { resident, with: "player", status: personalOutcomes[dating ?? "separate"] },
          }),
        },
      });
    }
  }
  const privateViews = (rows: string[][], provenance: Part["provenance"], evidence: string[] = []): Part => ({
    ...emptyPart(),
    provenance,
    contextKind: "perspective",
    ...(passage && { passageReference: true as const }),
    block: {
      text:
        "Private Perspectives [resident, toward, view]. Guide only the owner's behavior. Keep these private. Never use opinions as testimony or assume reciprocity. " +
        JSON.stringify(rows),
      evidenceId: evidence.length ? "relationship-attitudes:" + evidence[0] : "relationship-attitudes",
      ...(evidence.length && { requiresEvidence: evidence.map((id) => [id]) }),
      optional: "memory",
      pruningPriority: 1,
    },
  });
  if (attitudes.length) parts.push(privateViews(attitudes, provenance));
  const perspective =
    focusedActorId &&
    privatePair &&
    views
      .filter(
        (view) =>
          view.holder.kind === "actor" &&
          view.holder.id === focusedActorId &&
          view.owner?.id === view.holder.id &&
          view.owner.incarnation === view.holder.incarnation &&
          view.current &&
          !view.version.closed &&
          view.version.class === "perspective" &&
          view.version.facet === "boundary" &&
          actorSelection.packet.entries.some((e) => e.id === view.id && e.for === focusedActorId) &&
          view.version.about.some(
            ({ id, incarnation }) =>
              id === "player" && incarnation === actors.find((actor) => actor.id === "player")?.incarnation,
          ),
      )
      .sort(
        (left, right) =>
          Number(right.version.facet === "boundary") - Number(left.version.facet === "boundary") ||
          right.version.at.localeCompare(left.version.at) ||
          left.id.localeCompare(right.id),
      )[0];
  if (perspective)
    parts.push({
      ...emptyPart(),
      contextKind: "perspective",
      provenance: {
        [continuityHolderKey(perspective.holder)]: [continuityVersionUnit(perspective.version.id)],
      },
      block: {
        text:
          "Private perspective for the addressed resident. Use it as guidance. The resident decides whether to disclose it. " +
          JSON.stringify(perspective.version.text),
        evidenceId: "focused-perspective",
      },
    });
  if (passage || focusedActorId) {
    // Administrative corrections can have different Memory IDs for each witness.
    // Compare their current, authorized text and retain each holder's own version.
    const otherListeners = actors.filter((actor) => audience.includes(actor.id) && !holders.includes(actor));
    const witnesses = otherListeners.length
      ? views.concat(
          generationActorViews(
            state.continuity,
            state.episodes,
            otherListeners,
            at,
            state.worldPlaces.npcs,
            withheldVersions,
          ),
        )
      : views;
    const corrected = witnesses.filter(
      (view) =>
        view.repaired &&
        view.version.class !== "perspective" &&
        view.current &&
        !view.version.closed &&
        view.holder.kind === "actor" &&
        audience.includes(view.holder.id),
    );
    for (const [text, versions] of Map.groupBy(
      corrected.sort((a, b) => b.version.createdRevision - a.version.createdRevision),
      (view) => view.version.text,
    )) {
      if (!audience.every((id) => versions.some((v) => v.holder.kind === "actor" && v.holder.id === id))) continue;
      parts.push({
        ...emptyPart(),
        passageReference: true,
        contextKind: "established",
        uncitedTranscript: true,
        provenance: Object.fromEntries(
          versions.map((v) => [continuityHolderKey(v.holder), [continuityVersionUnit(v.version.id)]]),
        ),
        block: {
          optional: "memory",
          pruningPriority: 1,
          text:
            "Corrected account: " +
            text +
            "\nSource: correction, not a personal recollection. Only the stated details are established.",
          evidenceId: "shared-correction:" + memoryHash(versions.map((v) => v.version.id)),
        },
      });
    }
  }
  const recallBudget = 750;
  const episodeOrder = new Map(state.episodes.records.map((row, index) => [row.id, index]));
  const contextScopes = new Map(
    [...actors, ...npcCandidates.map((row) => row.holder)].map((holder) => [holder.id, holder.incarnation]),
  );
  const speakers = sceneSpeakerDirectory(scene, undefined, npcCandidates);
  const playerName = readPlayerIdentity(captured).name;
  const playerLabel =
    playerName && playerName !== "Player" && passageSpeakerLabel(playerName) ? playerName + " (player)" : "Player";
  const performerLabel = (id: string) => {
    if (id === "player") return playerLabel;
    if (!writerIds.includes(id) || !findCardCharacter(captured, id)) return;
    const name = scene.participants.find((p) => p.characterId === id)?.name;
    return name && passageSpeakerLabel(name) && speakers.resolveAlias(name)?.id === id ? name : undefined;
  };
  const names =
    passage?.kind === "room" && !passage.privateGuidance && sharedRoom && audience.length > 2
      ? new Map(
          scene.participants
            .filter((p) => speakers.resolveAlias(p.name)?.id === p.characterId)
            .map((p) => [p.characterId, p.name]),
        )
      : undefined;
  const calendar = capturedSceneCalendar({ startedAt: at }, state.timeZone);
  // Outside the live transcript both sides share one message. Keep the actual
  // player words separate from any guesses or questions in the response.
  const earlierExchange = ({ player, speech, reply }: NonNullable<VenueWritingBlock["sharedExchange"]>) =>
    [speech ?? (player && "Player said\n" + player), reply && "Scene reply\n" + reply].filter(Boolean).join("\n\n");
  const historyPart = (
    view: (typeof history.episodes)[number],
    transcript: boolean,
    compactOlderRecall = false,
  ): Part => {
    const when =
      transcript &&
      (sharedRoom || action?.kind === "whisper") &&
      capturedSceneCalendar({ startedAt: view.at }, state.timeZone);
    const stamp = when
      ? {
          transcriptAt: when.date + " " + when.time + " " + when.weekday,
          ...(localHistory &&
            Date.parse(calendar.instant) - Date.parse(when.instant) >= 300_000 && {
              sharedElapsed: sceneElapsed(when, calendar),
            }),
        }
      : undefined;
    if (passage || publicRequest) {
      const episode = state.episodes.records[episodeOrder.get(view.id)!];
      const { exchange, provenance, splitAudience, witnessed } = sharedSceneExchange(
        state,
        episode,
        view,
        !transcript && returning ? ["player", returning.npc.id] : audience,
        transcript ? contextScopes : new Map(contextScopes),
        playerLabel,
        performerLabel,
        stamp && episode.room?.placeId === scene.placeId && episode.room.zoneId === scene.zoneId ? names : undefined,
      );
      // Only a paired exchange gets separate chat roles. A lone voice or a
      // surviving player line needs its audience and caption in the text itself.
      const paired = transcript && passage?.kind !== "voice" && !!exchange.reply;
      return {
        ...emptyPart(),
        episodeIds: [episode.id],
        uncitedTranscript: true,
        witnessed,
        provenance,
        block: {
          text: paired ? [exchange.player, exchange.reply].filter(Boolean).join("\n\n") : earlierExchange(exchange),
          evidenceId: "episode-context:" + view.id,
          optional: "history",
          ...(transcript && {
            transcript: true,
            transcriptOrdinal: history.ordinal?.get(view.id),
            transcriptAudience: splitAudience ? "everyone here unless marked" : audience,
            ...stamp,
            ...(paired && { sharedExchange: exchange }),
          }),
        },
      };
    }
    let localAlias = 0;
    const exchangeNumber = episodeOrder.get(view.id)! + 1,
      episode = state.episodes.records[exchangeNumber - 1],
      { interaction, ...recall } = projectEpisodeRecall(
        state,
        episode,
        view,
        historyHolders,
        actors,
        transcript ? contextScopes : new Map(contextScopes),
        () => `h:${exchangeNumber}.${++localAlias}`,
      ),
      compact = compactSceneExchange(
        interaction,
        recall.sources,
        exchangeNumber,
        transcript,
        episode,
        (id) => continuityActor(state, id)?.incarnation,
        roomResults,
        dialogueOnlyHistory || writerIds.every((id) => contactPosition(scene, id) === scene.zoneId)
          ? ["player", ...writerIds.filter((id) => id !== "player")].sort()
          : undefined,
        dialogueOnlyHistory && (transcript || compactOlderRecall),
        (caption) => speakers.resolveAlias(caption)?.id,
      );
    const text = JSON.stringify({
      interaction: transcript
        ? compact.exchange
        : {
            ...compact.exchange,
            at: interaction.at,
            ...("pastDialogue" in compact.exchange && { witnesses: compact.audience }),
          },
      ...(transcript ? {} : { earlierRecall: true }),
    });
    return {
      // The compact format can omit citation aliases for shared dialogue.
      // Use the exact projected contributions, never the Memory's own text.
      witnessed: new Set(
        Object.values(recall.sources)
          .filter((source) => source.kind === "speech" || source.kind === "observation")
          .map(continuitySourceUnit),
      ),
      ...emptyPart(),
      ...recall,
      sources: compact.sources,
      ...("pastDialogue" in compact.exchange && { uncitedTranscript: true as const }),
      sharedLoreWords: sharedLoreWords(episode, view, loreAudience),
      block: {
        text,
        evidenceId: "episode-context:" + view.id,
        optional: "history",
        ...(transcript
          ? {
              transcript: true,
              sharedExchange: compact.sharedExchange,
              transcriptAt: dialogueOnlyHistory ? interaction.at.replace(/:\d{2}\.\d{3}Z$/u, "Z") : interaction.at,
              ...stamp,
              transcriptAudience: compact.audience,
              transcriptOrdinal: history.ordinal?.get(view.id),
            }
          : {}),
      },
    };
  };
  const exchanges = history.episodes.map((view) => historyPart(view, true)).filter((part) => part.block.text);
  const weight = (part: Part) => estimatedTextTokens(part.block.text);
  const transcript =
    sceneContextWindow === undefined
      ? appendHistoryWithin(exchanges, 6_144, weight)
      : sceneContextWindow
        ? exchanges
        : exchanges.slice(
            historyPressureBoundary(
              exchanges,
              historySuffixStart(exchanges, 6_144, weight),
              ({ block }) => block.transcriptOrdinal,
            ),
          );
  const transcriptAfter = parts.length;
  const topic = (text: string) => {
    text = text.replace(/^"|"$/gu, "");
    const comma = text.indexOf(",");
    if (comma < 1) return text;
    const name = text.slice(0, comma).trim();
    return speakers.resolveAlias(name) || speakers.shortCaption(name) ? text.slice(comma + 1).trim() : text;
  };
  const contributions: WitnessedContribution[] = [];
  // An explicit approach to one familiar local can draw on what both heard.
  // This never adds them to today's audience or the live transcript.
  const priorAudience = returning ? ["player", returning.npc.id] : audience;
  if ((searchShared || returning) && !opening) {
    const sources = returning
      ? selectEpisodeHistory(
          state.episodes,
          state.continuity,
          [...historyHolders, returning.holder],
          recallInput,
          0,
          scene.id,
          undefined,
          undefined,
          new Set([returning.npc.id]),
        ).sceneSources
      : history.sceneSources;
    const visible = new Set(transcript.map((part) => part.episodeIds[0]));
    for (const view of sources?.values() ?? []) {
      if (
        visible.has(view.id) ||
        (returning && !episodesById.get(view.id)?.actors.some((a) => a.id === returning.npc.id))
      )
        continue;
      sharedSceneExchange(
        state,
        episodesById.get(view.id)!,
        view,
        priorAudience,
        new Map(contextScopes),
        playerLabel,
        performerLabel,
        undefined,
        contributions,
      );
    }
  }
  const latest = transcript.at(-1)?.block;
  const cue = Array.isArray(latest?.transcriptAudience) ? latest.sharedExchange?.player : undefined;
  // A named addressee may corroborate a subject but cannot be the only match.
  const conversation = recalledContributions(
    contributions,
    topic(recallInput),
    [recallInput, cue].join("\n"),
    episodeOrder,
    recall,
  );
  const sharedRecall = history.sharedRecall ?? [];
  const previousExchange = history.episodes.at(-1);
  const elapsedMinutes =
    previousExchange && Math.floor((Date.parse(calendar.instant) - Date.parse(previousExchange.at)) / 60_000);
  const local = new ZonedDate(at, calendar.timeZone);
  const appointments = sceneAppointmentFacts(
    state,
    writerIds,
    views,
    local,
    passage || focusedActorId ? audience : undefined,
  );
  // An earlier suggestion can still be in the transcript. Show the current
  // shared record even when it is empty, without exposing private bookings.
  const showCalendar = sharedRoom && passage?.kind === "room" && !passage.privateGuidance;
  if (showCalendar || appointments.confirmedAppointments || (localHistory && appointments.recentAppointments))
    parts.push({
      ...emptyPart(),
      ...(localHistory && { passageReference: true as const }),
      block: {
        text:
          JSON.stringify(
            localHistory
              ? { ...(showCalendar && { confirmedAppointments: [] }), ...appointments }
              : { confirmedAppointments: appointments.confirmedAppointments },
          ) +
          (showCalendar && !appointments.confirmedAppointments
            ? "\nNo current booking shared here. Agreeing to meet leaves the hour open until both accept it."
            : "") +
          (showCalendar && (appointments.confirmedAppointments || appointments.recentAppointments)
            ? "\nA booking does not prove attendance."
            : ""),
        evidenceId: "confirmed-appointments",
      },
    });
  // Permission is shared only with the issuer and player in this venue.
  if (localHistory && audience.length === 2 && venue.access?.permissions.length) {
    const playerInvitations = (venue.zones ?? []).flatMap((zone) => {
      const decision = evaluateZoneAccess(venue, zone, "player", {
        sceneId: scene.id,
        at: local,
        environment: state.narrative,
      });
      const grant =
        decision.allowed &&
        decision.permissionId &&
        venue.access?.permissions.find((g) => g.id === decision.permissionId);
      return grant && writerIds.includes(grant.issuerId) && audience.includes(grant.issuerId)
        ? [
            {
              to: zone.name,
              from: grant.issuerId,
              duration: grant.duration,
              ...(grant.expiresAt && { until: grant.expiresAt }),
            },
          ]
        : [];
    });
    if (playerInvitations.length)
      parts.push({
        ...emptyPart(),
        passageReference: true as const,
        block: { text: JSON.stringify({ playerInvitations }), evidenceId: "shared-permission" },
      });
  }
  const instant = local.getTime();
  const bookedEpisodes = new Set<string>();
  const activities = new Set<string>();
  for (const booking of state.residentPlans.appointments ?? []) {
    const time = booking.time;
    if (
      booking.cancelled ||
      !booking.termsVersionId ||
      time.date !== calendar.date ||
      instant < calendarAt(local, time.date, time.startMinute).getTime() ||
      instant >= calendarAt(local, time.date, time.endMinute).getTime() ||
      time.venueId !== scene.placeId ||
      (time.zoneId ?? "exterior") !== scene.zoneId ||
      !scene.activeIds.includes(booking.resident.id) ||
      contactPosition(scene, booking.resident.id) !== scene.zoneId
    )
      continue;
    const known = (id: string, incarnation: string) =>
      views.some(
        (view) =>
          view.id === booking.id &&
          view.current &&
          !view.repaired &&
          view.holder.kind === "actor" &&
          view.holder.id === id &&
          view.holder.incarnation === incarnation,
      );
    if (!known("player", booking.playerIncarnation) || !known(booking.resident.id, booking.resident.incarnation))
      continue;
    const offer = state.continuity.records.find((record) => record.id === booking.id)?.offer;
    const terms = state.continuity.versions.find((version) => version.id === booking.termsVersionId);
    if (
      offer?.termsVersionId !== booking.termsVersionId ||
      terms?.rootId !== booking.id ||
      terms.agenda?.kind !== "offer" ||
      terms.agenda.actorId !== booking.resident.id ||
      terms.agenda.activity !== booking.activity ||
      memoryHash(terms.agenda.time) !== memoryHash(time)
    )
      continue;
    if (booking.resident.id === writerIds[0]) activities.add(booking.activity);
    const parties = ["player", booking.resident.id];
    for (const source of terms.sources) {
      if (
        source.kind !== "speech" ||
        source.actorId !== booking.resident.id ||
        (source.act !== "offer" && source.act !== "accept")
      )
        continue;
      const view = sharedRecall.find((row) => row.id === source.episodeId);
      if (
        view?.segments.some(
          (line) =>
            line.id === source.unitId &&
            "text" in line &&
            line.text === source.excerpt &&
            parties.every((id) => line.perceivedBy[id] === "words"),
        )
      )
        bookedEpisodes.add(source.episodeId);
    }
  }
  const reunion = (hit: ReturnType<typeof recalledContributions>) => {
    if (
      !privateVisit ||
      !contributions.length ||
      hit?.companions ||
      hit?.primary.sceneId === scene.id ||
      passage?.meetLocal ||
      scene.unawareOccupants?.length ||
      activities.size > 1
    )
      return;
    const resident = scene.participants.find((p) => p.characterId === writerIds[0]);
    if (!resident || !continuityActor(state, resident.characterId)) return;
    const activity = [...activities][0] ?? resident.doing;
    if (!hit && !scene.submissions.length) {
      const related = activityRecall(contributions, activity, [playerLabel, resident.name], episodeOrder);
      if (related) return related;
    }
    return lastConversation(
      contributions,
      resident.characterId,
      episodeOrder,
      topic(recallInput),
      !scene.submissions.length,
      hit?.primary,
    );
  };
  // Someone elsewhere in the venue is not a listener. Keep the actual
  // two-person audience for both the letter lookup and its provenance.
  const aloneTogether =
    searchShared &&
    !opening &&
    !focusedActorId &&
    !passage.meetLocal &&
    !scene.unawareOccupants?.length &&
    writerIds.length === 1 &&
    audience.length === 2 &&
    audience.includes(writerIds[0]) &&
    actorIds.every((id) => audience.includes(id) || !!contactPosition(scene, id));
  const firstExchange = aloneTogether && !transcript.some((p) => p.block.sharedExchange?.player);
  const letters =
    aloneTogether &&
    directCorrespondence(
      state,
      historyHolders,
      history.correspondence ?? [],
      recallInput,
      privateVisit && !scene.submissions.length,
      firstExchange ? local : undefined,
    );
  // Room versions own physical truth. Exclude their old descriptions from
  // incidental scenery. A witnessed removal can explain a later action in
  // another Zone, but never establishes the object's current owner.
  const changes = new Map<string, boolean>();
  if (passage?.meetLocal && !returning && !scene.unawareOccupants?.length)
    for (const version of state.continuity.versions) {
      if (!version.room) continue;
      for (const source of version.sources) {
        if (source.kind !== "observation") continue;
        changes.set(
          JSON.stringify([source.episodeId, source.unitId]),
          version.closed?.reason === "ended" && version.room.visibility === "observable",
        );
      }
    }
  // A room revision links the present description to an event. Recall a
  // witnessed passage from that event, never the attempted input or an old
  // state as current truth. Corrections and hidden versions end the trail.
  const roomHistory = () => {
    if (!changes.size || !currentRoomVersions.size || !history.sceneSources) return [];
    const active = new Set<string>();
    const rows = [];
    for (let i = state.continuity.versions.length - 1; i >= 0; i--) {
      const version = state.continuity.versions[i]!;
      if (currentRoomVersions.has(version.id)) active.add(version.rootId);
      if (!active.has(version.rootId)) continue;
      if (version.closed || version.administrative || version.room?.visibility !== "observable") {
        active.delete(version.rootId);
        continue;
      }
      for (const source of version.sources) {
        if (source.kind !== "observation" || source.unitId === "input" || source.excerpt !== version.text) continue;
        const view = history.sceneSources.get(source.episodeId);
        const episode = episodesById.get(source.episodeId);
        if (!view || !episode || episode.room?.placeId !== room.placeId || episode.room.zoneId !== room.zoneId)
          continue;
        const seen = view.segments.filter(
          (s) => s.kind === "narration" && "text" in s && audience.every((id) => s.perceivedBy[id] === "sight"),
        );
        if (!seen.some((s) => s.id === source.unitId)) continue;
        // Keep at most one passage per root. With multiple results in
        // one turn we cannot tell which event belongs with this entry.
        if (
          episode.segments.some((line) => line.id !== source.unitId && changes.has(JSON.stringify([view.id, line.id])))
        )
          continue;
        const lines = episode.segments.filter(
          (line) => line.id !== source.unitId && line.zoneId === room.zoneId && seen.some((s) => s.id === line.id),
        );
        const performed = lines.filter((line) => line.performedBy);
        if (performed.length > 1) continue;
        const action = seen.find((s) => s.id === (performed[0] ?? lines[0])?.id);
        if (!action) continue;
        rows.push({ root: version.rootId, view: { ...view, groundedInput: [], letters: [], segments: [action] } });
        active.delete(version.rootId);
        break;
      }
    }
    return rows;
  };
  const changesSeen = roomHistory();
  // A solo return can recall one observation of this exact place. Reuse the
  // filtered Scene sources and the ordinary recall allowance, never Room truth.
  const placeMemory = () => {
    if (returning || !passage?.meetLocal || audience.length !== 1 || writerIds.length || scene.unawareOccupants?.length)
      return;
    const visible = new Set(transcript.map((part) => part.episodeIds[0]));
    const rows: WitnessedContribution[] = [];
    for (const view of history.sceneSources?.values() ?? []) {
      const episode = episodesById.get(view.id)!;
      if (visible.has(episode.id) || !episode.room) continue;
      const here = new Set<string>();
      for (const { line, positions } of positionedEpisodeLines(episode))
        if (positions.get("player") === line.zoneId && line.zoneId) {
          const removed = changes.get(JSON.stringify([episode.id, line.id]));
          if (
            removed ||
            (removed === undefined &&
              episode.sceneId !== scene.id &&
              episode.room.placeId === scene.placeId &&
              line.zoneId === scene.zoneId)
          )
            here.add(line.id);
        }
      for (const line of view.segments) {
        if (
          !here.has(line.id) ||
          line.kind !== "narration" ||
          line.perceivedBy.player !== "sight" ||
          !("text" in line) ||
          !line.text
        )
          continue;
        rows.push({ view, input: false, id: line.id, text: line.text });
      }
    }
    return recalledContributions(rows, recallInput, recallInput, episodeOrder, recall);
  };
  const completeExchange = (
    hit: ReturnType<typeof recalledContributions>,
  ): ReturnType<typeof recalledContributions> => {
    const pair = reunion(hit);
    if (pair || !hit || hit.companions) return pair ?? hit;
    // A question in the recalled reply may be answered in the next turn.
    // Preserve adjacent shared speech without asserting that it settled anything.
    const first = hit.primary;
    if (!first.segments.some((s) => "text" in s && s.text && /[?？]/u.test(s.text))) return hit;
    const heard = contributions.filter(
      (row) =>
        row.input &&
        row.view.sceneId === first.sceneId &&
        episodeOrder.get(row.view.id) === episodeOrder.get(first.id)! + 1,
    );
    const next = heard[0]?.view;
    // A fresh question can simply change the subject. Keep a tentative
    // answer ("I'm guessing. Right hand?") without attaching unrelated queries.
    if (!next || heard.every((row) => /^[^.!?。！？]*[?？]\s*$/u.test(row.text))) return hit;
    const ids = new Set(heard.map((row) => row.id));
    // A mixed narrative reply can have several long paragraphs before the
    // last question. Preserve that entire paragraph, without inventing speech.
    const last = first.segments.at(-1);
    const longReply =
      first.segments.length > 1 &&
      last &&
      "text" in last &&
      last.text &&
      /[?？]/u.test(last.text) &&
      first.segments.every((s) => s.kind === "narration") &&
      estimatedTextTokens(first.segments.map((s) => ("text" in s ? s.text : "")).join("\n")) > recallBudget / 2;
    return {
      primary: longReply ? { ...first, segments: [last] } : first,
      companions: [
        { ...next, groundedInput: next.groundedInput.filter((r) => ids.has(r.id)), segments: [], letters: [] },
      ],
    };
  };
  // A local can have answered entirely in prose. An intact witnessed
  // passage preserves the exchange without turning narration into speech.
  const priorLocalExchange = (): ReturnType<typeof recalledContributions> => {
    const id = writerIds[0];
    if (!firstExchange || !metNpcs?.has(id)) return;
    const last = contributions.findLast(({ view, intactNarration }) => {
      if (!intactNarration || view.sceneId === scene.id || view.at >= at) return false;
      const episode = episodesById.get(view.id)!;
      return (
        episode.segments.every((line) => line.heardBy.every((listener) => audience.includes(listener))) &&
        historyHolders.every((h) => episode.actors.some((a) => a.id === h.id && a.incarnation === h.incarnation)) &&
        episode.segments.some((line) => line.contributorId === id)
      );
    });
    return last && { primary: last.view };
  };
  const exchange = completeExchange(conversation) ?? priorLocalExchange();
  const incidental = exchange ? undefined : placeMemory();
  // An explicit match within a linked Episode beats its generic excerpt.
  const historical =
    exchange ??
    (!changesSeen.length || changesSeen.some(({ view }) => view.id === incidental?.primary.id)
      ? incidental
      : undefined);
  const requiredKey = (target: ContinuityTarget, holderKey: string) =>
    actorSelection.required.some((row) => row.id === target.id && Object.hasOwn(row.heads, holderKey));
  for (const { npc, met } of npcCandidates)
    parts.push({
      ...emptyPart(),
      ...(passage?.meetLocal && { passageReference: true }),
      block: {
        text: JSON.stringify({
          localNpc: {
            ...(passage?.meetLocal && !/[\[\]|\r\n]/u.test(npc.name + npc.label)
              ? { arrival: `[meet ${npc.name} | ${npc.label.trim() || "local"}]` }
              : { id: npc.id }),
            profile: npcProfile(npc),
            ...(met !== undefined ? { metByPlayer: met } : {}),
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
      if (!view.version.administrative && view.current && view.holder.kind === "actor" && view.holder.id !== "player")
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
        ...(localHistory &&
          audience.every((id) => group.knownFor.some(({ actorId }) => actorId === id)) && {
            passageReference: true as const,
            // Preserve each holder's knowledge proof without granting citation or edit authority.
            readOnly: true as const,
          }),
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
          const informal = view.offer?.state === "offered" && !row.offer;
          const appointment = row.offer && recalledAppointment(state, view, local);
          if (!informal)
            part.targets.push({
              id: view.id,
              recordRevision: view.recordRevision,
              heads: { [key]: view.headRevision },
            });
          for (const episode of state.episodes.records)
            if (episode.continuityVersionIds.includes(view.version.id)) part.episodeIds.push(episode.id);
          part.episodeIds.push(...view.version.sources.map((source) => source.episodeId));
          // Administrative accounts can guide the reply but have no originating Episode for initiative.
          if (
            !view.version.administrative &&
            !informal &&
            !appointment &&
            row.current &&
            holder.id !== "player" &&
            continuityGuidesHolder(view)
          )
            part.offered.push({ holder, ids: [row.id] });
          const [statement] = view.version.sources;
          const heardFrom =
            dialogueOnlyHistory &&
            row.class === "perspective" &&
            row.owner === row.for &&
            !view.repaired &&
            view.version.sources.length === 1 &&
            statement?.kind === "speech" &&
            statement.actorId !== row.for &&
            statement.actorId &&
            statement.excerpt === row.text &&
            statement.perceptions.some(
              (perception) =>
                perception.actorId === row.for && perception.channel === "words" && perception.text === row.text,
            )
              ? statement.actorId
              : undefined;
          return {
            ...row,
            ...(heardFrom && { heardWords: { from: heardFrom, text: row.text }, text: undefined }),
            ...(appointment ? { offer: undefined, agenda: undefined, appointment } : {}),
            id: ref,
            ...(row.parent ? { parent: actorRefs.get(JSON.stringify([row.for, row.parent])) ?? row.parent } : {}),
          };
        });
    if (!entries.length) continue;
    const required = part.targets.some((target) => requiredKey(target, key));
    const plainRecall =
      !required &&
      !group.some((row) => actorSelection.authored.get(row.id)?.class === "information") &&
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
    if (
      (!required || actorSelection.authored.has(entry.id) || requiredOfferHolders.has(entry.id)) &&
      group.length === 1 &&
      entries.length === 1 &&
      !entries[0].parent
    ) {
      const { for: actor, id: source, ...meaning } = entries[0];
      const meaningKey = JSON.stringify([entry.id, modelMemory(meaning)]);
      const knower = { for: actor, source };
      const prior = sharedPrivate.get(meaningKey);
      if (prior) {
        if (required) delete prior.part.block.optional;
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
  const plainRoom = localHistory || (opening && scene.visitEvent);
  for (const entry of roomSelection.packet.entries) {
    const target = roomSelection.supplied.find((row) => row.id === entry.id)!;
    const versionId = state.continuity.records.find((row) => row.id === entry.id)!.heads[continuityHolderKey(room)]
      .versionId;
    const required = roomSelection.required.some((row) => row.id === entry.id);
    parts.push({
      ...emptyPart(),
      ...(!entry.concealed && { passageReference: true as const }),
      targets: [target],
      provenance: { [continuityHolderKey(room)]: [continuityVersionUnit(versionId)] },
      block: {
        text: JSON.stringify({ roomEntry: plainRoom ? { text: entry.text } : entry }),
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
          complete: roomSelection.required.length === roomSelection.packet.total,
          selection:
            roomSelection.required.length === roomSelection.packet.total
              ? "complete"
              : "selective; omitted entries remain current",
        },
      }),
    },
  });
  function selectParts(
    transcript: Part[],
    compactOlderRecall = false,
    earlier?: Part,
    searched = !!earlier,
    topical = historical,
  ) {
    const transcriptIds = new Set(transcript.map((part) => part.episodeIds[0]));
    const sceneParts = [...parts.slice(0, transcriptAfter), ...transcript, ...parts.slice(transcriptAfter)];
    const bookedRecall = sharedRecall.filter((view) => bookedEpisodes.has(view.id) && !transcriptIds.has(view.id));
    const rankedRecall = (history.recallCandidates ?? []).filter(
      (view) => !searched || !history.sceneWindow.has(view.id),
    );
    const conversationalRecall =
      scene.visitEvent && opening
        ? []
        : [
            // A second fuzzy match from the same transcript can compete with the recovered exchange.
            ...rankedRecall,
            ...(sharedRoom || sharedRecall.some((view) => transcriptIds.has(view.id))
              ? []
              : (history.incidentalSharedRecall ?? [])),
          ];
    const recallCandidates = [...new Set([...bookedRecall, ...conversationalRecall])];
    const retained = new Set([...sceneParts.filter((part) => !part.block.optional), ...transcript]);
    let recallTokens = 0;
    const takeRecall = (part: Part, limit = recallBudget) => {
      const tokens = estimatedTextTokens(part.block.text);
      if (recallTokens + tokens > limit) return false;
      recallTokens += tokens;
      retained.add(part);
      return true;
    };
    const optional = sceneParts.filter((part) => part.block.optional === "memory");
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
    // The public passage writer never receives actor-context packets.
    // Charging these again can displace the private views it actually reads.
    const facts =
      passage?.kind === "room"
        ? []
        : optional.filter(
            (part) =>
              actorFact(part) &&
              (opening ||
                !part.plainRecall ||
                !Object.values(part.sources).every((source) =>
                  words.has(JSON.stringify([source.actorId, source.excerpt])),
                )),
          );
    // Reserve linked episodes before any other path can fit one in isolation.
    const linkedAccounts = topical?.companions
      ? [topical.primary, ...topical.companions].map((view) => bookedRecall.find((row) => row.id === view.id) ?? view)
      : undefined;
    const earlierIds = new Set(transcriptIds);
    for (const view of linkedAccounts ?? []) earlierIds.add(view.id);
    const rankedIds = new Set(history.recallCandidates?.map((view) => view.id));
    let fullRankedExchange = false;
    const earlierHeading = (view: (typeof recallCandidates)[number]) => {
      const then = capturedSceneCalendar({ startedAt: view.at }, state.timeZone);
      const name = episodesById.get(view.id)?.placeName;
      const place = name ? ", " + JSON.stringify(name) : "";
      const conditional = returning
        ? "If you meet " + JSON.stringify(returning.npc.name) + ", both remember this. "
        : "";
      return conditional + `Earlier exchange (${then.weekday} ${then.date} ${then.time}${place})`;
    };
    const historicalPart = (view: (typeof recallCandidates)[number], compact = false) => {
      const part = historyPart(view, false, compact);
      if (part.block.text) {
        if (sharedRoom || returning) part.block.text = earlierHeading(view) + "\n" + part.block.text;
        else if (passage?.meetLocal && !writerIds.length)
          part.block.text =
            "Player saw this at " +
            JSON.stringify(episodesById.get(view.id)?.placeName ?? "an earlier stop") +
            " on " +
            capturedSceneCalendar({ startedAt: view.at }, state.timeZone).date +
            ". Past observation only.\n" +
            part.block.text;
      }
      return part;
    };
    const tryOlder = (candidates = recallCandidates, limit = recallBudget, priority = 0) => {
      let fallback: Part | undefined;
      const retain = (part: Part, episodeId: string) => {
        if (!takeRecall(part, limit)) return false;
        if (priority) part.block.pruningPriority = priority;
        sceneParts.push(part);
        earlierIds.add(episodeId);
        if (rankedIds.has(episodeId)) fullRankedExchange = true;
        return true;
      };
      for (const view of candidates) {
        if (earlierIds.has(view.id)) continue;
        if (fallback && !rankedIds.has(view.id)) return retain(fallback, fallback.episodeIds[0]);
        if (earlier?.episodeIds[0] === view.id) {
          if (retain(earlier, view.id)) return true;
          continue;
        }
        const episode = episodesById.get(view.id)!;
        const ordinaryExcerpt =
          !sharedRoom && dialogueOnlyHistory && priority === 0 && !bookedEpisodes.has(view.id) && !view.letters?.length;
        const excerpt = ordinaryExcerpt ? witnessedMoment(episode, view, writerIds, undefined, recall) : view;
        if (!excerpt) continue;
        let part = historicalPart(excerpt, compactOlderRecall && priority === 0);
        if (!part.block.text) continue;
        if (
          ordinaryExcerpt &&
          excerpt.segments.length &&
          (excerpt.groundedInput.length || excerpt.segments.length > 1) &&
          recallTokens + estimatedTextTokens(part.block.text) > limit
        ) {
          part = historyPart(
            { ...excerpt, groundedInput: [], segments: excerpt.segments.slice(0, 1) },
            false,
            compactOlderRecall,
          );
        }
        if (
          ordinaryExcerpt &&
          rankedIds.has(view.id) &&
          recallTokens + estimatedTextTokens(historyPart(view, false, compactOlderRecall).block.text) > limit
        ) {
          // Give a complete, shorter topical exchange a chance before using a fragment of a much longer one.
          if (!fallback && recallTokens + estimatedTextTokens(part.block.text) <= limit) fallback = part;
          continue;
        }
        if (retain(part, view.id)) return true;
      }
      return fallback ? retain(fallback, fallback.episodeIds[0]) : false;
    };
    // A repaired source is withheld. Give its authorized replacement space before incidental recall.
    const corrections = optional.filter((part) => part.block.evidenceId?.startsWith("shared-correction:"));
    for (const part of corrections) takeRecall(part);
    const bookedAdded = bookedRecall.length > 0 && tryOlder(bookedRecall, recallBudget, 3);
    if (letters) {
      const part: Part = {
        ...emptyPart(),
        passageReference: true,
        contextKind: "perspective",
        uncitedTranscript: true,
        provenance: letters.provenance,
        episodeIds: letters.episodeIds,
        block: {
          text: "Private correspondence between you two. " + JSON.stringify(letters.exchange),
          evidenceId: "direct-correspondence",
          optional: "memory",
          pruningPriority: 2,
        },
      };
      if (takeRecall(part)) sceneParts.push(part);
    }
    if (history.whisperRecall?.length) {
      // Search the recipient's eligible projections on both sides. Reserve
      // matching disclosures first, then spend spare room on complete replies.
      const terms = new Set(recallTerms(recallInput));
      const words = (view: (typeof recallCandidates)[number]) =>
        view.groundedInput
          .filter((r) => r.channel === "words")
          .map((r) => r.text)
          .join("\n");
      const ranked = rankRecallText(history.whisperRecall, recallInput, (view) =>
        [words(view), ...view.segments.map((line) => ("text" in line ? line.text : ""))].join("\n"),
      );
      let remaining = recallBudget - recallTokens;
      const selected = [];
      for (const { row: view, score } of ranked) {
        if (!score && selected.length) break;
        if (earlierIds.has(view.id)) continue;
        // If the cue belongs only to the recipient's answer, don't lose it.
        const reply =
          score && !recallTerms(words(view)).some((t) => terms.has(t))
            ? view.segments.filter((s) => "text" in s && recallTerms(s.text).some((t) => terms.has(t)))
            : [];
        const part = historicalPart({ ...view, segments: reply, letters: [] }, true);
        const size = estimatedTextTokens(part.block.text);
        if (size > remaining) continue;
        remaining -= size;
        const full = historicalPart(view, true);
        selected.push({ view, part, full, extra: estimatedTextTokens(full.block.text) - size });
        if (!remaining) break;
      }
      // Prefer a short intact reply over a long one that would crowd out several.
      for (const item of selected.sort((a, b) => a.extra - b.extra)) {
        if (item.extra > remaining) break;
        remaining -= item.extra;
        item.part = item.full;
      }
      for (const { view, part } of selected.sort(
        (a, b) => episodeOrder.get(a.view.id)! - episodeOrder.get(b.view.id)!,
      )) {
        part.earlierWhisper = true;
        part.block.pruningPriority = 2;
        if (takeRecall(part)) {
          earlierIds.add(view.id);
          sceneParts.push(part);
        }
      }
    }
    const expanded =
      !earlier && !compactOlderRecall && topical?.compact && tryOlder([topical.primary], recallBudget, 2);
    let topicalAdded = !!expanded;
    if (!earlier && topical && !expanded) {
      if (linkedAccounts) {
        const views = linkedAccounts;
        const accounts = views.map((view) => historyPart(view, false));
        const listeners = audience.filter((id) => id !== "player").map(performerLabel);
        // Label consecutive player-only excerpts together. A later reply
        // must neither remove their attribution nor acquire it itself.
        const heard = listeners.length && listeners.every(Boolean) ? listeners.join(", ") : undefined;
        const playerOnly = views.map((v) => !!heard && v.groundedInput.length > 0 && !v.segments.length);
        const firstGroupEnd = playerOnly.findIndex((only, i) => only && playerOnly[i - 1] && !playerOnly[i + 1]);
        const headings = views.map(earlierHeading);
        let ordinal = 0;
        for (const [i, { block }] of accounts.entries()) {
          if (!block.text) continue;
          const grouped = playerOnly[i] && (playerOnly[i - 1] || playerOnly[i + 1]);
          ordinal = grouped ? ordinal + 1 : 0;
          const stamp = ordinal <= 1 || headings[i] !== headings[i - 1] || views[i].sceneId !== views[i - 1].sceneId;
          block.text = [
            stamp && headings[i],
            ordinal === 1 && `What the player told ${heard}, in order`,
            ordinal ? ordinal + ". " + block.text : block.text,
            i === firstGroupEnd &&
              "For questions about this, use what the player said, including corrections. Keep it secondhand without inventing other sources.",
          ]
            .filter(Boolean)
            .join("\n");
        }
        // A later account can contradict either earlier one. Fit and prune the set together.
        if (
          accounts.every((p) => p.block.text && !transcriptIds.has(p.episodeIds[0])) &&
          recallTokens + accounts.reduce((n, p) => n + estimatedTextTokens(p.block.text), 0) <= recallBudget
        ) {
          for (const part of accounts) {
            part.block.requiresEvidence = accounts.filter((p) => p !== part).map((p) => [p.block.evidenceId!]);
            part.block.pruningPriority = bookedEpisodes.has(part.episodeIds[0]) ? 3 : 2;
            takeRecall(part);
            sceneParts.push(part);
          }
          topicalAdded = true;
        }
      } else topicalAdded = tryOlder([topical.compact ?? topical.primary], recallBudget, 2);
    }
    if (!opening || !scene.visitEvent) {
      const encounterLimit = Math.min(recallBudget, recallTokens + Math.floor(recallBudget / 2));
      for (const view of history.encounterRecall ?? []) {
        // Give a topical match from this exchange its first chance before spending its one evidence block.
        if (!rankedIds.has(view.id)) tryOlder([view], encounterLimit, 1);
      }
    }
    const earlyRecall = bookedAdded || topicalAdded || (opening && tryOlder());
    for (const part of optional.filter((part) => !actorFact(part) && !corrections.includes(part))) takeRecall(part);
    // Prefer the history of retained Room facts to incidental matches.
    for (const { root, view } of changesSeen) {
      const id = "room-context:" + root;
      if (earlierIds.has(view.id) || !sceneParts.some((p) => p.block.evidenceId === id && retained.has(p))) continue;
      const part = historicalPart(view);
      if (!part.block.text || !takeRecall(part)) continue;
      part.block.requiresEvidence = [[id]];
      sceneParts.push(part);
      earlierIds.add(view.id);
    }
    if (!topical && !earlier && incidental) tryOlder([incidental.primary], recallBudget, 1);
    let factsAdded = 0;
    for (const part of facts) {
      if (!takeRecall(part) || opening) continue;
      if (++factsAdded === 1 && !earlyRecall) tryOlder();
      if (factsAdded === 2) break;
    }
    if (!opening && !factsAdded && !earlyRecall) tryOlder();
    // A highly relevant exchange can exceed the entire recall allowance. Keep one complete,
    // jointly witnessed unit when no ranked exchange fitted. Never cut a citable source in half.
    if (!dialogueOnlyHistory && (!opening || !scene.visitEvent) && rankedRecall.length && !fullRankedExchange) {
      for (const view of rankedRecall) {
        if (earlierIds.has(view.id)) continue;
        const episode = episodesById.get(view.id)!;
        const supplied = writerIds.some((id) => {
          const excerpt = witnessedMoment(episode, view, id, undefined, recall);
          return excerpt && tryOlder([excerpt]);
        });
        if (supplied) break;
      }
    }
    // Other optional facts had their share. A long witnessed line can now use the balance.
    if (!opening || !scene.visitEvent) {
      for (const view of history.encounterRecall ?? []) tryOlder([view], recallBudget, 1);
    }
    // The pressure search can have a better match than a cold index of recent history.
    if (earlier && !earlierIds.has(earlier.episodeIds[0]) && takeRecall(earlier)) {
      sceneParts.push(earlier);
      earlierIds.add(earlier.episodeIds[0]);
    }
    // Keep a view only alongside the exact contributions that support it.
    // Live transcript rows fit together. Earlier exchanges can be pruned independently.
    const byExchange = new Map<string, { rows: string[][]; evidence: Set<string>; provenance: Part["provenance"] }>();
    for (const [id, directions] of linked) {
      const evidence = "episode-context:" + id;
      // A reaction can recover its supporting evidence within this conversation.
      // Across a separation, only an independently selected exchange can support it.
      if (!earlierIds.has(id) && sharedRoom && !(opening && scene.visitEvent)) {
        const moment = history.sceneSources?.get(id);
        if (moment && history.sceneWindow.has(id)) {
          const sources = directions.flatMap(({ view }) => view.version.sources);
          tryOlder([
            {
              ...moment,
              groundedInput: moment.groundedInput.filter((r) => sources.some((s) => s.id === r.id)),
              segments: moment.segments.filter((r) => sources.some((s) => s.unitId === r.id)),
              letters: [],
            },
          ]);
        }
      }
      const exchange = sceneParts.find((p) => retained.has(p) && p.block.evidenceId === evidence);
      if (!exchange) continue;
      for (const { view, absent } of directions) {
        if (view.holder.kind !== "actor") continue;
        const key = continuityHolderKey(view.holder);
        if (
          !supportedSceneReaction(
            view,
            (unit) => !!exchange.witnessed?.has(unit) && !!exchange.provenance[key]?.includes(unit),
          )
        )
          continue;
        if (absent) {
          const part = { ...absent, block: { ...absent.block, requiresEvidence: [[evidence]] } };
          if (takeRecall(part)) sceneParts.push(part);
          continue;
        }
        const group = exchange.block.transcript ? "transcript" : id;
        if (!byExchange.has(group)) byExchange.set(group, { rows: [], evidence: new Set(), provenance: {} });
        const packet = byExchange.get(group)!;
        packet.rows.push([view.holder.id, view.version.about[0].id, view.version.text]);
        packet.evidence.add(evidence);
        (packet.provenance[key] ??= []).push(continuityVersionUnit(view.version.id));
      }
    }
    for (const { rows, provenance, evidence } of byExchange.values()) {
      const part = privateViews(rows, provenance, [...evidence]);
      if (takeRecall(part)) sceneParts.push(part);
    }
    // Project only an owner's fitted current aim, separately from common
    // history. Drop this optional judgment before displacing conversation.
    if (wishFocus.size) {
      const instruction = voice
        ? 'Private question for the addressed resident alone. If the player’s words alone just answered it in full, add "fulfilled":"h:N" to the object containing words. Never repeat the private record.\n'
        : 'Private Wishes for each owner alone. Never assume others know these details or bring them up to fill silence. Only if a whole Wish comes true now, include {"owner":"ID","fulfilled":"h:N","by":"actual contributor ID","via":"deed"} beside any changed views in one private [memories] array. Mark the completed deed [action ID]: in its own paragraph. Use via "words" only when speaking itself achieves the aim. For a second contribution add "also":{"by":"ID","via":"words"} or cite a second deed. Claims, attempts and plans do not complete a deed.\n';
      const aims = [];
      const wishPart: Part = {
        ...emptyPart(),
        passageReference: true,
        contextKind: "perspective",
        block: { text: "", evidenceId: "wish-outcomes", optional: "memory" },
      };
      for (const entry of actorSelection.packet.entries) {
        if (wishFocus.get(entry.for) !== entry.id || entry.pastSubjects || entry.pastOwner) continue;
        const holder = holders.find((h) => h.id === entry.for)!;
        const key = continuityHolderKey(holder);
        const view = views.find((v) => v.id === entry.id && continuityHolderKey(v.holder) === key);
        const ref = actorRefs.get(JSON.stringify([entry.for, entry.id]));
        if (!ref || !view) continue;
        const partner = view.version.wishPartner;
        const aim = {
          owner: holder.id,
          ref,
          aim: entry.text,
          ...(learnedWishes.has(view.id) && { mentionedToPlayer: true }),
          ...(partner && { needs: typeof partner === "object" ? partner.id : partner }),
          ...(view.version.wishDeed && { wishDeed: true }),
        };
        if (recallTokens + estimatedTextTokens(instruction + JSON.stringify([...aims, aim])) > recallBudget) continue;
        const source = continuityKnowledge(view, state.seed, episodeId);
        wishPart.sources[ref] = source;
        (wishPart.provenance[key] ??= []).push(continuitySourceUnit(source));
        // Re-disclosure can refresh the player's snapshot. Capture its revision without
        // supplying its wording or granting a private reply authority over that snapshot.
        const learned = learnedWishes.get(view.id);
        wishPart.targets.push({
          id: view.id,
          recordRevision: view.recordRevision,
          heads: {
            [key]: view.headRevision,
            ...(learned && { [continuityHolderKey(learned.holder)]: learned.headRevision }),
          },
        });
        wishPart.offered.push({ holder, ids: [view.id] });
        wishPart.episodeIds.push(...view.version.sources.map((s) => s.episodeId));
        aims.push(aim);
      }
      if (aims.length) {
        wishPart.block.text = instruction + JSON.stringify(aims);
        if (takeRecall(wishPart)) sceneParts.push(wishPart);
      }
    }
    const bounded = completeEvidence(sceneParts.filter((part) => retained.has(part))).map((part): Part =>
      readOnlyRecall && part.plainRecall ? { ...part, readOnly: true } : part,
    );
    const provenanceKeys = [...new Set(bounded.flatMap((part) => Object.keys(part.provenance)))];
    const references = episodeContextActors({ actors, room }, provenanceKeys);
    const roomReferences = episodeContextRooms({ actors, room }, provenanceKeys);
    const protections = continuityConstraints(
      state.continuity,
      [
        ...new Map(
          [...actors, room, ...npcCandidates.map((row) => row.holder), ...references].map((holder) => [
            continuityHolderKey(holder),
            holder,
          ]),
        ).values(),
      ],
      true,
    );
    const codeRequestedMemory =
      requestedMemory?.recipientId &&
      !protections.length &&
      !continuityConstraints(state.continuity, roomReferences).length;
    return {
      parts: bounded,
      compactRecallId: expanded ? "episode-context:" + topical.primary.id : undefined,
      protections,
      codeRequestedMemory,
      roomReferences: readOnlyRoomContext(state, roomReferences),
      recentLore: bounded
        .filter((part) => part.sharedLoreWords)
        .sort((a, b) => episodeOrder.get(a.episodeIds[0])! - episodeOrder.get(b.episodeIds[0])!)
        .flatMap((part) => (part.sharedLoreWords ?? []).map((text) => ({ text, evidenceId: part.block.evidenceId! })))
        .filter(({ text }) => text.length <= 4000)
        .slice(-6),
    };
  }
  function recallAfterFit(ids: ReadonlySet<string>) {
    const kept = transcript.filter(({ block }) => ids.has(block.evidenceId!));
    const last = kept.at(-1)?.block;
    // For follow-ups reuse only the previous shared player words from this visit.
    // A character's retelling can itself be wrong.
    const previous = last === latest ? cue : undefined;
    // If just the older pair was pruned, refit the smaller projection once.
    // There is no missing live history to rank or trade in this case.
    const current = sharedRoom && last && kept.length < transcript.length ? topic(recallInput) : "";
    // A single distinctive word can change the topic even when local vectors are unavailable.
    const terms = recallTerms(current);
    const exact =
      terms.length === 1 ? transcript.filter((part) => recallTerms(part.block.text).includes(terms[0])) : [];
    const query =
      current && exact.length !== 1 ? [current, previous && topic(previous)].filter(Boolean).join("\n") : "";
    const ranked = query
      ? rankRecallText(previous ? transcript.slice(0, -1) : transcript, query, (part) => part.block.text)
      : [];
    const lexical = ranked[0]?.score >= Math.log1p(ranked.length) ? ranked[0] : undefined;
    const clear = lexical && lexical.score >= 2 * (ranked[1]?.score ?? 0);
    // The initial local search can spend its entire cold batch on rows that still fit.
    // Use the same bounded ranker on the omitted common projection, never on private drafts.
    const fallback = () => selectParts(kept, dialogueOnlyHistory);
    const select = (similarity?: RecallPriority) => {
      // Search distinct exchanges first. The existing excerpt pass can also compare
      // their shared player words when a long answer obscures the question.
      const scores = similarity
        ? ranked
            .slice()
            .sort((a, b) => b.specificity - a.specificity)
            .map(({ row, score, specificity }) => {
              const { block } = row;
              const visible = ids.has(block.evidenceId!);
              const exchange = similarity(block.text, visible ? -1 : score + specificity);
              const cue = block.sharedExchange?.player;
              return { row, exchange, cue: cue ? similarity(cue, -2, visible ? undefined : true) : exchange };
            })
        : [];
      const match = (field: "cue" | "exchange") => {
        const [first, second] = scores.sort((a, b) => b[field] - a[field]);
        if (first && first[field] > 1.1 * (second?.[field] ?? 0)) return { row: first.row, score: first[field] };
      };
      const cue = match("cue"),
        whole = match("exchange");
      const semantic = (whole?.score ?? 0) >= (cue?.score ?? 0) ? whole : cue;
      const best = exact.length === 1 ? exact[0] : (semantic?.row ?? lexical?.row);
      if (!best || ids.has(best.block.evidenceId!)) {
        // A previous visit can answer a follow-up even when every retained
        // transcript row is newer. Offer the same protected trade as below.
        const retry =
          !historical && similarity && query
            ? recalledContributions(contributions, topic(recallInput), query, episodeOrder, similarity)
            : undefined;
        const older = historical ?? (retry && completeExchange(retry));
        if (current && older) {
          const keep = (rows: Part[]) => selectParts(rows, false, undefined, true, older);
          const selected = keep(kept);
          const evidenceId = "episode-context:" + older.primary.id;
          if (selected.parts.some((p) => p.block.evidenceId === evidenceId))
            return { selected, evidenceId, trade: kept.length > 3 ? () => keep(kept.slice(1)) : undefined };
        }
        return {
          selected: selectParts(kept, dialogueOnlyHistory, undefined, !!current),
          trade: undefined,
          evidenceId: undefined,
        };
      }
      const { text, evidenceId, transcriptAt, sharedExchange } = best.block;
      const earlier: Part = {
        ...best,
        block: {
          text: JSON.stringify({ at: transcriptAt }) + "\n" + (sharedExchange ? earlierExchange(sharedExchange) : text),
          evidenceId,
          optional: "history",
        },
      };
      const selected = selectParts(kept, dialogueOnlyHistory, earlier);
      // Try free space first. Only offer the oldest row in trade, keeping the last three.
      if (!selected.parts.includes(earlier)) return { selected: fallback(), trade: undefined, evidenceId: undefined };
      const trade = kept.length > 3 ? () => selectParts(kept.slice(1), dialogueOnlyHistory, earlier) : undefined;
      return { selected, trade, evidenceId };
    };
    return { query: clear ? "" : query, select, fallback };
  }
  return {
    episodeId,
    actors,
    presentation: sceneSpriteSelection(scene, captured),
    pendingOffers: pendingOffers.map((offer) => ({
      ...offer,
      refs: [
        offer.actor,
        ...actorSelection.packet.entries
          .filter((row) => row.id === offer.id && row.for !== offer.actor)
          .map((row) => row.for),
      ].flatMap((id) => {
        const ref = actorRefs.get(JSON.stringify([id, offer.id]));
        return ref ? [ref] : [];
      }),
    })),
    npcCandidates,
    metNpcIds: identityIds.filter((id) => metNpcs?.has(id)),
    circumstance: offerSceneNarrative(
      state,
      scene,
      "circumstance-" + memoryHash([state.seed, scene.id, operationId]).slice(0, 32),
      new Date(at),
    ),
    calendar,
    ...(elapsedMinutes !== undefined && elapsedMinutes >= 0
      ? { minutesSincePreviousSceneExchange: elapsedMinutes }
      : {}),
    holders,
    room,
    repairs,
    at,
    memoryChange,
    requestedMemory,
    ...selectParts(transcript),
    recallAfterFit,
    access: narrationAccessScopes(captured, ["player", ...writerIds], scene.placeId),
    residence: narrationResidenceContext(captured, ["player", ...writerIds], at),
    places: narrationPlaceContext(captured, ["player", ...writerIds]),
    source: {
      seed: state.seed,
      episodeId,
      operationId,
      input,
      ...(rememberFor ? { rememberFor } : {}),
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

export function sceneKnowledgeFits(parts: readonly Part[]): boolean {
  let slots = 0;
  for (const part of parts)
    slots += Object.values(part.sources).filter((source) => part.readOnly || source.kind === "knowledge").length;
  // Reserve the remaining episode slots for 32 keeps, 16 command proofs and their native receipts.
  return slots <= 1024 - 32 * 8 - 16 * 8 - 16;
}

/** Called after Engine fitting, never before: only surviving evidence may be cited, changed or counted as offered. */
export function fittedNarrationReadset(
  state: VillageState,
  context: ReturnType<typeof narrationContinuityContext>,
  evidenceIds: string[],
): NarrationReadset {
  const included = new Set(evidenceIds);
  const parts = completeEvidence(context.parts.filter((part) => included.has(part.block.evidenceId!)));
  const aims = parts.find((part) => part.block.evidenceId === "wish-outcomes");
  const citable = parts.filter((part) => !part.readOnly && !part.uncitedTranscript);
  const historical = Object.assign({}, ...citable.map((part) => part.sources)) as Record<string, ContinuityEvidence>;
  const readOnlyKnowledge = parts.filter((part) => part.readOnly).flatMap((part) => Object.values(part.sources));
  memoryRequire(
    sceneKnowledgeFits(parts),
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
  const episodeActors = new Map(state.episodes.records.map(({ id, actors }) => [id, actors]));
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
    ...(aims && { wishOutcomes: Object.fromEntries(Object.entries(aims.sources).map(([id, s]) => [id, s.actorId!])) }),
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
          episodeActors.get(id)!.map(({ id, incarnation }) => ({ id, incarnation })),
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
    access: context.access,
    residence: context.residence,
    places: context.places,
  };
}
