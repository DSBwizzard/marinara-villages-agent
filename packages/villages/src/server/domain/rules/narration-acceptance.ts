import { personalDecisions } from "./personal-decisions.js";
import { personalTerms } from "../../../shared/contracts/relationships.js";
import { bedroomChoices } from "./bedroom-knowledge.js";
import { workTermsKey } from "./arrangement-terms.js";
import { allowsProposalAnswer, currentSceneProposal } from "./scene-pending-proposals.js";
import { encounterBeats, type VenueLine } from "../models/scene-model.js";
import type { ContinuityWrite } from "../models/continuity-model.js";
import { sceneInputComposition } from "../../../shared/helpers/scene-composer.js";
import type { ContinuityCollection, ContinuityEvidence, ContinuityHolder } from "../models/continuity-model.js";
import type { AcceptedEpisode } from "../models/episode-model.js";
import type { NarrationReadset } from "../models/narration-model.js";
import type { VillageState } from "../models/world.js";
import { episodeSourceGraph } from "../decoding/episode-codec.js";
import { continuityActor, relationshipActors, relationshipCalendar } from "./continuity-actors.js";
import {
  INELIGIBLE_RELATIONSHIP_ACTOR,
  applyContinuityWrite,
  assertContinuityProvenance,
  continuityHolderKey,
  continuityProtectionUnits,
  continuityVersionUnit,
  acceptedVersionSources,
  continuitySourceUnit,
  witnessedSubject,
} from "./continuity.js";
import { assertContinuityRetention } from "./continuity-retention.js";
import { dueRelationshipAnswers } from "./continuity-library.js";
import { checkReadingOrder } from "./continuity-retrieval.js";
import { appendEpisode, protectedGenerationSources } from "./episodes.js";
import { memoryHash, memoryRequire } from "./memory-integrity.js";
import { asRecord } from "./coerce.js";
import { narrationProtectionFingerprint } from "./narration-context.js";
import { isSceneDecisionKeep, readNarrationEffectHeader } from "./narration-contract.js";
import { prepareNarrationKeep } from "./narration-keep.js";
import {
  admittedSceneSpeech,
  assertNarrationSourceOrder,
  bindNarrationReceipt,
  bindNarrationSource,
  readSceneNarrationReply,
  type NarrationSourceContext,
} from "./narration-sources.js";
import { MAX_SCENE_REJECTIONS, selectSceneEffects, type SceneEffectResult } from "./scene-acceptance.js";
import { narrationLines } from "./narration-lines.js";
import { SCENE_EXPRESSION_REJECTION } from "./sprite-expressions.js";
import { admitNpcParticipants, bindNpcReferences, type NpcAdmission } from "./npc-participation.js";
import { findLocation, findNpc } from "./places.js";
import { venueDesignHash } from "./venue-structure.js";
import { resolveVenueZone, zoneArea, zoneClosed } from "./venue-zones.js";
import { sceneMoveWithPlan } from "./resident-movement.js";
import { ZonedDate } from "../../../shared/helpers/zoned-date.js";
import type { ContactMove } from "./venue-contact.js";
import { contactPosition } from "./venue-contact.js";
import {
  episodeContextActors,
  episodeContextRooms,
  retainGeneratedVersionContext,
  sceneEpisodeId,
} from "./episode-sources.js";
import { activeNarrativeConditions } from "./narrative-environment.js";
import {
  applySceneAppointment,
  meetingHere,
  assertCurrentOfferDecision,
  cloneAppointmentState,
  sceneAgendaEvidence,
} from "./agenda-overview.js";

export type NarrationPublication = {
  readset: NarrationReadset;
  raw: Record<string, unknown>;
  responseDigest: string;
  /** Results and exact evidence from the native validators, never model-authored success flags. */
  native: {
    effects: SceneEffectResult[];
    receipts: Record<string, AcceptedEpisode["commandReceipts"][number]>;
    sources: Record<string, ContinuityEvidence[]>;
    moves: (ContactMove & { effectId: string })[];
    playerMoves: { effectId: string; zoneId: string; segment: number }[];
    admissions: NpcAdmission[];
    npcCandidateHashes?: Record<string, string>;
    sceneEffects?: { effectId: string; contactEndedIds: string[]; closed?: true }[];
    movementDependencies?: string[];
    damage?: Record<string, { id: string; root: string }[]>;
  };
};

type SavedNarration = Pick<NarrationPublication, "readset" | "raw" | "responseDigest">;
export const ACTOR_MEMORY_TARGETS_ROOM = "actor memory targeted Room";
export const SCENE_REPLY_NOT_PERCEIVED = "The reply contained no lines the player could see or hear.";
const roomNoteFields = new Set(["id", "for", "text", "source", "requires", "independent"]);
const roomFactFields = new Set([
  ...roomNoteFields,
  "replace",
  "visibility",
  "knownBy",
  "expiresInMinutes",
  "protection",
]);
const actorNoteFields = new Set([
  "id",
  "for",
  "owner",
  "about",
  "class",
  "current",
  "text",
  "source",
  "relationship",
  "independent",
  "requires",
]);
const abandonmentKey = (publication: SavedNarration) => "narration-abandoned:" + publication.readset.source.episodeId;
const abandonmentFingerprint = (publication: SavedNarration, submissionId: string) =>
  memoryHash([submissionId, publication.responseDigest, publication.raw, publication.readset]);

/** The caller checks this before preparing native effects on a recovered request. */
export function acceptedNarrationEpisode(state: VillageState, publication: SavedNarration, submissionId: string) {
  const { source, admission } = publication.readset;
  memoryRequire(
    source.episodeId === sceneEpisodeId(source.seed, source.scene.id, source.operationId) &&
      admission.operationId === source.episodeId &&
      admission.episodeId === source.episodeId,
    "narration episode identity changed",
  );
  const prior = state.episodes.records.find((row) => row.id === source.episodeId);
  if (prior)
    memoryRequire(
      prior.sceneId === source.scene.id &&
        prior.operationId === source.episodeId &&
        prior.responseDigest === memoryHash([publication.responseDigest, publication.raw, publication.readset]) &&
        prior.submissionId === submissionId &&
        prior.privateInput === source.input,
      "accepted narration identity reused",
    );
  return prior;
}

export function narrationIsAbandoned(state: VillageState, publication: SavedNarration, submissionId: string) {
  const receipt = state.continuity.receipts[abandonmentKey(publication)];
  if (!receipt) return false;
  memoryRequire(
    receipt.fingerprint === abandonmentFingerprint(publication, submissionId) &&
      !receipt.roots.length &&
      !receipt.versions.length,
    "abandoned narration identity reused",
  );
  return true;
}

/** The existing root CAS orders acceptance against abandonment across activations. */
export function abandonNarration(state: VillageState, publication: SavedNarration, submissionId: string) {
  const accepted = acceptedNarrationEpisode(state, publication, submissionId);
  if (accepted) return accepted;
  const key = abandonmentKey(publication),
    fingerprint = abandonmentFingerprint(publication, submissionId);
  if (narrationIsAbandoned(state, publication, submissionId)) return undefined;
  memoryRequire(
    state.seed === publication.readset.source.seed && state.setupAt === publication.readset.setupAt,
    "narration world changed",
  );
  state.continuity = {
    ...state.continuity,
    revision: state.continuity.revision + 1,
    receipts: { ...state.continuity.receipts, [key]: { fingerprint, roots: [], versions: [] } },
  };
  return undefined;
}

/** One pure candidate for the existing Village CAS; the Scene remains the replay outbox. */
export function acceptNarrationContinuity(
  state: VillageState,
  publication: NarrationPublication,
  submissionId: string,
  acceptedAt: string,
  authority = state,
  raw = publication.raw,
  omittedCrossings: { id: string; reason: string }[] = [],
) {
  const { readset, native } = publication;
  const digest = memoryHash([publication.responseDigest, publication.raw, readset]);
  // A lost acknowledgement must not rebase a committed request onto changed heads or incarnations.
  const prior = acceptedNarrationEpisode(state, publication, submissionId);
  if (prior) {
    return {
      held: false as const,
      episode: prior,
      rejected: prior.rejectedEffects ?? [],
      acceptedIds: [] as string[],
      replayed: true,
    };
  }
  memoryRequire(!narrationIsAbandoned(state, publication, submissionId), "this narration was explicitly abandoned");
  memoryRequire(
    state.seed === readset.source.seed && state.setupAt === readset.setupAt,
    "narration world or request identity changed",
  );
  memoryRequire(
    Object.values(native.sources).every((sources) => sources.length <= 8),
    "native command has too many evidence sources",
  );
  const scene = structuredClone(readset.source.scene),
    actors = [...readset.source.actors],
    arrivalDependencies: string[] = [];
  for (const arrival of native.admissions) {
    const id = Object.keys(native.receipts).find(
      (id) => native.receipts[id].kind === "npc" && native.receipts[id].targetId === arrival.npc.id,
    );
    memoryRequire(id && !actors.some((actor) => actor.id === arrival.npc.id), "arrival has no new native admission");
    const actor = continuityActor(state, arrival.npc.id);
    memoryRequire(actor, "arrival identity changed");
    actors.push(actor);
    arrivalDependencies.push(id);
  }
  admitNpcParticipants(scene, native.admissions);
  scene.pendingNpcAdmissions = native.admissions;
  if (scene.contactGeneration)
    scene.contactGeneration.actorIds = [
      ...new Set([
        ...(scene.contactGeneration.actorIds ?? scene.activeIds),
        ...native.admissions.map((row) => row.npc.id),
      ]),
    ];
  const reply = readSceneNarrationReply(
    bindNpcReferences(raw, native.admissions),
    scene.contactGeneration?.actorIds ?? scene.activeIds,
    readset,
    state.continuity,
  );
  const movementDependencies = [
    ...new Set([
      ...(native.movementDependencies ?? []),
      ...[...native.moves, ...native.playerMoves].map((move) => move.effectId),
    ]),
  ];
  memoryRequire(
    movementDependencies.every((id) => native.effects.some((effect) => effect.id === id)),
    "movement has no owning native effect",
  );
  let expressionRejected = Boolean(readset.taggedSceneReply && raw.cueRejected === true);
  const { nameReveals, ...routed } = narrationLines(
    reply,
    scene,
    readset.source.episodeId,
    readset.capturedAt,
    native.moves,
    native.playerMoves,
    readset.presentation,
    (id) => findNpc(state, id),
    readset,
    () => {
      expressionRejected = true;
    },
  );
  const source: NarrationSourceContext = {
    ...readset.source,
    scene,
    actors,
    ...routed,
    moves: [
      ...native.moves,
      ...native.playerMoves.map((move) => ({ characterId: "player", zoneId: move.zoneId, segment: move.segment })),
    ],
    native: Object.fromEntries(Object.entries(native.receipts).map(([id, receipt]) => ["native:" + id, receipt])),
  };
  const planProse =
    readset.focusedDecision?.kind === "plan" &&
    readset.focusedDecision.reply === "offer" &&
    reply.segments.every((part) => part.kind === "narration") &&
    !reply.keep.length &&
    !reply.commands.length;
  if (readset.proposedTime && !planProse) {
    const index = reply.segments.findIndex(
      (part) => part.kind === "dialogue" && (part.declinePlan || part.offerAppointment),
    );
    const line = source.lines[index];
    if (
      !line ||
      line.speakerId !== readset.proposedTime.actorId ||
      line.contactHidden ||
      !line.heardBy.includes("player") ||
      line.soundOnly?.player ||
      line.kind === "side"
    )
      return {
        held: true as const,
        rejected: [{ id: "plan-answer", reason: "The player must hear the resident answer the proposal." }],
        acceptedIds: [],
        usableIds: [],
        episode: undefined,
      };
  }
  const disclosures: NonNullable<AcceptedEpisode["bedroomDisclosures"]> = [];
  for (const [index, part] of reply.segments.entries()) {
    if (part.kind !== "dialogue" || !part.shareBedroom) continue;
    const line = source.lines[index];
    const captured = readset.bedroomChoices?.find((choice) => choice.actor === part.speakerId);
    const [live] = bedroomChoices(state, [part.speakerId]);
    if (
      !live ||
      !captured ||
      memoryHash(live) !== memoryHash(captured) ||
      !source.actors.some((actor) => actor.id === part.speakerId && actor.incarnation === captured.incarnation) ||
      !line.heardBy.includes("player") ||
      line.contactHidden ||
      line.soundOnly?.player ||
      line.kind === "side" ||
      part.requires.length ||
      (line.targetId && line.targetId !== "player")
    )
      return {
        held: true as const,
        rejected: [
          { id: "bedroom-disclosure", reason: "The player must hear the resident disclose their current bedroom." },
        ],
        acceptedIds: [],
        usableIds: [],
        episode: undefined,
      };
    disclosures.push({
      lineId: line.id,
      venueId: live.venueId,
      zoneId: live.zoneId,
      ...(live.homeRevision ? { homeRevision: live.homeRevision } : {}),
    });
  }
  const discussions: NonNullable<AcceptedEpisode["arrangementDiscussions"]> = [];
  const proposalAnswers = raw.proposalAnswers;
  if (readset.pendingProposals?.length) {
    const valid =
      Array.isArray(raw.proposalAnswers) &&
      raw.proposalAnswers.every((row) => {
        const { number, beat, answer } = asRecord(row);
        const proposal = typeof number === "number" && readset.pendingProposals?.[number - 1];
        const index = reply.segments.findIndex((s) => s.id === beat);
        const segment = reply.segments[index],
          line = source.lines[index];
        if (answer === "present" && line) {
          if (proposal?.kind === "work") {
            const offer = readset.access
              .find((v) => v.venueId === proposal.venue)
              ?.authorities.find((a) => a.actorId === proposal.actor)
              ?.workOffers.find((o) => o.id === proposal.id);
            if (offer)
              discussions.push({ requestId: offer.id, termsKey: workTermsKey(proposal.venue, offer), lineId: line.id });
          } else if (proposal?.kind === "appointment" && proposal.meeting) {
            discussions.push({
              requestId: proposal.id,
              termsKey: memoryHash(proposal.meeting.termsVersionId),
              lineId: line.id,
            });
          } else if (proposal?.kind === "housing") {
            const move = readset.residence.requests.find(
              (m) => m.person === proposal.person && m.venue === proposal.venue,
            );
            if (move) discussions.push({ requestId: move.requestId, termsKey: move.scope, lineId: line.id });
          }
        }
        return (
          proposal &&
          allowsProposalAnswer(proposal, String(answer)) &&
          segment?.kind === "dialogue" &&
          segment.speakerId === proposal.actor &&
          !line.contactHidden &&
          line.heardBy?.includes("player") &&
          currentSceneProposal(authority, readset, proposal, acceptedAt, String(answer))
        );
      });
    if (!valid)
      return {
        held: true as const,
        rejected: [
          {
            id: "proposal-answer",
            reason: "The resident's answer needs the same open terms and a line the player heard.",
          },
        ],
        usableIds: [],
        acceptedIds: [],
        episode: undefined,
      };
  }
  if (readset.automaticTrespass === 2) {
    const encounter = readset.source.scene.trespassReaction;
    const participants = new Set([...(encounter?.witnesses ?? []), ...(encounter?.intruders ?? [])]);
    const resolutions = reply.segments.filter((segment, index) => {
      const line = source.lines[index];
      if (!encounter || encounter.id !== submissionId || line.contactHidden || !line.heardBy?.includes("player"))
        return false;
      if (segment.id === encounterBeats.quiet) return segment.kind === "narration" && !segment.actors?.length;
      if (segment.id !== encounterBeats.response) return false;
      if (segment.kind === "dialogue") return participants.has(segment.speakerId) && segment.speakerId !== "player";
      return !!segment.actors?.length && segment.actors.every((actor) => participants.has(actor) && actor !== "player");
    });
    if (resolutions.length !== 1)
      return {
        held: true as const,
        rejected: [
          { id: "encounter", reason: "The encounter needs an observable outcome for the admitted participants." },
        ],
        usableIds: [],
        acceptedIds: [],
        episode: undefined,
      };
  }
  if (
    readset.taggedSceneReply &&
    !(
      routed.withheldAdjacentPassage &&
      reply.segments.every((row) => row.kind === "dialogue" && row.localPassage) &&
      !reply.commands.length &&
      !reply.assertedDependencies.length
    ) &&
    !source.lines.some((line) => (!line.contactHidden && line.heardBy?.includes("player")) || line.soundOnly?.player)
  )
    return {
      held: true as const,
      rejected: [{ id: "visible-reply", reason: SCENE_REPLY_NOT_PERCEIVED }],
      usableIds: [],
      acceptedIds: [],
      episode: undefined,
    };
  memoryRequire(
    source.lines.length === reply.segments.length &&
      source.lines.every(
        (line, index) =>
          line.role === "assistant" &&
          line.content === reply.segments[index].text &&
          source.labels[reply.segments[index].id] === line.id,
      ),
    "routed narration changed its generated sources",
  );
  for (const actor of source.actors)
    memoryRequire(
      continuityActor(state, actor.id)?.incarnation === actor.incarnation,
      "narration actor incarnation changed",
    );
  memoryRequire(
    readset.source.actors.every((actor) =>
      source.actors.some((row) => continuityHolderKey(row) === continuityHolderKey(actor)),
    ),
    "an admitted narration actor was removed",
  );
  const provenance = readset.admission.provenance ?? {};
  const candidates = readset.npcCandidates.map((row) => {
    const arrival = native.admissions.find((arrival) => arrival.npc.id === row.npc.id),
      current = findNpc(state, row.npc.id),
      actor = continuityActor(state, row.npc.id);
    memoryRequire(
      current &&
        actor?.incarnation === row.incarnation &&
        memoryHash(current) === (native.npcCandidateHashes?.[row.npc.id] ?? memoryHash(arrival?.npc ?? row.npc)),
      "fitted NPC identity changed while narration was being prepared",
    );
    return actor;
  });
  const holders: ContinuityHolder[] = [
    ...readset.source.actors,
    ...(readset.admission.room ? [readset.admission.room] : []),
    ...candidates,
    ...episodeContextActors({ actors: readset.source.actors, room: readset.admission.room }, Object.keys(provenance)),
    ...episodeContextRooms({ actors: readset.source.actors, room: readset.admission.room }, Object.keys(provenance)),
  ];
  memoryRequire(
    readset.admission.protectionFingerprint === narrationProtectionFingerprint(authority, holders),
    "continuity protection changed while narration was being prepared",
  );
  const privateChoice = readset.source.scene.contactGeneration?.sceneAction;
  if (privateChoice?.kind === "whisper" && privateChoice.proposal)
    memoryRequire(
      (sceneInputComposition(readset.source) !== undefined ||
        readset.source.input === personalTerms[privateChoice.proposal]) &&
        personalDecisions(state, privateChoice.actorId).choices.includes(privateChoice.proposal),
      "the relationship choice changed before settlement",
    );
  const inherited = protectedGenerationSources(authority.continuity, authority.episodes);
  const inheritedRoom = protectedGenerationSources(authority.continuity, authority.episodes, "room");
  const blocked = Object.fromEntries(
    holders.map((holder) => [
      continuityHolderKey(holder),
      [
        ...(holder.kind === "actor" ? inherited : inheritedRoom),
        ...continuityProtectionUnits(
          authority.continuity,
          holder,
          episodeSourceGraph(authority.episodes.records, holder),
        ),
      ],
    ]),
  );
  // Even no-keep prose must not publish from a fitted meaning corrected while the model was answering.
  for (const holder of holders)
    assertContinuityProvenance(
      provenance[continuityHolderKey(holder)] ?? [],
      new Set(blocked[continuityHolderKey(holder)]),
    );
  const offeredAnswers = readset.admission.relationshipAnswers;
  const closingEffect = offeredAnswers?.onSceneEnd && native.sceneEffects?.find((effect) => effect.closed)?.effectId;
  const dueAnswers =
    offeredAnswers?.sceneId === scene.id && (!offeredAnswers.onSceneEnd || closingEffect)
      ? dueRelationshipAnswers(
          state,
          readset.calendar,
          offeredAnswers.owners.map(({ id }) => id),
          scene.id,
          readset.continuityRevision,
          source.input.trim()
            ? source.actors.filter((actor) =>
                source.lines.some((line) => line.speakerId === actor.id && line.heardBy?.includes("player")),
              )
            : [],
        )
      : undefined;
  const admission = {
    ...readset.admission,
    actors: source.actors,
    supportingNpcs: state.worldPlaces.npcs,
    relationshipActors: relationshipActors(state),
    relationshipCalendar: relationshipCalendar(state, readset.calendar, source.historical),
    relationshipAnswers: dueAnswers && {
      ...dueAnswers,
      owners: dueAnswers.owners.filter((actor) =>
        offeredAnswers!.owners.some((row) => row.id === actor.id && row.incarnation === actor.incarnation),
      ),
    },
    blockedSources: blocked,
    sources: [],
  };
  const effects = native.effects.map((effect) => ({ ...effect, requires: [...effect.requires] }));
  memoryRequire(effects.length === reply.commands.length, "native validation did not cover every proposed command");
  for (const [index, command] of reply.commands.entries()) {
    const header = readNarrationEffectHeader(command, "command-" + index);
    memoryRequire(effects[index].id === header.id, "native effect identity changed");
  }
  const prepared = new Map<string, ReturnType<typeof prepareNarrationKeep>>();
  const repeatedOfferDecisions = new Set<string>();
  const allowTranscriptNotes = readset.ordinaryDialogue && !reply.commands.length && !admission.protectedRoots.length;
  const requestedMemory = readset.requestedMemory;
  const incidentalNotes = new Set<string>();
  const decisionKeeps = new Set<string>();
  const memoryFallback = readset.optionalActorMemories;
  const onlyResidentCrossings =
    memoryFallback === 5 &&
    readset.ordinaryDialogue &&
    readset.sceneResidentMovement &&
    !admission.protectedRoots.length &&
    native.moves.length > 0 &&
    native.effects.length === native.moves.length;
  const optionalActorMemories =
    (memoryFallback === true ||
      memoryFallback === 2 ||
      memoryFallback === 3 ||
      memoryFallback === 4 ||
      memoryFallback === 5) &&
    ((allowTranscriptNotes && !native.effects.length) || onlyResidentCrossings) &&
    !requestedMemory &&
    !native.admissions.length
      ? new Set<string>()
      : undefined;
  const keeps = reply.keep.slice();
  const attended =
    readset.scenePassage?.contributions?.words &&
    readset.personalSceneNotes === "optional" &&
    !admission.protectedRoots.length
      ? meetingHere(state, scene, new Date(readset.capturedAt))
      : undefined;
  if (attended && readset.scenePassage?.actors.includes(attended.actorId)) {
    const i = keeps.findIndex((raw) => {
      const note = asRecord(raw);
      return note.owner === attended.actorId && Array.isArray(note.about) && note.about.includes("player");
    });
    if (i >= 0) {
      const note = asRecord(keeps[i]),
        relationship = asRecord(note.relationship);
      if (!relationship.impact && (relationship.romance === "grows" || relationship.romance === "eases"))
        keeps[i] = { ...note, relationship: { ...relationship, impact: "small-positive" } };
    } else
      keeps.push({
        class: "perspective",
        current: true,
        owner: attended.actorId,
        for: [attended.actorId],
        about: ["player"],
        independent: true,
        source: [{ spoken: 1 }],
        relationship: { impact: "small-positive" },
      });
  }
  if (readset.codeRequestedMemory) {
    memoryRequire(
      requestedMemory?.recipientId && !admission.protectedRoots.length && !reply.commands.length,
      "the automatic memory lost its captured scope",
    );
    const { start, end, recipientId } = requestedMemory;
    const fact = source.input.slice(start, end);
    memoryRequire(
      fact && Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 0 && end <= source.input.length,
      "the automatic memory lost its exact words",
    );
    let occurrence = 0;
    for (
      let index = source.input.indexOf(fact);
      index >= 0 && index <= start;
      index = source.input.indexOf(fact, index + 1)
    )
      occurrence++;
    memoryRequire(source.input.indexOf(fact, start) === start, "the automatic memory lost its exact words");
    if (readset.recoverCodeMemoryEcho === true && keeps.length === 1) {
      const echo = asRecord(keeps[0]);
      const ref = Array.isArray(echo.source) && echo.source.length === 1 ? asRecord(echo.source[0]) : {};
      const ground = asRecord(ref.ground);
      if (
        echo.id === "remember-fact" &&
        Object.keys(echo).every((key) => ["id", "for", "class", "text", "source"].includes(key)) &&
        echo.class === "information" &&
        typeof echo.text === "string" &&
        echo.text.trim() &&
        Array.isArray(echo.for) &&
        echo.for.length === 1 &&
        echo.for[0] === recipientId &&
        Object.keys(ref).every((key) => key === "input" || key === "ground") &&
        typeof ref.input === "string" &&
        ref.input.replace(/[.!]+$/u, "") === fact &&
        Object.keys(ground).every((key) => key === "kind" || key === "to") &&
        ground.kind === "spoken" &&
        Array.isArray(ground.to) &&
        ground.to.length === 1 &&
        ground.to[0] === recipientId
      )
        keeps.pop();
    }
    memoryRequire(!keeps.some((raw) => asRecord(raw).id === "remember-fact"), "automatic memory effect ID is reserved");
    keeps.push({
      id: "remember-fact",
      for: [recipientId],
      class: "information",
      text: "Player said: " + fact,
      source: [{ input: fact, occurrence, ground: { kind: "spoken", to: [recipientId], at: "start" } }],
    });
  }
  for (const [index, raw] of keeps.entries()) {
    let header: ReturnType<typeof readNarrationEffectHeader>;
    try {
      header = readNarrationEffectHeader(raw, "keep-" + index);
    } catch (error) {
      effects.push({ id: "keep-" + index, requires: [], failure: String(error).slice(0, 2000) });
      continue;
    }
    const note = asRecord(raw);
    if (readset.decisionBeats && isSceneDecisionKeep(note)) decisionKeeps.add(header.id);
    const offer = asRecord(note.offer);
    // An opening can echo the offered calendar context as a source-free offer. Keep it out of authority.
    const openingOfferEcho =
      submissionId === "greeting" &&
      !readset.source.input &&
      !reply.commands.length &&
      !Object.hasOwn(note, "source") &&
      typeof offer.proposer === "string" &&
      Array.isArray(offer.participants) &&
      (offer.contributions === undefined || Array.isArray(offer.contributions)) &&
      Object.keys(offer).every((key) => ["proposer", "participants", "contributions"].includes(key)) &&
      Object.keys(note).every((key) =>
        ["id", "for", "class", "about", "text", "offer", "agenda", "state"].includes(key),
      );
    const optionalCurrentOpenMatter =
      memoryFallback === 5 &&
      note.class === "open-matter" &&
      Array.isArray(note.for) &&
      note.for.length === 1 &&
      note.owner === note.for[0] &&
      Array.isArray(note.about) &&
      note.about.length === 2 &&
      note.about.includes(note.owner) &&
      note.about.includes("room");
    const optionalCrossingPerspective =
      onlyResidentCrossings &&
      note.class === "perspective" &&
      note.current === true &&
      typeof note.owner === "string" &&
      Array.isArray(note.for) &&
      note.for.length === 1 &&
      note.for[0] === note.owner;
    if (
      optionalActorMemories &&
      (allowTranscriptNotes || optionalCrossingPerspective) &&
      typeof note.text === "string" &&
      note.text.trim() &&
      Array.isArray(note.for) &&
      note.for.some((id) => id !== "player") &&
      new Set(note.for).size === note.for.length &&
      note.for.every((id) => source.actors.some((actor) => actor.id === id)) &&
      (!Object.hasOwn(note, "owner") || (note.owner !== "player" && note.for.includes(note.owner))) &&
      (note.class === "experience" ||
        note.class === "information" ||
        note.class === "perspective" ||
        note.class === "open-matter" ||
        (note.class === "commitment" &&
          ((typeof note.owner === "string" && note.owner !== "player") ||
            ((memoryFallback === 4 || memoryFallback === 5) && !Object.hasOwn(note, "owner"))))) &&
      Object.keys(note).every(
        (key) =>
          ["id", "for", "text", "class", "source", "owner", "about", "independent"].includes(key) ||
          ((memoryFallback === 2 || memoryFallback === 3 || memoryFallback === 4 || memoryFallback === 5) &&
            key === "current" &&
            typeof note.current === "boolean" &&
            (note.class === "information" ||
              note.class === "experience" ||
              optionalCrossingPerspective ||
              (optionalCurrentOpenMatter && note.current === true))),
      ) &&
      Array.isArray(note.source) &&
      note.source.some((ref) => ref !== "self") &&
      note.source.every((ref: unknown) => {
        const citation = asRecord(ref);
        const keys = Object.keys(citation);
        return (
          ((memoryFallback === 3 || memoryFallback === 4 || memoryFallback === 5) &&
            ref === "self" &&
            note.class === "open-matter" &&
            Array.isArray(note.for) &&
            note.for.length === 1 &&
            note.for[0] === note.owner) ||
          (keys.length === 1 && typeof citation.segment === "string") ||
          (keys.length === 2 && typeof citation.speakerId === "string" && typeof citation.quote === "string")
        );
      })
    )
      optionalActorMemories.add(header.id);
    const optionalNote =
      Array.isArray(note.for) &&
      (note.class === "experience" || note.class === "information") &&
      Object.keys(note).every((key) => ["for", "text", "class", "source"].includes(key));
    const roomArray =
      readset.continuityEffectRecovery &&
      Array.isArray(note.for) &&
      note.for.length === 1 &&
      note.for[0] === "room" &&
      !source.actors.some((actor) => actor.id === "room") &&
      !state.villagers.some((actor) => actor.characterId === "room") &&
      !findNpc(state, "room");
    const passiveActorNote =
      Array.isArray(note.for) &&
      note.for.length > 0 &&
      note.for.every((id) => source.actors.some((actor) => actor.id === id)) &&
      (note.class === undefined ||
        ["experience", "information", "perspective", "open-matter"].includes(String(note.class))) &&
      Object.keys(note).every((field) => actorNoteFields.has(field));
    const roomObservation =
      (note.for === "room" || roomArray) &&
      typeof note.text === "string" &&
      note.text.trim() !== "" &&
      Object.keys(note).every((field) => roomNoteFields.has(field));
    if (
      readset.continuityEffectRecovery &&
      allowTranscriptNotes &&
      !requestedMemory &&
      (passiveActorNote || roomObservation)
    )
      incidentalNotes.add(header.id);
    const optionalAnswer =
      note.class === "perspective" &&
      typeof asRecord(note.relationship).answer === "string" &&
      asRecord(note.relationship).impact === undefined &&
      asRecord(note.relationship).romance === undefined &&
      Object.keys(note).every((key) =>
        [
          "id",
          "for",
          "owner",
          "class",
          "current",
          "about",
          "text",
          "source",
          "relationship",
          "independent",
          "requires",
        ].includes(key),
      );
    const reactionPerspective =
      readset.automaticTrespass &&
      note.class === "perspective" &&
      Object.hasOwn(note, "relationship") &&
      note.for !== "room" &&
      Object.keys(note).every((key) => actorNoteFields.has(key));
    const effect: SceneEffectResult = {
      ...header,
      independent: openingOfferEcho || optionalNote || optionalAnswer || reactionPerspective || header.independent,
    };
    try {
      memoryRequire(
        !roomArray || Object.keys(note).every((field) => roomFactFields.has(field)),
        ACTOR_MEMORY_TARGETS_ROOM,
      );
      memoryRequire(
        (readset.writerBeats !== 3 && readset.writerBeats !== 4 && readset.writerBeats !== 5) ||
          !(roomArray || note.for === "room") ||
          note.roomResult === true,
        "A lasting Room change needs its own witnessed result.",
      );
      let proposal = roomArray ? { ...note, for: "room" } : raw;
      if (
        (readset.writerBeats === 3 || readset.writerBeats === 4 || readset.writerBeats === 5) &&
        (note.accept || note.closeOffer)
      ) {
        memoryRequire(
          Array.isArray(proposalAnswers) &&
            proposalAnswers
              .map(asRecord)
              .some(
                (a) =>
                  (a.answer === "counter" && note.id === "counter-" + a.beat) ||
                  (["agree", "decline", "withdraw"].includes(String(a.answer)) && note.id === "decision-" + a.beat),
              ),
          "An offer decision must identify the current proposal.",
        );
      }
      if (Array.isArray(proposalAnswers) && Array.isArray(note.for)) {
        const answer = proposalAnswers.map(asRecord).find((row) => note.id === "decision-" + row.beat);
        if (answer && (note.accept || note.closeOffer)) {
          const line = source.lines[reply.segments.findIndex((row) => row.id === answer.beat)];
          proposal = { ...note, for: note.for.filter((id) => line?.heardBy?.includes(id)) };
        }
      }
      const relationship = asRecord(note.relationship);
      if (
        readset.privateRelationshipAudience &&
        note.class === "perspective" &&
        (note.current === undefined || note.current === true) &&
        typeof note.owner === "string" &&
        note.owner !== "player" &&
        Array.isArray(note.about) &&
        note.about.length === 1 &&
        typeof note.about[0] === "string" &&
        note.about[0] !== note.owner &&
        !Object.hasOwn(relationship, "answer") &&
        (relationship.impact || relationship.romance || relationship.perception) &&
        Object.keys(note).every((field) => field === "protection" || actorNoteFields.has(field))
      ) {
        // A witnessed contribution can change the owner's private attitude. It cannot disclose that attitude.
        const recipients = note.for;
        const subject = note.about[0];
        memoryRequire(
          recipients === undefined ||
            (Array.isArray(recipients) &&
              recipients.includes(note.owner) &&
              new Set(recipients).size === recipients.length &&
              recipients.every((id) => id === note.owner || id === subject)),
          "a private relationship change belongs to its owner",
        );
        proposal = { ...note, for: [note.owner], current: true };
      }
      const keep = prepareNarrationKeep(
        proposal,
        index,
        state.continuity,
        admission,
        source,
        readset.ordinaryDialogue,
        readset.ordinaryReplyRecovery,
        readset.recognizeDirectOfferSpeech,
        readset.explicitSceneEvidence,
        readset.decisionBeats,
        readset.writerBeats,
      );
      const write = keep.write;
      const personal =
        write.holders.every((holder) => holder.kind === "actor") &&
        !!write.owner &&
        ["perspective", "desire", "motivation", "viewpoint"].includes(keep.effectiveClass) &&
        !isSceneDecisionKeep(note);
      if (readset.personalSceneNotes && personal) {
        if (
          !header.requires.length &&
          Object.keys(note).every((key) => key === "protection" || key === "replace" || actorNoteFields.has(key))
        )
          effect.independent = true;
        memoryRequire(
          readset.personalSceneNotes !== "protected" && !admission.protectedRoots.length,
          "Personal notes are unavailable in this protected Scene.",
        );
        memoryRequire(
          relationship.impact === undefined ||
            relationship.impact === "small-positive" ||
            relationship.impact === "small-negative",
          "A Scene can record only a small Warmth change.",
        );
        memoryRequire(
          relationship.romance === undefined ||
            ["grows", "fades", "eases", "unwelcome"].includes(String(relationship.romance)),
          "A Scene can record only a small Romantic Interest change.",
        );
        if (!note.text && (relationship.impact || relationship.romance)) {
          memoryRequire(
            [write.owner?.id, write.about?.[0]?.id].every((id) =>
              admission.relationshipActors.some((actor) => actor.id === id),
            ),
            INELIGIBLE_RELATIONSHIP_ACTOR,
          );
        }
      }
      const owner = write.owner;
      const subject = write.about?.[0];
      // The ordinary Memory must already have its own private holder, exact text and witnessed source.
      if (
        readset.privateRelationshipAudience &&
        (write.relationship?.impact || write.relationship?.romance) &&
        write.class === "perspective" &&
        write.text &&
        owner &&
        owner.id !== "player" &&
        write.holders.length === 1 &&
        write.holders[0].kind === "actor" &&
        write.holders[0].id === owner.id &&
        write.about?.length === 1 &&
        subject &&
        subject.id !== owner.id &&
        !isSceneDecisionKeep(note) &&
        [owner, subject].some(
          (person) =>
            !admission.relationshipActors.some(
              (actor) => actor.id === person.id && actor.incarnation === person.incarnation,
            ),
        ) &&
        witnessedSubject(keep.sources, owner.id, subject.id, source.episodeId)
      ) {
        delete write.relationship;
        if (note.current === undefined) delete write.current;
      }
      if (
        readset.coalesceOfferDecisions === true &&
        !reply.commands.length &&
        write.target &&
        (write.accept || write.closeOffer) &&
        !Object.hasOwn(note, "id") &&
        !Object.hasOwn(note, "requires") &&
        !Object.hasOwn(note, "independent") &&
        !reply.assertedDependencies.includes(header.id) &&
        !keeps.some((other) => {
          const { id, requires } = asRecord(other);
          return id === header.id || (Array.isArray(requires) && requires.includes(header.id));
        })
      ) {
        const { id: _id, ...decision } = write;
        const key = memoryHash([decision, keep.sources]);
        if (repeatedOfferDecisions.has(key)) continue;
        repeatedOfferDecisions.add(key);
      }
      for (const holder of keep.write.holders.filter((holder) => holder.kind === "room")) {
        const scope = (venue: typeof source.venue) => {
          const zone = venue.zones?.find((row) => row.id === holder.zoneId);
          return zone && memoryHash([venueDesignHash(venue, [holder.zoneId]), venue.form ?? "", zone.description]);
        };
        const current = findLocation(state, holder.placeId);
        const zone = current && resolveVenueZone(current, holder.zoneId);
        memoryRequire(
          current && zone && !zoneClosed(zone) && scope(current) === scope(source.venue),
          "the Room's native structure changed",
        );
        const target = keep.write.target;
        if (target && (keep.write.retire || keep.write.room?.visibility === "concealed"))
          memoryRequire(
            !activeNarrativeConditions(state.narrative, readset.capturedAt).some(
              (condition) =>
                condition.venueId === holder.placeId &&
                condition.zoneId === holder.zoneId &&
                condition.restriction === "ordinary-use" &&
                condition.repairEntries?.includes(target.id),
            ),
            "a Room edit cannot remove an active restriction's repair target",
          );
      }
      const nativeDependencies = keep.sources
        .filter((row) => row.kind === "native" && row.episodeId === source.episodeId)
        .map((row) => {
          const id = Object.keys(native.receipts).find((id) => native.receipts[id].id === row.committedReceiptId);
          memoryRequire(id, "continuity cited an unvalidated native effect");
          return id;
        });
      effect.requires = [...new Set([...header.requires, ...nativeDependencies])];
      if (
        allowTranscriptNotes &&
        !effect.requires.length &&
        !write.target &&
        !write.parentId &&
        !write.facet &&
        !write.retire &&
        !write.offer &&
        !write.accept &&
        !write.closeOffer &&
        !write.screening &&
        write.current === undefined &&
        keep.sources.every(
          (proof) =>
            proof.episodeId === source.episodeId &&
            proof.unitId !== "input" &&
            (proof.kind === "speech" || proof.kind === "context"),
        ) &&
        write.holders.every(
          (holder) =>
            holder.kind === "actor" &&
            keep.sources.some(
              (proof) =>
                proof.kind === "speech" &&
                proof.perceptions.some((row) => row.actorId === holder.id && row.channel === "words"),
            ),
        ) &&
        ["experience", "information", "perspective", "open-matter"].includes(write.class ?? "experience")
      )
        effect.independent = true;
      prepared.set(header.id, keep);
    } catch (error) {
      effect.failure = error instanceof Error ? error.message.slice(0, 2000) : String(error).slice(0, 2000);
    }
    effects.push(effect);
  }
  const damageRoots = new Map<string, string>();
  for (const effect of effects) {
    const damage = native.damage?.[effect.id];
    if (damage) {
      const room = admission.room!,
        roomKey = continuityHolderKey(room);
      const unit = native.sources[effect.id][0].unitId;
      for (const { id, root } of damage) {
        const keep = prepared.get(id),
          write = keep?.write;
        const head =
          write?.target && state.continuity.records.find((row) => row.id === write.target!.id)?.heads[roomKey];
        const before = head && state.continuity.versions.find((row) => row.id === head.versionId);
        if (
          !write?.text ||
          write.retire ||
          write.room?.expiresInMinutes ||
          write.room?.visibility === "concealed" ||
          !write.holders.some((holder) => continuityHolderKey(holder) === roomKey) ||
          (write.target &&
            (!head?.current ||
              before?.room?.visibility !== "observable" ||
              before.room.expiresAt ||
              before.closed ||
              before.text.trim() === write.text.trim())) ||
          !keep.sources.some(
            (proof) =>
              proof.kind === "observation" &&
              proof.episodeId === source.episodeId &&
              proof.unitId === unit &&
              proof.perceptions.some((row) => row.actorId === "player" && row.channel === "sight"),
          )
        ) {
          effect.failure =
            "The local restriction needs changed enduring observable Room entries from the same Player-seen event.";
          break;
        }
        damageRoots.set(id, root);
      }
    }
    const repair = native.receipts[effect.id];
    if (repair?.kind !== "condition-repair") continue;
    const room = admission.room!,
      roomKey = continuityHolderKey(room),
      unit = native.sources[effect.id][0].unitId;
    const repairEntries = new Set(repair.repairEntries!);
    const repaired = new Set(
      [...(readset.writerBeats ? prepared.keys() : effect.requires)].flatMap((id) => {
        const keep = prepared.get(id),
          write = keep?.write,
          target = write?.target;
        if (
          !write ||
          !target ||
          !repairEntries.has(target.id) ||
          !write.holders.some((holder) => continuityHolderKey(holder) === roomKey)
        )
          return [];
        const head = state.continuity.records.find((row) => row.id === target.id)?.heads[roomKey];
        const before = state.continuity.versions.find((row) => row.id === head?.versionId);
        if (
          !before?.room ||
          before.room.visibility !== "observable" ||
          before.room.expiresAt ||
          before.closed ||
          write.room?.visibility === "concealed" ||
          !(write.retire === "ended" || (!write.retire && write.text && write.text.trim() !== before.text.trim())) ||
          !keep.sources.some(
            (proof) =>
              proof.kind === "observation" &&
              proof.episodeId === source.episodeId &&
              proof.unitId === unit &&
              proof.perceptions.some((row) => row.actorId === "player" && row.channel === "sight"),
          )
        )
          return [];
        if (readset.writerBeats && !effect.requires.includes(id)) effect.requires.push(id);
        return [target.id];
      }),
    );
    if (!repair.repairEntries!.every((id) => repaired.has(id)))
      effect.failure = "The completed repair needs every linked Room entry changed by the same observed work.";
  }
  let continuity: ContinuityCollection = state.continuity;
  let scheduledWorld = state;
  let selection: ReturnType<typeof selectSceneEffects>;
  const referenced = new Set([...reply.assertedDependencies, ...effects.flatMap((effect) => effect.requires)]);
  for (const effect of effects)
    if (incidentalNotes.has(effect.id) && !referenced.has(effect.id)) effect.independent = true;
  for (;;) {
    for (const effect of effects)
      if (decisionKeeps.has(effect.id)) delete effect.independent;
      else if (effect.failure && !referenced.has(effect.id) && optionalActorMemories?.has(effect.id))
        effect.independent = true;
    selection = selectSceneEffects(effects, [
      ...reply.assertedDependencies,
      ...arrivalDependencies,
      ...movementDependencies,
    ]);
    if (selection.held) return { ...selection, episode: undefined };
    continuity = state.continuity;
    scheduledWorld = state;
    let failed = false;
    const essential = new Set([
      ...reply.assertedDependencies,
      ...arrivalDependencies,
      ...movementDependencies,
      ...effects.filter((effect) => !effect.independent).map((effect) => effect.id),
    ]);
    for (const id of essential)
      for (const required of effects.find((effect) => effect.id === id)?.requires ?? []) essential.add(required);
    // A tentative write may claim a Room observation only after its prerequisites succeed.
    const ordered = new Set<string>();
    const orderWithPrerequisites = (id: string) => {
      if (ordered.has(id)) return;
      for (const prerequisite of effects.find((effect) => effect.id === id)!.requires)
        orderWithPrerequisites(prerequisite);
      ordered.add(id);
    };
    for (const id of selection.acceptedIds.toSorted((a, b) => Number(essential.has(b)) - Number(essential.has(a))))
      orderWithPrerequisites(id);
    const checked: ContinuityEvidence[] = [];
    for (const id of ordered) {
      const sources = [...(prepared.get(id)?.sources ?? []), ...(native.sources[id] ?? [])];
      try {
        assertNarrationSourceOrder([...checked, ...sources]);
        checked.push(...sources);
      } catch {
        effects.find((effect) => effect.id === id)!.failure =
          "Consequential input excerpts contradict the accepted source order.";
        failed = true;
      }
    }
    if (failed) continue;
    const roomOutcomes = new Set<string>();
    const scoredDirections = new Set<string>();
    for (const id of ordered) {
      const keep = prepared.get(id);
      const roomOutcome =
        keep?.write.text && !keep.write.retire && keep.roomOutcome ? continuitySourceUnit(keep.roomOutcome) : undefined;
      try {
        if (keep) {
          if (roomOutcome)
            memoryRequire(!roomOutcomes.has(roomOutcome), "separate Room entries need distinct witnessed outcomes");
          let write = keep.write;
          if (
            (readset.decisionBeats || sceneInputComposition(source) !== undefined) &&
            write.closeOffer &&
            scheduledWorld.residentPlans.appointments?.some(
              (entry) => entry.id === write.target?.id && !entry.cancelled,
            )
          )
            memoryRequire(
              reply.segments.some(
                (beat, index) =>
                  beat.kind === "dialogue" &&
                  beat.speakerId === write.closeOffer?.by &&
                  beat.requires?.includes(id) &&
                  keep.sources.some((proof) => proof.unitId === source.lines[index]?.id),
              ),
              "an appointment cancellation needs the resident's explicit deciding line",
            );
          if (keep.agenda) {
            const evidence: NonNullable<ContinuityWrite["agenda"]> = {
              ...keep.agenda,
              activity: keep.agenda.activity ?? "",
            };
            write = { ...write, agenda: evidence };
            if (evidence.kind === "told" && (readset.decisionBeats || sceneInputComposition(source) !== undefined))
              memoryRequire(
                reply.segments.some(
                  (beat, index) =>
                    beat.kind === "dialogue" &&
                    beat.shareAgenda === true &&
                    id === "decision-" + beat.id &&
                    keep.sources.some((proof) => proof.unitId === source.lines[index]?.id),
                ),
                "choose the disclosed Agenda entry on its spoken line",
              );
            const residentAssent = keep.sources.filter(
              (proof) =>
                proof.actorId === evidence.actorId &&
                proof.kind === "speech" &&
                (proof.act === "offer" || proof.act === "accept") &&
                proof.episodeId === source.episodeId &&
                proof.perceptions.some((reader) => reader.actorId === "player" && reader.channel === "words"),
            );
            if (
              evidence.kind === "offer" &&
              residentAssent.some((proof) =>
                reply.segments.some(
                  (beat, index) =>
                    beat.kind === "dialogue" &&
                    beat.offerAppointment === true &&
                    (!(readset.taggedSceneReply && beat.compactAppointment) || id === "decision-" + beat.id) &&
                    source.lines[index]?.id === proof.unitId,
                ),
              )
            )
              evidence.confirmable = true;
            if (readset.explicitSceneEvidence && evidence.kind === "offer" && residentAssent.length)
              memoryRequire(
                evidence.confirmable,
                "use the explicit appointment offer beat for the resident's decision",
              );
            sceneAgendaEvidence(scheduledWorld, write, readset, keep.sources, acceptedAt);
            memoryRequire(evidence.activity.trim(), "An Agenda item needs its actual activity");
            if (evidence.kind !== "offer") write.text = evidence.activity;
          }
          const owner = write.owner;
          const { answer, ...changes } = write.relationship ?? {};
          // A private score and a shared answer may be proposed together even though self cannot support disclosure.
          const privateScoreOnly =
            owner &&
            changes.impact &&
            !changes.romance &&
            !changes.perception &&
            answer &&
            !write.target &&
            !referenced.has(id) &&
            write.holders.length === 2 &&
            write.holders.some((holder) => holder.kind === "actor" && holder.id === owner.id) &&
            write.holders.some((holder) => holder.kind === "actor" && holder.id === "player") &&
            keep.sources.some((proof) => proof.kind === "self" && proof.actorId === owner.id);
          if (privateScoreOnly) write = { ...write, holders: [owner], relationship: changes };
          if (write.relationship?.answer && closingEffect && !selection.acceptedIds.includes(closingEffect)) {
            memoryRequire(
              changes.impact || changes.romance || changes.perception,
              "relationship answer needs the accepted Scene ending",
            );
            write = { ...write, relationship: changes };
          }
          assertCurrentOfferDecision(scheduledWorld, write, readset.capturedAt, acceptedAt);
          const direction =
            readset.sceneReplyContract &&
            owner &&
            write.about?.length === 1 &&
            (write.relationship?.impact || write.relationship?.romance)
              ? JSON.stringify([owner.id, write.about[0].id])
              : undefined;
          memoryRequire(
            !direction || !scoredDirections.has(direction),
            "Only one feeling change per direction can be applied to the same exchange.",
          );
          const next = applyContinuityWrite(continuity, write, keep.admission);
          if (write.closeOffer && (!readset.explicitSceneEvidence || write.closeOffer.by !== "player")) {
            const candidate = cloneAppointmentState(scheduledWorld);
            if (applySceneAppointment(candidate, next, write, keep.admission.operationId + ":" + id, acceptedAt))
              scheduledWorld = candidate;
          }
          const root = damageRoots.get(id);
          if (root) {
            const saved = next.receipts[keep.admission.operationId + ":" + id];
            const head = next.records.find((row) => row.id === root)?.heads[continuityHolderKey(admission.room!)];
            const version = next.versions.find((row) => row.id === head?.versionId);
            memoryRequire(
              saved?.roots[0] === root &&
                head?.current &&
                saved.versions.includes(head.versionId) &&
                version?.room?.visibility === "observable" &&
                !version.room.expiresAt &&
                !version.closed,
              "the selected Room damage lost its exact enduring Room entry",
            );
          }
          continuity = next;
          if (direction) scoredDirections.add(direction);
        }
        const receipt = native.receipts[id];
        if (receipt?.reading)
          checkReadingOrder(
            state.continuity,
            receipt.reading,
            source.lines,
            selection.acceptedIds.flatMap((key) => {
              const update = prepared.get(key);
              return update?.roomOutcome ? [{ target: update.write.target, moment: update.roomOutcome.moment }] : [];
            }),
          );
        if (
          receipt &&
          (receipt.outing || ["circumstance", "access", "room-reading"].includes(receipt.kind)) &&
          receipt.witnesses.length
        ) {
          const evidence = bindNarrationSource("native:" + id, source);
          continuity = applyContinuityWrite(
            continuity,
            {
              id: "native-" + memoryHash(id).slice(0, 32),
              holders: source.actors.filter((actor) => receipt.witnesses.includes(actor.id)),
              class: receipt.reading ? "information" : "experience",
              current: false,
              text: receipt.text,
              sourceIds: [evidence.id],
            },
            { ...admission, protectedRoots: [], sources: [evidence], supplied: [] },
          );
        }
        if (roomOutcome) roomOutcomes.add(roomOutcome);
      } catch (error) {
        effects.find((effect) => effect.id === id)!.failure =
          error instanceof Error ? error.message.slice(0, 2000) : String(error).slice(0, 2000);
        failed = true;
        break;
      }
    }
    if (!failed) break;
  }
  const acceptedKeeps = selection.acceptedIds.flatMap((id) => (prepared.has(id) ? [prepared.get(id)!] : []));
  const memoryText =
    requestedMemory && "Player said: " + source.input.slice(requestedMemory.start, requestedMemory.end);
  if (
    requestedMemory &&
    !acceptedKeeps.some(
      ({ write, sources }) =>
        (source.rememberFor ? write.text : write.text?.replace(/[.!]+$/u, "")) === memoryText &&
        (!source.rememberFor || write.holders.length === 1) &&
        write.class === "information" &&
        !write.target &&
        !write.parentId &&
        !write.retire &&
        !write.offer &&
        write.holders.some(
          (holder) =>
            holder.kind === "actor" &&
            holder.id !== "player" &&
            (!requestedMemory.recipientId || holder.id === requestedMemory.recipientId) &&
            sources.some(
              (proof) =>
                proof.episodeId === source.episodeId &&
                proof.unitId === "input" &&
                proof.actorId === "player" &&
                proof.kind === "speech" &&
                proof.range &&
                proof.range.start <= requestedMemory.start &&
                proof.range.end >= requestedMemory.end &&
                proof.perceptions.some((row) => row.actorId === holder.id && row.channel === "words"),
            ),
        ),
    )
  )
    return {
      ...selection,
      held: true,
      acceptedIds: [],
      rejected: [
        ...selection.rejected,
        {
          id: "requested-memory",
          reason: "The requested memory needs a saved entry with the resident's witnessed player words.",
        },
      ],
      episode: undefined,
    };
  memoryRequire(
    native.effects
      .filter((effect) => selection.acceptedIds.includes(effect.id))
      .every((effect) => native.receipts[effect.id]),
    "accepted native command lacks its authoritative receipt",
  );
  for (const move of [...native.moves, ...native.playerMoves]) {
    const receipt = native.receipts[move.effectId];
    const actorId = "characterId" in move && typeof move.characterId === "string" ? move.characterId : "player";
    memoryRequire(
      receipt &&
        receipt.witnesses.includes(actorId) &&
        ((receipt.kind === "movement" && receipt.targetId === move.zoneId) ||
          (receipt.kind === "departure" && receipt.targetId === actorId && move.zoneId === "")),
      "movement changed its native receipt scope",
    );
  }
  const commandReceipts = selection.acceptedIds.flatMap((id) => (native.receipts[id] ? [native.receipts[id]] : []));
  const namesRecorded = new Set(
    commandReceipts.filter(({ kind }) => kind === "npc-introduction").map(({ targetId }) => targetId),
  );
  const nameDependencies: Record<string, string[]> = {};
  const nameSources: ContinuityEvidence[] = [];
  const nameReceipts: string[] = [];
  for (const [index, name] of nameReveals) {
    const line = source.lines[index];
    if (namesRecorded.has(line.speakerId) || line.name !== name) continue;
    const row = reply.segments[index];
    const proof = bindNarrationSource({ segment: row.id }, source);
    if (!proof.perceptions.some(({ actorId, channel }) => actorId === "player" && channel === "words")) continue;
    const id = "native-" + memoryHash([source.episodeId, "npc-speaker-label", row.id]).slice(0, 40);
    namesRecorded.add(line.speakerId);
    const receipt = {
      id,
      kind: "npc-introduction" as const,
      targetId: line.speakerId,
      revision: readset.sceneRevision,
      text: name,
      witnesses: ["player"],
    };
    nameSources.push(proof, bindNarrationReceipt(receipt, source));
    nameDependencies["native:" + id] = [continuitySourceUnit(proof)];
    nameReceipts.push(id);
    commandReceipts.push(receipt);
  }
  const sceneEffects = (native.sceneEffects ?? []).filter((effect) => selection.acceptedIds.includes(effect.effectId));
  memoryRequire(
    sceneEffects.every(
      (effect) =>
        native.receipts[effect.effectId] &&
        (!!native.receipts[effect.effectId].outing ||
          ["contact", "scene", "movement", "movement-agreement", "departure", "npc", "npc-introduction"].includes(
            native.receipts[effect.effectId].kind,
          )),
    ),
    "Scene effect lost its native command",
  );
  const readOnlyKnowledge = readset.readOnlyKnowledge ?? [];
  memoryRequire(
    Array.isArray(readOnlyKnowledge) &&
      readOnlyKnowledge.length <= 1024 &&
      readOnlyKnowledge.every(
        (proof) => proof?.kind === "knowledge" && proof.seed === source.seed && proof.episodeId === source.episodeId,
      ),
    "invalid saved read-only knowledge proofs",
  );
  const submittedSpeech = admittedSceneSpeech(source);
  const currentSources = [
    ...submittedSpeech,
    ...Object.values(source.historical).filter((row) => row.kind === "knowledge"),
    ...readOnlyKnowledge,
    ...acceptedKeeps.flatMap((keep) => keep.sources),
    ...selection.acceptedIds.flatMap((id) => native.sources[id] ?? []),
    ...nameSources,
    ...selection.acceptedIds
      .filter((id) => native.receipts[id])
      .map((id) => bindNarrationSource("native:" + id, source)),
  ].filter((row) => row.episodeId === source.episodeId);
  const actionWitnesses = new Map<string, Set<string>>();
  if (readset.retainVisibleActions) {
    for (const [index, line] of source.lines.entries()) {
      const part = reply.segments[index];
      if (line.kind !== "narration" || part.kind !== "narration" || line.contactHidden) continue;
      if (line.narratorOnly) continue;
      const grounded =
        !part.requires?.length ||
        (readset.writerBeats && part.requires.every((id) => selection.acceptedIds.includes(id)));
      const visible = readset.witnessedSceneNarration && !part.sound && grounded && !line.presenceChange;
      if (!line.performedBy && !visible && !(readset.orderedSceneBeats === 2 && part.afterSpeech)) continue;
      const segment = part.id;
      const seen = bindNarrationSource({ segment, perceive: { kind: "seen" } }, source);
      actionWitnesses.set(line.id, new Set(seen.perceptions.map((p) => p.actorId)));
      const alreadySeen = new Set(
        currentSources
          .filter((row) => row.unitId === line.id)
          .flatMap((row) =>
            row.perceptions.filter((p) => p.channel === "sight" && p.text === line.content).map((p) => p.actorId),
          ),
      );
      const by = seen.perceptions.map((p) => p.actorId).filter((id) => !alreadySeen.has(id));
      if (by.length)
        currentSources.push(
          by.length === seen.perceptions.length
            ? seen
            : bindNarrationSource({ segment, perceive: { kind: "seen", by } }, source),
        );
    }
  }
  const grounding = new Map<string, ContinuityEvidence>();
  for (const row of currentSources) {
    const prior = grounding.get(row.id);
    memoryRequire(!prior || memoryHash(prior) === memoryHash(row), "conflicting accepted source identity");
    grounding.set(row.id, row);
  }
  const versions = continuity.versions.slice(state.continuity.versions.length);
  const holderDependencies: NonNullable<AcceptedEpisode["holderDependencies"]> = {};
  // First-contact listeners join after dispatch and also need Repair ancestry for their replies.
  const firstContacts = new Map(
    native.admissions.filter((row) => row.firstContact).map((row) => [row.npc.id, row.segment]),
  );
  for (const holder of [...holders, ...source.actors.filter((actor) => firstContacts.has(actor.id))]) {
    const key = continuityHolderKey(holder),
      units = [
        ...new Set([
          ...(provenance[key] ?? []),
          ...submittedSpeech
            .filter(
              (proof) =>
                holder.kind === "actor" &&
                proof.perceptions.some(({ actorId, channel }) => actorId === holder.id && channel === "words"),
            )
            .map(continuitySourceUnit),
        ]),
      ];
    if (!units.length && !source.actors.some((actor) => continuityHolderKey(actor) === key) && holder.kind !== "room")
      continue;
    const witnessed: string[] = [];
    holderDependencies[key] = Object.fromEntries(
      source.lines.slice(holder.kind === "actor" ? (firstContacts.get(holder.id) ?? 0) : 0).map((line) => {
        const antecedents = [...units, ...witnessed];
        if (
          holder.kind === "actor" &&
          ((line.kind !== "narration" && (line.speakerId === holder.id || line.heardBy?.includes(holder.id))) ||
            actionWitnesses.get(line.id)?.has(holder.id))
        )
          witnessed.push(JSON.stringify([source.episodeId, line.id, memoryHash(line)]));
        return [line.id, antecedents];
      }),
    );
  }
  retainGeneratedVersionContext(holderDependencies, versions, provenance);
  for (const version of versions) {
    const record = continuity.records.find((record) => record.id === version.rootId)!;
    for (const head of Object.values(record.heads).filter((head) => head.versionId === version.id)) {
      const key = continuityHolderKey(head.holder),
        own = (holderDependencies[key] ??= {});
      own["version:" + version.id] = [
        ...new Set([
          ...(provenance[key] ?? []),
          ...version.sources.filter((row) => row.kind !== "self").map(continuitySourceUnit),
        ]),
      ];
    }
  }
  const dependencies = Object.fromEntries(
    selection.acceptedIds
      .filter((id) => native.receipts[id])
      .map((id) => {
        const receipt = native.receipts[id];
        const units = (native.sources[id] ?? []).map(continuitySourceUnit);
        if (receipt.reading) units.push(continuityVersionUnit(receipt.reading.versionId));
        return ["native:" + receipt.id, units];
      }),
  );
  // Only an accepted creation or an explicit re-presentation can introduce exact terms.
  for (const key of selection.acceptedIds) {
    const receipt = native.receipts[key];
    if (!receipt?.witnesses.includes("player") || (receipt.kind !== "access" && receipt.kind !== "residence")) continue;
    const venue = receipt.kind === "access" ? state.venues.find((v) => v.id === receipt.targetId) : undefined;
    const work = venue?.access?.workOffers?.find((row) => row.id === receipt.id);
    const home =
      receipt.kind === "residence"
        ? state.residences.find((m) => m.agreement?.requestId === receipt.id)?.agreement
        : undefined;
    const termsKey = work && venue ? workTermsKey(venue.id, work) : home?.scope;
    if (!termsKey) continue;
    for (const proof of native.sources[key] ?? []) {
      if (
        proof.kind === "speech" &&
        proof.actorId !== "player" &&
        proof.perceptions.some((p) => p.actorId === "player" && p.channel === "words") &&
        !discussions.some((d) => d.requestId === receipt.id && d.lineId === proof.unitId)
      )
        discussions.push({ requestId: receipt.id, termsKey, lineId: proof.unitId });
    }
  }
  const moveWith = source.scene.contactGeneration?.moveWith;
  const agreement =
    moveWith &&
    commandReceipts.find(
      ({ movementAgreement }) =>
        movementAgreement?.agrees &&
        movementAgreement.actorId === moveWith.actorId &&
        movementAgreement.zoneId === moveWith.zoneId,
    );
  const arrivalReceipts: string[] = [];
  const segments = [...source.lines];
  if (moveWith && agreement) {
    const venue = findLocation(state, source.scene.placeId);
    const at = new ZonedDate(readset.calendar.instant, readset.calendar.timeZone);
    const trip = venue && sceneMoveWithPlan(state, venue, source.scene, moveWith, at);
    memoryRequire(venue && trip, "The invitation's destination or access changed before the move.");
    const { zone, from, travelers } = trip;
    const companion = source.scene.participants.find(({ characterId }) => characterId === moveWith.actorId);
    memoryRequire(companion, "The invitation lost its admitted companion.");
    const witnesses = travelers.map(({ id }) => id);
    const moveId = (id: string) => "native-" + memoryHash([source.episodeId, "move-with", id]).slice(0, 40);
    const arrival: VenueLine = {
      id: "arrival-" + memoryHash([source.scene.id, moveId("player")]).slice(0, 32),
      kind: "narration",
      role: "assistant",
      speakerId: "__venue_scene__",
      name: "Narration",
      content: `You arrive at ${zone.kind === "exterior" ? source.scene.placeName : zone.name} with ${companion.name}.`,
      at: acceptedAt,
      zoneId: zone.id,
      heardBy: witnesses,
    };
    for (const { id: actorId, path } of travelers) {
      const id = moveId(actorId);
      commandReceipts.push({
        id,
        kind: "movement",
        targetId: zone.id,
        revision: readset.sceneRevision,
        text: actorId + " moved to " + zone.name + ".",
        witnesses,
        movement: {
          actorId,
          from,
          zoneId: zone.id,
          segment: segments.length,
          path,
          area: zoneArea(zone),
          privateOwnerId: zone.ownerId ?? "",
        },
      });
      arrivalReceipts.push(id);
    }
    const consentLine = source.lines[agreement.movementAgreement!.segment];
    for (const scoped of Object.values(holderDependencies)) {
      const antecedents = scoped[consentLine.id];
      if (antecedents?.length) scoped[arrival.id] = antecedents;
    }
    segments.push(arrival);
  }
  const personal = source.scene.contactGeneration?.sceneAction;
  const episode: AcceptedEpisode = {
    format: 1,
    id: source.episodeId,
    seed: state.seed,
    sceneId: source.scene.id,
    placeName: source.scene.placeName,
    ...(readset.explicitNpcIntroduction ? { explicitNpcIntroduction: true } : {}),
    submissionId,
    operationId: source.episodeId,
    capturedAt: readset.capturedAt,
    acceptedAt,
    responseDigest: digest,
    admittedContinuityRevision: readset.continuityRevision,
    privateInput: source.input,
    ...(readset.decisionBeats || sceneInputComposition(source) !== undefined
      ? { inputForReplyOnly: true as const }
      : {}),
    actors: source.actors.map((actor) => ({
      id: actor.id,
      incarnation: actor.incarnation,
      zoneId:
        actor.id === "player" ? source.scene.zoneId! : contactPosition(source.scene, actor.id) || source.scene.zoneId!,
    })),
    segments,
    ...(attended &&
      submittedSpeech.some((row) =>
        row.perceptions.some((p) => p.actorId === attended.actorId && p.channel === "words"),
      ) && { attended }),
    ...(readset.plainWhisper &&
      readset.acceptedProposal &&
      personal?.kind === "whisper" &&
      personal.proposal && {
        personalDecision: { actorId: personal.actorId, choice: personal.proposal, lineId: segments[0].id },
      }),
    ...(disclosures.length ? { bedroomDisclosures: disclosures } : {}),
    ...(discussions.length ? { arrangementDiscussions: discussions } : {}),
    grounding: [...grounding.values()],
    continuityVersionIds: versions.map((row) => row.id),
    offered: [
      ...readset.offered,
      ...readset.npcCandidates
        .filter((row) => native.admissions.some((arrival) => arrival.npc.id === row.npc.id))
        .map((row) => ({ holder: source.actors.find((actor) => actor.id === row.npc.id)!, ids: row.offered })),
    ],
    commandReceipts,
    ...(sceneEffects.length || nameReceipts.length || arrivalReceipts.length || readset.automaticTrespass === 2
      ? {
          sceneDelta: {
            expectedRevision: readset.sceneRevision,
            ...(readset.automaticTrespass === 2 ? { trespassReactionId: submissionId } : {}),
            contactEndedIds: [...new Set(sceneEffects.flatMap((effect) => effect.contactEndedIds))],
            ...(sceneEffects.some((effect) => effect.closed) ? { closed: true as const } : {}),
            receiptIds: [
              ...sceneEffects.map((effect) => native.receipts[effect.effectId].id),
              ...nameReceipts,
              ...arrivalReceipts,
            ],
          },
        }
      : {}),
    dependencies: { ...dependencies, ...nameDependencies, ...acceptedVersionSources(versions) },
    holderDependencies,
    ...(readset.admission.room ? { room: readset.admission.room } : {}),
  };
  const warnings = expressionRejected ? [{ id: "!sprite-expression", reason: SCENE_EXPRESSION_REJECTION }] : [];
  const rejected = [
    ...new Map([...selection.rejected, ...omittedCrossings, ...warnings].map((row) => [row.id, row])).values(),
  ].slice(0, MAX_SCENE_REJECTIONS);
  if (rejected.length) episode.rejectedEffects = rejected;
  const episodes = appendEpisode(state.episodes, episode, state.seed);
  assertContinuityRetention(continuity, episodes);
  state.continuity = continuity;
  state.episodes = episodes;
  for (const visitor of state.visitors ?? []) {
    if (
      !visitor.firstMetAt &&
      source.actors.some((actor) => actor.id === visitor.characterId && actor.incarnation === visitor.incarnation) &&
      episode.segments.some((line) => line.speakerId === visitor.characterId && line.heardBy?.includes("player"))
    )
      visitor.firstMetAt = readset.capturedAt;
  }
  state.residentPlans = scheduledWorld.residentPlans;
  state.villagers = scheduledWorld.villagers;
  return { ...selection, rejected, episode: episodes.records.at(-1)! };
}
