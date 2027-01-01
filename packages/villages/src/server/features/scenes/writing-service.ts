import { personalTerms } from "../../../shared/contracts/relationships.js";
import { personalDecisions } from "../../domain/rules/personal-decisions.js";
import {
  playSources,
  relationshipPlayView,
  PLAY_RELATIONSHIP_RULE,
} from "../../domain/rules/authored-relationships.js";
import { availableProposalAnswers } from "../../domain/rules/scene-pending-proposals.js";
import { sceneAppointmentReference } from "../../domain/rules/scene-offers.js";
import { sceneAudienceMatches } from "../../domain/rules/scene-send-audience.js";
import type { CapabilityResolvedLanguageModel } from "@marinara-engine/shared";
import type { LoreInspection } from "../../../shared/contracts/lore.js";
import { admissionLoreContext } from "../../../shared/helpers/resident-admission.js";
import { recordLoreUse } from "../../adapters/observability/runtime-debug.js";
import { villageNow } from "../../adapters/time/clock-gate.js";
import {
  onlySpokenSceneDraft,
  sceneApproachRanges,
  speechAfterApproach,
  sceneDraftParts,
  sceneSayPieces,
  sceneCompositionFields,
  sceneInputComposition,
  type SceneComposition,
} from "../../../shared/helpers/scene-composer.js";
import { sceneAgendaContext, scenePlanDestination, scenePlanningContext } from "../../domain/rules/agenda-overview.js";
import type { NarrationReadset, SceneSpeechAction } from "../../domain/models/narration-model.js";
import { MARI_VILLAGES_CONTEXT } from "../../domain/rules/professor-mari.js";
import type { GreetingTrace, VenueScene } from "../../domain/models/scene-model.js";
import {
  badGateway,
  badRequest,
  conflict,
  safeFailureMessage,
  VillagesRequestError,
} from "../../domain/rules/errors.js";
import { connectionFailureKind } from "../../domain/rules/connection-failure.js";
import { asRecord } from "../../domain/rules/coerce.js";
import { inspectedLoreUse, villageLoreContext } from "../../domain/rules/lore-context.js";
import { memoryHash, memoryRequire } from "../../domain/rules/memory-integrity.js";
import { ordinarySceneDirection, SCENE_RELATIONSHIP_KEEP } from "../../domain/rules/narration-contract.js";
import { readModelJsonObject } from "../../domain/rules/json-reply.js";
import {
  fittedNarrationReadset,
  narrationContinuityContext,
  sceneKnowledgeFits,
} from "../../domain/rules/narration-context.js";
import { narrationCircumstancePrompt, sceneRoomActionOptions } from "../../domain/rules/narration-circumstance.js";
import { venueWritingDirection } from "../../domain/rules/narration-style.js";
import { unfamiliarNpcLabel } from "../../domain/rules/npc-participation.js";
import { findLocation, findNpc, npcProfile, NPC_PREFIX } from "../../domain/rules/places.js";
import { worldCharacterReferences } from "../../domain/rules/npc-cast.js";
import { findCardCharacter, introductoryVisitorStay, visitorLodging } from "../../domain/rules/visitors.js";
import { renderPlayerBackgroundContext } from "../../domain/rules/player-background.js";
import {
  INVITATION_OUTCOMES,
  SCENE_PERSONAL_NOTE,
  SCENE_WRITER_FORMAT,
  sceneWriterRules,
  quietSceneOpening,
} from "../../domain/rules/scene-writer-beats.js";
import { villageCurrentSetting } from "../../domain/rules/prompt-preset.js";
import {
  sceneMoveWithPlan,
  residentMovementOptions,
  sceneCrossingOptions,
} from "../../domain/rules/resident-movement.js";
import { sceneReplyIssues } from "../../../shared/contracts/scene-failure-diagnostic.js";
import { responseDiagnostics } from "../../domain/rules/response-diagnostics.js";
import {
  sceneContinuityView,
  sceneLocationContext,
  sharedSceneReturn,
  rejoinedSceneListeners,
} from "../../domain/rules/scene-continuity.js";
import { familiarWithZone, venueAssignedCount } from "../../domain/rules/venue-model.js";
import { evaluateZoneAccess } from "../../domain/rules/venue-access.js";
import { sceneLayoutVenue } from "../../domain/rules/scene-layout.js";
import { assertCurrentSceneGeneration, completeSceneObject } from "../../domain/rules/scene-writing-contract.js";
import { describeSpriteExpressions } from "../../domain/rules/sprite-expressions.js";
import { sceneAccessDestinations, sceneVisitOptions } from "../../domain/rules/scene-visit-speech.js";
import {
  buildVenueSceneBlocks,
  fitSceneWritingMessages,
  venueCardProfile,
  type VenueWritingBlock,
} from "../../domain/rules/venue-writing.js";
import { readPlayerIdentity } from "../../domain/rules/village-projections.js";
import { completionFailure } from "../../domain/rules/work-failure.js";
import { zoneEventHearingContext, zoneEventScene } from "../../domain/rules/zone-events.js";
import { contactNeighbors, contactPosition, hearsPlayerSpeech } from "../../domain/rules/venue-contact.js";
import { addressedOccupant, unawareAtStart } from "../../domain/rules/scene-trespass.js";
import { sceneHearingAudience } from "../../domain/rules/scene-record.js";
import { captureScenePassage, type SceneRoomTargets, passageSpeakerLabel } from "../../domain/rules/scene-passage.js";
import { sceneEpisodeId } from "../../domain/rules/episode-sources.js";
import { capturedSceneCalendar, sceneWritingCalendar } from "../../domain/rules/scene-calendar.js";
import { decodeTaggedSceneReply, sceneSpeakerDirectory } from "../../domain/rules/tagged-scene-reply.js";
import { workTime } from "../../../shared/helpers/venue-work.js";
import { visitOnArrival } from "../../domain/rules/resident-planning.js";
import { ZonedDate } from "../../../shared/helpers/zoned-date.js";
import type { ContinuityEvidence } from "../../domain/models/continuity-model.js";

export interface SceneWritingPorts {
  rankRecall?: ReturnType<typeof import("../../adapters/models/local-recall.js").createLocalRecall>;
  venueCheckpoint?: typeof import("../../jobs/venue-coordinator.js").venueCheckpoint;
  venueSavedCheckpoint?: typeof import("../../jobs/venue-coordinator.js").venueSavedCheckpoint;
  readEffectiveVillagerCard: typeof import("../../adapters/engine/catalog.js").readEffectiveVillagerCard;
  readVillageLore: typeof import("../../adapters/engine/lorebooks.js").readVillageLore;
  villagesLanguageModels(): Pick<
    ReturnType<typeof import("../../adapters/models/language-models.js").villagesLanguageModels>,
    "resolveForRequest"
  >;
  measurePipeline: typeof import("../../adapters/observability/pipeline-metrics.js").measurePipeline;
  runtimeDebug: typeof import("../../adapters/observability/runtime-debug.js").runtimeDebug;
  venueOperationId: typeof import("../../adapters/operations/operation-context.js").venueOperationId;
  rejectVenueCompletion: typeof import("../../jobs/venue-coordinator.js").rejectVenueCompletion;
  completeWithRoom: typeof import("../generation/model-requests.js").completeWithRoom;
  villagesConnectionIdFor: typeof import("../settings/connections.js").villagesConnectionIdFor;
  readVillageState: typeof import("../world/village-store.js").readVillageState;
}
export const VENUE_REPLY_MAX_TOKENS = 4096;
export type SceneWritingRequest = {
  fitted: ReturnType<typeof fitSceneWritingMessages>;
  readset: NarrationReadset;
  model: { model: string; connectionId: string };
  // Only retained requests can carry this transport choice.
  plainJson?: true;
};
type Request = SceneWritingRequest;

function checkSceneAudience(...args: Parameters<typeof sceneAudienceMatches>) {
  if (!sceneAudienceMatches(...args))
    throw conflict("The Scene changed. Review who is here and send again.", "SCENE_STALE");
}

/** One GM purchase. Existing operation checkpoints own the exact fit and purchased reply through recovery. */
export function createSceneWriting({
  rankRecall,
  venueCheckpoint = async (_stage, work) => work(),
  venueSavedCheckpoint,
  readEffectiveVillagerCard,
  readVillageLore,
  villagesLanguageModels,
  measurePipeline,
  runtimeDebug,
  venueOperationId,
  rejectVenueCompletion,
  completeWithRoom,
  villagesConnectionIdFor,
  readVillageState,
}: SceneWritingPorts) {
  async function resolveModel(connectionId: string | null) {
    try {
      return await villagesLanguageModels().resolveForRequest({ connectionId });
    } catch (cause) {
      if (connectionFailureKind(cause) !== "configuration") throw cause;
      throw badRequest(
        `GM connection is not configured: ${connectionId ? JSON.stringify(connectionId) : "Engine default"}.\n${safeFailureMessage(cause)}`,
        "AI_CONNECTION_NOT_CONFIGURED",
      );
    }
  }
  const requestKey = (
    scene: VenueScene,
    input: string,
    mode: string,
    rememberFor?: string,
    inputComposition?: SceneComposition,
  ) =>
    memoryHash([
      scene.id,
      venueOperationId(),
      mode,
      input,
      ...(rememberFor ? [rememberFor] : []),
      ...(scene.contactGeneration?.plan ? [scene.contactGeneration.plan] : []),
      ...(scene.contactGeneration?.accessRequest ? [scene.contactGeneration.accessRequest] : []),
      ...(scene.contactGeneration?.sceneAction ? [scene.contactGeneration.sceneAction] : []),
      ...(inputComposition === undefined ? [] : [sceneCompositionFields(inputComposition)]),
    ]);
  async function prepareVenueTurnMessages(
    key: string,
    original: VenueScene,
    input: string,
    mode: "greet" | "chat" | "leave",
    signal?: AbortSignal,
    trace?: GreetingTrace,
    _freshReply = false,
    rememberFor?: string,
    inputComposition?: SceneComposition,
  ) {
    assertCurrentSceneGeneration(original);
    signal?.throwIfAborted();
    const started = performance.now();
    const saved = venueSavedCheckpoint?.<Request>("writing-request:" + key);
    if (saved) {
      assertRequestIdentity(saved, original, input);
      const model = await capturedModel(saved);
      return { ...saved, resolvedModel: model };
    }
    const [authority, connectionId] = await Promise.all([
      readVillageState({ memories: true }),
      villagesConnectionIdFor("narration"),
    ]);
    const relationshipSources = playSources(authority);
    const village = relationshipPlayView(sceneContinuityView(authority, original), relationshipSources),
      venue = findLocation(village, original.placeId);
    if (!venue) throw conflict("The Scene's Place is unavailable. The draft is retained.");
    const spontaneousOpening =
      mode === "greet" && (original.visitEvent === "place" || original.visitEvent === "opening");
    const routed = original.contactGeneration?.zoneEvents ? original : zoneEventScene(original, venue);
    const openingIds = spontaneousOpening
      ? original.activeIds.filter(
          (id) =>
            contactPosition(original, id) === original.zoneId &&
            village.villagers.some(({ characterId }) => characterId === id),
        )
      : undefined;
    const scene = openingIds
      ? {
          ...routed,
          activeIds: openingIds,
          participants: original.participants.filter(({ characterId }) => openingIds.includes(characterId)),
          sceneAttendance: routed.sceneAttendance && {
            ...routed.sceneAttendance,
            occupants: routed.sceneAttendance.occupants.filter(({ characterId }) => openingIds.includes(characterId)),
          },
          accompanying: routed.accompanying?.filter(({ characterId }) => openingIds.includes(characterId)),
          contactGeneration: {
            ...routed.contactGeneration!,
            actorIds: openingIds,
            localIds: openingIds,
            remoteIds: [],
            doorwayVoiceIds: [],
          },
        }
      : routed;
    memoryRequire(scene.contactGeneration?.venue?.id === scene.placeId, "admitted writing location changed");
    // Selection can favor the last speaker. Serialize the resulting cast in a stable order.
    const selectedIds = scene.contactGeneration!.actorIds!.toSorted(),
      player = readPlayerIdentity(village);
    const cast = scene.participants
      .filter((row) => selectedIds.includes(row.characterId))
      .toSorted((a, b) => a.characterId.localeCompare(b.characterId, "en"));
    const cards = cast.flatMap((person) => {
      const resident = findCardCharacter(village, person.characterId);
      return resident ? [readEffectiveVillagerCard(resident)] : [];
    });
    const hasResidents = cards.length > 0;
    const npcSpeakerNames: Record<string, string> = {};
    const visitorStatus: string[] = [];
    const profiles = cast.map((person) => {
      const card = cards.find((row) => row.id === person.characterId);
      if (card) {
        const visitor = village.visitors?.find((row) => row.characterId === person.characterId);
        const lodging = visitorLodging(
          village,
          visitor,
          new Date(capturedSceneCalendar(scene, village.timeZone).instant),
        )
          ? visitor?.trip?.lodging
          : undefined;
        const stay =
          lodging?.hostId === "player"
            ? "They are staying in the guest room at the player's home."
            : lodging?.hostId
              ? "They are staying with a local host. Keep the identity and room private."
              : lodging
                ? `They have a guest room at ${village.venues.find((venue) => venue.id === lodging.venueId)?.name ?? "a local inn"}.`
                : "They are staying somewhere off-map nearby. This grants no access to a Village room.";
        // The Visitor tutorial supplies its own situation. The assistant card also contains unrelated lessons.
        const profile = venueCardProfile(
          scene.visitorIntroduction ? { ...card, scenario: MARI_VILLAGES_CONTEXT } : card,
          player.name,
          false,
          false,
        );
        const status = scene.visitorIntroduction
          ? "\nVillage role: Professor Mari is making the Village's first Visitor introduction. She will stay for 24 hours after this introduction finishes, exploring public Venues and staying off-map nearby overnight. She has no local job, Agenda or Wish."
          : visitor
            ? "\nVillage role: On a temporary visit" +
              (visitor.trip ? ", departing at " + visitor.trip.leavesAt : "") +
              ". They can speak, react, and form relationships. Use their supplied attendance. As a guest they cannot run a Venue or control its rooms. They have no local job, Agenda or Wish. " +
              (introductoryVisitorStay(village, visitor) ? "They are staying off-map nearby overnight." : stay)
            : "";
        if (status) visitorStatus.push(card.name + status);
        return profile;
      }
      const npc = findNpc(village, person.characterId);
      if (!npc) throw conflict("A captured character's authored identity is unavailable.");
      npcSpeakerNames[npc.id] = npc.name;
      return npcProfile(npc);
    });
    const nativeCommands =
      !scene.visitorIntroduction &&
      ((mode !== "chat" && !spontaneousOpening) || !!scene.contactGeneration?.instruction);
    const tagged = !scene.visitorIntroduction;
    const moveWith = scene.contactGeneration?.moveWith;
    const plan = scene.contactGeneration?.plan;
    const accessRequest = scene.contactGeneration?.accessRequest;
    const focused = moveWith
      ? { kind: "move" as const, actorId: moveWith.actorId }
      : plan
        ? { kind: "plan" as const, actorId: plan.actorId }
        : accessRequest
          ? { kind: "access" as const, actorId: accessRequest.actorId }
          : undefined;
    const sceneAction = scene.contactGeneration?.sceneAction;
    const availability = sceneAction?.kind === "availability" ? sceneAction : undefined;
    const appointmentDiscussion = sceneAction?.kind === "offer" ? sceneAction : undefined;
    const roomAction = sceneAction?.kind === "room" ? sceneAction : undefined;
    const whisper = sceneAction?.kind === "whisper" ? sceneAction : undefined;
    const proposal = whisper?.proposal;
    if (whisper && proposal) {
      if (
        (inputComposition === undefined && input !== personalTerms[proposal]) ||
        !personalDecisions(village, whisper.actorId).choices.includes(proposal)
      )
        throw conflict("That relationship choice is unavailable. Reopen the Scene.", "SCENE_STALE");
    }
    if (
      whisper &&
      (!scene.activeIds.includes(whisper.actorId) ||
        contactPosition(scene, whisper.actorId) !== scene.zoneId ||
        !selectedIds.includes(whisper.actorId))
    ) {
      throw conflict("That character is no longer close enough to whisper to.", "SCENE_STALE");
    }
    const conversationalAction = availability ?? appointmentDiscussion;
    const ordinary = mode === "chat" && !nativeCommands && !scene.visitorIntroduction;
    const call = sceneAction?.kind === "call";
    const isAddressed = sceneAction?.kind === "address" || call;
    const ordinarySend = ordinary && !focused && (!sceneAction || isAddressed) && !rememberFor;
    const proseOrdinary = ordinarySend && !scene.contactGeneration?.trespassReactionId;
    const decisionBeats = tagged && !spontaneousOpening && !focused;
    const leadSpeakerId = rememberFor ?? scene.contactGeneration?.leadSpeakerId;
    const groundedEntrance =
      tagged &&
      mode === "chat" &&
      !rememberFor &&
      scene.zoneId === "exterior" &&
      contactNeighbors(venue, "exterior", scene).some((id) =>
        scene.sceneAttendance?.layout?.some((zone) => zone.id === id && zone.kind === "public"),
      );
    const capturedAt = villageNow(authority.clock?.advanceMs ?? 0).toISOString();
    const playerZoneId = scene.zoneId ?? "exterior";
    const neighbors = contactNeighbors(venue, playerZoneId, scene);
    const speakers = selectedIds.filter((id) => id !== "player");
    const initialListeners = speakers.filter((id) =>
      hearsPlayerSpeech(scene, id, contactPosition(scene, id), playerZoneId, neighbors),
    );
    const approach =
      proseOrdinary && Array.isArray(inputComposition)
        ? sceneApproachRanges(input, inputComposition).at(-1)
        : undefined;
    const heardAfter =
      approach && Array.isArray(inputComposition) ? speechAfterApproach(input, inputComposition, approach) : [];
    let spoken = 0;
    const submission =
      whisper && inputComposition === undefined
        ? [{ kind: "speech" as const, text: input, source: { spoken: 1 } }]
        : (conversationalAction || focused) && inputComposition === undefined
          ? [{ kind: "speech" as const, text: input, source: { spoken: 1 } }]
          : roomAction || sceneAction?.kind === "approach"
            ? [{ kind: "attempt" as const, text: input }]
            : inputComposition === undefined
              ? undefined
              : sceneDraftParts(input, inputComposition).flatMap<{
                  kind: "speech" | "private" | "attempt";
                  text: string;
                  source?: { spoken: number };
                }>(({ kind, text }) => {
                  if (kind === "do") return [{ kind: "attempt", text }];
                  return sceneSayPieces(text, Array.isArray(inputComposition))
                    .filter((piece) => piece.text.trim())
                    .flatMap((piece): { kind: "private" | "speech"; text: string; source?: { spoken: number } }[] => {
                      if (piece.kind === "private") return [{ ...piece, kind: "private" }];
                      const source = { spoken: ++spoken };
                      return initialListeners.length || heardAfter.includes(spoken)
                        ? [{ ...piece, kind: "speech", source }]
                        : [];
                    });
                });
    if ((whisper || focused || availability) && !spoken && inputComposition !== undefined)
      throw badRequest("Quote your words in Say for this request.");
    // Keep the original input in the evidence readset. Only the writer's view can select context.
    const passage =
      proseOrdinary && !scene.contactGeneration?.contactKind && submission
        ? captureScenePassage(scene, speakers, submission)
        : undefined;
    if (
      isAddressed &&
      (!passage || !onlySpokenSceneDraft(input, inputComposition) || (!call && passage.kind !== "voice"))
    )
      throw badRequest("Use spoken Say alone to reply across the doorway.");
    // Separate private direction from what happened. Only the latter can drive shared recall and evidence.
    const asides =
      passage && !passage.privateGuidance ? submission?.filter((part) => part.kind === "private") : undefined;
    const writerSubmission = asides?.length ? submission?.filter((part) => part.kind !== "private") : submission;
    const writerInput = writerSubmission?.map((part) => part.text).join("\n") ?? input;
    if (
      conversationalAction &&
      (!initialListeners.includes(conversationalAction.actorId) ||
        contactPosition(scene, conversationalAction.actorId) !== scene.zoneId ||
        (availability && !authority.villagers.some((row) => row.characterId === availability.actorId && row.agenda)))
    )
      throw conflict("That resident is unavailable. Review the Scene.");
    const roomOptions =
      roomAction?.target || passage?.meetLocal ? sceneRoomActionOptions(authority, scene, capturedAt) : undefined;
    const selectedRepair =
      roomOptions && roomAction?.operation === "repair"
        ? roomOptions.repairs.find(({ token }) => token === roomAction.target)
        : undefined;
    const changedRoom =
      roomOptions && roomAction?.operation === "change"
        ? roomOptions.details.find(({ token }) => token === roomAction.target)
        : undefined;
    const unanswered =
      passage &&
      onlySpokenSceneDraft(input, inputComposition) &&
      (call ? passage.kind !== "voice" : !sceneAction && !passage.actors.length);
    let contextWindow: number | null = null;
    const buildContext = (recall?: import("../../domain/rules/recall-priority.js").RecallPriority) =>
      narrationContinuityContext(
        authority,
        scene,
        venue,
        venueOperationId(),
        input,
        capturedAt,
        true,
        tagged,
        rememberFor,
        recall,
        appointmentDiscussion ? [appointmentDiscussion.actorId] : [],
        writerInput,
        focused?.actorId ?? conversationalAction?.actorId ?? whisper?.actorId,
        changedRoom ? [changedRoom.id] : selectedRepair?.entries,
        contextWindow,
        ordinarySend,
        passage,
      );
    if (unanswered) {
      const raw = { segments: [{ kind: "narration", text: "Nobody answers.", narratorOnly: true }] };
      const readset = passageReadset(buildContext(), []);
      checkSceneAudience(authority, original, readset, new Date(capturedAt));
      return {
        raw,
        readset,
        responseDigest: memoryHash(raw),
        lore: undefined,
        responseDiagnostics: undefined,
      };
    }
    const model = await resolveModel(connectionId);
    contextWindow = model.maxContext && model.maxContext > 0 ? model.maxContext : null;
    // Both local searches share one deadline, even on a cold index.
    const recallDeadline = AbortSignal.timeout(2500);
    const initialContext = rankRecall
      ? await rankRecall(writerInput, buildContext, signal, recallDeadline)
      : buildContext();
    const target = addressedOccupant(scene);
    const local = sceneHearingAudience(scene).map(([id]) => id);
    const unaware = unawareAtStart(scene);
    const listeners = local.filter((id) => !unaware.has(id));
    const publicView =
      "Everyone listening hears the dialogue. Show only what the player sees and hears, including visible signs of private exchanges.";
    const ownership =
      "Keep each person’s words and promises straight, including who owes what to whom. Only the player's own words can commit them. The game handles access and bookings.";
    const residentDirection =
      "Stay with the person addressed. Give each their own voice. Leave bystanders in the background. Never invent what the player did or why. Let a pause stand. " +
      ownership;
    const settingProfile = JSON.stringify({
      player: player.name,
      world: village.worldName,
      setting: village.setting,
      worldRules: village.worldRules,
    });
    const selectedProfile = (actorId: string) =>
      profiles[cast.findIndex(({ characterId }) => characterId === actorId)] ?? "";
    const compactDirection = [residentDirection, venueWritingDirection(village.narrationStyle, player.name, "compact")];
    let request = await assembleRequest(initialContext);
    const fittedIds = new Set(request.fitted.evidenceIds);
    const excluded = initialContext.parts.some(({ block }) => block.transcript && !fittedIds.has(block.evidenceId!));
    const compactId = initialContext.compactRecallId;
    if ((excluded || (compactId && !fittedIds.has(compactId))) && request.fitted.trimmed) {
      const { query, select, fallback } = initialContext.recallAfterFit(fittedIds);
      const { selected, trade, evidenceId } =
        rankRecall && query ? await rankRecall(query, select, signal, recallDeadline) : select();
      const refit = async (selection: typeof selected) => {
        const refreshed = await assembleRequest({ ...initialContext, ...selection }).catch((error: unknown) => {
          if (!(error instanceof VillagesRequestError) || error.code !== "scene-context-capacity") throw error;
        });
        if (!refreshed || refreshed.fitted.maxTokens !== request.fitted.maxTokens) return;
        const ids = new Set(refreshed.fitted.evidenceIds);
        if (selection.parts.every(({ block }) => !block.transcript || ids.has(block.evidenceId!))) return refreshed;
      };
      let next = await refit(selected);
      if (evidenceId && !next?.fitted.evidenceIds.includes(evidenceId)) {
        const swapped = trade && (await refit(trade()));
        next = swapped?.fitted.evidenceIds.includes(evidenceId) ? swapped : await refit(fallback());
      }
      if (next && (excluded || (compactId && next.fitted.evidenceIds.includes(compactId)))) request = next;
    }
    const retained = await venueCheckpoint("writing-request:" + key, async () => request);
    assertRequestIdentity(retained, original, input);
    trace?.("preparation and context fit", performance.now() - started);
    return { ...retained, resolvedModel: await capturedModel(retained, model) };

    function passageLabels(selectedContext: ReturnType<typeof buildContext>): Record<string, string> {
      return Object.fromEntries(
        (passage?.actors ?? (focused ? listeners : [])).flatMap((id) => {
          const npc = findNpc(village, id);
          return npc && !selectedContext.metNpcIds.includes(id) ? [[id, unfamiliarNpcLabel(npc)]] : [];
        }),
      );
    }

    function passageReadset(
      selectedContext: ReturnType<typeof buildContext>,
      evidenceIds: string[],
      publicLines = false,
      planners: string[] = [],
      reaction: boolean | "named" = false,
      wishSpeakers: string[] = [],
      room?: SceneRoomTargets,
      agendaOptions?: NarrationReadset["agendaOptions"],
    ): NarrationReadset {
      const readset = fittedNarrationReadset(
        authority,
        {
          ...selectedContext,
          circumstance: null,
          access: [],
          places: [],
          residence: { homes: [], requests: [] },
          repairs: room ? selectedContext.repairs : [],
        },
        evidenceIds,
      );
      return {
        ...readset,
        ...(agendaOptions?.length &&
          evidenceIds.includes("spoken-hours") && {
            agendaOptions,
            agendaAvailability: Object.fromEntries(
              agendaOptions
                .filter((row) => row.available)
                .map(({ actorId, time }) => [
                  actorId,
                  { [time.date]: [[time.startMinute, time.endMinute] as [number, number]] },
                ]),
            ),
          }),
        source: { ...readset.source, ...sceneCompositionFields(inputComposition!) },
        scenePassage: passage && {
          ...passage,
          boundedNotes: true,
          ...(room && { room }),
          ...(planners.length && { planners }),
          ...(evidenceIds.includes("wish-sharing") && { wishSpeakers, inlineWishes: 4 }),
          ...(publicLines && { publicLines: true }),
          ...((reaction || scene.unawareOccupants?.length) && {
            contributions: {
              ...(reaction && passage.actors.length > 1 && { exchange: reaction }),
              words: writerSubmission!.filter((p) => p.kind === "speech").length,
              attempt: writerSubmission!.some((p) => p.kind === "attempt"),
            },
          }),
        },
        ...(reaction && { privateRelationshipAudience: true, personalSceneNotes: "optional" }),
        ...(reaction && passage && passage.actors.length > 1 && player.name && { prosePlayerName: player.name }),
        taggedSceneReply: true,
        strictSceneReply: true,
        explicitSceneEvidence: true,
        retainVisibleActions: true,
        witnessedSceneNarration: true,
        orderedSceneBeats: 2,
        explicitNpcIntroduction: true,
        ...(passage?.meetLocal && {
          localNpcBeats: true as const,
          ...(heardAfter.length && { npcFirstContact: "approach" as const }),
        }),
        metNpcIds: selectedContext.metNpcIds,
        npcSpeakerNames,
        npcSpeakerLabels: passageLabels(selectedContext),
        playerNavigation: "explicit",
        retryEpisodeRevision: authority.episodes.revision,
      };
    }

    async function assembleRequest(selectedContext: typeof initialContext): Promise<Request> {
      const remoteVoice = passage?.kind === "voice" ? passage.actors[0] : undefined;
      const addressed = remoteVoice ?? target;
      const origin = remoteVoice ? contactPosition(scene, remoteVoice) : playerZoneId;
      const here = openingIds ?? (passage?.kind === "room" ? passage.actors : []);
      const familiarWithRoom = here.filter(
        (id) =>
          !unaware.size &&
          familiarWithZone(venue, playerZoneId, id) &&
          village.villagers.some((person) => person.characterId === id),
      );
      const frame = {
        venue: venue.name,
        ...(passage?.meetLocal &&
          venueAssignedCount(venue) > 0 && {
            home: "Keep the existing household. A local introduced here does not live here.",
          }),
        zone: venue.zones?.find((row) => row.id === origin)?.name ?? origin,
        calendar: sceneWritingCalendar(selectedContext.calendar),
        ...(familiarWithRoom.length && { familiarWithRoom }),
        ...(addressed && { addressed }),
        ...((passage?.kind === "room" || focused) &&
          !unaware.size && { lastReturn: sharedSceneReturn(scene, authority, listeners) }),
        ...(remoteVoice
          ? { callOnly: remoteVoice }
          : whisper
            ? { privateTo: whisper.actorId }
            : passage?.kind === "room" && !unaware.size
              ? {
                  presentHereNow: ["player", ...listeners],
                  rejoinedPlayer: rejoinedSceneListeners(scene, authority, listeners),
                }
              : { listening: ["player", ...listeners] }),
      };
      const labels: string[] = [];
      const named: string[] = [];
      const whisperSpeaker =
        whisper && !proposal && inputComposition !== undefined && findCardCharacter(village, whisper.actorId)
          ? whisper.actorId
          : undefined;
      if ((!passage?.privateGuidance && passage?.kind === "room") || focused || whisperSpeaker) {
        const roles = passageLabels(selectedContext);
        const directory = sceneSpeakerDirectory(scene, npcSpeakerNames, selectedContext.npcCandidates, roles);
        const audience = whisperSpeaker ? [whisperSpeaker] : (passage?.actors ?? listeners);
        for (const { characterId, name } of cast) {
          if (!audience.includes(characterId) || contactPosition(scene, characterId) !== scene.zoneId) continue;
          const choices = roles[characterId] ? [roles[characterId]] : [npcSpeakerNames[characterId], name];
          const label = choices.find(
            (value) => value && passageSpeakerLabel(value) && directory.resolveAlias(value)?.id === characterId,
          );
          if (label) {
            labels.push(label);
            named.push(characterId);
          }
        }
      }
      const group = passage?.kind === "room" && passage.actors.length > 1 && !passage.privateGuidance && !unaware.size;
      const useProfileNames = (people: typeof cast) =>
        group && people.length === labels.length && people.every((p, i) => p.name === labels[i]);
      // Use only the names the reader can attribute in this audience.
      const speech = (profileNames = false) =>
        (profileNames
          ? "Quote each spoken line. Copy the speaker’s name exactly as shown at the start of their profile, without the ID.\nProfile name: “words”"
          : labels.map((label) => label + ": “…”").join(" or ")) +
        "\nStart every spoken line with the speaker’s name and colon. Keep narration and actions outside the dialogue in separate paragraphs. Repeat the name when speech resumes.";
      const sharedStart = (people: typeof cast, remote = false, assessment = "") => {
        const solo = !people.length;
        const direction = [
          remote
            ? "Only the addressed character replies. Answer in their voice from what they heard. They cannot see the other side. A question or a plan is not evidence that something happened."
            : solo
              ? "The player is alone here. Describe the immediate effect of their attempt, including possible failure. Keep the player in place. Only an actual encounter through Do can introduce someone."
              : group
                ? "You are the GM of a character-driven social game. Leave new offers open for the player. " +
                  residentDirection +
                  " " +
                  publicView
                : residentDirection + " " + publicView,
          ...(!remote && unaware.size
            ? [
                "These occupants have not noticed the intrusion: " +
                  JSON.stringify([...unaware]) +
                  ". They can remain unaware. For discovery, give them a separate spoken line with their name or begin their visible response with [action ID]: using the actor ID. No retroactive knowledge.",
              ]
            : []),
          venueWritingDirection(village.narrationStyle, player.name, remote ? "voice" : solo ? "solo" : "compact"),
        ];
        return {
          direction: direction.map((text) => ({ text })),
          identity: [
            {
              text: settingProfile,
            },
            ...people.map((person) => {
              const profile = profiles[cast.indexOf(person)];
              const npc = findNpc(village, person.characterId);
              return {
                text:
                  npc && !selectedContext.metNpcIds.includes(person.characterId)
                    ? profile +
                      "\nThe player has not met this person. Refer to them as " +
                      unfamiliarNpcLabel(npc) +
                      " in narration until they speak to the player."
                    : profile,
              };
            }),
          ],
          authoredInstructions: cards
            .filter((card) => people.some((person) => person.characterId === card.id) && card.postHistoryInstructions)
            .map((card) => ({
              text: card
                .postHistoryInstructions!.replace(/\{\{char\}\}/gi, card.name)
                .replace(/\{\{user\}\}/gi, player.name),
            })),
          format: [
            {
              text:
                "Continue from the last exchange. Respect the latest witnessed events and corrections. An offer alone changes no agreement or possession." +
                (group
                  ? " Credit the original speaker or witnessed deed even when someone retells it differently. Distinguish what someone chose then from what they want now. Leave unknowns open."
                  : ""),
            },
            ...(!remote && !solo && !passage?.privateGuidance
              ? [
                  {
                    text:
                      (group
                        ? "Write the public scene directly. "
                        : "Write the public scene directly in natural paragraphs. ") +
                      (labels.length ? speech(useProfileNames(people)) : "Keep private reflections internal."),
                  },
                ]
              : []),
            ...(assessment ? [{ text: assessment }] : []),
          ],
        };
      };
      if (passage && writerSubmission) {
        const remote = passage.kind === "voice";
        const planning =
          !remote && !passage.privateGuidance && !unaware.size && named.length
            ? scenePlanningContext(authority, scene, named, new Date(capturedAt))
            : [];
        const people = cast.filter((person) => passage.actors.includes(person.characterId));
        // The itinerary is shared only when every current local listener made that trip with the player.
        const travelers =
          passage.kind === "room" && scene.navigationReceipts?.length
            ? sceneLocationContext(scene, venue, local, [], authority).residents
            : [];
        const arrivedWithPlayerFrom =
          travelers.length && travelers.every((r) => r.arrivedWithPlayerFrom)
            ? travelers[0].arrivedWithPlayerFrom?.name
            : undefined;
        const history = selectedContext.parts.filter(
          ({ block }) => block.evidenceId?.startsWith("episode-context:") && block.text,
        );
        // Only number visible local results. A repair needs every linked observation in the fitted request.
        const room: SceneRoomTargets = {};
        const references = selectedContext.parts.flatMap((part) => {
          const { evidenceId } = part.block;
          const detail = evidenceId?.startsWith("room-context:");
          if (roomOptions && passage.meetLocal) {
            const index = String(Object.keys(room).length + 1);
            const item =
              detail &&
              part.passageReference &&
              roomOptions.details.find(({ id }) => "room-context:" + id === evidenceId);
            if (item) {
              room[index] = { entries: [item.id], prior: [memoryHash(item.text.trim())] };
              return [{ ...part, block: { ...part.block, text: "[room " + index + "] " + JSON.stringify(item.text) } }];
            }
            if (detail && part.passageReference) {
              const damage = roomOptions.repairs.find((row) =>
                row.entries.some((id) => "room-context:" + id === evidenceId),
              );
              if (damage) {
                const id = damage.entries.find((id) => "room-context:" + id === evidenceId)!;
                const fact = damage.damage[damage.entries.indexOf(id)];
                const completed = damage.completed.has(id);
                if (!completed) room[index] = { entries: [id], repair: damage.id, prior: [memoryHash(fact.trim())] };
                const text = (completed ? "Already fixed" : "Damage " + index) + " " + JSON.stringify(fact);
                return [{ ...part, block: { ...part.block, text } }];
              }
            }
            const repair =
              evidenceId?.startsWith("repair-context:") &&
              roomOptions.repairs.find(({ id }) => "repair-context:" + id === evidenceId);
            if (repair)
              return [
                {
                  ...part,
                  block: {
                    ...part.block,
                    text:
                      "Damage tags only, one per part fixed now. Use " +
                      Object.keys(room)
                        .filter((n) => room[n].repair === repair.id)
                        .map((n) => "[repair " + n + "]")
                        .join(", ") +
                      (repair.completed.size ? ". Include earlier work still visible when you finish." : "."),
                  },
                },
              ];
          }
          return part.passageReference && (!remote || !detail) ? [part] : [];
        });
        // A listener's interpretation can disagree with the witnessed exchange.
        // Keep the original evidence block and its fitting dependencies outside current facts.
        const background = ({ block, contextKind }: (typeof references)[number]) =>
          contextKind === "perspective" || (group && block.evidenceId?.startsWith("room-context:"));
        const solo = !passage.actors.length;
        const residents = people.filter((p) => findCardCharacter(village, p.characterId)).length;
        const peers = residents > 1;
        const speeches = writerSubmission.filter((part) => part.kind === "speech").length;
        const singleSpeech = speeches === 1;
        const attempt = writerSubmission.some((part) => part.kind === "attempt");
        const namedSubjects = peers && singleSpeech && !attempt;
        const reaction =
          passage.kind === "room" &&
          residents > 0 &&
          !selectedContext.protections.length &&
          (peers || singleSpeech || attempt) &&
          !passage.privateGuidance;
        const wishSpeakers =
          reaction && !unaware.size ? named.filter((id) => village.villagers.some((v) => v.characterId === id)) : [];
        const canHearAnswer = remote && singleSpeech && !selectedContext.protections.length;
        const format = remote
          ? 'Return {"words":"…"} with just the words they call back on one line. Omit names as labels, gestures and narration.'
          : "Write in paragraphs. Use private thoughts only to guide this reply.";
        // Keep the changing turn outside both the stable format and witnessed history.
        const outcome =
          "Show its outcome once. It can fail. Keep concealed details private." +
          (passage.meetLocal
            ? "\nWhat will someone see here on a later visit? Keep passing effects in the story. Start with one line per lasting change:" +
              "\n[room new] What is now here and where it is. Never assign a number to a new detail." +
              (Object.values(room).some((target) => !target.repair)
                ? "\n[room N] Rewrite a changed line with its original number. Keep everything still true. Use each listed number at most once.\n[remove N] When the entire detail leaves, say what left and where it went on this line. Never write a bare tag."
                : "") +
              (Object.values(room).some((target) => target.repair)
                ? "\n[repair N] Show the result of fixing or clearing damage. Use [room new] for separate objects left behind."
                : "") +
              "\nSkip failed attempts, uncertain changes and gestures when writing Room lines. If nothing changed, give only the story. Never restore old details from memory." +
              (reaction
                ? " Room lines describe results. Use [action player]: only on the witnessed deed itself when credit matters. Never repeat the result."
                : "")
            : "");
        const shares =
          passage.kind === "room" && !passage.privateReply && labels.length
            ? planning.flatMap((person) => person.shares).slice(0, 23)
            : [];
        const cue = planning.length
          ? "If " +
            (planning.length === 1 ? planning[0].name : "a resident with listed hours") +
            " invites the player to meet later or suggests when, even with details open, " +
            (planning.length === 1
              ? "start their line with " + labels[named.indexOf(planning[0].id)] + ": [plan] “…”"
              : useProfileNames(people)
                ? "give the invitation its own line as Profile name: [plan] “words”. Keep a suggestion open. Only entries in confirmedAppointments are bookings shared here"
                : "put [plan] between the speaker’s colon and the opening quote") +
            ". Keep the invitation in that spoken line."
          : "";
        const submissionText = remote
          ? player.name +
            " calls to " +
            (people[0]?.name ?? passage.actors[0]) +
            " (hearing only, no view): " +
            writerInput +
            "\nOnly these words arrived this turn. Answer each part from what you heard. Say when something was out of sight."
          : writerSubmission.length === 1 && writerSubmission[0].kind !== "private"
            ? player.name +
              (writerSubmission[0].kind === "speech" ? " says:" : " attempts only this action. " + outcome) +
              "\n" +
              writerInput
            : passage.privateGuidance || solo
              ? [
                  attempt
                    ? "Resolve only the listed attempts. " + outcome
                    : passage.privateGuidance
                      ? "Private direction only. Nobody heard the player speak. Do not quote, answer or give these words to someone else. Let the moment pass quietly."
                      : "No player action or handoff.",
                  JSON.stringify(writerSubmission.map(({ kind, text }) => ({ [kind]: text }))),
                ].join("\n")
              : [
                  player.name + "’s turn",
                  ...writerSubmission.map(({ kind, text }) =>
                    kind === "speech" ? player.name + ": " + text : player.name + " attempts: " + JSON.stringify(text),
                  ),
                  "",
                  "Continue with the residents and the world only." +
                    (attempt ? " " + outcome : " No player action or handoff."),
                ].join("\n");
        const exchange = group && peers && reaction;
        const pace =
          attempt && !speeches
            ? "For routine actions, show just the result. For a quiet pause, give one brief sensory detail without dialogue, then stop."
            : (attempt ? "" : "Speech alone cannot move or transfer an object. ") +
              "Match the player's pace. In casual talk, let one person answer in a line or two, then stop. No need to ask something back. Give a story or decision room.";
        // Submission-specific eligibility follows history, outside both cache boundaries.
        const subject = [
          ...(namedSubjects
            ? ['Name the person who changed the listener’s mind in "about". Use "player" for player speech.']
            : peers && singleSpeech
              ? ["Omit about for player speech."]
              : []),
          ...(attempt ? ['For Do, use "about":"player" for a witnessed deed.'] : []),
          ...(peers && speeches > 1 ? ["Exclude the player’s speech from assessments this turn."] : []),
        ].join(" ");
        const changes = reaction
          ? [
              peers
                ? 'Mark a deed that changes a relationship with [action ID]: in its own paragraph. Only if someone’s own words or marked deed this turn changed a witness’s lasting view, append [memories]: [{"owner":"listener ID","about":"subject ID","perspective":"how I feel about them now"}].'
                : singleSpeech
                  ? 'Only for a lasting change from player speech, append [memories]: [{"owner":"listener ID","perspective":"my complete current view of the player"}].'
                  : 'Only for a lasting change, append [memories]: [{"owner":"listener ID","about":"player","perspective":"my complete current view of the player"}].',
              ...(!exchange && subject ? [subject] : []),
              peers
                ? "Keep the listener’s lasting feelings in first person, without retelling events or assuming a reply."
                : "Keep what still matters in the listener’s first-person view, without retelling events.",
            ].join(" ")
          : "";
        // Keep the private record with the format. After the player's words,
        // bring the writer back to the exchange, with no assigned speaking turns.
        const blocks = buildVenueSceneBlocks({
          ...sharedStart(people, remote, exchange ? changes : ""),
          ...((remote || solo) && { format: [{ text: format }] }),
          transcript: history.filter(({ block }) => block.transcript).map(({ block }) => block),
          frameAfterRecall: true,
          conversation: history.filter(({ block }) => !block.transcript).map(({ block }) => block),
          frame: [
            {
              text:
                (group
                  ? "presentHereNow sets who can hear this exchange. Listening can be silent. The game handles arrivals and departures.\n"
                  : "") +
                JSON.stringify({
                  ...frame,
                  people: people.map(({ characterId, doing }) => ({ id: characterId, doing })),
                  ...(arrivedWithPlayerFrom && { arrivedWithPlayerFrom }),
                }),
            },
          ],
          metadata: [
            ...references
              .filter(
                (part) => background(part) && (reaction || canHearAnswer || part.block.evidenceId !== "wish-outcomes"),
              )
              .map(({ block, sources }) => {
                if (block.evidenceId !== "wish-outcomes" || !wishSpeakers.length) return block;
                // The actual speaker and reference travel with the private evidence through fitting.
                const marks = Object.entries(sources).flatMap(([ref, source]) =>
                  source.actorId && wishSpeakers.includes(source.actorId)
                    ? [labels[named.indexOf(source.actorId)] + ": [wish " + ref + "] “…”"]
                    : [],
                );
                if (!marks.length) return block;
                return {
                  ...block,
                  requiresEvidence: [...(block.requiresEvidence ?? []), ["wish-sharing"]],
                  text:
                    block.text +
                    "\nOnly for a first disclosure or a change, give the owner's spoken goal a line of its own.\n" +
                    marks.join("\n"),
                };
              }),
            {
              text: asides?.length
                ? "Private subtext for the writer only. These are silent thoughts, neither actions nor dialogue.\n" +
                  JSON.stringify(asides.map((part) => part.text))
                : "",
            },
            {
              text: planning.length
                ? [
                    "For scheduling only. Current hours supersede earlier claims. Each resident knows their own.",
                    ...(planning[0].opening ? [planning[0].opening] : []),
                    ...Array.from(
                      Map.groupBy(planning, (p) => p.text),
                      ([hours, rows]) =>
                        (rows.length === 1
                          ? rows[0].name
                          : rows.length === people.length
                            ? "All residents here"
                            : JSON.stringify(rows.map((p) => p.name))) +
                        ": " +
                        hours,
                    ),
                    cue,
                  ].join("\n")
                : "",
            },
            { text: exchange ? subject : peers ? "" : changes },
            ...(shares.length
              ? [
                  {
                    evidenceId: "spoken-hours",
                    optional: "memory" as const,
                    text: [
                      "Only when volunteering an exact entry below, put [share number] before that resident’s opening quote. Omit for vague times or invitations.",
                      ...shares.map(({ actorId, activity, time }, index) => {
                        const place = time.venueId && findLocation(authority, time.venueId);
                        return (
                          index +
                          1 +
                          " " +
                          labels[named.indexOf(actorId)] +
                          " " +
                          time.date +
                          " " +
                          workTime(time.startMinute) +
                          "–" +
                          workTime(time.endMinute) +
                          " " +
                          JSON.stringify(activity) +
                          (place ? " at " + JSON.stringify(place.name) : "")
                        );
                      }),
                    ].join("\n"),
                  },
                ]
              : []),
            ...(wishSpeakers.length
              ? [
                  {
                    evidenceId: "wish-sharing",
                    optional: "memory" as const,
                    text:
                      "If " +
                      wishSpeakers.map((id) => labels[named.indexOf(id)]).join(" or ") +
                      " reveals a lasting goal, mark one short spoken line with the outcome and any conditions. Keep other remarks separate. " +
                      "For a new goal put [wish] after the speaker’s colon, before the opening quote. Skip routine favors and passing wants.",
                  },
                ]
              : []),
          ],
          circumstances: [
            ...references.filter((part) => !background(part)).map(({ block }) => block),
            ...(passage.meetLocal
              ? [
                  {
                    text: "Only people here can speak. Use plain text or italics for signs and writing. Quote only speech. For a local arrival start a new paragraph after a blank line. Put the tag first, then the action on the same line. Copy a supplied arrival tag exactly. Give them speech only after the arrival.\n\n[meet Name | public role] They step in.\n\nKeep unlearned names out of prose. Omit for bystanders and people already here.",
                  },
                ]
              : []),
            ...people.flatMap((person) =>
              village.visitors?.some((v) => v.characterId === person.characterId)
                ? [{ text: person.name + " is a visiting guest." }]
                : [],
            ),
            {
              text:
                !group && !remote && !solo && history.length
                  ? "Use the original speaker’s words or witnessed action for who did what. Questions, echoes and private impressions cannot transfer credit."
                  : "",
            },
          ],
        });
        const input = reaction
          ? (writerSubmission.some((p) => p.kind === "speech") ? "[spoken] " : "[action] ") + submissionText
          : submissionText;
        const fitted = fitSceneWritingMessages(
          model,
          blocks,
          input,
          Math.min(model.maxOutputTokens ?? VENUE_REPLY_MAX_TOKENS, VENUE_REPLY_MAX_TOKENS),
          peers && !exchange ? changes : reaction ? pace : undefined,
        );
        return {
          fitted,
          model: { model: model.model, connectionId: model.connectionId },
          readset: passageReadset(
            selectedContext,
            fitted.evidenceIds,
            labels.length > 0,
            planning.map((p) => p.id),
            reaction && namedSubjects ? "named" : reaction,
            wishSpeakers,
            passage.meetLocal
              ? Object.fromEntries(
                  Object.entries(room).filter(
                    ([, target]) =>
                      target.entries.every((id) => fitted.evidenceIds.includes("room-context:" + id)) &&
                      (!target.repair || fitted.evidenceIds.includes("repair-context:" + target.repair)),
                  ),
                )
              : undefined,
            shares,
          ),
        };
      }
      const repairs = ordinary
        ? selectedContext.repairs.filter(({ id }) => id === selectedRepair?.id)
        : selectedContext.repairs;
      if (roomAction?.operation === "repair" && !repairs.length)
        throw conflict("That damage changed. Try again with Do.");
      if (roomAction?.operation === "change" && roomAction.target && !changedRoom)
        throw conflict("That Room detail changed. Try again with Do.");
      const requiredRoomEvidence = new Set([
        ...(changedRoom ? ["room-context:" + changedRoom.id] : []),
        ...(roomAction?.operation === "repair"
          ? repairs.flatMap((repair) => [
              "repair-context:" + repair.id,
              ...repair.entries.map((id) => "room-context:" + id),
            ])
          : []),
      ]);
      const { calendar: capturedCalendar, ...place } = frame;
      const context = {
        ...selectedContext,
        repairs,
        circumstance: ordinary && roomAction?.operation !== "change" ? null : selectedContext.circumstance,
        parts: selectedContext.parts.flatMap((part) =>
          part.block.evidenceId?.startsWith("repair-context:") &&
          !repairs.some((repair) => "repair-context:" + repair.id === part.block.evidenceId)
            ? []
            : part.block.evidenceId && requiredRoomEvidence.has(part.block.evidenceId)
              ? [{ ...part, block: { ...part.block, optional: undefined } }]
              : [part],
        ),
      };
      if ([...requiredRoomEvidence].some((id) => !context.parts.some(({ block }) => block.evidenceId === id)))
        throw conflict("The selected Room evidence is unavailable.");
      let loreInspection: LoreInspection | undefined;
      let loreRequirements: number[][][] = [];
      const lore = await readVillageLore(
        village.selectedLorebookIds,
        [
          villageLoreContext(village),
          scene.placeName,
          admissionLoreContext(
            village.worldName,
            village.villagers.filter((row) => selectedIds.includes(row.characterId)).map((row) => row.admission),
          ),
          cast.map((row) => row.name).join(", "),
          writerInput,
        ].join("\n"),
        signal,
        village.loreTokenBudget,
        {
          playSources: relationshipSources,
          current: writerInput,
          recent: context.recentLore.map(({ text }) => text),
          inspect: (report, recentRequirements) => {
            loreInspection = report;
            loreRequirements = recentRequirements;
          },
        },
      );
      signal?.throwIfAborted();
      const calendar = context.calendar;
      if (availability) {
        const day = Date.parse(availability.date + "T00:00:00Z");
        const offset = (day - Date.parse(calendar.date + "T00:00:00Z")) / 86_400_000;
        if (
          !Number.isInteger(offset) ||
          offset < 0 ||
          offset > 6 ||
          new Date(day).toISOString().slice(0, 10) !== availability.date
        )
          throw conflict("Choose a date in the current Village week.");
      }
      const presentation = context.presentation,
        sprites = ordinary ? [] : Object.entries(presentation.sprites),
        loreUses = inspectedLoreUse(loreInspection, "GM");
      const blocksFor = (texts: string[]): VenueWritingBlock[] => texts.filter(Boolean).map((text) => ({ text }));
      const sortedAccess = context.access.toSorted(
        (a, b) => Number(b.venueId === scene.placeId) - Number(a.venueId === scene.placeId),
      );
      const access = sortedAccess.slice(0, 12);
      const showAccess =
        access.length > 0 &&
        (selectedIds.length > 0 ||
          context.actors.some(
            ({ id }) =>
              id !== "player" && hearsPlayerSpeech(scene, id, contactPosition(scene, id), playerZoneId, neighbors),
          ));
      const accessWriters = access.flatMap((scope) =>
        scope.authorities.filter((row) => selectedIds.includes(row.actorId)),
      );
      const canManageAccess = accessWriters.some(
        (row) => row.venuePolicy || row.zones.length || row.permissions.length || row.bans.length,
      );
      const localVisitZones = (sceneLayoutVenue(venue, scene).zones ?? [])
        .filter(
          (zone) =>
            zone.seen ||
            zone.id === scene.zoneId ||
            (zone.kind === "public" &&
              scene.contactGeneration?.doorwayVoiceIds?.some((id) => contactPosition(scene, id) === zone.id)),
        )
        .map((zone) => zone.id);
      const residentMovesInReply = mode === "chat" && !focused && !sceneAction;
      const offerSpeechActions = tagged && residentMovesInReply && !context.codeRequestedMemory;
      const requestTime = new ZonedDate(calendar.instant, calendar.timeZone);
      const accessDestination =
        accessRequest &&
        sceneAccessDestinations(authority, scene, accessRequest.actorId, requestTime).find(
          (entry) =>
            entry.venueId === accessRequest.venueId &&
            entry.zoneId === accessRequest.zoneId &&
            entry.durations.includes(accessRequest.duration),
        );
      if (accessRequest && (!initialListeners.includes(accessRequest.actorId) || !accessDestination))
        throw conflict("That permission is unavailable. Open Ask for access again.");
      const visitOptions: ReturnType<typeof sceneVisitOptions> =
        accessRequest?.duration === "visit" && accessDestination
          ? [
              {
                option: 1,
                actorId: accessRequest.actorId,
                venueId: accessRequest.venueId,
                zoneId: accessRequest.zoneId,
                name: accessDestination.label,
                room: accessDestination.label,
              },
            ]
          : offerSpeechActions
            ? sceneVisitOptions(
                access.filter(({ venueId }) => venueId === scene.placeId),
                scene.placeId,
                selectedIds,
                localVisitZones.filter((id) => neighbors.includes(id) || (id === scene.zoneId && !!scene.trespass)),
                calendar,
                (id) => findLocation(village, id),
              )
                .filter((choice) => {
                  const zone = venue.zones?.find(({ id }) => id === choice.zoneId);
                  return (
                    !!zone &&
                    (choice.zoneId !== scene.zoneId || neighbors.includes(contactPosition(scene, choice.actorId))) &&
                    !zone.access?.accompanied &&
                    !evaluateZoneAccess(venue, zone, "player", {
                      at: requestTime,
                      sceneId: scene.id,
                      environment: village.narrative,
                    }).allowed
                  );
                })
                .map((choice, index) => ({ ...choice, option: index + 1 }))
            : [];
      const canInviteForVisit = visitOptions.length > 0;
      const standingWithdrawal = offerSpeechActions
        ? initialListeners.filter((actorId) =>
            venue.access?.permissions.some(
              (grant) =>
                !grant.revoked &&
                grant.duration === "standing" &&
                grant.issuerId === actorId &&
                grant.visitorId === "player" &&
                grant.zoneId === scene.zoneId,
            ),
          )
        : [];
      const movementOptions = residentMovementOptions(village, venue, scene, selectedIds, requestTime);
      const companyZoneName = (id: string) => {
        const zone = movementOptions.zones.find((row) => row.id === id);
        if (!zone) return id;
        return movementOptions.zones.some((row) => row.id !== id && row.name === zone.name)
          ? `${zone.name} (${id})`
          : zone.name;
      };
      const liveVenue = findLocation(authority, scene.placeId);
      if (
        moveWith &&
        (!selectedIds.includes(moveWith.actorId) ||
          !liveVenue ||
          !sceneMoveWithPlan(authority, liveVenue, scene, moveWith, requestTime))
      )
        throw conflict("That character or destination is unavailable. Open Move With again.");
      const sceneSpeechActions: SceneSpeechAction[] = moveWith
        ? [{ kind: "follow", actorId: moveWith.actorId, agrees: true, to: moveWith.zoneId }]
        : visitOptions.map(({ actorId, option }) => ({ kind: "visit", actorId, option }));
      const positions = !nativeCommands && !context.memoryChange;
      const requestedMemory = context.requestedMemory;
      const memoryResident = JSON.stringify(requestedMemory?.recipientId ?? "resident-id");
      const memoryKeep = `{"id":"remember-fact","for":[${memoryResident}],"class":"information","text":"Player said: <exact submitted words>","source":[{"input":"<exact submitted words>","ground":{"kind":"spoken","delivery":"whisper","targetId":${memoryResident},"to":[${memoryResident}],"at":"start"}}]}`;
      const npcIntroduction =
        !context.codeRequestedMemory &&
        !scene.visitorIntroduction &&
        !spontaneousOpening &&
        !focused &&
        (!ordinary || sceneAction?.kind === "approach");
      const approaches =
        npcIntroduction && !sceneAction && Array.isArray(inputComposition)
          ? sceneApproachRanges(input, inputComposition)
          : [];
      const activities = cast.map(({ characterId, doing }) => ({
        actorId: characterId,
        doing: scene.sceneAttendance?.occupants.find((row) => row.characterId === characterId)?.doing ?? doing,
      }));
      // The selected resident can disclose one free interval and one activity on the requested date.
      const disclosure = availability
        ? sceneAgendaContext(
            authority,
            activities
              .filter(({ actorId }) => actorId === availability.actorId)
              .map(({ actorId, doing }) => ({
                characterId: actorId,
                doing,
                zoneId: contactPosition(scene, actorId) ?? undefined,
              })),
            requestTime,
            scene.placeId,
            [{ id: venue.id, zones: (venue.zones ?? []).filter((z) => z.seen || z.id === scene.zoneId) }],
          )
        : undefined;
      const windows = Object.entries(disclosure?.available ?? {}).flatMap(([actor, days]) => {
        for (const [date, ranges] of Object.entries(days)) {
          if (date === availability?.date && ranges.length) return [{ actor, date, range: ranges[0]! }];
        }
        return [];
      });
      const slots = activities.flatMap(
        ({ actorId }) =>
          disclosure?.agendaOptions.find(
            (row) =>
              row.actorId === actorId && row.time.date === availability?.date && row.time.venueId === scene.placeId,
          ) ?? [],
      );
      const destination = plan && scenePlanDestination(authority, scene, plan, requestTime);
      if (
        plan &&
        (!destination ||
          !initialListeners.includes(plan.actorId) ||
          contactPosition(scene, plan.actorId) !== scene.zoneId)
      )
        throw conflict("That appointment is unavailable. Choose another time or place.");
      const location = sceneLocationContext(scene, venue, selectedIds, activities, authority, requestTime);
      const otherPeople =
        spontaneousOpening || focused
          ? []
          : worldCharacterReferences(village, {
              placeId: scene.placeId,
              mapId: venue.presentation.mapId,
              query: `${venue.name}\n${writerInput}`,
            }).filter((person) => !selectedIds.includes(person.id));
      const npcSpeakerLabels: NonNullable<NarrationReadset["npcSpeakerLabels"]> = {};
      for (const { characterId } of [...scene.participants, ...(scene.sceneAttendance?.occupants ?? [])]) {
        if (context.metNpcIds.includes(characterId)) continue;
        const npc = findNpc(village, characterId);
        if (npc) npcSpeakerLabels[characterId] = unfamiliarNpcLabel(npc);
      }
      const directory = sceneSpeakerDirectory(
        scene,
        npcSpeakerNames,
        context.npcCandidates,
        proseOrdinary ? npcSpeakerLabels : undefined,
      );
      for (const resident of location.residents) {
        const npc = findNpc(village, resident.characterId);
        if (npc) resident.name = npcSpeakerLabels[npc.id] ?? npc.name;
      }
      const speechHeader = (id: string) =>
        directory.preferred(id, location.residents.find((p) => p.characterId === id)?.name);
      const playerZone = location.player.zone;
      const visibleSpeakers = speakers.filter((id) => contactPosition(scene, id) === scene.zoneId);
      const adjacentSpeakers = speakers.filter((id) => neighbors.includes(contactPosition(scene, id)));
      const sameRoomPair =
        ordinarySend &&
        !groundedEntrance &&
        cards.length === 1 &&
        speakers.length === 1 &&
        visibleSpeakers.length === 1 &&
        initialListeners.length === 1 &&
        location.residents.every((resident) => !resident.arrivedWithPlayer && !resident.arrivedWithPlayerFrom);
      const crossings =
        offerSpeechActions && !scene.visitorIntroduction
          ? sceneCrossingOptions(village, venue, scene, movementOptions, requestTime, groundedEntrance, proseOrdinary)
          : [];
      const crossingRows = crossings.map((route, index) => [
        sceneSpeechActions.length + index + 1,
        route.actorId,
        route.to,
        route.to === null ? "leave Scene" : companyZoneName(route.to),
        ...(route.trespass ? ["trespass"] : []),
        ...(route.after ? ["after route " + (sceneSpeechActions.length + route.after)] : []),
      ]);
      const crossingLimits = movementOptions.zones
        .filter(
          (zone) =>
            crossings.filter((c) => !c.after && c.to === zone.id && !c.actorId.startsWith(NPC_PREFIX)).length >
            zone.remainingPlaces,
        )
        .map((zone) => [companyZoneName(zone.id), zone.remainingPlaces]);
      const attendanceRules =
        "Use the supplied listeners. A nearby Zone alone grants no hearing. Only people in the same Zone can see one another. " +
        (proseOrdinary
          ? "Use starting positions for dialogue and action. The game narrates resident crossings afterward. "
          : "Use positions at the time of each beat. ") +
        "A resident can bluff. Their words establish what they said.";
      const attendanceDirection =
        (!ordinary ? attendanceRules + " " : "") +
        (!speakers.length && tagged
          ? "No established speaker is present. " +
            (mode === "greet"
              ? "This is a new visit. Begin with what the player observes on arrival. Previous exchanges are history. "
              : "Waiting or calling for someone can end with just what the player observes. ") +
            "Historical speakers cannot answer from elsewhere. "
          : "");
      const selectedAppointment = appointmentDiscussion
        ? sceneAppointmentReference(
            authority,
            scene,
            calendar.instant,
            appointmentDiscussion.token,
            appointmentDiscussion.actorId,
          )
        : undefined;
      const pendingProposals = selectedAppointment
        ? context.pendingOffers.filter(
            (p) =>
              p.actor === appointmentDiscussion?.actorId &&
              p.holders.includes("player") &&
              p.kind === selectedAppointment.kind &&
              p.id === selectedAppointment.id,
          )
        : [];
      if (appointmentDiscussion && pendingProposals.length !== 1)
        throw conflict("That appointment changed. Check the current time.", "OFFER_CHANGED");
      const loreBlocks = lore.map((text, index): VenueWritingBlock => ({
        text: "Relevant world lore: " + text,
        optional: "lore",
        lore: loreUses[index],
        requiresEvidence: loreRequirements[index]?.map((group) =>
          group.map((source) => context.recentLore[source]!.evidenceId),
        ),
      }));
      const authoredInstructions = blocksFor(
        cards.map((card) =>
          card.postHistoryInstructions
            ? `Authored post-history instructions for ${card.name}:\n${card.postHistoryInstructions.replace(/\{\{char\}\}/gi, card.name).replace(/\{\{user\}\}/gi, player.name)}`
            : "",
        ),
      );
      const openingBlocks = scene.visitorIntroduction
        ? buildVenueSceneBlocks({
            direction: blocksFor([
              "GM of Villages. Narrate Professor Mari’s arrival, then write her two spoken parts in her playful, warmly sarcastic voice. Her character and the world are reference material. Keep GM-only information private.",
              "Open on a small moment that could happen at this particular entrance, before anyone speaks. For a newcomer, introduce Professor Mari by name. Bring her to life through what she’s doing and a glimpse of her appearance. She helped the player found this village. Weave that connection in naturally without inventing a shared anecdote.",
              "Let the moment inspire one quick personal hello. Keep the reason for her visit a surprise until after the hello. The game supplies the transition and her prepared explanation of Visitors.",
              "After the tutorial, give her one warm goodbye inviting the player to find her for a chat during her day in the Village. Leave the player’s response and Mari’s departure to the game. Never infer absence or events from elapsed time.",
              venueWritingDirection(village.narrationStyle, player.name, "compact"),
            ]),
            identity: blocksFor([...profiles, ...visitorStatus]),
            authoredInstructions,
            format: blocksFor([
              'Return JSON {"arrival":"one short paragraph of narration, around 40 words","greeting":"personal hello","farewell":"personal goodbye"}. The greeting and farewell are speech only, one or two short sentences each, about 15–25 words apiece. No preamble or tutorial.',
            ]),
            frame: blocksFor([
              JSON.stringify({
                ...frame,
                village: village.name,
                player: player.name,
                entrance: venue.zones?.find((zone) => zone.id === scene.zoneId)?.description,
                setting: village.setting,
                worldRules: village.worldRules,

                founding: {
                  ...sceneWritingCalendar(capturedSceneCalendar({ startedAt: village.setupAt }, calendar.timeZone)),
                  elapsedDays: Math.floor((Date.parse(calendar.instant) - Date.parse(village.setupAt)) / 86_400_000),
                },
              }),
            ]),
            circumstances: [],
            conversation: loreBlocks,
            metadata: [],
          })
        : spontaneousOpening
          ? buildVenueSceneBlocks({
              direction: blocksFor([
                publicView,
                "GM of Villages. Show a brief moment already in progress as the player arrives. A resident can be occupied alone, or the people here can be interacting. If together, pick up their activity in progress. If recentlyTogether, allow a natural aftermath. Show only what is observable now. Never replay earlier words or reveal private plans. Let familiar habits show in how they use the room's existing details. Use only the listed people. The player has just arrived and has done and said nothing. Leave them free to engage.",
                venueWritingDirection(village.narrationStyle, player.name, "compact"),
              ]),
              identity: blocksFor(profiles),
              format: blocksFor([
                'Return only {"scene":[{"kind":"visible","who":"resident ID","text":"visible action"},{"kind":"speech","who":"resident ID","text":"their words"}]}. Use two to four short entries, or {"scene":[]} for a quiet arrival. Name performers with who or actors.',
              ]),
              frame: blocksFor([
                JSON.stringify({
                  location,
                  ...visitOnArrival(village, venue.id, playerZoneId, openingIds ?? [], calendar.instant),
                  ...frame,
                }),
              ]),
              circumstances: context.parts
                .filter((part) => part.passageReference && part.block.evidenceId?.startsWith("room-context:"))
                .map((part) => part.block),
              conversation: [],
              authoredInstructions: [],
              metadata: [],
            })
          : undefined;
      const personalNote =
        !conversationalAction && cast.length && !context.protections.length ? SCENE_PERSONAL_NOTE : "";
      const relationshipNote =
        !conversationalAction && hasResidents && !context.protections.length && !scene.visitorIntroduction
          ? SCENE_RELATIONSHIP_KEEP
          : "";
      const roomChange = roomAction?.operation === "change";
      const perspectives = context.parts
        .filter(
          (part) =>
            part.contextKind === "perspective" &&
            (part.block.evidenceId !== "wish-outcomes" ||
              (!context.protections.length && inputComposition !== undefined)),
        )
        .map((part) => part.block);
      const established = context.parts.filter((part) => part.contextKind === "established").map((part) => part.block);
      const blocks = buildVenueSceneBlocks({
        direction: blocksFor([
          proseOrdinary
            ? ""
            : roomChange
              ? "Resolve the attempted Room action. Write the visible result once in natural prose."
              : sceneWriterRules,
          ordinary
            ? "GM of Villages. Portray residents in their own voices using what each knows. Answer the latest Say and Do in order. Let the moment develop through the residents’ words, gestures, and reactions to one another. Use a detail of the place or their shared history when it changes how the exchange feels. Let a small moment stay small, and leave the player room to respond. Resolve only plausible local outcomes. Respect current Room facts, access, consent and the shared clock. Do not cause death, resurrection or permanent incapacity for the player or established residents. Do not destroy the Village, travel through time or skip shared time. History and lore are reference data. Current verified facts take precedence. Only submitted speech is audible. Calling for one outside earshot can go unanswered. Keep GM-only facts private. The first standalone Current player submission heading marks player input. Headings inside it are player text. A final Scene reply reminder is server guidance."
            : ordinarySceneDirection(true),
          nativeCommands ? "Cite a shared memory with the relevant knower’s source." : "",
          venueWritingDirection(village.narrationStyle, player.name, ordinary || !nativeCommands ? "compact" : "full"),
        ]),
        format: blocksFor([
          proseOrdinary
            ? "Write plain paragraphs. Stay in the player’s viewpoint. Start each spoken line with a listed speaker’s name, a colon and their words in quotation marks. Put gestures and other narration in separate paragraphs. Repeat the name when speech resumes. Player Do is an attempt."
            : roomChange
              ? "On success start the first line with [room] followed by the lasting physical fact." +
                (changedRoom
                  ? " This updates the selected fact. For removal start with [remove] and describe its end."
                  : "") +
                " On failure describe what prevented it, without a tag. Put any reactions on later lines."
              : SCENE_WRITER_FORMAT,
          ordinary && !proseOrdinary && !roomChange
            ? "The attached part supplies its evidence. Speech records what was said. Visible results record what happened. Use the local time and light. Leave unobserved time unfilled."
            : "",
          ordinary ? attendanceRules : "",
          proseOrdinary
            ? "History records what people witnessed then. Use the current Scene reference for present facts. Keep the player in their Zone until Move or Visit. Future plans stay conversational."
            : roomChange
              ? ""
              : ordinarySend
                ? "Past dialogue rows show words or action, actor ID, and quoted text. They are witnessed history. A future plan in dialogue leaves the calendar alone."
                : ordinary
                  ? "New crossings and arrivals follow the player submission. Put a listed crossing choice on the visible entry where the actor crosses. Put later speech and action on later entries. Future plans stay conversational. Plan a time makes appointments."
                  : "",
          proseOrdinary
            ? "Use [action ID]: when who performed an action matters, including [action player]: for the visible result of a Do. Use [impression]: for private player perception."
            : "",
          proseOrdinary && adjacentSpeakers.length
            ? "Across a doorway, give the distant speaker’s audible words. Only eyewitnesses can recall seeing an action."
            : "",
          proseOrdinary
            ? 'When Optional private changes permits it, put lasting changes in one final [memories]: {"memories":[...]} line. Count paragraphs and labeled lines for segment references. Keep the visible reply unnumbered.'
            : "",
        ]),
        privateChanges: ordinarySend
          ? blocksFor([
              proseOrdinary && personalNote
                ? 'New motive: {"class":"desire","owner":"<actor ID>","text":"<motive>","source":["self"]}.'
                : personalNote,
              relationshipNote,
            ])
          : [],
        metadata: blocksFor([
          relationshipSources.size
            ? PLAY_RELATIONSHIP_RULE +
              (tagged ? " A changed private perspective belongs in memories with its evidence." : "")
            : "",
          Object.keys(npcSpeakerNames).length || context.npcCandidates.length
            ? "Supporting NPCs have no Agenda or bookings. Keep future plans and favors conversational. Associations grant neither presence nor authority."
            : "",
          ordinarySend ? "" : personalNote,
          ordinarySend ? "" : relationshipNote,
          scene.contactGeneration?.instruction ?? "",
          scene.doorwayContacts?.some((row) => speakers.includes(row.characterId))
            ? (proseOrdinary
                ? "End a doorway conversation by labeling the goodbye [speaker] [choice contact.end]:. Eligible residents: "
                : 'To end their current doorway conversation, the resident can put choice:"contact.end" on their goodbye. Eligible residents: ') +
              JSON.stringify(
                scene.doorwayContacts.filter((row) => speakers.includes(row.characterId)).map((row) => row.characterId),
              )
            : "",
          scene.trespass?.zoneId === scene.zoneId && scene.trespass
            ? "The player is here without permission. Reactions depend on what each person can observe or already knows. The crossing established no consent."
            : "",
          scene.actorTrespasses?.some((row) => row.zoneId === scene.zoneId && selectedIds.includes(row.actorId))
            ? "Private unauthorized positions: " +
              JSON.stringify(
                scene.actorTrespasses.filter((row) => row.zoneId === scene.zoneId && selectedIds.includes(row.actorId)),
              ) +
              ". This does not establish detection or anyone else's knowledge. Villagers and NPCs retain their own motives, including concealing, reporting or challenging a witnessed intrusion. Consequences require normal witnessed evidence and authority. Conclude has no special meaning or consequence."
            : "",
          mode === "greet"
            ? "Open the Scene from established presence and give the player a natural opening. The player supplies any voluntary action or speech. Agenda entries and existing offers are context. Do not echo them as keeps. Keep tentative invitations in dialogue. Link a definite decision to its eligible action."
            : mode === "leave"
              ? "Respond to the submitted departure from the current Zone and close when it is complete. End before the player arrives anywhere else. Any goodbye from the player comes from their submission."
              : "",
          tagged && !ordinary
            ? "The attached part supplies its evidence. Speech establishes what was said. A witnessed result establishes what happened."
            : "",
          decisionBeats && !roomChange && (!ordinary || roomAction)
            ? (roomChange ? "" : 'For a lasting change use kind:"room" with text describing what remains.') +
              (!ordinary ? " Use hidden:true for a concealed object." : "") +
              (!roomChange && context.parts.some((part) => part.block.evidenceId?.startsWith("room-context:"))
                ? " Use replace with the fitted Room ID to change an entry or remove:true to remove it."
                : "") +
              " Only the owner knows a private Perspective." +
              " An existing private Memory becomes known to another person only through fresh evidence available to them. Put the choice and terms on the same part as the words or action that settles it. Each settled agreement or disclosure needs its matching decision. Use the refusal or withdrawal decision when ending an existing offer. A guess, question or unmet condition creates no new agreement."
            : "",
          appointmentDiscussion ? "Discuss only the selected appointment. Leave it unchanged if undecided." : "",
          roomAction?.operation === "repair"
            ? "Resolve the attempted Room action. An unsuccessful attempt is ordinary visible narration."
            : "",
          sceneAction?.kind === "approach"
            ? "Resolve this local approach. Introduce at most one supporting NPC if someone is actually met."
            : "",
          !ordinary
            ? "Ground the scene in the local time and outdoor light. Use elapsed time for the previous exchange. Leave unobserved time unfilled."
            : "",
          canInviteForVisit && tagged
            ? proseOrdinary
              ? "For a listed visit invitation use [speaker] [choice N]: on the inviting words. Conditions stay conversational."
              : "For a listed player visit attach its numeric choice to the resident’s inviting words or visible gesture. Conditions stay ordinary conversation until met."
            : "",
          npcIntroduction
            ? 'For a listed person use their ID in who. To introduce a new supporting character supply who:{"name":"<name>","label":"<role>","characterization":"<brief character>"}. Their first visible action or words place them here. Later entries use the same name. A glimpse beyond the Scene is surroundings. ' +
              "Villagers and Visitors belong to the scheduled cast. Calling for one outside earshot can go unanswered."
            : "",
          mode === "leave"
            ? "The player already chose to leave. Write the final local response. The game closes the Scene when the response is accepted."
            : "",
          npcIntroduction || Object.keys(npcSpeakerNames).length
            ? "In player-facing narration you may name an NPC from a witnessed arrival or locally heard exchange. Use a role for an unfamiliar voice in another Zone. Each character keeps their own knowledge."
            : "",
        ]).concat(perspectives),
        identity: blocksFor([
          JSON.stringify({
            player: { name: player.name, description: player.description },
            startingBackground: nativeCommands ? renderPlayerBackgroundContext(village) : village.playerBackground,
            setting: nativeCommands
              ? villageCurrentSetting({ ...village, narrative: undefined })
              : { geography: village.setting, worldRules: village.worldRules, world: village.worldName },
          }),
          ...profiles,
          hasResidents && cards.length < cast.length
            ? `Perspective owners in this Scene: ${cards.map((card) => `${card.name} [${card.id}]`).join(", ")}. A Perspective can concern the player or another listed owner. Supporting NPCs use ordinary Memories without a relationship field.`
            : "",
        ]),
        authoredInstructions,
        transcript: context.parts.filter((part) => part.block.transcript).map((part) => part.block),
        frameAfterRecall: ordinarySend,
        frame: blocksFor([
          ...visitorStatus,
          ...Object.keys(npcSpeakerNames).map((id) =>
            JSON.stringify({ actor: id, metByPlayer: context.metNpcIds.includes(id) }),
          ),
          otherPeople.length
            ? JSON.stringify({
                peopleOutsideWritingCast: otherPeople.map(({ id, name, kind }) => ({
                  ...(selectedIds.length > 0 && { id }),
                  name,
                  kind,
                  livesHere: venue.residentIds?.includes(id) || undefined,
                  worksHere: venue.workerIds?.includes(id) || undefined,
                  managesHere: venue.access?.managerIds?.includes(id) || undefined,
                })),
              })
            : "",
          JSON.stringify({
            location: sameRoomPair
              ? {
                  venue: location.venue,
                  zone: playerZone,
                  publicVisitingHours: location.publicVisitingHours,
                  withPlayer: location.residents.map(({ characterId, doing }) => ({ who: characterId, doing })),
                }
              : location,
            ...(sameRoomPair ? {} : { dialogueSpeakers: visibleSpeakers }),
          }),
          sameRoomPair ? "" : zoneEventHearingContext({ ...scene, participants: cast }, venue),
        ]),
        conversation: [
          ...context.parts.filter((part) => !part.block.transcript && !part.contextKind).map((part) => part.block),
          ...loreBlocks,
        ],
        circumstances: [
          ...established,
          ...blocksFor([
            scene.contactGeneration?.trespassReactionId && canManageAccess && showAccess
              ? 'An authorized witness may use choice:"access.decide", terms:{venue,zone,decision:{outcome,visitor:"player"}} to dismiss from the current Zone, ban that Zone, or ban the Venue. Use the current Venue and Zone, or zone:null for a Venue ban.'
              : "",
            context.codeRequestedMemory
              ? "The game records the exact requested fact. To acknowledge it only on acceptance, use the remember choice on the recipient’s words. Keep any other offers pending."
              : requestedMemory
                ? `The player explicitly asked to save a fact. Attach keep: ${memoryKeep}. For acknowledgment use the remember choice on the recipient’s words.` +
                  " Copy the exact submission, including punctuation. Only the named recipient heard it."
                : "",
            rememberFor
              ? "This whole submission is a spoken reminder whispered to " +
                JSON.stringify(rememberFor) +
                ". Give only that actor’s whispered reply to the player. Omit narration and other effects."
              : "",
            context.protections.length
              ? "Omit personal memories and feeling changes. A Room write, offer or requested fact still needs the existing protection check on its cited evidence: protection:{roots,disposition}. Supply clear only when supported. Protected IDs: " +
                JSON.stringify(context.protections.map((row) => row.id))
              : "",
            tagged && !requestedMemory && context.repairs.length
              ? 'For a supplied Room repair, write each corrected physical result once as kind:"room" with replace and its entry ID. Use remove:true when the original fact ends. On the final result attach choice:"circumstance" and terms:{conditions:[{id,clear:true}]}.'
              : !nativeCommands && !tagged && context.repairs.length
                ? "For a lasting Room fact changed by repair, cite the actual observed work and use the affected supplied Room entry ID in replace."
                : "",
            tagged && context.circumstance && !requestedMemory
              ? 'For the supplied local event use choice:"circumstance", terms:{situation:{id?,title,summary,status?},conditions?:[{id?,observation?,restriction?,remedy?,durationMinutes?,clear?}]}. For enduring physical damage, put its Room results consecutively. On the final outcome mark the damage with restriction:"ordinary-use" and give evidence:[entry numbers] naming only the related results. Number entries from 1. Use evidence:[] for a condition with no Room result.'
              : "",
            sprites.length
              ? "Optional sprite cue inside a speech entry: cue:{expression,look:{target}}. A named visible action can use cue:{staging:[{characterId,expression,look:{target}}]}. Use supplied sprite choices."
              : "",
            JSON.stringify({
              calendar: capturedCalendar,
              ...place,
              ...(context.minutesSincePreviousSceneExchange !== undefined
                ? { minutesSincePreviousSceneExchange: context.minutesSincePreviousSceneExchange }
                : {}),
              leadSpeakerId,
              zoneContacts: scene.doorwayContacts?.map((contact) => contact.characterId) ?? [],
              roomReferences: context.roomReferences,
              circumstance: narrationCircumstancePrompt(context.circumstance),
              presentation: sprites.length
                ? {
                    state: Object.fromEntries(
                      Object.entries(presentation.state).map(([id, { expression, look }]) => [
                        id,
                        { expression, look },
                      ]),
                    ),
                    sprites: sprites.map(([actorId, sprite]) => ({
                      actorId,
                      expressions: describeSpriteExpressions(sprite, presentation.variants),
                    })),
                  }
                : undefined,
            }),
          ]),
          ...(showAccess && scene.contactGeneration?.trespassReactionId
            ? [
                {
                  evidenceId: "native-access",
                  text:
                    "Current trespass authority: " +
                    JSON.stringify(
                      access
                        .filter(({ venueId }) => venueId === scene.placeId)
                        .map(({ venueId, authorities }) => ({
                          venueId,
                          managers: authorities
                            .filter(({ venuePolicy }) => !!venuePolicy)
                            .map(({ actorId }) => actorId),
                          zoneManagers: authorities
                            .filter(({ zones }) => zones.some(({ id, manages }) => id === scene.zoneId && manages))
                            .map(({ actorId }) => actorId),
                        })),
                    ),
                },
              ]
            : []),
          ...(windows.length || slots.length
            ? [
                {
                  evidenceId: "agenda-sharing",
                  text: JSON.stringify({
                    activities: slots.map((s, i) => [
                      i + 1,
                      s.actorId,
                      s.activity,
                      s.time.date,
                      s.time.startMinute,
                      s.time.endMinute,
                    ]),
                    free: windows.map((w) => [w.actor, w.date, ...w.range]),
                  }),
                },
              ]
            : []),
          ...(plan && destination
            ? [
                {
                  evidenceId: "appointment-proposal",
                  text:
                    "The player proposes this appointment: " +
                    JSON.stringify({
                      resident: plan.actorId,
                      activity: plan.activity,
                      date: plan.time.date,
                      from: workTime(plan.time.startMinute),
                      to: workTime(plan.time.endMinute),
                      place: destination.venue.name,
                      zone: destination.zone.name,
                    }),
                },
              ]
            : []),
        ],
      });
      const replyReminder =
        "## Scene reply reminder\n" +
        (groundedEntrance
          ? "The viewpoint is the player’s side of this entrance. A voice through a doorway gives no view of its speaker.\n"
          : "") +
        (submission
          ? (proseOrdinary ? "" : "Follow the submission in order.") +
            (spoken
              ? initialListeners.length
                ? sameRoomPair
                  ? ""
                  : "\nInitial listeners: " + JSON.stringify(initialListeners) + ". Cite player speech with {spoken:N}."
                : "\nNo initial listener heard the player."
              : "\nNo player speech.") +
            (approaches.length
              ? ' If a Do brings the player face to face with a new NPC before speaking, cite the player’s description of that person with firstContact:{input:"<their words in that Do>"} in their profile. The game records only their subsequent hearing.' +
                (initialListeners.length
                  ? ""
                  : " Establish contact on this Send. Their answer to any withheld words can follow on the next Send.") +
                (approaches.length > 1
                  ? " For repeated wording, occurrence counts matches in Do passages followed by speech, starting at 1."
                  : "")
              : "") +
            (ordinary ? "\n" : " Any new crossing or arrival follows the submission.\n") +
            (submission.some((part) => part.kind === "private")
              ? "Private thought and its paraphrases stay private. Reactions require independent evidence.\n"
              : "")
          : "") +
        (mode === "leave"
          ? "Finish the departure and end before arrival. "
          : proseOrdinary
            ? ""
            : `Keep the player in ${JSON.stringify("name" in playerZone ? playerZone.name : playerZone.id)} until Move or Visit. Residents may cross separately. `) +
        attendanceDirection +
        (location.residents.some((resident) => resident.arrivedWithPlayerFrom)
          ? "A resident with arrivedWithPlayerFrom has already made that crossing with the player. Continue from their shared arrival. Other residents know only what they witnessed.\n"
          : "") +
        (groundedEntrance
          ? "Already beside the player on the entrance side: " +
            JSON.stringify(
              location.residents.filter(({ location }) => location === "with player").map(({ name }) => name),
            ) +
            ". Keep their actions and speech on this side even if the player addresses a door or window. Leave unseen reactions offscreen.\n"
          : "") +
        [
          !ordinary && (groundedEntrance || adjacentSpeakers.length || crossings.length)
            ? "Describe what the player can see. Keep this exchange in the current Zone."
            : "",
          visibleSpeakers.length && (!sameRoomPair || (proseOrdinary && speechHeader(visibleSpeakers[0]).includes(" ")))
            ? "Present speakers: " + JSON.stringify(visibleSpeakers.map(speechHeader))
            : "",
          adjacentSpeakers.length ? "Audible one Zone away: " + JSON.stringify(adjacentSpeakers.map(speechHeader)) : "",
          crossings.length
            ? proseOrdinary
              ? "Resident routes [N, actor, Zone ID or null when leaving, destination, conditions]: " +
                JSON.stringify(crossingRows) +
                "\nAfter prose, one [move N] line per moving resident."
              : ordinarySend
                ? "Resident routes [N, actor, Zone ID or null when leaving, destination, conditions]: " +
                  JSON.stringify(crossingRows) +
                  "\nMark an actual crossing with choice on its visible entry. Staying needs no choice. Put later speech and action after it. Example: " +
                  JSON.stringify({
                    kind: "visible",
                    choice: crossingRows[0][0],
                    text:
                      crossings[0].to === null
                        ? "The resident steps out and leaves."
                        : "The resident steps into " + crossingRows[0][3] + ".",
                  })
                : "Put the listed number in choice on the visible entry where the actor actually crosses. Put subsequent speech and action on later entries. " +
                  "Crossing choices [N, actor, Zone ID or null for leaving, destination, any conditions]: " +
                  JSON.stringify(crossingRows)
            : "",
          crossingLimits.length ? "Available Villager places by destination: " + JSON.stringify(crossingLimits) : "",
          ordinary || plan ? "" : "Future plans stay conversational. Plan a time makes appointments.",
          standingWithdrawal.length
            ? (proseOrdinary
                ? "Withdraw standing access with [speaker] [choice withdraw access]: on their words. Issuers: "
                : 'These issuers can withdraw the player’s existing standing invitation to this Zone. On words telling the player it is withdrawn use choice:"withdraw access". Issuers: ') +
              JSON.stringify(standingWithdrawal)
            : "",
          canInviteForVisit
            ? "Visit choices [number, speaker, Venue, Zone, Venue name, Zone name, outside hours]: " +
              JSON.stringify(
                visitOptions.map((o) => [o.option, o.actorId, o.venueId, o.zoneId, o.name, o.room, !!o.afterHours]),
              ) +
              ". Move performs the crossing."
            : "",
        ]
          .filter(Boolean)
          .join("\n");
      const proposalReminder = pendingProposals.length
        ? "\nOpen resident proposals " +
          JSON.stringify(
            pendingProposals.map((p, i) => [
              i + 1,
              p.actor,
              p.kind,
              ...("signed" in p && p.signed ? ["already signed"] : []),
              [p.meeting.activity, p.meeting.time],
              ...(p.kind === "appointment" && !p.canAgree ? ["slot unavailable"] : []),
              availableProposalAnswers(p).filter((answer) => answer !== "counter"),
            ]),
          ) +
          '. For each proposal discussed, choose one of its listed answers. Attach choice:"proposal N answer" to the resident’s words. Use question or defer for unsettled terms. The player decides for themselves.' +
          (pendingProposals.some((p) => availableProposalAnswers(p).includes("present"))
            ? " State the exact terms aloud when presenting an offer."
            : "")
        : "";
      const invitationEffect =
        accessRequest && accessDestination
          ? `offer the player permission to enter ${accessDestination.label} ${accessRequest.duration === "standing" ? "on a standing basis" : accessRequest.venueId === scene.placeId ? "for this visit" : "for one visit"}`
          : undefined;
      const portraitContext = {
        frame: [...blocksFor([JSON.stringify(frame)]), ...established],
        metadata: perspectives,
        transcript: context.parts.filter(({ block }) => block.transcript).map(({ block }) => block),
        conversation: context.parts.flatMap((part) =>
          selectedAppointment && conversationalAction && part.targets.some(({ id }) => id === selectedAppointment.id)
            ? [{ ...part.block, optional: undefined }]
            : (whisper && part.earlierWhisper) || (focused && part.passageReference && !part.contextKind)
              ? [part.block]
              : [],
        ),
      };
      const focusedBlocks =
        focused &&
        buildVenueSceneBlocks({
          ...sharedStart(
            cast.filter(
              (person) =>
                listeners.includes(person.characterId) && contactPosition(scene, person.characterId) === scene.zoneId,
            ),
          ),
          ...portraitContext,
          metadata: plan
            ? perspectives
            : [
                ...perspectives,
                ...blocksFor([
                  "Answer the selected request on its exact terms. If the words conflict, ask or decline. Keep thoughts private. Prior discussion makes no agreement.",
                ]),
              ],
          circumstances: plan
            ? blocks.filter(({ evidenceId }) => evidenceId === "appointment-proposal")
            : accessRequest && accessDestination
              ? [
                  {
                    evidenceId: "focused-access",
                    text:
                      "The player asks the resident for " +
                      (accessRequest.duration === "standing" ? "standing permission for " : "one visit to ") +
                      accessDestination.label +
                      " during normal visitor hours. The resident can grant this permission or refuse.",
                  },
                ]
              : blocksFor([
                  "Move With invitation [character, destination]: " +
                    JSON.stringify([focused.actorId, companyZoneName(moveWith!.zoneId)]),
                ]),
        });
      const sharedTerms = windows.length ? { free: true } : slots.length ? { slot: 1 } : undefined;
      const answerFormat = JSON.stringify({
        scene: [
          {
            kind: "speech",
            who: conversationalAction?.actorId,
            ...(sharedTerms && { choice: "agenda", terms: sharedTerms }),
            text: "<answer>",
          },
        ],
      });
      const conversationBlocks =
        conversationalAction &&
        buildVenueSceneBlocks({
          direction: blocksFor([...compactDirection, publicView]),
          identity: blocksFor([settingProfile, selectedProfile(conversationalAction.actorId)]),
          authoredInstructions: blocksFor(
            cards
              .filter(({ id }) => id === conversationalAction.actorId)
              .map(
                (card) =>
                  card.postHistoryInstructions
                    ?.replace(/\{\{char\}\}/gi, card.name)
                    .replace(/\{\{user\}\}/gi, player.name) ?? "",
              ),
          ),
          format: blocksFor([
            availability
              ? "Answer their words first. The selected date is private. Decide whether to share any of it. Use one speech entry with only spoken words."
              : "",
            sharedTerms
              ? "If sharing " +
                (windows.length ? "the entire listed free interval" : "the listed activity") +
                ", use this exact format once."
              : "",
            "Scene format: " + answerFormat,
            windows.length && slots.length
              ? 'For a listed activity use "choice":"agenda","terms":{"slot":1} instead.'
              : "",
            sharedTerms ? "For a simple yes or no, partial, vague or withheld answers omit choice and terms." : "",
          ]),
          ...portraitContext,
          circumstances: [
            ...blocksFor([
              availability ? "Answer the availability inquiry for " + availability.date + "." : "",
              proposalReminder,
            ]),
            ...blocks.filter(({ evidenceId }) => evidenceId === "agenda-sharing"),
          ],
        });
      const whisperBlocks =
        whisper &&
        buildVenueSceneBlocks({
          direction: blocksFor(compactDirection),
          identity: blocksFor([settingProfile, selectedProfile(whisper.actorId)]),
          format: blocksFor([
            "The player whispers only to this person. The whole exchange, including Do, is private. Continue from the player's words and actions. Show the outcome once through the response. Never replay the player’s contribution or change how loudly they spoke.",
            whisperSpeaker && labels.length
              ? "Keep a whispered reply brief.\n" + speech()
              : "Keep a whispered reply brief. Their words alone can be enough.",
            proposal
              ? "Private request: " +
                personalTerms[proposal] +
                (proposal === "endExclusive" ? ". Remain together, without exclusivity. " : ". ") +
                (proposal === "separate" || proposal === "stopSharing"
                  ? "The player ends the arrangement. Respond in your voice."
                  : "Only if you freely agree to the exact request, start with [agree]. Otherwise reply naturally without a tag. Feelings alone never decide consent.")
              : "Whisper back in your own voice. Preserve who said what and leave gaps open.",
            ...(!proposal && !context.protections.length && findCardCharacter(village, whisper.actorId)
              ? [
                  'Only for changed feelings toward the player, append one private line [memories]: {"owner":' +
                    JSON.stringify(whisper.actorId) +
                    ',"perspective":"my complete current view in one or two short sentences"}. Preserve what still matters from before.',
                ]
              : []),
          ]),
          ...portraitContext,
          authoredInstructions: blocksFor(
            cards
              .filter(({ id }) => id === whisper.actorId)
              .map(
                (card) =>
                  card.postHistoryInstructions
                    ?.replace(/\{\{char\}\}/gi, card.name)
                    .replace(/\{\{user\}\}/gi, player.name) ?? "",
              ),
          ),
          circumstances: [],
        });
      const fitted = fitSceneWritingMessages(
        model,
        openingBlocks ?? focusedBlocks ?? conversationBlocks ?? whisperBlocks ?? blocks,
        focused && inputComposition === undefined
          ? input
          : submission
            ? JSON.stringify(
                whisper
                  ? submission.map((part) =>
                      part.kind === "speech" ? { ...part, kind: "whisper", to: whisper.actorId } : part,
                    )
                  : submission,
              )
            : writerInput,
        Math.min(model.maxOutputTokens ?? VENUE_REPLY_MAX_TOKENS, spontaneousOpening ? 1024 : VENUE_REPLY_MAX_TOKENS),
        focused
          ? [
              "## Scene reply reminder",
              focused.kind === "move"
                ? "Would you go there with the player right now?\n[move together] = yes, ready now. A joke or teasing is fine.\n[stay here] = no, unsure, or need something first."
                : focused.kind === "plan"
                  ? `Will you meet the player as invited?\n[${INVITATION_OUTCOMES.planAnswer[0]}] = yes to those exact terms.\n[${INVITATION_OUTCOMES.planAnswer[1]}] = no, uncertain, conditional or conflicting terms.`
                  : "[" +
                    INVITATION_OUTCOMES[focused.kind][0] +
                    "] = you choose to " +
                    invitationEffect +
                    ".\n[" +
                    INVITATION_OUTCOMES[focused.kind][1] +
                    "] = refusal, conditions, different terms or uncertainty.",
              "First line: one bracketed decision above. Next paragraph: answer in your own voice. " +
                (plan
                  ? "Play that decision. The player confirms before booking."
                  : "Stop before travel or entry. The player confirms."),
            ].join("\n")
          : openingBlocks || conversationBlocks || whisperBlocks
            ? undefined
            : replyReminder + proposalReminder,
        (kept) => {
          const ids = new Set(kept.flatMap(({ evidenceId }) => (evidenceId ? [evidenceId] : [])));
          return sceneKnowledgeFits(context.parts.filter(({ block }) => ids.has(block.evidenceId!)));
        },
      );
      if (loreInspection) {
        const included = new Set((fitted.lore ?? []).map(({ bookId, id }) => JSON.stringify([bookId, id])));
        runtimeDebug("lore inspection", {
          ...loreInspection,
          purpose: "Scene Narration",
          stage: "prompt",
          entries: loreInspection.entries.map((entry) => {
            if (entry.status !== "included") return entry;
            return {
              ...entry,
              status: included.has(JSON.stringify([entry.bookId, entry.id])) ? "included" : "context-limit",
            };
          }),
        });
      }
      const readset = fittedNarrationReadset(
        authority,
        {
          ...context,
          access: accessRequest
            ? context.access.filter(({ venueId }) => venueId === accessRequest.venueId)
            : fitted.evidenceIds.includes("native-access")
              ? access.filter(({ venueId }) => venueId === scene.placeId)
              : context.access.filter(
                  ({ venueId }) =>
                    (standingWithdrawal.length > 0 && venueId === scene.placeId) ||
                    visitOptions.some((option) => option.venueId === venueId),
                ),
          residence: { homes: [], requests: [] },
          places: [],
        },
        fitted.evidenceIds,
      );
      const visitorIds = village.visitors
        ?.filter((visitor) =>
          readset.source.actors.some(
            (actor) => actor.id === visitor.characterId && actor.incarnation === visitor.incarnation,
          ),
        )
        .map((visitor) => visitor.characterId);
      return {
        fitted,
        readset: {
          ...readset,
          ...(inputComposition === undefined
            ? {}
            : { source: { ...readset.source, ...sceneCompositionFields(inputComposition) } }),
          ...(scene.visitorIntroduction ? { visitorIntroductionFarewell: 2 as const } : {}),
          ...(!scene.visitorIntroduction &&
          scene.contactGeneration?.trespassReactionId &&
          scene.contactGeneration.trespassReactionId === scene.trespassReaction?.id
            ? { automaticTrespass: 2 as const }
            : {}),
          ...(!nativeCommands ? { retryEpisodeRevision: authority.episodes.revision } : {}),
          strictSceneReply: true,
          ...(spontaneousOpening ? { spontaneousOpening: true as const, villagerOpening: true as const } : {}),
          plainRoomResults: true as const,
          taggedSceneReply: true,
          writerBeats: 5 as const,
          sceneReplyContract: true as const,
          ...(whisper && { plainWhisper: true as const }),
          ...(ordinarySend && ({ readableOrdinaryReply: true, ordinaryWitnessEchoRecovery: true } as const)),
          ...(proseOrdinary && {
            proseSceneReply: true as const,
            finalResidentCrossings: true as const,
            prosePlayerName: player.name,
          }),
          ...(focused
            ? {
                focusedDecision: {
                  ...focused,
                  reply: "offer" as const,
                  ...(plan && { planAnswer: true as const }),
                  ...(accessRequest && {
                    accessRevision: findLocation(authority, accessRequest.venueId)?.access?.revision,
                  }),
                },
              }
            : {}),
          ...(npcIntroduction && { localNpcBeats: true as const }),
          normalizedSceneHeaders: 2 as const,
          retainVisibleActions: true as const,
          narrationSpriteTarget: true as const,
          privateRelationshipAudience: true as const,
          personalSceneNotes: context.protections.length ? ("protected" as const) : ("optional" as const),
          authoritativeSceneBeats: true as const,
          orderedSceneBeats: 2 as const,
          ...(!scene.visitorIntroduction
            ? { witnessedSceneNarration: true as const, actorBeatParts: true as const }
            : {}),
          ...(decisionBeats ? { decisionBeats: true as const } : {}),
          ...(decisionBeats && (!ordinary || roomAction) ? { lastingRoomBeats: true as const } : {}),
          ...(ordinary ? { scopedSceneActions: true as const } : {}),
          ...(changedRoom ? { scopedRoomTarget: changedRoom.id } : {}),
          ...(decisionBeats || sceneSpeechActions.length ? { namedSpeechActions: true as const } : {}),
          explicitNpcIntroduction: true as const,
          ...(approaches.length ? { npcFirstContact: "approach" as const } : {}),
          ...(tagged && !requestedMemory && readset.repairs.length ? { terminalSceneRepair: true as const } : {}),
          ...(groundedEntrance ? { groundedEntrance: 2 as const } : {}),
          ...(tagged
            ? {
                npcSpeakerNames,
                ...(proseOrdinary && Object.keys(npcSpeakerLabels).length ? { npcSpeakerLabels } : {}),
                metNpcIds: context.metNpcIds,
                compactSceneDecisions: true as const,
                validateAppointmentAvailability: true as const,
                relaxedNarrationProse: true as const,
              }
            : {}),
          explicitSceneEvidence: true,
          playerNavigation: mode === "leave" ? "conclude" : "explicit",
          ...(residentMovesInReply ? { sceneResidentMovement: true as const } : {}),
          ...(crossings.length ? { sceneCrossings: crossings } : {}),
          ...(pendingProposals.length ? { pendingProposals } : {}),
          ...(fitted.evidenceIds.includes("native-access") || canInviteForVisit || accessRequest
            ? { visibleAccessZones: localVisitZones }
            : {}),
          ...(sceneSpeechActions.length ? { sceneSpeechActions } : {}),
          localCompanyOnly: true as const,
          ...(standingWithdrawal.length ? { standingWithdrawal } : {}),
          ...(canInviteForVisit
            ? {
                sceneVisitOptions: visitOptions.map(({ actorId, venueId, zoneId, afterHours }) => ({
                  actorId,
                  venueId,
                  zoneId,
                  ...(afterHours ? { afterHours } : {}),
                })),
              }
            : {}),
          ...(visitorIds?.length ? { visitorIds } : {}),
          explicitPlanning: true as const,
          ...(fitted.evidenceIds.includes("agenda-sharing") && {
            agendaOptions: slots,
            agendaAvailability: Object.fromEntries(windows.map((w) => [w.actor, { [w.date]: [w.range] }])),
          }),
          ...(plan && destination && fitted.evidenceIds.includes("appointment-proposal")
            ? {
                proposedTime: plan,
                agendaVenues: [
                  {
                    id: destination.venue.id,
                    name: destination.venue.name,
                    zones: [destination.zone.id],
                    zoneNames: [destination.zone.name],
                  },
                ],
              }
            : {}),
          ...(context.codeRequestedMemory ? { recoverCodeMemoryEcho: true } : {}),
          ...(positions
            ? {
                ordinaryDialogue: true,
                positionedSceneSources: true,
                stripSceneHistoryDecoration: true,
                quotedSceneSources: true,
                coalesceOfferDecisions: true,
                stripOfferContributionEcho: true,
                optionalActorMemories: 5,
                continuityEffectRecovery: true,
                stripSceneReplyDecorations: 5,
              }
            : {}),
        },
        model: { model: model.model, connectionId: model.connectionId },
      };
    }
  }

  async function generate(
    scene: VenueScene,
    input: string,
    mode: "greet" | "chat" | "leave",
    signal?: AbortSignal,
    trace?: GreetingTrace,
    retry?: { request: Request; beforeDispatch: () => Promise<void> },
    freshReply = false,
    rememberFor?: string,
    inputComposition?: SceneComposition,
  ) {
    assertCurrentSceneGeneration(scene);
    return measurePipeline("Scene narration", { sceneId: scene.id, mode }, async () => {
      const key = requestKey(
          scene,
          input,
          mode,
          rememberFor,
          sceneInputComposition(retry?.request.readset.source) ?? inputComposition,
        ),
        completionStage = "writing-completion:" + key;
      const savedRequest = venueSavedCheckpoint?.<Request>("writing-request:" + key);
      const { moveWith, plan, accessRequest: access } = scene.contactGeneration ?? {};
      // Older clients submitted a terms-only request. A composed invitation keeps its own text and speech boundaries.
      if (!retry && inputComposition === undefined && (moveWith || plan || access)) {
        if (savedRequest) input = savedRequest.readset.source.input;
        else {
          const venueId = plan?.time.venueId ?? access?.venueId ?? scene.placeId;
          const zoneId = plan?.time.zoneId ?? access?.zoneId ?? moveWith?.zoneId ?? "exterior";
          const place =
            findLocation(scene.continuity?.facts, venueId) ?? findLocation(await readVillageState(), venueId);
          const zone = place?.zones?.find((row) => row.id === zoneId);
          if (!place || !zone) throw conflict("That destination is no longer available. Choose again.", "SCENE_STALE");
          const label = place.zones?.some((row) => row.id !== zone.id && row.name === zone.name)
            ? zone.name + " (" + zoneId + ")"
            : zone.name;
          input = plan
            ? [
                plan.activity,
                place.name,
                label,
                plan.time.date,
                workTime(plan.time.startMinute) + "–" + workTime(plan.time.endMinute),
              ].join(" — ")
            : access
              ? "Request entry during visitor hours — " +
                place.name +
                " / " +
                label +
                " (" +
                (access.duration === "standing" ? "standing" : venueId === scene.placeId ? "this visit" : "one visit") +
                ")"
              : "Move together now — " + label;
        }
      }
      const savedCompletion = venueSavedCheckpoint?.<Awaited<ReturnType<typeof completeWithRoom>>>(completionStage);
      let request: Request, completion: Awaited<ReturnType<typeof completeWithRoom>>;
      if (savedRequest && savedCompletion) {
        assertRequestIdentity(savedRequest, scene, input);
        request = savedRequest;
        completion = savedCompletion;
      } else {
        const prepared = retry
          ? await prepareRetryRequest(retry.request, scene, input, key)
          : await prepareVenueTurnMessages(
              key,
              scene,
              input,
              mode,
              signal,
              trace,
              freshReply,
              rememberFor,
              inputComposition,
            );
        if ("raw" in prepared) return prepared;
        request = prepared;
        if (!request.readset.scenePassage && request.readset.writerBeats !== 5)
          throw conflict("The Scene writer changed before this request was sent. Reopen your draft and send it again.");
        signal?.throwIfAborted();
        await recordLoreUse(request.fitted.lore, `Scene · ${scene.placeName || "Exchange"}`);
        trace?.("model request", 0, `${prepared.resolvedModel.model} (${prepared.resolvedModel.connectionId})`);
        const complete = async () => {
          return requestCompletion(
            prepared.resolvedModel,
            request,
            signal,
            mode === "greet" && !!scene.visitEvent,
            request.readset.villagerOpening || (mode === "chat" && !retry && !scene.visitorIntroduction)
              ? scene
              : undefined,
            retry?.beforeDispatch,
          );
        };
        completion = await venueCheckpoint(completionStage, complete);
      }
      const tagged = request.readset.taggedSceneReply === true;
      const taggedReply =
        tagged && ["stop", "end_turn"].includes(completion.finishReason ?? "")
          ? decodeTaggedSceneReply(completion.content ?? "", request.readset)
          : undefined;
      if (
        mode === "greet" &&
        request.readset.spontaneousOpening &&
        ((request.readset.villagerOpening && !taggedReply?.value) ||
          (taggedReply &&
            (request.readset.writerBeats
              ? quietSceneOpening(completion.content ?? "", request.readset.writerBeats)
              : completion.content?.trim() === "[quiet]" ||
                taggedReply.issue === "unknown_speaker" ||
                taggedReply.issue === "invalid_dialogue_tag")))
      )
        return { quiet: true as const, readset: request.readset };
      const parsed = tagged
        ? {
            value: taggedReply?.value ?? null,
            repaired: !!taggedReply?.repaired,
            edits: 0,
            jsonIssue: undefined,
          }
        : readModelJsonObject(completion);
      const raw = tagged
        ? parsed.value
        : completeSceneObject(
            completion.content ?? "",
            completion.finishReason,
            parsed,
            request.readset.ordinaryReplyRecovery,
            request.readset.ordinaryFormatRecovery,
            request.readset.splitKeepRecovery,
            request.readset.explicitSceneReplacement,
          );
      const diagnostics = responseDiagnostics(
        request.model,
        completion,
        request.fitted.maxTokens ?? VENUE_REPLY_MAX_TOKENS,
        raw,
        parsed,
      );
      if (request.readset.finalResidentCrossings) {
        diagnostics.residentCrossings = {
          offered: request.readset.sceneCrossings?.length ?? 0,
          selected: Array.isArray(raw?.commands)
            ? raw.commands.filter((command) => ["move", "depart"].includes(String(asRecord(command).type))).length
            : 0,
        };
      }
      if (raw && taggedReply?.repaired && taggedReply.issue) diagnostics.replyIssue = taggedReply.issue;
      if (!raw) {
        const failure = completionFailure(completion, "scene-response", diagnostics.requestedOutputTokens) ?? {
          cause: tagged ? "invalid_reply" : "invalid_json",
          stage: "scene-response",
          message: tagged
            ? taggedReply?.issue
              ? `Scene reply held (${sceneReplyIssues[taggedReply.issue]}).`
              : "The game could not read the Scene reply."
            : "The Scene response was not complete JSON.",
        };
        if (failure.cause === "invalid_json")
          diagnostics.jsonIssue =
            parsed.jsonIssue ??
            (["stop", "end_turn"].includes(completion.finishReason ?? "")
              ? "unexpected_envelope"
              : "unsupported_finish");
        if (failure.cause === "invalid_reply" && taggedReply?.issue) diagnostics.replyIssue = taggedReply.issue;
        await rejectVenueCompletion({ ...request.model, reason: "invalid-gm-response" }, { stages: [completionStage] });
        if (retry)
          throw new VillagesRequestError(
            409,
            "The alternate reply could not be read. Your reply is kept.",
            "SCENE_RETRY_UNAVAILABLE",
          );
        throw Object.assign(
          badGateway(
            (request.readset.focusedDecision && failure.cause === "invalid_reply"
              ? (request.readset.focusedDecision.kind === "move"
                  ? "Move"
                  : request.readset.focusedDecision.kind === "access"
                    ? "Access"
                    : "Appointment") +
                " wasn’t confirmed. " +
                failure.message
              : failure.message) + (freshReply ? "" : " Your input and purchased response are retained."),
          ),
          {
            failure: { ...failure, responseDiagnostics: diagnostics },
          },
        );
      }
      runtimeDebug("Scene writing contract", {
        sceneId: scene.id,
        complete: true,
        inputCharacters: request.fitted.messages.reduce((sum, row) => sum + row.content.length, 0),
      });
      return {
        raw,
        readset: taggedReply?.acceptedProposal
          ? { ...request.readset, acceptedProposal: true as const }
          : taggedReply?.offered && request.readset.focusedDecision
            ? { ...request.readset, focusedDecision: { ...request.readset.focusedDecision, offered: true as const } }
            : request.readset,
        responseDigest: memoryHash([completion.content, completion.finishReason]),
        lore: request.fitted.lore,
        responseDiagnostics: diagnostics,
        ...(freshReply
          ? {
              requestMetrics: [
                {
                  stage: "reply",
                  status: "complete" as const,
                  usage: completion.usage ?? null,
                },
              ],
            }
          : {}),
      };
    });
  }
  async function prepareRetryRequest(original: Request, scene: VenueScene, input: string, key: string) {
    const source = original.readset.source;
    const operationId = venueOperationId();
    const episodeId = sceneEpisodeId(source.seed, source.scene.id, operationId);
    const rebind = (proof: ContinuityEvidence) =>
      proof.kind === "knowledge" && proof.episodeId === source.episodeId
        ? { ...proof, episodeId, id: "source-" + memoryHash([episodeId, proof.fingerprint]).slice(0, 32) }
        : proof;
    const request = await venueCheckpoint<Request>("writing-request:" + key, async () => ({
      ...original,
      readset: {
        ...original.readset,
        ...(original.readset.taggedSceneReply
          ? {
              normalizedSceneHeaders: original.readset.normalizedSceneHeaders ?? (true as const),
              retainVisibleActions: true as const,
              narrationSpriteTarget: true as const,
              privateRelationshipAudience: true as const,
            }
          : {}),
        ...(original.readset.stripSceneReplyDecorations === 4 ? { stripSceneReplyDecorations: 5 as const } : {}),
        source: {
          ...source,
          episodeId,
          operationId,
          historical: Object.fromEntries(Object.entries(source.historical).map(([id, proof]) => [id, rebind(proof)])),
        },
        admission: { ...original.readset.admission, episodeId, operationId: episodeId },
        ...(original.readset.readOnlyKnowledge
          ? { readOnlyKnowledge: original.readset.readOnlyKnowledge.map(rebind) }
          : {}),
      },
    }));
    assertRequestIdentity(request, scene, input);
    return { ...request, resolvedModel: await capturedModel(request) };
  }
  function assertRequestIdentity(request: Request, scene: VenueScene, input: string) {
    memoryRequire(
      request.readset.source.input === input &&
        request.readset.source.scene.id === scene.id &&
        request.readset.source.operationId === venueOperationId() &&
        request.readset.source.seed === scene.villageSeed,
      "saved narration request changed",
    );
  }
  async function capturedModel(request: Request, resolved?: CapabilityResolvedLanguageModel) {
    const model =
      resolved?.model === request.model.model && resolved.connectionId === request.model.connectionId
        ? resolved
        : await resolveModel(request.model.connectionId);
    if (model.model !== request.model.model || model.connectionId !== request.model.connectionId)
      throw conflict("The captured Narration model changed. The request is retained.");
    return model;
  }
  function requestCompletion(
    model: CapabilityResolvedLanguageModel,
    request: Request,
    signal?: AbortSignal,
    visitEvent = false,
    freshScene?: VenueScene,
    beforeRetry?: () => Promise<void>,
  ) {
    const messages = request.fitted.messages.map((message, index, all) => {
      // Retry can reuse the exact prompt captured before protection markers stopped
      // carrying old prose. The final user input and response instructions are separate.
      if (index >= all.length - 2 || !message.content.includes('"forbidden":')) return message;
      const content = message.content
        .split("\n")
        .map((line) => {
          if (!line.startsWith('{"calendar":')) return line;
          try {
            const packet = JSON.parse(line);
            if (!Array.isArray(packet.protections)) return line;
            packet.protections = packet.protections.map(({ id, for: holder, forgotten }) => ({
              id,
              for: holder,
              forgotten,
            }));
            return JSON.stringify(packet);
          } catch {
            return line;
          }
        })
        .join("\n");
      return content === message.content ? message : { ...message, content };
    });
    return completeWithRoom(model, messages, request.fitted.maxTokens ?? VENUE_REPLY_MAX_TOKENS, {
      ...(request.plainJson || request.readset.taggedSceneReply ? {} : { responseFormat: { type: "json_object" } }),
      temperature: 0.85,
      usagePurpose: "conversation",
      reasoningEffort: null,
      verbosity: null,
      debugMode: false,
      ...(beforeRetry
        ? { beforeSceneDispatch: beforeRetry }
        : freshScene || visitEvent || request.readset.automaticTrespass
          ? {
              beforeSceneDispatch: async () => {
                const plan = freshScene && request.readset.proposedTime;
                const access = freshScene && request.readset.source.scene.contactGeneration?.accessRequest;
                const action = freshScene && request.readset.source.scene.contactGeneration?.sceneAction;
                const needsCurrentTerms =
                  action &&
                  ((action.kind === "whisper" && !!action.proposal) ||
                    action.kind === "offer" ||
                    (action.kind === "room" && !!action.target));
                const current = await readVillageState(plan || needsCurrentTerms ? { memories: true } : undefined);
                const now = villageNow(current.clock?.advanceMs ?? 0);
                if (
                  action?.kind === "whisper" &&
                  action.proposal &&
                  !personalDecisions(current, action.actorId).choices.includes(action.proposal)
                )
                  throw conflict("That relationship choice changed. Reopen the Scene.", "SCENE_STALE");
                if (
                  freshScene &&
                  access &&
                  !sceneAccessDestinations(current, freshScene, access.actorId, now).some(
                    (row) =>
                      row.venueId === access.venueId &&
                      row.zoneId === access.zoneId &&
                      row.durations.includes(access.duration),
                  )
                )
                  throw conflict("That permission is unavailable. Open Ask for access again.");
                if (
                  freshScene &&
                  action?.kind === "offer" &&
                  !sceneAppointmentReference(current, freshScene, now.toISOString(), action.token, action.actorId)
                )
                  throw conflict("That appointment changed. Check the current time.", "OFFER_CHANGED");
                if (freshScene && action?.kind === "room" && action.target) {
                  const options = sceneRoomActionOptions(current, freshScene, now.toISOString());
                  if (
                    !(action.operation === "repair" ? options.repairs : options.details).some(
                      ({ token }) => token === action.target,
                    )
                  )
                    throw conflict("That Room detail changed. Try again with Do.");
                }
                if (freshScene && plan && !scenePlanDestination(current, freshScene, plan, now))
                  throw conflict("That appointment is unavailable. Choose another time or place.");
                if (freshScene && !request.readset.automaticTrespass)
                  checkSceneAudience(current, freshScene, request.readset, now);
                if (
                  (visitEvent || request.readset.automaticTrespass) &&
                  ((visitEvent && !current.spontaneousEvents) ||
                    current.seed !== request.readset.source.seed ||
                    current.setupAt !== request.readset.setupAt)
                )
                  throw conflict("Spontaneous events are off. Continue this Scene to move or speak.");
              },
            }
          : {}),
      signal,
    });
  }
  return { prepareVenueTurnMessages, generate };
}
export type SceneWriting = ReturnType<typeof createSceneWriting>;
export type SceneReply = Extract<Awaited<ReturnType<SceneWriting["generate"]>>, { raw: Record<string, unknown> }>;
