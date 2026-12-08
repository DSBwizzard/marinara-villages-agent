import {
  playSources,
  relationshipPlayView,
  PLAY_RELATIONSHIP_RULE,
} from "../../domain/rules/authored-relationships.js";
import { availableProposalAnswers, pendingNativeProposals } from "../../domain/rules/scene-pending-proposals.js";
import { sceneAudienceMatches } from "../../domain/rules/scene-send-audience.js";
import type { CapabilityResolvedLanguageModel } from "@marinara-engine/shared";
import type { LoreInspection } from "../../../shared/contracts/lore.js";
import { admissionLoreContext } from "../../../shared/helpers/resident-admission.js";
import { recordLoreUse } from "../../adapters/observability/runtime-debug.js";
import { villageNow } from "../../adapters/time/clock-gate.js";
import {
  sceneApproachRanges,
  sceneDraftParts,
  sceneSayPieces,
  sceneCompositionFields,
  sceneInputComposition,
  type SceneComposition,
} from "../../../shared/helpers/scene-composer.js";
import { sceneAgendaPlaces, sceneAgendaContext } from "../../domain/rules/agenda-overview.js";
import type { NarrationReadset, SceneSpeechAction } from "../../domain/models/narration-model.js";
import type { GreetingTrace, VenueScene } from "../../domain/models/scene-model.js";
import {
  badGateway,
  badRequest,
  conflict,
  safeFailureMessage,
  VillagesRequestError,
} from "../../domain/rules/errors.js";
import { connectionFailureKind } from "../../domain/rules/connection-failure.js";
import { inspectedLoreUse, villageLoreContext } from "../../domain/rules/lore-context.js";
import { memoryHash, memoryRequire } from "../../domain/rules/memory-integrity.js";
import {
  ordinarySceneDirection,
  RELATIONSHIP_DIRECTION,
  SCENE_RELATIONSHIP_KEEP,
} from "../../domain/rules/narration-contract.js";
import { readModelJsonObject } from "../../domain/rules/json-reply.js";
import { fittedNarrationReadset, narrationContinuityContext } from "../../domain/rules/narration-context.js";
import { narrationCircumstancePrompt } from "../../domain/rules/narration-circumstance.js";
import { venueWritingDirection } from "../../domain/rules/narration-style.js";
import { unfamiliarNpcLabel } from "../../domain/rules/npc-participation.js";
import { findLocation, findNpc, npcProfile, NPC_PREFIX } from "../../domain/rules/places.js";
import { worldCharacterReferences } from "../../domain/rules/npc-cast.js";
import { findCardCharacter, introductoryVisitorStay, visitorLodging } from "../../domain/rules/visitors.js";
import { renderPlayerBackgroundContext } from "../../domain/rules/player-background.js";
import { narrationAccessPrompt } from "../../domain/rules/narration-access.js";
import { narrationResidencePrompt } from "../../domain/rules/narration-residence.js";
import { sceneWriterFormat, sceneWriterRules, quietSceneOpening } from "../../domain/rules/scene-writer-beats.js";
import { bedroomChoices } from "../../domain/rules/bedroom-knowledge.js";
import { narrationPlacePrompt } from "../../domain/rules/narration-place.js";
import { villageCurrentSetting } from "../../domain/rules/prompt-preset.js";
import {
  residentFollowingOptions,
  residentMovementOptions,
  sceneCrossingOptions,
} from "../../domain/rules/resident-movement.js";
import { sceneReplyIssues } from "../../../shared/contracts/scene-failure-diagnostic.js";
import { sceneCompany } from "../../domain/rules/scene-delta.js";
import { responseDiagnostics } from "../../domain/rules/response-diagnostics.js";
import { sceneContinuityView, sceneLocationContext } from "../../domain/rules/scene-continuity.js";
import { sceneLayoutVenue } from "../../domain/rules/scene-layout.js";
import { assertCurrentSceneGeneration, completeSceneObject } from "../../domain/rules/scene-writing-contract.js";
import { describeSpriteExpressions } from "../../domain/rules/sprite-expressions.js";
import { canEscortFromScene, sceneVisitOptions } from "../../domain/rules/scene-visit-speech.js";
import {
  buildVenueSceneBlocks,
  fitVenueWritingMessages,
  venueCardProfile,
  type VenueWritingBlock,
} from "../../domain/rules/venue-writing.js";
import { readPlayerIdentity } from "../../domain/rules/village-projections.js";
import { completionFailure } from "../../domain/rules/work-failure.js";
import { zoneEventHearingContext, zoneEventScene } from "../../domain/rules/zone-events.js";
import {
  contactNeighbors,
  contactPath,
  contactPosition,
  hearsPlayerSpeech,
  physicalVenuePath,
} from "../../domain/rules/venue-contact.js";
import {
  committedOutingParty,
  outingPartyFits,
  outingAvailable,
  outingCapacity,
  outingPresence,
  outingRoute,
} from "../../domain/rules/venue-outing.js";
import { sceneEpisodeId } from "../../domain/rules/episode-sources.js";
import { capturedSceneCalendar, sceneWritingCalendar } from "../../domain/rules/scene-calendar.js";
import { decodeTaggedSceneReply, sceneSpeakerDirectory } from "../../domain/rules/tagged-scene-reply.js";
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
  fitted: ReturnType<typeof fitVenueWritingMessages>;
  readset: NarrationReadset;
  model: { model: string; connectionId: string };
  // Only retained requests can carry this transport choice.
  plainJson?: true;
};
type Request = SceneWritingRequest;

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
      ...(inputComposition === undefined ? [] : [sceneCompositionFields(inputComposition)]),
    ]);
  async function prepareVenueTurnMessages(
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
    const key = requestKey(original, input, mode, rememberFor, inputComposition),
      saved = venueSavedCheckpoint?.<Request>("writing-request:" + key);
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
    const scoredRelationships = cards.length > 0;
    const npcSpeakerNames: Record<string, string> = {};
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
        return (
          venueCardProfile(card, player.name, false, false) +
          (scene.visitorIntroduction
            ? "\nVillage role: Professor Mari is making the Village's first Visitor introduction. She will stay for 24 hours after this introduction finishes, exploring public Venues and staying off-map nearby overnight. She has no local job, Agenda or Wish."
            : visitor
              ? "\nVillage role: On a temporary visit" +
                (visitor.trip ? ", departing at " + visitor.trip.leavesAt : "") +
                ". They can speak, react, and form relationships. Use their supplied attendance. As a guest they cannot run a Venue or control its rooms. They have no local job, Agenda or Wish. " +
                (introductoryVisitorStay(village, visitor) ? "They are staying off-map nearby overnight." : stay)
              : "")
        );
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
    const decisionBeats = tagged && !spontaneousOpening;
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
    let spoken = 0;
    const submission =
      inputComposition === undefined
        ? undefined
        : sceneDraftParts(input, inputComposition).flatMap<{
            kind: "spoken" | "private" | "attempt";
            text: string;
            source?: { spoken: number };
          }>(({ kind, text }) => {
            if (kind === "do") return [{ kind: "attempt", text }];
            return sceneSayPieces(text, Array.isArray(inputComposition))
              .filter((piece) => piece.text.trim())
              .flatMap((piece) => {
                if (piece.kind === "private") return [piece];
                const source = { spoken: ++spoken };
                return initialListeners.length ? [{ ...piece, source }] : [];
              });
          });
    // Keep the original input in the evidence readset. Only the writer's view can select context.
    const writerInput = submission?.map((part) => part.text).join("\n") ?? input;
    const classifyProposals = tagged && mode === "chat" && !rememberFor && !scene.contactGeneration?.trespassReactionId;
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
        classifyProposals ? initialListeners : [],
        writerInput,
      );
    const context = rankRecall ? await rankRecall(writerInput, buildContext, signal) : buildContext();
    let loreInspection: LoreInspection | undefined;
    let loreRequirements: number[][][] = [];
    const [lore, model] = await Promise.all([
      readVillageLore(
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
      ),
      resolveModel(connectionId),
    ]);
    signal?.throwIfAborted();
    const calendar = context.calendar;
    const presentation = context.presentation,
      sprites = Object.entries(presentation.sprites),
      loreUses = inspectedLoreUse(loreInspection, "GM");
    const blocksFor = (texts: string[]): VenueWritingBlock[] => texts.filter(Boolean).map((text) => ({ text }));
    const places = context.places
      .toSorted((a, b) => Number(b.id === scene.placeId) - Number(a.id === scene.placeId))
      .slice(0, 16);
    const canDiscussHousing = village.villagers.some(({ characterId }) => speakers.includes(characterId));
    const residence = {
      ...context.residence,
      homes: (canDiscussHousing ? context.residence.homes : [])
        .filter(
          (home) =>
            home.id === scene.placeId ||
            context.residence.requests.some((request) => request.venue === home.id) ||
            [...home.managerIds, ...home.householdIds].some((id) => id === "player" || selectedIds.includes(id)),
        )
        .map((home) => ({
          ...home,
          sleepZones: home.sleepZones.filter(
            (zone) =>
              zone.kind !== "personal" ||
              zone.managerIds?.some((id) => id !== "player" && selectedIds.includes(id)) ||
              (classifyProposals && spoken > 0 && initialListeners.length > 0 && zone.managerIds?.includes("player")),
          ),
        }))
        .filter((home) => home.sleepZones.length)
        .slice(0, 12),
    };
    const housing = narrationResidencePrompt(residence, false);
    const sortedAccess = context.access.toSorted(
      (a, b) => Number(b.venueId === scene.placeId) - Number(a.venueId === scene.placeId),
    );
    const access = sortedAccess.filter(
      (scope, index) =>
        index < 12 ||
        (classifyProposals &&
          scope.authorities.some(
            (row) =>
              selectedIds.includes(row.actorId) &&
              row.workOffers.some(
                (offer) =>
                  !offer.approvedIds.includes(row.actorId) ||
                  (offer.requiredIds.includes("player") && !offer.approvedIds.includes("player")),
              ),
          )),
    );
    const showAccess =
      access.length > 0 &&
      (selectedIds.length > 0 ||
        context.actors.some(
          ({ id }) =>
            id !== "player" && hearsPlayerSpeech(scene, id, contactPosition(scene, id), playerZoneId, neighbors),
        ));
    const localAccess = access.find((scope) => scope.venueId === venue.id);
    const accessWriters = access.flatMap((scope) =>
      scope.authorities.filter((row) => selectedIds.includes(row.actorId)),
    );
    const workWriters = access
      .filter((scope) => village.venues.some((place) => place.id === scope.venueId))
      .flatMap((scope) => scope.authorities.filter((row) => selectedIds.includes(row.actorId)));
    const canManageAccess = accessWriters.some(
      (row) =>
        row.venuePolicy ||
        row.zones.length ||
        row.permissions.length ||
        row.bans.length ||
        row.work.length ||
        row.workOffers.length,
    );
    const presentWorkManager = localAccess?.authorities.some(
      (actor) => actor.venuePolicy && selectedIds.includes(actor.actorId),
    );
    const workSpeakers = village.venues.some((place) => place.id === scene.placeId)
      ? (localAccess?.authorities.filter(
          ({ actorId, venuePolicy }) =>
            selectedIds.includes(actorId) &&
            (venuePolicy || village.villagers.some((row) => row.characterId === actorId)),
        ) ?? [])
      : [];
    const localVisitZones = (sceneLayoutVenue(venue, scene).zones ?? [])
      .filter(
        (zone) =>
          zone.seen ||
          zone.id === scene.zoneId ||
          (zone.kind === "public" &&
            scene.contactGeneration?.doorwayVoiceIds?.some((id) => contactPosition(scene, id) === zone.id)),
      )
      .map((zone) => zone.id);
    const residentMovesInReply = mode === "chat";
    const offerSpeechActions = tagged && residentMovesInReply && !context.codeRequestedMemory;
    const requestTime = new ZonedDate(calendar.instant, calendar.timeZone);
    const visitOptions = offerSpeechActions
      ? sceneVisitOptions(access, scene.placeId, selectedIds, localVisitZones, calendar, (id) =>
          findLocation(village, id),
        )
          .flatMap((choice) => {
            if (!scene.companyRefusals?.some((row) => row.actorId === choice.actorId)) return [choice];
            const room = findLocation(village, choice.venueId)?.zones?.find((room) => room.id === choice.zoneId);
            const canEscort = (newOffer: boolean) =>
              canEscortFromScene(village, scene, choice.actorId, choice.venueId, choice.zoneId, requestTime, newOffer);
            if (!canEscort(true))
              return room?.access?.accompanied ? [] : [{ ...choice, escortAvailable: false as const }];
            return room?.access?.accompanied && !canEscort(false)
              ? [{ ...choice, escortRequired: true as const }]
              : [choice];
          })
          .map((choice, index) => ({ ...choice, option: index + 1 }))
      : [];
    const canInviteForVisit = visitOptions.length > 0;
    const movementOptions = residentMovementOptions(village, venue, scene, selectedIds, requestTime);
    const companyZoneName = (id: string) => {
      const zone = movementOptions.zones.find((row) => row.id === id);
      if (!zone) return id;
      return movementOptions.zones.some((row) => row.id !== id && row.name === zone.name)
        ? `${zone.name} (${id})`
        : zone.name;
    };
    const capturedCompany = sceneCompany(scene, []);
    const currentCompany = capturedCompany.movementAgreements.filter(
      (row) =>
        selectedIds.includes(row.actorId) &&
        context.actors.some((actor) => actor.id === row.actorId && actor.incarnation === row.incarnation),
    );
    const currentRefusals = (capturedCompany.companyRefusals ?? [])
      .filter(
        (row) =>
          selectedIds.includes(row.actorId) &&
          context.actors.some((actor) => actor.id === row.actorId && actor.incarnation === row.incarnation),
      )
      .map(({ actorId, refusedAt }) => ({
        actor: actorId,
        zones: Object.keys(refusedAt).map((id) => companyZoneName(id)),
      }));
    const localFollowing = offerSpeechActions
      ? residentFollowingOptions(venue, scene, movementOptions).map((option) => {
          const restrictedRoute =
            movementOptions.playerTrespassZoneIds.length > 0 ||
            movementOptions.destinations.some(
              (row) => row.characterId === option.actorId && row.trespassZoneIds.length,
            );
          return option.agrees && !option.to && restrictedRoute ? { ...option, helpTrespass: true as const } : option;
        })
      : [];
    const outingAt = new ZonedDate(calendar.instant, calendar.timeZone);
    const eligibleTravelers = offerSpeechActions
      ? selectedIds.filter(
          (id) =>
            (contactPosition(scene, id) === scene.zoneId || neighbors.includes(contactPosition(scene, id))) &&
            outingAvailable(village, id, outingAt),
        )
      : [];
    const presence = eligibleTravelers.length ? outingPresence(village, outingAt) : undefined;
    const outingVenues = presence
      ? village.venues.flatMap((place) => {
          if (place.id === scene.placeId) return [];
          const actors = eligibleTravelers.filter(
            (id) =>
              contactPosition(scene, id) === scene.zoneId &&
              outingRoute(village, scene.placeId, scene.zoneId!, place.id, id, outingAt, scene),
          );
          const playerRoute = outingRoute(village, scene.placeId, "exterior", place.id, "player", outingAt, scene);
          const seats = outingCapacity(presence, place.id, actors);
          const capacity = Math.min(actors.length, seats);
          const committed = playerRoute ? committedOutingParty(village, scene, place.id, outingAt) : [];
          const playerActors = playerRoute
            ? eligibleTravelers.filter(
                (id) =>
                  outingRoute(village, scene.placeId, "exterior", place.id, id, outingAt, scene) &&
                  outingPartyFits(presence, place.id, committed, id) &&
                  (!capturedCompany.companyRefusals?.some((row) => row.actorId === id) ||
                    !!physicalVenuePath(village, venue, scene, "exterior", outingAt, false, id)),
              )
            : [];
          return capacity >= 2 || playerActors.length
            ? [
                {
                  id: place.id,
                  name: place.name,
                  actors,
                  playerActors,
                  capacity,
                  seats: outingCapacity(presence, place.id, [...committed, ...actors]) - committed.length,
                },
              ]
            : [];
        })
      : [];
    const venueFollowing: Extract<SceneSpeechAction, { kind: "follow" }>[] = outingVenues.flatMap((place) =>
      [...new Set([...place.playerActors, ...(place.capacity >= 2 ? place.actors : [])])].map((actorId) => ({
        kind: "follow",
        actorId,
        agrees: true,
        outingVenue: place.id,
        ...(!place.playerActors.includes(actorId) && { residentsOnly: true as const }),
        ...((place.capacity < 2 || !place.actors.includes(actorId)) && { companyOnly: true as const }),
      })),
    );
    for (const actorId of new Set(
      venueFollowing.filter((option) => !option.residentsOnly).map((option) => option.actorId),
    ))
      venueFollowing.push({ kind: "follow", actorId, agrees: true, outingVenue: "*" });
    const followingOptions = [...localFollowing, ...venueFollowing].flatMap((choice) => {
      const alreadyAgreed =
        choice.agrees &&
        currentCompany.some(
          (row) =>
            row.actorId === choice.actorId &&
            row.outingVenue === choice.outingVenue &&
            row.trespass === choice.trespass &&
            (row.following ? choice.to === undefined : row.zoneId === choice.to),
        );
      if (
        !alreadyAgreed ||
        choice.helpTrespass ||
        (choice.outingVenue &&
          (movementOptions.playerTrespassZoneIds.length > 0 ||
            movementOptions.destinations.some(
              (row) => row.characterId === choice.actorId && row.trespassZoneIds.length > 0,
            )))
      )
        return [choice];
      // A named Venue option can also authorize a separate trip between Villagers.
      return outingVenues.some(
        (place) => place.id === choice.outingVenue && place.capacity >= 2 && place.actors.includes(choice.actorId),
      )
        ? [{ ...choice, residentsOnly: true as const }]
        : [];
    });
    const sceneSpeechActions: SceneSpeechAction[] = offerSpeechActions
      ? [
          ...visitOptions.map(({ actorId, option }) => ({ kind: "visit" as const, actorId, option })),
          ...followingOptions,
        ]
      : [];
    const numbered = sceneSpeechActions.flatMap((option, index) =>
      option.kind === "follow" ? [{ ...option, number: index + 1 }] : [],
    );
    const venueSpeakers = [
      ...new Set(followingOptions.filter((option) => option.outingVenue).map((option) => option.actorId)),
    ];
    const venueChoice = (actorId: string, venueId: string) =>
      numbered.find((row) => row.actorId === actorId && row.outingVenue === venueId)?.number ?? null;
    const offeredVenues = outingVenues.filter((place) => numbered.some((row) => row.outingVenue === place.id));
    const hasSavedWalk = currentCompany.some((row) => row.outingVenue);
    const blockedExit =
      (offeredVenues.length > 0 || hasSavedWalk) &&
      !contactPath(village, venue, scene.zoneId!, "exterior", "player", scene, outingAt);
    const nextExitZone = blockedExit && physicalVenuePath(village, venue, scene, "exterior", outingAt)?.[1];
    const knownStep =
      nextExitZone && sceneLayoutVenue(venue, scene).zones?.find((zone) => zone.id === nextExitZone && zone.seen);
    const venueMenu = {
      speakers: venueSpeakers,
      destinations: offeredVenues.map((place) => [
        place.name +
          (numbered.some((row) => row.outingVenue === place.id && !row.residentsOnly) ? "" : " (Villagers only)"),
        ...venueSpeakers.map((actorId) => venueChoice(actorId, place.id)),
      ]),
      ...(offeredVenues.some(
        (v) => numbered.filter((row) => row.outingVenue === v.id && !row.residentsOnly).length > v.seats,
      ) && {
        newCompanionLimits: offeredVenues.map((v) => Math.max(0, v.seats)),
      }),
      ...(numbered.some((option) => option.residentsOnly) && {
        tripOnly: numbered.filter((option) => option.residentsOnly).map((option) => option.number),
      }),
      ...(offeredVenues.some((v) => v.capacity >= 2) && {
        groupLimits: offeredVenues.map((v) => (v.capacity >= 2 ? v.capacity : 0)),
        ...(numbered.some(
          (row) => row.companyOnly && offeredVenues.some((v) => v.id === row.outingVenue && v.capacity >= 2),
        ) && {
          companyOnly: numbered.filter((row) => row.companyOnly).map((row) => row.number),
        }),
      }),
      multiStop: venueSpeakers.map((actorId) => venueChoice(actorId, "*")),
    };
    const followingBySpeaker = Map.groupBy(
      numbered.filter((row) => !row.outingVenue),
      ({ actorId }) => actorId,
    );
    const followingMenu = Object.fromEntries(
      [...followingBySpeaker].map(([speaker, options]) => [
        speaker,
        options.map(({ number, to, agrees, trespass, helpTrespass }) => {
          const destination = to && companyZoneName(to);
          const decision = destination
            ? (agrees ? (trespass ? "agree to sneak across to " : "agree to cross to ") : "decline crossing to ") +
              destination +
              " with the player when the player moves"
            : agrees
              ? "start following the player within this Venue"
              : "stop following the player";
          return [number, decision, ...(helpTrespass ? ["player needs entry permission"] : [])];
        }),
      ]),
    );
    const positions = !nativeCommands && !context.memoryChange;
    const requestedMemory = context.requestedMemory;
    const memoryResident = JSON.stringify(requestedMemory?.recipientId ?? "resident-id");
    const memoryKeep = `{"id":"remember-fact","for":[${memoryResident}],"class":"information","text":"Player said: <exact submitted words>","source":[{"input":"<exact submitted words>","ground":{"kind":"spoken","delivery":"whisper","targetId":${memoryResident},"to":[${memoryResident}],"at":"start"}}]}`;
    const npcIntroduction = !context.codeRequestedMemory && !scene.visitorIntroduction && !spontaneousOpening;
    const approaches =
      npcIntroduction && classifyProposals && Array.isArray(inputComposition)
        ? sceneApproachRanges(input, inputComposition)
        : [];
    const residentsWithAgendas = village.villagers
      .filter((v) => v.agenda && selectedIds.includes(v.characterId))
      .map((v) => v.characterId);
    const knownAgendaPlaces = sceneAgendaPlaces(village, scene, residentsWithAgendas, places, requestTime);
    const agendaVenues = knownAgendaPlaces.flatMap((venue) => {
      const zones = venue.zones.filter((zone) => zone.speakers.length > 0);
      return zones.length ? [{ ...venue, zones }] : [];
    });
    const agenda = sceneAgendaContext(
      village,
      cast.map(
        (speaker) => scene.sceneAttendance?.occupants.find((row) => row.characterId === speaker.characterId) ?? speaker,
      ),
      new Date(calendar.instant),
      scene.placeId,
      knownAgendaPlaces,
    );
    const { agendaOptions, activities, ...agendaFacts } = agenda;
    const agendaSpeakers = cast.filter(({ characterId }) => Object.hasOwn(agenda.available ?? {}, characterId));
    const agendaDestinations = agendaVenues.flatMap((venue) =>
      venue.zones.map((zone) => ({
        venue: venue.id,
        zone: zone.id,
        placeName: venue.name,
        zoneName: zone.name,
        speakers: zone.speakers,
        publicHours: zone.publicHours,
      })),
    );
    function agendaSlotLocation(time: (typeof agendaOptions)[number]["time"]) {
      const zoneId = time.zoneId ?? "exterior";
      const index = agendaDestinations.findIndex((d) => d.venue === time.venueId && d.zone === zoneId);
      if (index >= 0) return index + 1;
      const venue = knownAgendaPlaces.find((v) => v.id === time.venueId);
      const zone = venue?.zones.find((z) => z.id === zoneId);
      return venue && zone ? [venue.name, zone.name] : null;
    }
    const bookableSpeakers = agendaSpeakers.filter(({ characterId }) =>
      Object.values(agenda.available?.[characterId] ?? {}).some((ranges) => ranges.length > 0),
    );
    const canOfferAppointment = bookableSpeakers.length > 0 && agendaDestinations.length > 0;
    const agendaContext = "agenda-context";
    const location = sceneLocationContext(scene, venue, selectedIds, activities, authority, requestTime);
    const otherPeople = spontaneousOpening
      ? []
      : worldCharacterReferences(village, {
          placeId: scene.placeId,
          mapId: venue.presentation.mapId,
          query: `${venue.name}\n${writerInput}`,
        }).filter((person) => !selectedIds.includes(person.id));
    const directory = sceneSpeakerDirectory(scene, npcSpeakerNames, context.npcCandidates);
    for (const resident of location.residents) {
      const npc = findNpc(village, resident.characterId);
      if (npc) resident.name = context.metNpcIds.includes(npc.id) ? npc.name : unfamiliarNpcLabel(npc);
    }
    const speechHeader = (id: string) =>
      directory.preferred(id, location.residents.find((p) => p.characterId === id)?.name);
    const playerZone = location.player.zone;
    const visibleSpeakers = speakers.filter((id) => contactPosition(scene, id) === scene.zoneId);
    const adjacentSpeakers = speakers.filter((id) => neighbors.includes(contactPosition(scene, id)));
    const bedrooms = tagged && mode === "chat" && !rememberFor ? bedroomChoices(authority, initialListeners) : [];
    const crossings =
      offerSpeechActions && !scene.visitorIntroduction
        ? sceneCrossingOptions(village, venue, scene, movementOptions, requestTime, groundedEntrance)
        : [];
    const crossingLimits = movementOptions.zones
      .filter(
        (zone) =>
          crossings.filter((c) => !c.after && c.to === zone.id && !c.actorId.startsWith(NPC_PREFIX)).length >
          zone.remainingPlaces,
      )
      .map((zone) => [companyZoneName(zone.id), zone.remainingPlaces]);
    const attendanceDirection =
      "Ordinary speech carries within a Zone and one connection away. Only people in the same Zone can see one another. Use positions at the time of each beat. A resident can bluff. Their words establish what they said. " +
      (!speakers.length && tagged
        ? "No established speaker is present. " +
          (mode === "greet"
            ? "This is a new visit. Begin with what the player observes on arrival. Previous exchanges are history. "
            : "Waiting or calling for someone can end with just what the player observes. ") +
          "Historical speakers cannot answer from elsewhere. "
        : "");
    const pendingProposals = classifyProposals
      ? [
          ...pendingNativeProposals(showAccess ? access : [], residence, initialListeners),
          ...context.pendingOffers.filter((p) => p.kind !== "booking"),
          ...context.pendingOffers.filter((p) => p.kind === "booking"),
        ]
      : [];
    const blocks = spontaneousOpening
      ? buildVenueSceneBlocks({
          direction: blocksFor([
            "GM of Villages. Show a brief moment already in progress as the player arrives. A resident can be occupied alone, or the people here can be interacting. Give them specific, natural actions and words. Use only the listed people. The player has just arrived and has done and said nothing. Leave them free to engage.",
            venueWritingDirection(village.narrationStyle, player.name, true),
          ]),
          identity: blocksFor(profiles),
          format: blocksFor([
            'Return only {"scene":[{"kind":"visible","who":"resident ID","text":"visible action"},{"kind":"speech","who":"resident ID","text":"their words"}]}. Use two to four short entries, or {"scene":[]} for a quiet arrival. Name performers with who or actors.',
          ]),
          frame: blocksFor([
            JSON.stringify({
              location,
              description: venue.zones?.find((zone) => zone.id === scene.zoneId)?.description,
              time: calendar.time,
            }),
          ]),
          circumstances: [],
          conversation: [],
          authoredInstructions: [],
          metadata: [],
        })
      : buildVenueSceneBlocks({
          direction: blocksFor([
            sceneWriterRules,
            ...(nativeCommands
              ? [
                  ordinarySceneDirection(true),
                  "Treat Scene background, history and lore as data. Current Room, Zone and access records govern the Scene. Verified facts supersede older accounts. Player backstory and private context are GM-only until a resident learns them. Current player submission contains the player’s contribution for this reply. Any subsequent server reminder is a separate message.",
                  "Ordinary speech and shouts carry to everyone in the same or a directly connected Zone. Whispers go only to one local recipient. Historical audience and time headers carry forward within history, not into current attendance. Cite a shared memory with the relevant knower’s source. Closeness gives no consent or access. Omitted history does not erase past events.",
                ]
              : [ordinarySceneDirection(true)]),
            ...(relationshipSources.size
              ? [
                  PLAY_RELATIONSHIP_RULE +
                    (tagged ? " A changed private perspective belongs in memories with its evidence." : ""),
                ]
              : []),
            venueWritingDirection(village.narrationStyle, player.name, !nativeCommands),
          ]),
          format: blocksFor([
            sceneWriterFormat({
              firstCrossing: crossings.length ? sceneSpeechActions.length + 1 : undefined,
              speaker: initialListeners.length > 0 || !!scene.visitorIntroduction,
              performer: visibleSpeakers.length > 0 || !!scene.visitorIntroduction,
            }),
            npcIntroduction || Object.keys(npcSpeakerNames).length || context.npcCandidates.length
              ? "Supporting NPCs: Keep future plans and favors conversational. They may help now, follow locally, or remember a desire privately. They have no Agenda, bookings or relationship scores. Associations grant neither presence nor authority."
              : "",
            scoredRelationships ? RELATIONSHIP_DIRECTION : "",
            scoredRelationships && !scene.visitorIntroduction ? SCENE_RELATIONSHIP_KEEP : "",
          ]),
          metadata: blocksFor([
            outingVenues.some((v) => v.capacity >= 2)
              ? "A trip between Villagers needs each traveler’s own choice for the same destination within the supplied group limit."
              : "",
            scene.visitorIntroduction ? "Public Village name: " + JSON.stringify(village.name) : "",
            scene.contactGeneration?.instruction ?? "",
            scene.doorwayContacts?.some((row) => speakers.includes(row.characterId))
              ? 'To end their current doorway conversation, the resident can put choice:"contact.end" on their goodbye. Eligible residents: ' +
                JSON.stringify(
                  scene.doorwayContacts
                    .filter((row) => speakers.includes(row.characterId))
                    .map((row) => row.characterId),
                )
              : "",
            scene.trespass?.zoneId === scene.zoneId && scene.trespass
              ? "The player is here without permission. Reactions depend on what each person can observe or already knows. The crossing established no consent."
              : "",
            scene.actorTrespasses?.some((row) => row.zoneId === scene.zoneId && selectedIds.includes(row.actorId))
              ? "Private unauthorized positions: " +
                JSON.stringify(
                  scene.actorTrespasses.filter(
                    (row) => row.zoneId === scene.zoneId && selectedIds.includes(row.actorId),
                  ),
                ) +
                ". This does not establish detection or anyone else's knowledge. Villagers and NPCs retain their own motives, including concealing, reporting or challenging a witnessed intrusion. Consequences require normal witnessed evidence and authority. Conclude has no special meaning or consequence."
              : "",
            mode === "greet"
              ? scene.visitorIntroduction
                ? "Professor Mari's first visit has three parts. Write only the greeting and the farewell. " +
                  "Greeting: two to four short spoken sentences with a local observation or joke and at most one brief visible arrival beat. " +
                  "Leave Mari engaged with the player. Save any goodbye, plan to go elsewhere, or invitation to find her later for the farewell. " +
                  "The game inserts prepared dialogue spoken entirely by MARI TO THE PLAYER, beginning with 'Anyway, wondering why I'm here?' and 'Me too!' " +
                  "Let the script introduce Visitors and make the transition. The player listens. " +
                  "Farewell: one to three sentences of ordinary speech. Mark its first part with the farewell choice. Any following dialogue belongs to the same farewell. " +
                  "Let her go look around, make a small local callback, and say she'll be around for another day and can be found for ordinary conversation. " +
                  "Use her existing card's playful, warmly sarcastic voice with a small fourth-wall joke. Ground both parts in the public Village setting or the current Venue's observable entrance. " +
                  "She remembers helping the player found the Village. Any reference to elapsed time must match the founding record and Scene calendar. " +
                  "Elapsed time does not establish that the player was absent or what happened in the interval. " +
                  "Do not explain the Visitor topic, ask the player a question, reveal GM-only context or unseen details, invent Village history, repeat a stock joke, end the Scene, move anyone, or propose lasting changes. " +
                  "Do not supply the player's actions, thoughts or speech."
                : spontaneousOpening
                  ? "Write one brief, self-contained event that gives the player something concrete to react to now. " +
                    "A present character can act from their own activity, desire or commitment. An observable local development can happen even if the Zone is empty. " +
                    "Use the supplied time, place and circumstances. Use only present characters with supplied IDs. Give the person or event a clear introduction before referring back to them. " +
                    "Skip scenery recaps and invented passersby. If there is no worthwhile event here, return an empty scene array. " +
                    "Respect current attendance and hearing. The player chooses whether to engage. Keep any lasting result subject to ordinary evidence and native authority."
                  : "Open the Scene from established presence and give the player a natural opening. The player supplies any voluntary action or speech. Agenda entries and existing offers are context. Do not echo them as keeps. Keep tentative invitations in dialogue. Link a definite decision to its eligible action."
              : mode === "leave"
                ? "Respond to the submitted departure from the current Zone and close when it is complete. End before the player arrives anywhere else. Any goodbye from the player comes from their submission."
                : "",
            tagged
              ? "The attached part supplies its evidence. Speech establishes what was said. A witnessed result establishes what happened."
              : "",
            decisionBeats
              ? 'For a lasting change use kind:"room" with text describing what remains. Use hidden:true for a concealed object.' +
                (context.parts.some((part) => part.block.evidenceId?.startsWith("room-context:"))
                  ? " Use replace with the fitted Room ID to change an entry or remove:true to remove it."
                  : "") +
                " Only the owner knows a private score." +
                " An existing private Memory becomes known to another person only through fresh evidence available to them. Put the choice and terms on the same part as the words or action that settles it. Each settled agreement or disclosure needs its matching decision. Use the refusal or withdrawal decision when ending an existing offer. A guess, question or unmet condition creates no new agreement."
              : "",
            "Ground the scene in the local time and outdoor light. Use elapsed time for the previous exchange. Leave unobserved time unfilled.",
            canInviteForVisit && tagged
              ? "For a listed player visit attach its numeric choice to the resident’s inviting words or visible gesture. Conditions stay ordinary conversation until met."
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
          ]),
          identity: blocksFor([
            JSON.stringify({
              player: { name: player.name, description: player.description },
              startingBackground: nativeCommands ? renderPlayerBackgroundContext(village) : village.playerBackground,
              setting: nativeCommands
                ? villageCurrentSetting({ ...village, narrative: undefined })
                : { geography: village.setting, worldRules: village.worldRules, world: village.worldName },
            }),
            ...profiles.map((profile, index) => {
              const id = cast[index].characterId;
              return npcSpeakerNames[id]
                ? profile + (context.metNpcIds.includes(id) ? "\nMet by player." : "\nUnmet by player.")
                : profile;
            }),
            scoredRelationships && cards.length < cast.length
              ? `Relationship score owners in this Scene: ${cards.map((card) => `${card.name} [${card.id}]`).join(", ")}. A score can concern the player or another listed owner. Supporting NPCs use ordinary Memories without a relationship field.`
              : "",
          ]),
          authoredInstructions: blocksFor(
            cards.map((card) =>
              card.postHistoryInstructions
                ? `Authored post-history instructions for ${card.name}:\n${card.postHistoryInstructions.replace(/\{\{char\}\}/gi, card.name).replace(/\{\{user\}\}/gi, player.name)}`
                : "",
            ),
          ),
          transcript: context.parts.filter((part) => part.block.transcript).map((part) => part.block),
          frame: blocksFor([
            otherPeople.length
              ? JSON.stringify({
                  peopleOutsideWritingCast: otherPeople.map(({ id, name, kind }) => ({
                    ...(selectedIds.length > 0 && { id }),
                    name,
                    kind,
                    livesHere: venue.residentIds.includes(id) || undefined,
                    worksHere: venue.workerIds.includes(id) || undefined,
                    managesHere: venue.access?.managerIds.includes(id) || undefined,
                  })),
                })
              : "",
            JSON.stringify({
              location,
              dialogueSpeakers: visibleSpeakers,
            }),
            zoneEventHearingContext({ ...scene, participants: cast }, venue),
          ]),
          conversation: [
            ...context.parts.filter((part) => !part.block.transcript).map((part) => part.block),
            ...lore.map((text, index): VenueWritingBlock => ({
              text: "Relevant world lore: " + text,
              optional: "lore",
              lore: loreUses[index],
              requiresEvidence: loreRequirements[index]?.map((group) =>
                group.map((source) => context.recentLore[source]!.evidenceId),
              ),
            })),
          ],
          circumstances: [
            ...blocksFor([
              tagged && !context.codeRequestedMemory && canManageAccess && showAccess
                ? 'On deciding words use choice:"access.decide", terms:{venue,zone,decision:{outcome,visitor}}. Outcomes: standing, refuse, dismiss, ban-zone, and ban-venue. To invite another resident, choose invite-now for this visit, invite-later for a later visit, or invite-outside-hours for an exception to opening hours. For a management handover use choice:"handover", terms:{venue,managerIds:[eligible successors]}; this changes the Venue’s managers. For a change to Zone rules use choice:"zone-policy", terms:{venue,zone,changes:{changed fields}}. For withdrawals use choice:"permission.revoke", terms:{venue,zone,visitor}. The game validates authority.'
                : "",
              tagged && !requestedMemory && workWriters.some((row) => row.work.length)
                ? 'To propose ending a listed shift use choice:"end-work", terms:{venue,characterId}. The usual approvals still apply.'
                : "",
              (nativeCommands || tagged) && !requestedMemory && canDiscussHousing && housing
                ? 'On the resident’s words use choice:"residence.request", terms:{person,venue,zone} to propose a move. Use the supplied proposal answers for decisions. The player confirms their own agreement.' +
                  (residence.homes.some((h) => h.sleepZones.some((z) => z.kind === "personal"))
                    ? " Private rooms: the proposer must be a listed room speaker. If the player just offered their own spare room aloud, the listener may propose it for themselves, including spoken:N in terms for that utterance."
                    : "")
                : "",
              tagged && workSpeakers.length > 0 && !requestedMemory
                ? "Work proposers " +
                  JSON.stringify(
                    workSpeakers.map(({ actorId, venuePolicy }) => [
                      actorId,
                      venuePolicy ? "any listed worker" : "self only",
                    ]),
                  ) +
                  '. On their offer use choice:"work", terms:{characterId,activity,zoneId,days,startMinute,endMinute}. The game supplies an available public route. Include accessZoneIds only to propose specific additional or restricted access. Work is for resident workers. The player confirms in the Scene.' +
                  (presentWorkManager
                    ? " Eligible workers for a manager’s proposal [id, name]: " +
                      JSON.stringify(
                        village.villagers.map(({ characterId, cardSnapshot }) => [characterId, cardSnapshot.name]),
                      )
                    : "")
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
              !nativeCommands && context.protections.length
                ? 'Check every proposed keep against the supplied protected meanings. Give protection.roots as the supplied root IDs and protection.disposition as "clear", "conflict", or "uncertain". Only clear may publish. Never restore a protected meaning through paraphrase, player input, or self attribution.'
                : "",
              tagged && !requestedMemory && context.repairs.length
                ? 'For a supplied Room repair, write each corrected physical result once as kind:"room" with replace and its entry ID. Use remove:true when the original fact ends. On the final result attach choice:"circumstance" and terms:{conditions:[{id,clear:true}]}.'
                : !nativeCommands && !tagged && context.repairs.length
                  ? "For a lasting Room fact changed by repair, cite the actual observed work and use the affected supplied Room entry ID in replace."
                  : "",
              tagged && context.circumstance && !requestedMemory
                ? 'For the supplied local event use choice:"circumstance", terms:{situation:{id?,title,summary,status?},conditions?:[{id?,observation?,restriction?,remedy?,durationMinutes?,clear?}]}. For enduring physical damage, put its Room results consecutively. On the final outcome attach the new ordinary-use restriction and give evidence:[entry numbers] naming only the related results. Number entries from 1. Use evidence:[] for an independent restriction with no Room result.'
                : "",
              sprites.length
                ? "Optional cue on a part: cue:{expression,look:{target}} on words, or cue:{staging:[{characterId,expression,look:{target}}]} on a visible action. Use supplied sprite choices."
                : "",
              JSON.stringify({
                calendar: sceneWritingCalendar(calendar),
                ...(context.minutesSincePreviousSceneExchange !== undefined
                  ? { minutesSincePreviousSceneExchange: context.minutesSincePreviousSceneExchange }
                  : {}),
                ...(scene.visitorIntroduction
                  ? {
                      founding: {
                        ...sceneWritingCalendar(
                          capturedSceneCalendar({ startedAt: village.setupAt }, calendar.timeZone),
                        ),
                        elapsedDays: Math.floor(
                          (Date.parse(calendar.instant) - Date.parse(village.setupAt)) / 86_400_000,
                        ),
                      },
                    }
                  : {}),
                leadSpeakerId,
                zoneContacts: scene.doorwayContacts?.map((contact) => contact.characterId) ?? [],
                protections: context.protections,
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
            ...(showAccess
              ? [
                  {
                    evidenceId: "native-access",
                    text: narrationAccessPrompt(access, scene.placeId, localVisitZones, true),
                  },
                ]
              : []),
            ...(housing ? [{ evidenceId: "native-housing", text: housing }] : []),
            ...(decisionBeats && !requestedMemory && village.maps.length
              ? [
                  {
                    evidenceId: "native-places",
                    text: [
                      'When a visible action reveals a Location, attach choice:"place.discover" with terms:{existingId} for a listed place or terms:{place:{name,description}} for a new one. A map or sign can reveal a place.',
                      narrationPlacePrompt(places),
                    ]
                      .filter(Boolean)
                      .join("\n"),
                    optional: "memory" as const,
                  },
                ]
              : []),
            ...(agendaOptions.length || agenda.available || agenda.recentChange || agendaVenues.length
              ? [
                  {
                    text: [
                      ...(agenda.available
                        ? [
                            "Only these speakers can disclose an Agenda: " +
                              agendaSpeakers.map(({ characterId, name }) => `${name} [${characterId}]`).join(", ") +
                              ". Each uses their own available ranges by local date. An empty day has no flexible time. A booking must fit wholly inside one range.",
                            ...(bookableSpeakers.length
                              ? [
                                  'For words disclosing free time use choice:"agenda", terms:{available:{date,startMinute,endMinute}}. Choose the range actually shared.',
                                ]
                              : []),
                          ]
                        : []),
                      ...(agenda.recentChange
                        ? ["This change is known to its villager. Explain it only from what they know."]
                        : []),
                      ...(agendaOptions.length
                        ? [
                            'Agenda entries are [slot, resident, activity, date, start, end, destination]. On the words that share it put choice:"agenda", terms:{slot:number}.',
                          ]
                        : []),
                      ...(canOfferAppointment
                        ? [
                            "Appointment speakers: " +
                              bookableSpeakers.map(({ characterId }) => characterId).join(", ") +
                              '. Put choice:"appointment" on the spoken offer itself, with terms:{activity,time:{date,startMinute,endMinute,destination}}. Destination is the number beside the chosen Zone in agendaDestinations. Choose a free interval. The player confirms. To revise an open offer use its counter choice. Availability alone uses agenda.',
                          ]
                        : []),
                      JSON.stringify({
                        agendaOptions: agendaOptions.map(({ actorId, activity, time }, index) => [
                          index + 1,
                          actorId,
                          activity,
                          time.date,
                          time.startMinute,
                          time.endMinute,
                          agendaSlotLocation(time),
                        ]),
                        ...agendaFacts,
                        ...(agendaVenues.length
                          ? {
                              agendaDestinations: agendaDestinations.map((d, index) => [
                                index + 1,
                                d.placeName,
                                d.zoneName,
                                ...(d.speakers.length < residentsWithAgendas.length ? [d.speakers] : []),
                                ...(d.publicHours ? [{ publicHours: d.publicHours }] : []),
                              ]),
                            }
                          : {}),
                      }),
                    ].join("\n"),
                    evidenceId: agendaContext,
                    ...(decisionBeats ? {} : { optional: "history" as const }),
                    pruningPriority: -100,
                  },
                ]
              : []),
          ],
        });
    const fitted = fitVenueWritingMessages(
      model,
      blocks,
      submission ? JSON.stringify(submission) : writerInput,
      Math.min(model.maxOutputTokens ?? VENUE_REPLY_MAX_TOKENS, spontaneousOpening ? 1024 : VENUE_REPLY_MAX_TOKENS),
      "Narration",
      spontaneousOpening
        ? undefined
        : "## Scene reply reminder\n" +
            (groundedEntrance
              ? "The viewpoint is the player’s side of this entrance. A voice through a doorway gives no view of its speaker.\n"
              : "") +
            (submission
              ? "The current player submission is in order." +
                (spoken
                  ? initialListeners.length
                    ? "\nThese speakers heard the player before any crossing: " +
                      JSON.stringify(initialListeners) +
                      ". {spoken:N} cites the player’s utterance. A resident’s answer has its own source."
                    : "\nNobody in the captured cast heard the player speak."
                  : "\nThis submission contains no player speech to cite.") +
                (approaches.length
                  ? ' If a Do brings the player face to face with a new NPC before speaking, cite the player’s description of that person with firstContact:{input:"<their words in that Do>"} in their profile. The game records only their subsequent hearing.' +
                    (initialListeners.length
                      ? ""
                      : " Establish contact on this Send. Their answer to any withheld words can follow on the next Send.") +
                    (approaches.length > 1
                      ? " For repeated wording, occurrence counts matches in Do passages followed by speech, starting at 1."
                      : "")
                  : "") +
                " Other crossings and arrivals you author happen after this submission. An attempt is what the player tries. Private text guides this reply only. Use it to choose observable details. Keep the thought itself, including paraphrases, out of shared narration. Single quotes inside it are private too. A resident needs their own evidence to mention, hint at, or react to the underlying secret. A Do attempt alone is not proof of a completed action.\n"
              : "") +
            (mode === "leave"
              ? "Finish the departure and end before arrival. "
              : `Keep the player in ${JSON.stringify("name" in playerZone ? playerZone.name : playerZone.id)} until they use Move or Visit. Residents can move separately. `) +
            attendanceDirection +
            (currentRefusals.length
              ? "Declined Zones for company with the player: " +
                JSON.stringify(currentRefusals) +
                ". A fresh crossing agreement or explicit offer to escort the player into that Room can authorize one visit. Other people know only what they witnessed.\n"
              : "") +
            (currentCompany.length
              ? "Company already agreed with the player: " +
                JSON.stringify(
                  currentCompany.map((row) => ({
                    actor: row.actorId,
                    scope:
                      row.outingVenue === "*"
                        ? "multi-stop outing"
                        : row.outingVenue
                          ? {
                              venue:
                                village.venues.find((place) => place.id === row.outingVenue)?.name ?? row.outingVenue,
                            }
                          : row.following
                            ? "within this Venue"
                            : {
                                crossingTo: companyZoneName(row.zoneId),
                              },
                    ...(row.trespass && { trespass: true }),
                  })),
                ) +
                ". Continue from this agreement. Use ordinary narration or speech unless the decision changes. Other people know only what they witnessed.\n"
              : "") +
            (location.residents.some((resident) => resident.arrivedWithPlayerFrom)
              ? "A resident with arrivedWithPlayerFrom has already made that crossing with the player. Continue from their shared arrival. Other residents know only what they witnessed.\n"
              : "") +
            (groundedEntrance
              ? "Already beside the player on the entrance side: " +
                JSON.stringify(
                  location.residents.filter(({ location }) => location === "with player").map(({ name }) => name),
                ) +
                ". Keep their actions and speech on this side even if the player addresses a door or window. Leave unseen reactions offscreen. An adjacent resident can answer in an ordinary voice while staying in their Zone.\n"
              : "") +
            (scene.visitorIntroduction
              ? 'Mark Mari’s first farewell words with choice:"farewell".'
              : [
                  groundedEntrance
                    ? "Narrate from the player’s side. A named performer must already be visible or actually cross."
                    : "",
                  groundedEntrance || adjacentSpeakers.length || crossings.length
                    ? 'At an entrance or with people in another Zone, give surroundings view:"scene" and describe the side where the player stands. With people on another side, anonymous scenery is playback only. Name people doing visible actions. Speech carries within earshot.'
                    : "",
                  visibleSpeakers.length
                    ? "Present speakers: " + JSON.stringify(visibleSpeakers.map(speechHeader))
                    : "",
                  adjacentSpeakers.length
                    ? "Audible one Zone away (cannot see gestures until a crossing): " +
                      JSON.stringify(adjacentSpeakers.map(speechHeader))
                    : "",
                  crossings.length
                    ? "Put the listed number in choice on the visible entry where the actor actually crosses. A return retraces the listed crossing and takes its own entry. Crossing choices [N, actor, Zone ID or null for leaving or returning, destination, any conditions]: " +
                      JSON.stringify(
                        crossings.map((c, i) => [
                          sceneSpeechActions.length + i + 1,
                          c.actorId,
                          c.after ? null : c.to,
                          c.after ? "return" : c.to === null ? "leave Scene" : companyZoneName(c.to),
                          ...(c.trespass ? ["trespass"] : []),
                          ...(c.after ? ["after " + (sceneSpeechActions.length + c.after)] : []),
                        ]),
                      )
                    : "",
                  crossingLimits.length
                    ? "Available Villager places by destination: " + JSON.stringify(crossingLimits)
                    : "",
                  bedrooms.length
                    ? 'Private to each resident; choice:"bedroom" on words sharing their sleeping place: ' +
                      JSON.stringify(bedrooms.map(({ actor, zoneName, venueName }) => [actor, zoneName, venueName]))
                    : "",
                  canOfferAppointment
                    ? "Existing dates can be discussed freely. Supporting NPC plans stay informal."
                    : "",
                  canInviteForVisit
                    ? "Visit choices [choice, speaker ID, Venue ID, Zone ID, Venue name, Zone name, outside hours, any escort limit]: " +
                      JSON.stringify(
                        visitOptions.map((o) => [
                          o.option,
                          o.actorId,
                          o.venueId,
                          o.zoneId,
                          o.name,
                          o.room,
                          !!o.afterHours,
                          ...("escortRequired" in o
                            ? ["escort required"]
                            : "escortAvailable" in o
                              ? ["unescorted only"]
                              : []),
                        ]),
                      ) +
                      '. Add terms:{"escort":true} to admit the player for an escorted visit. Move performs the crossing.'
                    : "",
                  followingBySpeaker.size
                    ? "Company choices [number, decision] by speaker: " +
                      JSON.stringify(followingMenu) +
                      ". A visible gesture may express local agreement. A choice that starts or ends company belongs on the agreement, even for a walk happening now. Company grants no entry permission." +
                      (followingOptions.some((row) => row.helpTrespass)
                        ? ' If the player needs permission and the speaker explicitly agrees to help them trespass, add terms:{"trespass":true} on their words.'
                        : "")
                    : "",
                  blockedExit
                    ? "Move cannot take the player directly out from here with current access." +
                      (knownStep ? " A way toward Entrance goes via " + JSON.stringify(knownStep.name) + "." : "")
                    : "",
                  outingVenues.length
                    ? "Venue company choices in speakers order. When agreeing to go or reaffirming an unsaved plan, attach the destination number as choice. Directions alone need none. " +
                      (hasSavedWalk ? "" : "These speakers have no saved Venue walk. ") +
                      (blockedExit || movementOptions.destinations.some((row) => row.trespassZoneIds.length)
                        ? 'For spoken consent to trespass on the way out add terms:{"trespass":true}. '
                        : "") +
                      (venueMenu.groupLimits
                        ? 'For an immediate Villager group trip use "trip N" within groupLimits. '
                        : "") +
                      JSON.stringify(venueMenu)
                    : "",
                ]
                  .filter(Boolean)
                  .join("\n")) +
            (pendingProposals.length
              ? "\nOpen resident proposals " +
                JSON.stringify(
                  pendingProposals.map((p, i) => [
                    i + 1,
                    p.actor,
                    p.kind,
                    ...("signed" in p && p.signed ? ["already signed"] : []),
                    ...(p.kind === "work"
                      ? [p.venue, p.id]
                      : p.kind === "housing"
                        ? [p.venue, p.person]
                        : [
                            p.meeting ? [p.meeting.activity, p.meeting.time] : (p.subject ?? p.refs[0]),
                            ...(p.kind === "appointment" && !p.canAgree ? ["slot unavailable"] : []),
                          ]),
                    availableProposalAnswers(p),
                  ]),
                ) +
                '. For each proposal discussed, choose one of its listed answers. Attach choice:"proposal N answer" to the resident’s words. Use question or defer for unsettled terms. The player decides for themselves.' +
                (pendingProposals.some((p) => p.kind === "appointment" && p.meeting)
                  ? " To counter an open meeting, use proposal N counter with only the changed activity, date, startMinute, endMinute or destination. Moving its start preserves its duration."
                  : "") +
                (pendingProposals.some((p) => availableProposalAnswers(p).includes("present"))
                  ? " Present offers previously signed terms aloud."
                  : "")
              : ""),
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
        access: fitted.evidenceIds.includes("native-access") ? access : [],
        residence: fitted.evidenceIds.includes("native-housing") ? residence : { homes: [], requests: [] },
        places: fitted.evidenceIds.includes("native-places") ? places : [],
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
    const request: Request = {
      fitted,
      readset: {
        ...readset,
        ...(inputComposition === undefined
          ? {}
          : { source: { ...readset.source, ...sceneCompositionFields(inputComposition) } }),
        ...(scene.visitorIntroduction ? { visitorIntroductionFarewell: 2 as const } : { sceneFollowing: 2 as const }),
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
        ...(npcIntroduction && { localNpcBeats: true as const }),
        normalizedSceneHeaders: 2 as const,
        retainVisibleActions: true as const,
        narrationSpriteTarget: true as const,
        privateRelationshipAudience: true as const,
        authoritativeSceneBeats: true as const,
        orderedSceneBeats: 2 as const,
        ...(!scene.visitorIntroduction
          ? { witnessedSceneNarration: true as const, actorBeatParts: true as const }
          : {}),
        ...(decisionBeats
          ? { decisionBeats: true as const, namedSpeechActions: true as const, lastingRoomBeats: true as const }
          : {}),
        explicitNpcIntroduction: true as const,
        ...(approaches.length ? { npcFirstContact: "approach" as const } : {}),
        ...(tagged && !requestedMemory && readset.repairs.length ? { terminalSceneRepair: true as const } : {}),
        ...(groundedEntrance ? { groundedEntrance: 2 as const } : {}),
        ...(tagged
          ? {
              npcSpeakerNames,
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
        ...(fitted.evidenceIds.includes("native-places") ? { scenePlaceDiscovery: true as const } : {}),
        ...(bedrooms.length ? { bedroomChoices: bedrooms } : {}),
        ...(pendingProposals.length ? { pendingProposals } : {}),
        ...(fitted.evidenceIds.includes("native-access") ? { visibleAccessZones: localVisitZones } : {}),
        ...(sceneSpeechActions.length ? { sceneSpeechActions } : {}),
        ...(outingVenues.length ? { outingVenues: outingVenues.map(({ id }) => id) } : {}),
        ...(canInviteForVisit && fitted.evidenceIds.includes("native-access")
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
        ...(fitted.evidenceIds.includes(agendaContext) && agendaOptions.length ? { agendaOptions } : {}),
        ...(fitted.evidenceIds.includes(agendaContext) && agenda.available
          ? { agendaAvailability: agenda.available }
          : {}),
        ...(fitted.evidenceIds.includes(agendaContext) && agendaVenues.length
          ? {
              agendaVenues: agendaVenues.map(({ id, name, zones }) => ({
                id,
                name,
                zones: zones.map((zone) => zone.id),
                zoneNames: zones.map((zone) => zone.name),
                ...(zones.some((z) => z.speakers.length < residentsWithAgendas.length) && {
                  speakers: zones.map((z) => z.speakers),
                }),
              })),
              ...(tagged ? { indexedAppointmentDestinations: true as const } : {}),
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
    const retained = await venueCheckpoint("writing-request:" + key, async () => request);
    assertRequestIdentity(retained, original, input);
    trace?.("preparation and context fit", performance.now() - started);
    return { ...retained, resolvedModel: await capturedModel(retained, model) };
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
              scene,
              input,
              mode,
              signal,
              trace,
              freshReply,
              rememberFor,
              inputComposition,
            );
        request = prepared;
        if (request.readset.writerBeats !== 5)
          throw conflict("The Scene writer changed before this request was sent. Reopen your draft and send it again.");
        signal?.throwIfAborted();
        await recordLoreUse(request.fitted.lore, `Scene · ${scene.placeName || "Exchange"}`);
        trace?.("model request", 0, `${prepared.resolvedModel.model} (${prepared.resolvedModel.connectionId})`);
        const complete = async () => {
          if (retry) await retry.beforeDispatch();
          return requestCompletion(
            prepared.resolvedModel,
            request,
            signal,
            mode === "greet" && !!scene.visitEvent,
            request.readset.villagerOpening || (mode === "chat" && !retry && !scene.visitorIntroduction)
              ? scene
              : undefined,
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
          badGateway(failure.message + (freshReply ? "" : " Your input and purchased response are retained.")),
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
        readset: request.readset,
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
      ...(freshScene || visitEvent || request.readset.automaticTrespass
        ? {
            beforeSceneDispatch: async () => {
              const current = await readVillageState();
              if (
                freshScene &&
                !request.readset.automaticTrespass &&
                !sceneAudienceMatches(current, freshScene, request.readset, villageNow(current.clock?.advanceMs ?? 0))
              ) {
                throw new VillagesRequestError(
                  409,
                  "The Scene changed. Review who is here and send again.",
                  "SCENE_STALE",
                );
              }
              if (
                (visitEvent || request.readset.automaticTrespass) &&
                (!current.spontaneousEvents ||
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
