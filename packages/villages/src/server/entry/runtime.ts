import type { CapabilityRuntimeHost } from "@marinara-engine/shared";
import { randomUUID } from "node:crypto";
import { createLocalRecall } from "../adapters/models/local-recall.js";
import { prepareIntroductionVisitor } from "../features/world/visitor-introduction.js";
import { activationScope, bindActivationService } from "../adapters/engine/activation-scope.js";
import { villagesAgentConnectionId, villagesAgentImageConnectionId } from "../adapters/engine/agent-config.js";
import {
  findPlayerPersona,
  findVillagerCard,
  listPlayerPersonas,
  listVillagerCards,
  readEffectiveVillagerCard,
  toCatalogEntry,
} from "../adapters/engine/catalog.js";
import { villageEngineJson as villageImageEngineJson } from "../adapters/engine/engine-loopback.js";
import {
  deleteVillageSpriteFile,
  villageEngineBaseUrl,
  villageEngineForm,
  villageEngineJson,
} from "../adapters/engine/engine-transport.js";
import { createGlobalGallery } from "../adapters/engine/global-gallery-service.js";
import { configureGlobalGallery, uploadVillageGalleryImage } from "../adapters/engine/global-gallery.js";
import { decodeVillageImageDataUrl, inspectVillageImage } from "../adapters/engine/image-files.js";
import { loadEngineImageStyleSupport } from "../adapters/engine/image-style-profiles.js";
import { readLoreImageReferences } from "../adapters/engine/lore-image-references.js";
import {
  readStartingLore,
  readVillageImageLore,
  readVillageImageLoreEntries,
  readVillageLore,
} from "../adapters/engine/lorebooks.js";
import {
  configureRuntimeHost,
  VILLAGES_PACKAGE_ID,
  villagesDebugAgentsEnabled,
  villagesDocuments,
  villagesLogger,
  villagesRuntimeEpoch,
} from "../adapters/engine/runtime-host.js";
import { createSpriteFileRemoval } from "../adapters/engine/sprite-file-removal.js";
import {
  readZonePictureReference as readReference,
  type EngineMedia,
} from "../adapters/engine/zone-picture-reference.js";
import { tracksProviderDispatch, villagesLanguageModels } from "../adapters/models/language-models.js";
import { linkApiQuote, readExchangeRate } from "../adapters/models/linkapi-pricing.js";
import { createUsageLedger } from "../adapters/models/usage-ledger-service.js";
import {
  configureUsageLedger,
  inferredPurpose,
  quoteUsageRate,
  readUsageLedger,
  resetUsagePeriod as resetUsageLedgerPeriod,
  saveLinkApiGroup as saveLedgerGroup,
  saveUsageRate as saveLedgerRate,
  usageProcessOwner,
  withUsagePurpose,
} from "../adapters/models/usage-ledger.js";
import { createMetricsContext } from "../adapters/observability/metrics-context-service.js";
import { configureMetricsContext } from "../adapters/observability/metrics-context.js";
import { measurePipeline } from "../adapters/observability/pipeline-metrics.js";
import { createRuntimeDebug } from "../adapters/observability/runtime-debug-service.js";
import { configureRuntimeDebug, readRuntimeDebug, runtimeDebug } from "../adapters/observability/runtime-debug.js";
import { createBackgroundContext } from "../adapters/operations/background-context-service.js";
import { configureBackgroundContext } from "../adapters/operations/background-context.js";
import { createVenueOperationContext } from "../adapters/operations/operation-context-service.js";
import {
  assertVenueOwnership,
  configureVenueOperationContext,
  outsideVenueOperation,
  venueDebugContext,
  venueOperationId,
  venueOperationSignal,
  venueOperationSnapshot,
  venueRefusal,
  venueRequestMetrics,
} from "../adapters/operations/operation-context.js";

import { createDocumentMutator, mutateDocument } from "../adapters/storage/document-store.js";
import { repairGate, withRepairWork } from "../adapters/storage/repair-gate.js";
import { visibleSceneNotices } from "../domain/rules/narration-notices.js";
import { createSceneRepository } from "../adapters/storage/scene-repository.js";
import {
  changeSession,
  clearActivePointer,
  configureSceneRepository,
  readActive,
  readSession,
} from "../adapters/storage/scene-store.js";
import { createSpriteFiles } from "../adapters/storage/sprite-files.js";
import { createVillageRepository } from "../adapters/storage/village-repository.js";
import { configureVillageClock, villageNow } from "../adapters/time/clock-gate.js";
import { createVillageClock } from "../adapters/time/clock-service.js";
import { parseCompactFoundingCompletion } from "../domain/rules/compact-founding-rules.js";

import { createReturnCatchup, existingReturnActivities } from "../features/background/return-catchup-service.js";
import {
  advanceReturnCatchup,
  checkingReturnCatchup,
  configureReturnCatchup,
} from "../features/background/return-catchup.js";
import { createFoundingArtworkSources } from "../features/founding/founding-artwork.js";
import { createCompactFounding } from "../features/founding/founding-compact-service.js";
import { configureCompactFounding, proposeCompactFounding } from "../features/founding/founding-compact.js";
import { createFoundingDrafts } from "../features/founding/founding-drafts-service.js";
import {
  configureFoundingDrafts,
  generateFoundingVenueImage,
  readFoundingImageLore,
  suggestStartingVenues,
} from "../features/founding/founding-drafts.js";
import { createFoundingProgress } from "../features/founding/founding-progress-service.js";
import { configureFoundingProgress, reportFoundingProgress } from "../features/founding/founding-progress.js";
import { createFoundingSetup } from "../features/founding/founding-setup-service.js";
import { configureFoundingSetup } from "../features/founding/founding-setup.js";
import { createFoundingSuggestions } from "../features/founding/founding-suggestions-service.js";
import { configureFoundingSuggestions } from "../features/founding/founding-suggestions.js";
import { createFoundingPreparation } from "../features/founding/preparation-service.js";
import { configureFoundingPreparation, prepareFoundedVillage } from "../features/founding/preparation.js";
import { createVillageBootstrap } from "../features/founding/village-bootstrap-service.js";
import { configureVillageBootstrap, draftVillageVenueDescriptions } from "../features/founding/village-bootstrap.js";
import { createModelCompletions } from "../features/generation/completion-service.js";
import { completeWithRoom, configureModelCompletions } from "../features/generation/model-requests.js";
import { createImageGeneration } from "../features/media/image-generation-service.js";
import {
  configureImageGeneration,
  generateVillageImage,
  resolveVillageImageConnectionId,
  resolveVillageImageEditing,
} from "../features/media/image-generation.js";
import { decodeImageDataUrl } from "../features/media/location-image-codec.js";
import { createLocationImages } from "../features/media/location-image-service.js";
import { configureLocationImages } from "../features/media/location-image.js";
import { createSpriteImageDecoder } from "../features/media/sprite-image-codec.js";
import { createSpriteManager } from "../features/media/sprite-manager-service.js";
import { configureSpriteManager } from "../features/media/sprite-manager.js";
import { createSpriteSetup } from "../features/media/sprite-setup-service.js";
import { configureSpriteSetup, preparedSpriteManager, spriteSetup } from "../features/media/sprite-setup.js";
import { createTownMapImage } from "../features/media/town-map-image-service.js";
import { configureTownMapImage, generateVillageTownMap } from "../features/media/town-map-image.js";
import { createTownMapReview } from "../features/media/town-map-review-service.js";
import { configureTownMapReview, prepareVillageMap } from "../features/media/town-map-review.js";
import { createNarrative } from "../features/narrative/narrative-service.js";

import { createRepairService } from "../features/repair/repair-service.js";
import { createDepartureRecovery } from "../features/repair/departure-recovery.js";
import { configureRepairs } from "../features/repair/repair.js";
import {
  configureRetainedStorageCleanup,
  createRetainedStorageCleanup,
} from "../features/repair/retained-storage-cleanup.js";

import { createRelationships } from "../features/residents/relationship-service.js";

import { configureRelationships } from "../features/residents/relationships.js";
import { createResidentAgendas } from "../features/residents/resident-agenda-service.js";
import { createWeeklyAgenda } from "../features/residents/weekly-agenda-service.js";
import {
  queuePendingAgendas,
  configureResidentAgendas,
  queueVillagerAgenda,
  readFoundingResidentContext,
  rollActiveAgendas,
} from "../features/residents/resident-agendas.js";
import { createResidentCards } from "../features/residents/resident-card-service.js";
import { configureResidentCards } from "../features/residents/resident-cards.js";
import { createResidentPlanning } from "../features/residents/resident-planning-service.js";
import { createResidentRoster } from "../features/residents/resident-roster-service.js";
import { configureResidentRoster } from "../features/residents/resident-roster.js";
import { createResidentSignatures } from "../features/residents/resident-signature-service.js";
import { configureResidentSignatures } from "../features/residents/resident-signature.js";
import { imageProcessingAvailable } from "../adapters/engine/image-codec.js";
import { prepareSignatureImage } from "../features/residents/signature-image.js";
import { createSocialMail } from "../features/residents/social-mail-service.js";
import { configureSocialMail } from "../features/residents/social-mail.js";
import { createStartingTies } from "../features/residents/starting-ties-service.js";
import { configureWishes, createWishes, queueFoundingWish } from "../features/residents/wishes/service.js";
import { createSceneArchive } from "../features/scenes/archive-service.js";
import { configureSceneArchive, listVenueVisits } from "../features/scenes/archive.js";
import { createSceneChanges } from "../features/scenes/changes-service.js";
import { configureSceneChanges, replaySceneChanges } from "../features/scenes/changes.js";
import { createSceneCommands } from "../features/scenes/command-service.js";
import { generatePlace } from "../features/places/services.js";
import { createSceneRetry } from "../features/scenes/retry-service.js";
import { createLiveScenes } from "../features/scenes/live-session-service.js";
import {
  activeVenueSession,
  canGenerateZonePicture,
  configureLiveScenes,
  refreshZoneParticipants,
  requireLiveVenueSession,
} from "../features/scenes/live-session.js";
import { createSceneProgress } from "../features/scenes/progress-service.js";
import { configureSceneProgress, processSavedExchange, abandonSavedExchange } from "../features/scenes/progress.js";
import { createSceneQueryService } from "../features/scenes/scene-query-service.js";
import { createSceneRetirement } from "../features/scenes/scene-retirement-service.js";
import { createSceneTerminalStore } from "../features/scenes/scene-terminal.js";
import { createSceneWork } from "../features/scenes/scene-work-service.js";
import { configureSceneWork, sceneWork } from "../features/scenes/scene-work.js";
import { configureSceneQueries, sceneQueries } from "../features/scenes/services.js";
import { configureSceneCommands, settleReturnScene } from "../features/scenes/venue-session.js";
import { createSceneWriting } from "../features/scenes/writing-service.js";
import { configureSceneWriting, generate } from "../features/scenes/writing.js";
import { createConnectionSettings } from "../features/settings/connection-service.js";
import {
  configureConnectionSettings,
  readVillageConnectionSettings,
  validateVillageSetupConnections,
  villagesConnectionIdFor,
  villagesImageConnectionChoice,
} from "../features/settings/connections.js";
import { configureVillageWriting } from "../features/settings/narration-settings.js";
import { createPersonaCache } from "../features/settings/persona-cache-service.js";
import { configurePersonaCache } from "../features/settings/persona-cache.js";
import { createPersonaQueries } from "../features/settings/persona-service.js";
import { configurePersonaQueries, readLinkedPersona } from "../features/settings/personas.js";
import { createUsageMeter } from "../features/settings/usage-meter-service.js";
import { configureUsageMeter } from "../features/settings/usage-meter.js";
import { createUsagePreview } from "../features/settings/usage-preview-service.js";
import { configureUsagePreview } from "../features/settings/usage-preview.js";
import { createVillageSettings } from "../features/settings/village-settings-service.js";
import { configureVillageSettings } from "../features/settings/village-settings.js";
import { createVillageWriting } from "../features/settings/writing-settings-service.js";
import { createResidences } from "../features/venues/residence-service.js";
import { completeVillageResidence, configureResidences } from "../features/venues/residences.js";
import { assertVenueImageAccess, configureVenueCommands, setVillageVenueImage } from "../features/venues/services.js";
import { createVenueCommands } from "../features/venues/venue-service.js";
import { createVillageSnapshot } from "../features/world/snapshot-service.js";
import { buildVillageSnapshot, configureVillageSnapshot } from "../features/world/snapshot.js";
import { settleTripsForAttendance } from "../features/world/visitor-trips.js";
import { createWorldCoordination } from "../features/world/village-service.js";
import { createVillageStateService } from "../features/world/village-state-service.js";
import {
  configureVillageStateService,
  mutateVillageMemoryState,
  mutateVillageState,
  peekVillageAuthority,
  readVillageAuthority,
  readVillageMemoryState,
  readVillageSnapshot,
  readVillageState,
  withVillageSceneAcceptance,
} from "../features/world/village-store.js";
import { configureWorldCoordination, reconcileVillage } from "../features/world/village.js";

import { createBackgroundWork } from "../jobs/background-service.js";
import {
  backgroundJobSnapshot,
  prepareResidentPlanningSlot,
  backgroundWorkSummaries,
  configureBackgroundWork,
  decidingAutomaticRetry,
  hasVillagePresence,
  pendingStartingHistoryInputs,
  previewBackgroundJobs,
  queueBackgroundJob,
  retireBackgroundResident,
  retryBackgroundJob,
  settleBackgroundWork,
} from "../jobs/background-work.js";
import {
  configurePrivateSpacePreparation,
  preparePrivateSpaces,
  privatePreparationRooms,
} from "../jobs/private-space-preparation.js";
import { createPrivateSpacePreparation } from "../jobs/private-space-service.js";
import { configureTownMapGeneration, generatedMapLore } from "../jobs/town-map-generation.js";
import { createTownMapGeneration } from "../jobs/town-map-service.js";
import { createVenueCoordinator } from "../jobs/venue-coordinator-service.js";
import {
  returnSceneDraft,
  cancelVenueOperation,
  configureVenueCoordinator,
  coordinatedCompletion,
  coordinateVenue,
  hasVenueOperation,
  recoverVenueOperations,
  rejectVenueCompletion,
  venueCheckpoint,
  venueSavedCheckpoint,
} from "../jobs/venue-coordinator.js";
import { requestVillageRefresh } from "../jobs/village-refresh-scheduler.js";
import { backendWorkFor } from "./backend-work.js";

// A process identity preserves the existing saved-attempt recovery policy.
const signatureProcessOwner = randomUUID();

/** Connect an application without starting jobs; activation owns the returned release. */
function connectVillagesRuntime(next: CapabilityRuntimeHost, backendIdentity?: object, media?: EngineMedia) {
  const readZonePictureReference = (image: Parameters<typeof readReference>[0]) => readReference(image, media);
  const backendWork = backendWorkFor(backendIdentity ?? next.persistence?.documents);
  const releaseMetrics = configureMetricsContext(createMetricsContext());
  const release = configureRuntimeHost(next, backendWork.repairAdmission);
  const releasePersonas = configurePersonaQueries(createPersonaQueries({ findPlayerPersona, listPlayerPersonas }));
  const releaseGallery = configureGlobalGallery(createGlobalGallery({ villageEngineJson, villageEngineForm }));
  const background = createBackgroundContext();
  const releaseBackgroundContext = configureBackgroundContext(background);
  const operations = createVenueOperationContext(villagesLogger);
  const releaseOperations = configureVenueOperationContext(operations);
  const sceneRepository = createSceneRepository({
    villagesDocuments,
    mutateDocument: createDocumentMutator(villagesDocuments),
    onPlaybackReleased: (id) => scheduleRetirement(id),
  });
  const sceneTerminals = createSceneTerminalStore({
    villagesDocuments,
    mutateDocument: createDocumentMutator(villagesDocuments),
  });
  const retirementOwner = activationScope();
  const logRetirementFailure = (message: string, error: unknown) => {
    if (retirementOwner?.active === false) return;
    try {
      villagesLogger().warn("[villages] %s: %s", message, String(error));
    } catch {
      /* The activation may have closed. */
    }
  };
  const retirement = bindActivationService(
    createSceneRetirement({
      villagesDocuments,
      readActive,
      readVillageState: () => villageRepository.readAuthority({ memories: true }),
      hasVenueOperation,
      saveTerminal: sceneTerminals.save,
      withRepairWork,
      withSceneWork: backendWork.sceneFence.run,
      withLateResponseWork: backendWork.lateResponseFence.run,
      onFailure: (id, error) => logRetirementFailure(`Scene cleanup deferred ${id}`, error),
    }),
  );
  const scheduleRetirement = (id: string) =>
    backendWork.sceneFence.defer(() => {
      if (retirementOwner?.active === false) return;
      void retirement.retire(id).catch((error) => logRetirementFailure(`Scene cleanup deferred ${id}`, error));
    });
  const scheduleRetirementScan = () =>
    backendWork.sceneFence.defer(() => {
      if (retirementOwner?.active === false) return;
      void retirement.retireSettled().catch((error) => logRetirementFailure("Scene cleanup scan deferred", error));
    });
  const releaseSceneRepository = configureSceneRepository(sceneRepository);
  const releaseUsage = configureUsageLedger(
    createUsageLedger({
      owner: usageProcessOwner,
      villagesDocuments,
      villagesLogger,
      villageEngineJson,
      backgroundCalls: background.backgroundCalls,
      venueDebugContext: operations.venueDebugContext,
      linkApiQuote,
      readExchangeRate,
    }),
  );
  const releaseUsageMeter = configureUsageMeter(
    createUsageMeter({
      readUsageLedger,
      quoteUsageRate,
      villagesConnectionIdFor,
      resetLedger: resetUsageLedgerPeriod,
      saveRate: saveLedgerRate,
      saveGroup: saveLedgerGroup,
      previewBackgroundJobs,
    }),
  );
  const releaseUsagePreview = configureUsagePreview(
    createUsagePreview({
      readVillageAuthority: (options) => villageRepository.readAuthority(options),
      villagesLanguageModels,
      quoteUsageRate,
      previewBackgroundJobs,
      villagesConnectionIdFor,
      villagesImageConnectionChoice,
    }),
  );
  const releaseDebug = configureRuntimeDebug(
    createRuntimeDebug({
      villagesDebugAgentsEnabled,
      villagesDocuments,
      villagesLogger,
      venueDebugContext,
      mutateDocument: createDocumentMutator(villagesDocuments),
    }),
  );
  const completionOwner = activationScope();
  const releaseCompletions = configureModelCompletions(
    createModelCompletions({
      mutateDocument: createDocumentMutator(villagesDocuments),
      readRuntimeDebug,
      runtimeDebug,
      backgroundCalls: background.backgroundCalls,
      coordinatedCompletion,
      withUsagePurpose,
      inferredPurpose,
      villagesLogger,
      bindCallback: (callback) => (completionOwner ? completionOwner.bind(callback) : callback),
    }),
  );
  const releaseConnections = configureConnectionSettings(
    createConnectionSettings({
      VILLAGES_PACKAGE_ID,
      villagesDocuments,
      mutateDocument: createDocumentMutator(villagesDocuments),
      villageEngineJson,
      villagesAgentConnectionId,
      villagesAgentImageConnectionId,
    }),
  );
  const releaseImageGeneration = configureImageGeneration(
    createImageGeneration({
      villageEngineJson: villageImageEngineJson,
      loadEngineImageStyleSupport,
      villagesImageConnectionChoice,
      decodeVillageImageDataUrl,
      readLoreImageReferences,
    }),
  );
  const releaseMapImages = configureTownMapImage(
    createTownMapImage({ readVillageImageLoreEntries, generateVillageImage, inspectVillageImage }),
  );
  const releaseCompactFounding = configureCompactFounding(
    createCompactFounding({
      villagesLanguageModels,
      villagesConnectionIdFor,
      completeWithRoom,
      villagesDebugAgentsEnabled,
      villagesLogger,
    }),
  );
  const releaseBootstrapRecipes = configureVillageBootstrap(
    createVillageBootstrap({
      villagesLanguageModels,
      villagesConnectionIdFor,
      completeWithRoom,
    }),
  );
  const releaseFoundingDrafts = configureFoundingDrafts(
    createFoundingDrafts({
      resolveVillageImageEditing,
      readZonePictureReference,
      artworkSources: createFoundingArtworkSources(villagesDocuments, createDocumentMutator(villagesDocuments)),
      findVillagerCard,
      readLinkedPersona,
      readVillageLore,
      readVillageImageLore,
      villagesLanguageModels,
      villagesConnectionIdFor,
      completeWithRoom,
      generateVillageImage,
      uploadVillageGalleryImage,
      decodeVillageImageDataUrl,
    }),
  );
  const releaseSceneWork = configureSceneWork(createSceneWork(backendWork.navigation));
  const startingTies = createStartingTies({
    serializeAdmission: backendWork.startingAdmission.serializeNavigation,
    readStartingLore,
    pendingStartingHistoryInputs,
    readVillageState: readVillageMemoryState,
    mutateVillageState: mutateVillageMemoryState,
    queueBackgroundJob,
    settleBackgroundWork,
    villagesLanguageModels,
    villagesConnectionIdFor,
    completeWithRoom,
  });
  const rankRecall = createLocalRecall(async () => (next.embeddingsFor ? next.embeddingsFor(null) : next.embeddings));
  const personalMail = createSocialMail({
    rankRecall,
    withWork: withRepairWork,
    withVillageSceneAcceptance,
    readVillageSnapshot,
    mutateVillageState: mutateVillageMemoryState,
    queueBackgroundJob,
    retryBackgroundJob,
    backgroundWorkSummaries,
    villagesLanguageModels,
    villagesConnectionIdFor,
    completeWithRoom,
  });
  const releasePersonalMail = configureSocialMail(personalMail);
  const releaseRelationshipViews = configureRelationships(
    createRelationships({
      readVillageState: readVillageMemoryState,
      now: villageNow,
      chooseStartingLore: startingTies.chooseLore,
      clarifyStartingTies: startingTies.clarify,
      backgroundWorkSummaries,
    }),
  );
  const villageRepository = createVillageRepository(villagesDocuments, (message) => villagesLogger().warn(message));
  const withReturnAdmission = backendWork.returnAdmission.serializeNavigation;
  const withFreshSceneAdmission = <T>(work: () => Promise<T>): Promise<T> =>
    withReturnAdmission(async () => {
      const status = (await villageRepository.readAuthority()).returnCatchup?.batch?.status;
      if (status && !["completed", "cancelled"].includes(status))
        throw operations.venueRefusal("SCENE_BUSY", "Village catch-up must finish before starting a Scene action.");
      return work();
    });
  const releaseClock = configureVillageClock(createVillageClock(villageRepository));
  const releaseVillageState = configureVillageStateService(createVillageStateService(villageRepository));
  const releaseFoundingProgress = configureFoundingProgress(
    createFoundingProgress({ readVillageState, mutateVillageState }),
  );
  const wishService = createWishes({
    readVillageState,
    mutateVillageState: mutateVillageMemoryState,
    queueBackgroundJob,
    villagesLanguageModels,
    villagesConnectionIdFor,
    completeWithRoom,
  });
  const releaseWishes = configureWishes(wishService);
  const releaseLiveScenes = configureLiveScenes(
    createLiveScenes({
      async releaseFailedDraft(scene) {
        const operation = scene.operation!;
        const turn = scene.submissions.find((entry) => entry.id === operation.id);
        if (turn?.acceptance.status === "held") {
          if (
            !turn.narration ||
            turn.replyCommit ||
            turn.episodeId ||
            turn.replyLineIds?.length ||
            turn.narration.readset.source.operationId !== operation.id ||
            Object.keys(operation.checkpointClaims ?? {}).length ||
            Object.values(operation.attempts).some(
              (attempt) => attempt.status === "dispatching" || attempt.status === "interrupted",
            )
          )
            return;
          if ((await abandonSavedExchange(scene, operation.id)) !== "abandoned") return;
          scene = await readSession(scene.id);
          if (scene.operation?.token !== operation.token) return;
        }
        await returnSceneDraft(scene);
      },
      activityChanged: requestVillageRefresh,
      readActive,
      readSession,
      changeSession,
      clearActivePointer,
      hasVenueOperation,
      withSceneWork: backendWork.sceneFence.run,
      withIdleSceneWork: (id, work) =>
        backendWork.sceneFence.isBusy(id) ? Promise.resolve() : backendWork.sceneFence.run(id, work),
      initializeCharacterSprites: (scope, character) => spriteSetup().initializeCharacter(scope, character),
      settleVisitorAttendance: (state, at) => settleTripsForAttendance(state, at, mutateVillageMemoryState),
      readVillageState: readVillageMemoryState,
      mutateVillageState: mutateVillageMemoryState,
    }),
  );

  const releaseSceneWriting = configureSceneWriting(
    createSceneWriting({
      rankRecall,
      venueCheckpoint,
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
      readVillageState: readVillageMemoryState,
    }),
  );
  const sceneRetry = createSceneRetry({
    documents: villagesDocuments,
    repository: villageRepository,
    gate: repairGate(),
    readActive,
    readSession,
    changeSession,
    requireLiveVenueSession,
    generate,
    coordinateVenue,
    cancelVenueOperation,
    assertVenueOwnership,
    venueOperationSignal,
    venueRequestMetrics,
  });
  const releaseSceneCommands = configureSceneCommands(
    createSceneCommands({
      activityChanged: requestVillageRefresh,
      preparePlace: generatePlace,
      retry: sceneRetry,
      prepareIntroductionVisitor: (state, at) =>
        prepareIntroductionVisitor(state, at, mutateVillageMemoryState, (id) => spriteSetup().automaticManager(id)),
      queueStartingTies: startingTies.queue,
      selectActiveScene: sceneRepository.selectActiveScene,
      withSceneWork: backendWork.sceneFence.run,
      generate,
      loadPrivateSpaceImages: () => import("../features/media/location-image.js"),
      processSavedExchange,
      abandonSavedExchange,
      activeVenueSession,
      requireLiveVenueSession,
      refreshZoneParticipants,
      activationScope,
      sceneWork,
      villagesDebugAgentsEnabled,
      villagesDocuments,
      villagesLogger,
      runtimeDebug,
      assertVenueOwnership,
      outsideVenueOperation,
      venueOperationId,
      venueOperationSignal,
      venueOperationSnapshot,
      venueRefusal,
      venueRequestMetrics,
      mutateDocument,
      changeSession,
      clearActivePointer,
      readActive,
      readSession,
      cancelVenueOperation,
      coordinateVenue,
      hasVenueOperation,
      recoverVenueOperations,
      withFreshSceneAdmission,
      sceneWorkBusy: backendWork.sceneFence.isBusy,
      rollActiveAgendas,
      withVillageSceneAcceptance,
      settleVisitorAttendance: (state, at) => settleTripsForAttendance(state, at, mutateVillageMemoryState),
      mutateVillageState: mutateVillageMemoryState,
      readVillageState: readVillageMemoryState,
    }),
  );
  const releaseSceneProgress = configureSceneProgress(
    createSceneProgress({
      withSceneWork: backendWork.sceneFence.run,
      onSettled: scheduleRetirement,
      onRecoveryFinished: scheduleRetirementScan,
      assertVenueOwnership: operations.assertVenueOwnership,
      readSession,
      withCommittedVillageAuthority: (work) =>
        withRepairWork(() =>
          villageRepository.withAuthorityLock(async () =>
            work(await villageRepository.readAuthority({ memories: true })),
          ),
        ),
      mutateVillageState: mutateVillageMemoryState,
      changeSession,
      measurePipeline,
      sceneQueries,
      villagesLogger,
    }),
  );
  const releaseSceneChanges = configureSceneChanges(
    createSceneChanges({
      withSceneWork: backendWork.sceneFence.run,
      readSession,
      readVillageState: (options) => villageRepository.readAuthority(options),
      mutateVillageState: mutateVillageMemoryState,
      processSavedExchange,
      readTerminal: sceneTerminals.read,
    }),
  );
  const releaseSceneArchive = configureSceneArchive(
    createSceneArchive({
      villagesDocuments,
      readActive,
    }),
  );
  const releaseQueries = configureSceneQueries({
    withSceneDecision: (id, operation) =>
      sceneWork().serializeNavigation(async () => {
        // Refresh can settle an arrival under the Scene fence. Finish it before taking the decision lock.
        await requireLiveVenueSession(id);
        return backendWork.sceneFence.run(id, () =>
          withFreshSceneAdmission(async () => operation(await readSession(id))),
        );
      }),
    withSceneNavigation: (operation) => sceneWork().serializeNavigation(operation),
    ...createSceneQueryService({
      retryTarget: sceneRetry.target,
      readSession,
      readVillageState,
      villagesDocuments,
    }),
    activeVenueSession,
    listVenueVisits,
    processSavedExchange,
  });
  const releaseVillageSnapshot = configureVillageSnapshot(
    createVillageSnapshot({
      mutateVillageState: mutateVillageMemoryState,
      readVillageState,
      listVillagerCards,
      rollActiveAgendas,
      sceneQueries,
      backgroundWorkSummaries,
      privatePreparationRooms,
    }),
  );
  const weeklyAgenda = createWeeklyAgenda({
    mutateVillageState,
    job: backgroundJobSnapshot,
    queue: queueBackgroundJob,
    models: villagesLanguageModels,
    connection: villagesConnectionIdFor,
    complete: completeWithRoom,
    now: villageNow,
    readVillageLore,
    readVillageState,
  });
  const residentAgendas = createResidentAgendas({
    readVillageState,
    mutateVillageState,
    reportFoundingProgress,
    readEffectiveVillagerCard,
    readVillageLore,
    queueBackgroundJob,
    backgroundJobSnapshot,
    backgroundWorkSummaries,
    parseCompactFoundingCompletion,
    proposeCompactFounding,
    weeklyAgenda,
  });
  const releaseResidentAgendas = configureResidentAgendas(residentAgendas);
  const residences = createResidences({ mutateVillageState, buildVillageSnapshot });
  const releaseResidences = configureResidences(residences);
  const releasePersonaCache = configurePersonaCache(
    createPersonaCache({ readVillageState, mutateVillageState, findPlayerPersona }),
  );
  const releaseResidentCards = configureResidentCards(
    createResidentCards({
      readVillageState,
      mutateVillageState,
      buildVillageSnapshot,
      listVillagerCards,
      findVillagerCard,
      toCatalogEntry,
    }),
  );
  const releaseResidentRoster = configureResidentRoster(
    createResidentRoster({
      preparedSpriteManager,
      automaticSprites: (id) => spriteSetup().automaticManager(id),
      readVillageState,
      mutateVillageState: mutateVillageMemoryState,
      findVillagerCard,
      queueVillagerAgenda,
      queueStartingTies: startingTies.queue,
      retireBackgroundResident,
    }),
  );
  const releaseTownMapReview = configureTownMapReview(
    createTownMapReview({
      generatedMapLore,
      readVillageState,
      mutateVillageState,
      buildVillageSnapshot,
      inspectVillageImage,
      uploadVillageGalleryImage,
    }),
  );
  const spriteManagerService = createSpriteManager({
    readVillageState,
    mutateVillageState,
    buildVillageSnapshot,
    decodeSpriteImage: createSpriteImageDecoder(inspectVillageImage),
    villageEngineJson,
    readSpriteFile: (url) => fetch(villageEngineBaseUrl() + url),
    saveSpriteFile: createSpriteFiles(villagesDocuments()),
    writes: backendWork.spriteWrites,
  });
  const releaseSprites = configureSpriteManager(spriteManagerService);
  const releaseSpriteSetup = configureSpriteSetup(
    createSpriteSetup({
      villagesDocuments,
      mutateDocument,
      villageEngineJson,
      writes: backendWork.spriteWrites,
      readVillageState,
      mutateVillageState,
    }),
  );
  const releaseSignatures = configureResidentSignatures(
    createResidentSignatures({
      owner: signatureProcessOwner,
      imageProcessingAvailable,
      tasks: backendWork.signatureTasks,
      villagesDocuments,
      villagesRuntimeEpoch,
      readVillageAuthority,
      mutateVillageState,
      resolveVillageImageConnectionId,
      generateVillageImage,
      prepareSignatureImage,
      uploadVillageGalleryImage,
    }),
  );
  const releaseFoundingSetup = configureFoundingSetup(
    createFoundingSetup({
      readFoundingImageLore,
      peekVillageAuthority,
      preparedSpriteManager,
      automaticSprites: (id) => spriteSetup().automaticManager(id),
      readVillageState,
      mutateVillageState: mutateVillageMemoryState,
      buildVillageSnapshot,
      prepareVillageMap,
      readVillageConnectionSettings,
      validateVillageSetupConnections,
      readLinkedPersona,
      listVillagerCards,
      prepareFoundedVillage,
      queueMicrotask,
      readVillageLore,
      draftVillageVenueDescriptions,
    }),
  );
  const releaseWritingSettings = configureVillageWriting(
    createVillageWriting({ readVillageState, mutateVillageState }),
  );
  const releaseSettings = configureVillageSettings(
    createVillageSettings({
      activityChanged: requestVillageRefresh,
      mutateVillageState,
      buildVillageSnapshot,
      readLinkedPersona,
    }),
  );
  const releaseVenueCommands = configureVenueCommands(
    createVenueCommands({
      readVillageState,
      mutateVillageState,
      buildVillageSnapshot,
      sceneQueries,
      withSceneNavigation: (operation) => sceneWork().serializeNavigation(operation),
    }),
  );
  const releaseLocationImages = configureLocationImages(
    createLocationImages({
      canGenerateZonePicture,
      resolveVillageImageEditing,
      resolveVillageImageConnectionId,
      readZonePictureReference,
      buildVillageSnapshot,
      readVillageState: readVillageMemoryState,
      mutateVillageState: mutateVillageMemoryState,
      assertVenueImageAccess,
      setVillageVenueImage,
      readVillageImageLore,
      generateVillageImage,
      uploadVillageGalleryImage,
      decodeImageDataUrl,
      villagesLogger,
    }),
  );
  const releaseFoundingSuggestions = configureFoundingSuggestions(
    createFoundingSuggestions({
      villagesDocuments,
      mutateDocument: createDocumentMutator(villagesDocuments),
      suggestStartingVenues,
      generateFoundingVenueImage,
      villagesLogger,
    }),
  );
  const releaseTownMap = configureTownMapGeneration(
    createTownMapGeneration({
      villagesDocuments,
      mutateDocument: createDocumentMutator(villagesDocuments),
      generateVillageTownMap,
      villagesLogger,
    }),
  );
  const releaseCoordinator = configureVenueCoordinator(
    createVenueCoordinator({
      withSceneWork: backendWork.sceneFence.run,
      withFreshSceneAdmission,
      sceneWorkBusy: backendWork.sceneFence.isBusy,
      withLateResponseWork: backendWork.lateResponseFence.run,
      withRepairWork,
      onSettled: scheduleRetirement,
      operations,
      villagesDocuments,
      villagesLogger,
      runtimeDebug,
      readTerminal: async (id) => {
        const receipt = await sceneTerminals.read(id);
        if (!receipt) return null;
        const state = await readVillageAuthority({
          memories: receipt.recordEvents.some((event) => event.kind === "wish"),
        });
        if (receipt.villageSeed !== state.seed) return null;
        return {
          ...receipt,
          recordEvents: visibleSceneNotices(state, [
            ...new Map(receipt.recordEvents.map((event) => [event.id, event])).values(),
          ]),
        };
      },
    }),
  );
  const residentPlanning = createResidentPlanning({
    activeVenueSession,
    afterCatchup: advanceReturnCatchup,
    afterCatchupFailure: advanceReturnCatchup,
    readVillageState,
    mutateVillageState,
    withSceneNavigation: (work) => sceneWork().serializeNavigation(work),
    attendanceScene: async () => readReturnScene(),
    readEffectiveVillagerCard,
    queueBackgroundJob,
    prepareResidentPlanningSlot,
    backgroundJobSnapshot,
    villagesLanguageModels,
    villagesConnectionIdFor,
    completeWithRoom,
  });
  const narrative = createNarrative({
    activeVenueSession,
    read: readVillageAuthority,
    mutate: (update) => villageRepository.mutateAuthority(update),
    socialSnapshot: () => readVillageSnapshot({ memories: true }),
    resident: residentPlanning.reconcile,
    queue: queueBackgroundJob,
    job: backgroundJobSnapshot,
    models: villagesLanguageModels,
    connection: villagesConnectionIdFor,
    complete: completeWithRoom,
    now: villageNow,
    afterCatchup: advanceReturnCatchup,
  });
  const readReturnScene = async () => {
    const pointer = await readActive();
    return pointer.sessionId ? readSession(pointer.sessionId) : null;
  };
  const returnSceneStillSettled = async (scene: Awaited<ReturnType<typeof readReturnScene>>) => {
    const pointer = await readActive();
    if (pointer.settlingSourceId || (pointer.sessionId || undefined) !== scene?.id) return false;
    if (!scene) return true;
    const latest = await readSession(scene.id);
    return (
      latest.sceneRevision === scene.sceneRevision &&
      latest.changeSequence === scene.changeSequence &&
      latest.operation?.token === scene.operation?.token &&
      latest.operation?.status === scene.operation?.status &&
      !latest.submissions.some((turn) => turn.acceptance.status === "pending") &&
      !backendWork.sceneFence.isBusy(scene.id)
    );
  };
  const worldCoordination = createWorldCoordination({
    existingReturnActivities: (state, at) =>
      existingReturnActivities(state, { world: state }, at, backgroundJobSnapshot),
    withClockReturn: async (work, { settleScene = true } = {}) => {
      if (settleScene && !(await settleReturnScene()))
        throw operations.venueRefusal("SCENE_BUSY", "The saved Scene is still settling.");
      const scene = await readReturnScene();
      return withReturnAdmission(async () => {
        if (!settleScene && scene)
          throw operations.venueRefusal("SCENE_BUSY", "End the active Scene before returning to real time.");
        if (!settleScene && checkingReturnCatchup())
          throw operations.venueRefusal("SCENE_BUSY", "Wait for the Village to finish checking your return.");
        if (
          !(await returnSceneStillSettled(scene)) ||
          (scene?.operation && scene.operation.status !== "complete") ||
          scene?.submissions.some((turn) => turn.acceptance.status === "pending") ||
          scene?.pendingAccessClaim ||
          (scene?.arrival && !scene.arrival.settled)
        )
          throw operations.venueRefusal("SCENE_BUSY", "The saved Scene is still settling.");
        return work(scene);
      });
    },
    // Memory pages/evidence depend only on saved knowledge; reading them must not
    // observe/write the clock or decode the same large authority record twice.
    readVillageAuthority: (options) => villageRepository.readAuthority({ ...options, memories: true }),
    // Manual history edits preserve current mechanics and do not reconcile the world.
    mutateMemoryAuthority: (update) => villageRepository.mutateAuthority(update, { memories: true }),
    simulationPending: async () =>
      (await backgroundWorkSummaries(true)).some(
        (row) => row.simulation && !["completed", "obsolete"].includes(row.status),
      ),
    reconcileNarrative: narrative.reconcile,
    reconcileWeeklyAgenda: weeklyAgenda.reconcile,
    settleResidentAttendance: residentPlanning.settleAttendance,
    readVillageState,
    mutateVillageState,
    buildVillageSnapshot,
    villagesLogger,
    outsideVenueOperation: operations.outsideVenueOperation,
    completeVillageResidence,
    queuePendingAgendas,
    preparePrivateSpaces,
    rollActiveAgendas,
  });
  const releaseWorldCoordination = configureWorldCoordination(worldCoordination);
  const repair = createRepairService({
    gate: repairGate(),
    repository: villageRepository,
    replaySaved: replaySceneChanges,
  });
  const releaseRepairs = configureRepairs(repair);
  const departureRecovery = createDepartureRecovery(repairGate(), repair.recoverDeparture, (error) =>
    runtimeDebug("automatic departure recovery failed", { error: String(error) }),
  );
  const retainedCleanup = createRetainedStorageCleanup(
    repairGate(),
    (error) => runtimeDebug("retained storage cleanup deferred", { error: String(error) }),
    createSpriteFileRemoval({
      list: villageEngineJson,
      read: (url) => fetch(villageEngineBaseUrl() + url),
      remove: deleteVillageSpriteFile,
    }),
  );
  const releaseRetainedCleanup = configureRetainedStorageCleanup(retainedCleanup);
  const releaseBackground = configureBackgroundWork(
    createBackgroundWork({
      withRepairWork,
      withCurrentJobWrite: (work) => withRepairWork(() => villageRepository.withAuthorityLock(work)),
      activityChanged: requestVillageRefresh,
      readVillageAuthority: (options) => villageRepository.readAuthority(options),
      mutateVillageAuthority: (update, options) => villageRepository.mutateAuthority(update, options),
      villagesDocuments,
      villagesLogger,
      readVillageState,
      mutateVillageState: mutateVillageMemoryState,
      withUsagePurpose,
      measurePipeline,
      runtimeDebug,
      backgroundCalls: background.backgroundCalls,
      tracksProviderDispatch,
      handlers: [
        ["starting-ties", startingTies.handler],
        // Read historical receipts without admitting new work.
        [
          "schedule-influence",
          {
            valid: () => false,
            generate: async () => {
              throw new Error("Schedule influence was retired.");
            },
            apply: () => {},
          },
        ],
        ["wish", wishService.handler],
        ["personal-mail", personalMail.handler],
        ["agenda", bindActivationService(residentAgendas.agendaBackgroundHandler)],
        ["weekly-agenda", bindActivationService(residentAgendas.weeklyAgendaBackgroundHandler)],
        ["resident-planning", bindActivationService(residentPlanning.handler)],
        ["world-development", bindActivationService(narrative.handler)],
      ],
    }),
  );
  const returnCatchup = createReturnCatchup({
    readAuthority: () => villageRepository.readAuthority({ memories: true }),
    mutateAuthority: (update) => villageRepository.mutateAuthority(update, { memories: true }),
    activityChanged: requestVillageRefresh,
    readSnapshot: readVillageSnapshot,
    mutate: mutateVillageMemoryState,
    queue: (batchId, opportunity, capture) =>
      opportunity.kind === "world"
        ? narrative.queueReturnOpportunity(batchId, opportunity, capture)
        : residentPlanning.queueReturnOpportunity(batchId, opportunity, capture),
    job: backgroundJobSnapshot,
    decidingAutomaticRetry,
    retryJob: retryBackgroundJob,
    afterSettle: () => reconcileVillage(),
    settleScene: settleReturnScene,
    withReturnAdmission,
    stillSettled: returnSceneStillSettled,
    queueStartingHistory: startingTies.queue,
    readScene: readReturnScene,
    recoverDeparture: departureRecovery.request,

    hasPresence: hasVillagePresence,
    now: villageNow,
  });
  const releaseReturnCatchup = configureReturnCatchup(returnCatchup);
  const releasePrivateSpaces = configurePrivateSpacePreparation(
    createPrivateSpacePreparation({
      mutateDocument,
      readVillageLore,
      villagesLogger,
      villagesLanguageModels,
      reportFoundingProgress,
      completeWithRoom,
      villagesConnectionIdFor,
      mutateVillageState,
      readVillageState,
    }),
  );
  const releaseFounding = configureFoundingPreparation(
    createFoundingPreparation({
      backgroundJobSnapshot,
      readFoundingResidentContext,
      queueFoundingWish,
      readVillageState,
      mutateVillageState: mutateVillageMemoryState,
      buildVillageSnapshot,
      villagesLogger,
      reportFoundingProgress,
      preparePrivateSpaces,
      backgroundWorkSummaries,
      retryBackgroundJob,
      settleBackgroundWork,
      queueStartingTies: startingTies.queue,
      queueVillagerAgenda,
      queueFoundingAgendas: residentAgendas.queueFoundingAgendas,
    }),
  );
  const releaseGraph = () => {
    releaseRetainedCleanup();
    retainedCleanup.dispose();
    departureRecovery.dispose();
    releaseRepairs();
    releaseSettings();
    releaseFoundingSetup();
    releaseWorldCoordination();
    releaseFounding();
    releaseReturnCatchup();
    releaseBackground();
    releaseUsagePreview();
    releaseUsageMeter();
    releaseCoordinator();
    releaseFoundingSuggestions();
    releaseTownMap();
    releaseSignatures();
    releaseSprites();
    releaseSpriteSetup();
    releaseTownMapReview();
    releaseResidentRoster();
    releaseResidentCards();
    releasePersonaCache();
    releaseResidences();
    releaseSceneCommands();
    releasePrivateSpaces();
    releaseSceneWriting();
    releaseSceneChanges();
    releaseSceneProgress();
    releaseVillageSnapshot();
    releaseResidentAgendas();
    releaseSceneArchive();
    releaseLocationImages();
    releaseVenueCommands();
    releaseQueries();
    releaseLiveScenes();
    releaseRelationshipViews();
    releasePersonalMail();
    releaseWishes();
    releaseFoundingProgress();
    releaseWritingSettings();
    releaseVillageState();
    releaseClock();
    releaseSceneWork();
    releaseCompactFounding();
    releaseBootstrapRecipes();
    releaseFoundingDrafts();
    releaseMapImages();
    releaseImageGeneration();
    releaseConnections();
    releaseCompletions();
    releaseDebug();
    releaseUsage();
    releaseSceneRepository();
    releaseOperations();
    releaseBackgroundContext();
    releaseGallery();
    releasePersonas();
    release();
    releaseMetrics();
  };
  return releaseGraph;
}

/** Configure only the activation selected by the current call. */
export function configureVillagesRuntime(
  next: CapabilityRuntimeHost,
  backendIdentity?: object,
  media?: EngineMedia,
): () => void {
  if (!activationScope()?.active) throw new Error("An explicit Villages activation is required.");
  return connectVillagesRuntime(next, backendIdentity, media);
}
