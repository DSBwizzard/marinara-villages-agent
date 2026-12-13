import { sceneReplyFailure } from "./error-details.js";
import { openingPlayspace } from "../../domain/rules/opening-playspace.js";
import { followingMovementParty } from "../../domain/rules/resident-movement.js";
import { offeredSceneMove } from "../../domain/rules/scene-offers.js";
import { playerOuting } from "../../domain/rules/venue-outing.js";
import { activeOuting, outingPositionAt } from "../../domain/rules/outing-presence.js";
import { continuityActor } from "../../domain/rules/continuity-actors.js";
import { memoryHash } from "../../domain/rules/memory-integrity.js";
import {
  prepareMovementParty,
  queueTrespassReaction,
  readMovementCompanions,
  trespassEncounter,
} from "../../domain/rules/scene-trespass.js";
import { recordSceneFollowup } from "../../domain/rules/activity-followup.js";
import { WorkFailureError } from "../../domain/rules/work-failure.js";
import { captureRoomObservation } from "../../domain/rules/zone-observation.js";
import { findLocation } from "../../domain/rules/places.js";
import { randomUUID } from "node:crypto";
import { VILLAGES_PACKAGE_ID } from "../../adapters/engine/runtime-host.js";
import { SESSION_PREFIX, sessionSlot } from "../../adapters/storage/scene-slots.js";
import { createSceneHistory } from "../../adapters/storage/scene-history.js";
import { villageNow } from "../../adapters/time/clock-gate.js";
import { ZonedDate } from "../../../shared/helpers/zoned-date.js";
import type { GreetingTrace, VenueScene } from "../../domain/models/scene-model.js";
import type { VillageState } from "../../domain/models/world.js";
import { badRequest, conflict, notFound, VillagesRequestError } from "../../domain/rules/errors.js";
import { foundingHistoryReady, startingHistoryReady } from "../../domain/rules/starting-history.js";
import {
  completeOpeningGathering,
  gatheringCast,
  matchesOpeningGathering,
} from "../../domain/rules/opening-gathering.js";
import { captureSceneAttendance, departureWitnesses, sceneZoneOccupants } from "../../domain/rules/scene-attendance.js";
import { movedAttentionContacts } from "../../domain/rules/scene-attention.js";
import { sceneContinuityView, cloneSceneFacts, captureSceneContinuity } from "../../domain/rules/scene-continuity.js";
import {
  appendVisitorIntroductionTutorial,
  completeVisitorIntroduction,
  PROFESSOR_MARI_ID,
  visitorIntroductionDue,
  visitorIntroductionId,
  visitorIntroductionVenue,
  writeVisitorIntroduction,
} from "../../domain/rules/visitor-introduction.js";
import { villageWorldScope } from "../../domain/rules/village-identity.js";
import { recordClosedRelationshipScene } from "../../domain/rules/continuity-library.js";
import { requireSceneZoneId, sceneLayoutVenue } from "../../domain/rules/scene-layout.js";
import { assertCurrentSceneGeneration } from "../../domain/rules/scene-writing-contract.js";
import { claimVisitPermission, evaluateZoneAccess } from "../../domain/rules/venue-access.js";
import {
  contactCanEnter,
  contactNeighbors,
  contactPath,
  contactPosition,
  retainsCompanyRefusal,
  liveSceneMovePermission,
  sceneAccessContext,
  sceneMoveAccompanying,
  sceneTrespassReason,
  actorTrespassReason,
  type ContactIntent,
} from "../../domain/rules/venue-contact.js";
import { MAX_ZONE_VILLAGERS } from "../../domain/rules/venue-model.js";
import { defaultVenueZoneId, resolveVenueZone, zoneArea, zoneClosed } from "../../domain/rules/venue-zones.js";
import { metadataFailure } from "../../domain/rules/work-failure.js";
import { narrationBlocker } from "../../domain/rules/scene-submissions.js";
import { usableSceneVisit } from "../../domain/rules/scene-visit-speech.js";
import { sceneTravelOffers, sceneTurnNotices } from "../../domain/rules/scene-public.js";
import { visibleSceneNotices } from "../../domain/rules/narration-notices.js";
import { zoneEventScene } from "../../domain/rules/zone-events.js";

export interface SceneCommandPorts {
  activityChanged?(): void;
  preparePlace: typeof import("../places/services.js").generatePlace;
  retry?: ReturnType<typeof import("./retry-service.js").createSceneRetry>;
  generate: typeof import("./writing.js").generate;
  processSavedExchange: typeof import("./progress.js").processSavedExchange;
  abandonSavedExchange: typeof import("./progress.js").abandonSavedExchange;
  activeVenueSession: typeof import("./live-session.js").activeVenueSession;
  requireLiveVenueSession: typeof import("./live-session.js").requireLiveVenueSession;
  refreshZoneParticipants: typeof import("./live-session.js").refreshZoneParticipants;
  activationScope():
    | Pick<NonNullable<ReturnType<typeof import("../../adapters/engine/activation-scope.js").activationScope>>, "run">
    | undefined;
  sceneWork(): Pick<
    ReturnType<typeof import("./scene-work.js").sceneWork>,
    | "serializeNavigation"
    | "markMovement"
    | "clearMovement"
    | "isMoving"
    | "greetingTask"
    | "rememberGreeting"
    | "forgetGreeting"
    | "abortGreeting"
  >;
  villagesDebugAgentsEnabled: typeof import("../../adapters/engine/runtime-host.js").villagesDebugAgentsEnabled;
  villagesDocuments(): ReturnType<typeof import("../../adapters/engine/runtime-host.js").villagesDocuments>;
  villagesLogger(): Pick<
    ReturnType<typeof import("../../adapters/engine/runtime-host.js").villagesLogger>,
    "debug" | "info" | "warn"
  >;
  loadPrivateSpaceImages(): Promise<
    Pick<typeof import("../media/location-image.js"), "generateFirstZoneImage"> &
      Partial<Pick<typeof import("../media/location-image.js"), "requestZonePicture">>
  >;
  runtimeDebug: typeof import("../../adapters/observability/runtime-debug.js").runtimeDebug;
  assertVenueOwnership: typeof import("../../adapters/operations/operation-context.js").assertVenueOwnership;
  outsideVenueOperation: typeof import("../../adapters/operations/operation-context.js").outsideVenueOperation;
  venueOperationId: typeof import("../../adapters/operations/operation-context.js").venueOperationId;
  venueOperationSignal: typeof import("../../adapters/operations/operation-context.js").venueOperationSignal;
  venueOperationSnapshot: typeof import("../../adapters/operations/operation-context.js").venueOperationSnapshot;
  venueRefusal: typeof import("../../adapters/operations/operation-context.js").venueRefusal;
  venueRequestMetrics: typeof import("../../adapters/operations/operation-context.js").venueRequestMetrics;
  mutateDocument: typeof import("../../adapters/storage/document-store.js").mutateDocument;
  changeSession: typeof import("../../adapters/storage/scene-store.js").changeSession;
  clearActivePointer: typeof import("../../adapters/storage/scene-store.js").clearActivePointer;
  selectActiveScene: typeof import("../../adapters/storage/scene-store.js").selectActiveScene;
  readActive: typeof import("../../adapters/storage/scene-store.js").readActive;
  readSession: typeof import("../../adapters/storage/scene-store.js").readSession;
  readTerminal: ReturnType<typeof import("./scene-terminal.js").createSceneTerminalStore>["read"];
  withSceneWork<T>(id: string, work: () => Promise<T>): Promise<T>;
  cancelVenueOperation: typeof import("../../jobs/venue-coordinator.js").cancelVenueOperation;
  coordinateVenue: typeof import("../../jobs/venue-coordinator.js").coordinateVenue;
  hasVenueOperation: typeof import("../../jobs/venue-coordinator.js").hasVenueOperation;
  recoverVenueOperations: typeof import("../../jobs/venue-coordinator.js").recoverVenueOperations;
  withFreshSceneAdmission?<T>(work: () => Promise<T>): Promise<T>;
  sceneWorkBusy?: (id: string) => boolean;
  rollActiveAgendas: typeof import("../residents/resident-agendas.js").rollActiveAgendas;
  withVillageSceneAcceptance: typeof import("../world/village-store.js").withVillageSceneAcceptance;
  mutateVillageState: typeof import("../world/village-store.js").mutateVillageState;
  settleVisitorAttendance?(state: VillageState, at: Date): VillageState | Promise<VillageState>;
  prepareIntroductionVisitor?(state: VillageState, at: Date): Promise<VillageState>;
  queueStartingTies?(): Promise<void>;
  readVillageState: typeof import("../world/village-store.js").readVillageState;
}
/** Inert Scene command orchestration; callbacks retain originating feature connections. */
export function createSceneCommands({
  activityChanged,
  preparePlace,
  retry,
  generate,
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
  loadPrivateSpaceImages,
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
  selectActiveScene,
  readActive,
  readSession,
  readTerminal,
  withSceneWork,
  cancelVenueOperation,
  coordinateVenue,
  hasVenueOperation,
  recoverVenueOperations,
  withFreshSceneAdmission = (work) => work(),
  sceneWorkBusy = () => false,
  rollActiveAgendas,
  withVillageSceneAcceptance,
  settleVisitorAttendance,
  prepareIntroductionVisitor,
  queueStartingTies,
  mutateVillageState: mutateVillageStateWithoutPlaces,
  readVillageState: readVillageStateWithoutPlaces,
}: SceneCommandPorts) {
  const readVillageState: typeof readVillageStateWithoutPlaces = (options) =>
    readVillageStateWithoutPlaces({ ...options, memories: true });
  const mutateVillageState: typeof mutateVillageStateWithoutPlaces = (change, options) =>
    mutateVillageStateWithoutPlaces(change, { ...options, memories: true });
  async function visibleNoticeEvents(scene: VenueScene, events: ReturnType<typeof sceneTurnNotices>) {
    if (!events.length) return events;
    const state = await readVillageStateWithoutPlaces(
      events.some((event) => event.kind === "wish") ? { memories: true } : {},
    );
    return state.seed === scene.villageSeed ? visibleSceneNotices(state, events) : [];
  }
  const requestFingerprint = (
    input: Pick<
      VenueTurnInput,
      | "mode"
      | "targetId"
      | "message"
      | "contact"
      | "trespassReaction"
      | "plan"
      | "moveWithZoneId"
      | "accessRequest"
      | "sceneAction"
      | "rememberFor"
      | "sayLength"
      | "composition"
    >,
  ) =>
    memoryHash([
      input.mode,
      input.targetId,
      input.contact ?? null,
      input.message,
      ...(input.trespassReaction ? [input.trespassReaction] : []),
      ...(input.rememberFor ? [{ rememberFor: input.rememberFor }] : []),
      ...(input.plan ? [{ plan: input.plan }] : []),
      ...(input.moveWithZoneId ? [{ moveWithZoneId: input.moveWithZoneId }] : []),
      ...(input.accessRequest ? [{ accessRequest: input.accessRequest }] : []),
      ...(input.sceneAction ? [input.sceneAction] : []),
      ...(input.sayLength === undefined ? [] : [{ sayLength: input.sayLength }]),
      ...(input.composition === undefined ? [] : [{ composition: input.composition }]),
    ]);
  async function publishNarration(
    scene: VenueScene,
    input: VenueTurnInput,
    mode: "greet" | "chat" | "leave",
    signal?: AbortSignal,
    trace?: GreetingTrace,
  ) {
    const prior = scene.submissions.find((turn) => turn.id === input.submissionId);
    const fresh = scene.operation?.freshReply === true;
    if (prior) {
      if (prior.acceptance.status === "abandoned")
        throw conflict("That saved request was abandoned. Send a new message.");
      if (prior.requestFingerprint !== requestFingerprint(input))
        throw conflict("This submission ID belongs to different input.");
    } else {
      const generated = await generate(
        scene,
        input.message,
        mode,
        signal,
        trace,
        undefined,
        fresh,
        input.rememberFor,
        input.composition ?? input.sayLength,
      );
      assertVenueOwnership();
      signal?.throwIfAborted();
      const recorded = await changeSession(scene.id, (saved) => {
        assertVenueOwnership(saved);
        signal?.throwIfAborted();
        const existing = saved.submissions.find((turn) => turn.id === input.submissionId);
        if (existing) {
          if (existing.requestFingerprint !== requestFingerprint(input))
            throw conflict("This submission ID belongs to different input.");
          return;
        }
        if (saved.sceneRevision !== generated.readset.sceneRevision)
          throw conflict("The Scene changed before the reply could be saved.");
        if (!("raw" in generated)) {
          saved.status = "active";
          delete saved.visitEvent;
          return;
        }
        saved.submissions.push({
          id: input.submissionId,
          message: generated.readset.source.input,
          mode: input.mode,
          targetId: input.targetId,
          ...(input.rememberFor ? { rememberFor: input.rememberFor } : {}),
          ...(input.plan && { plan: input.plan }),
          ...(input.moveWithZoneId && { moveWithZoneId: input.moveWithZoneId }),
          ...(input.accessRequest && { accessRequest: input.accessRequest }),
          ...(input.sceneAction && { sceneAction: input.sceneAction }),
          ...(input.sayLength === undefined ? {} : { sayLength: input.sayLength }),
          ...(input.composition === undefined ? {} : { composition: input.composition }),
          requestFingerprint: requestFingerprint(input),
          at: generated.readset.capturedAt,
          acceptance: { status: "pending", rejected: [] },
          narration: { raw: generated.raw, readset: generated.readset, responseDigest: generated.responseDigest },
          lore: generated.lore,
          responseDiagnostics: generated.responseDiagnostics,
          requestMetrics: venueRequestMetrics(),
          timing: saved.operation?.timing,
          zoneIdAtTurn: generated.readset.source.scene.zoneId,
          activeIdsAtTurn: [...generated.readset.source.scene.activeIds],
        });
      });
      if (!("raw" in generated)) return recorded;
    }
    await processSavedExchange(scene.id, input.submissionId, false);
    const published = await readSession(scene.id),
      turn = published.submissions.find((turn) => turn.id === input.submissionId)!;
    if (turn.acceptance.status !== "applied") {
      if (turn.acceptance.status === "held" || fresh)
        throw sceneReplyFailure(turn, "The reply could not be saved.", {
          reasons: turn.acceptance.rejected.map(({ reason }) => reason),
        });
      throw new WorkFailureError(metadataFailure("The saved narration needs recovery."));
    }
    return published;
  }
  function serializedNavigation<T>(operation: () => Promise<T>): Promise<T> {
    return sceneWork().serializeNavigation(operation);
  }
  async function moveVenueZone(
    sessionId: string,
    zoneId: string,
    expectedSceneRevision?: number,
    retryOfAttemptId?: string,
    operationId?: string,
    trespass = false,
    companions: string[] = [],
    follow = false,
  ): Promise<VenueScene> {
    return withSceneActivation(() =>
      moveVenueZoneInActivation(
        sessionId,
        zoneId,
        expectedSceneRevision,
        retryOfAttemptId,
        operationId,
        trespass,
        readMovementCompanions(companions),
        follow,
      ),
    );
  }
  async function moveVenueZoneInActivation(
    sessionId: string,
    zoneId: string,
    expectedSceneRevision?: number,
    retryOfAttemptId?: string,
    operationId?: string,
    trespass = false,
    companions: string[] = [],
    follow = false,
  ): Promise<VenueScene> {
    if (follow && companions.length) throw badRequest("Following uses the Scene's companions.");
    operationId ??= `${follow ? "follow:" : ""}${trespass ? "trespass" : "move"}:${zoneId}:${expectedSceneRevision ?? (await readSession(sessionId)).sceneRevision}`;
    const saved = await readSession(sessionId);
    const receipt = saved.navigationReceipts?.find((entry) => entry.id === operationId);
    if (follow && !receipt && saved.operation?.id !== operationId) await requireLiveVenueSession(sessionId);
    if (receipt) {
      if (
        receipt.destinationZoneId !== zoneId ||
        !!receipt.trespass !== trespass ||
        !!receipt.follow !== follow ||
        (!follow && JSON.stringify(receipt.companions ?? []) !== JSON.stringify(companions))
      )
        throw conflict("That navigation ID belongs to a different move.");
      // A delayed retry must never move the player back after newer navigation.
      if (saved.operation?.id !== operationId || saved.operation.status === "complete") {
        if (saved.status === "closed" || (await readActive()).sessionId !== sessionId)
          throw conflict("That Scene is not active.");
        if ((await readVillageState()).seed !== saved.villageSeed)
          throw conflict("That Village changed. Its saved Scene is preserved.");
        return saved;
      }
    }
    return coordinateVenue(
      sessionId,
      operationId,
      "move",
      {
        zoneId,
        ...(trespass ? { trespass: true } : {}),
        ...(companions.length ? { companions } : {}),
        ...(follow ? { follow: true } : {}),
      },
      expectedSceneRevision,
      retryOfAttemptId,
      () => {
        const work = sceneWork();
        return work.serializeNavigation(async () => {
          work.markMovement(sessionId);
          try {
            return await moveVenueZoneOnce(sessionId, zoneId, trespass, companions, follow);
          } finally {
            work.clearMovement(sessionId);
          }
        });
      },
      { replay: !!receipt },
    );
  }
  async function moveVenueZoneOnce(
    sessionId: string,
    zoneId: string,
    trespass = false,
    companions: string[] = [],
    follow = false,
  ): Promise<VenueScene> {
    assertVenueOwnership();
    let session = await requireLiveVenueSession(sessionId);
    if (session.visitorIntroduction) throw conflict("Finish Mari's introduction before moving to another Zone.");
    if (!session.sceneAttendance) session = await refreshZoneParticipants(session, true);
    const operationId = venueOperationId();
    const recorded = session.navigationReceipts?.some((entry) => entry.id === operationId);
    if (recorded) {
      await markZoneSeen(session);
      return refreshZoneParticipants(session, true);
    }
    if (follow) {
      const snapshot = venueOperationSnapshot<unknown>();
      if (snapshot)
        session = { ...(await createSceneHistory(villagesDocuments()).decode(snapshot)), operation: session.operation };
    }
    const blocker = narrationBlocker(session);
    if (blocker) throw conflict(blocker);
    if (session.status !== "active") throw conflict("Wait for the current scene to finish opening.");
    const liveVillage = await readVillageState();
    const village = sceneContinuityView(liveVillage, session),
      location = findLocation(village, session.placeId),
      venue = location && sceneLayoutVenue(location, session);
    const zone = venue && resolveVenueZone(venue, zoneId);
    if (!venue || !zone) throw notFound("That zone is not in this Venue.");
    if (!venue.access) throw conflict("That Place has no native access record.");
    if (session.zoneId === zone.id && !trespass)
      return changeSession(sessionId, (state) => {
        state.navigationReceipts ??= [];
        state.navigationReceipts.push({
          id: operationId,
          originZoneId: zone.id,
          destinationZoneId: zone.id,
          at: villageNow().toISOString(),
          ...(follow ? { follow: true as const } : {}),
        });
      });
    if (zoneClosed(zone)) throw conflict("This Zone is unavailable.");
    const escort = trespass ? session.accompanying : sceneMoveAccompanying(session, venue, zone, village);
    const plan = (state: VillageState, current: NonNullable<typeof venue>) => {
      if (follow) return followingMovementParty(state, current, session, zoneId, escort);
      if (companions.length && session.submissions.at(-1)?.invitation && session.submissions.at(-1)?.moveWithZoneId) {
        const offer = offeredSceneMove(state, session, villageNow().toISOString());
        if (
          !offer ||
          trespass ||
          companions.length !== 1 ||
          offer.move.zoneId !== zoneId ||
          offer.move.actorId !== companions[0]
        )
          throw conflict("That invitation changed. Ask again before moving together.");
        const agreement = {
          ...offer.move,
          from: requireSceneZoneId(session),
          incarnation: session.submissions.at(-1)!.invitation!.incarnation,
        };
        return prepareMovementParty(
          state,
          current,
          { ...session, movementAgreements: [agreement] },
          zoneId,
          companions,
          escort,
        );
      }
      return prepareMovementParty(state, current, session, zoneId, companions, escort, trespass);
    };
    const liveVenue = findLocation(liveVillage, venue.id);
    if (!liveVenue) throw conflict("That Place is no longer available.");
    let party = follow ? plan(liveVillage, liveVenue) : plan(village, venue);
    if ("path" in party && party.path && party.playerTrespass !== trespass)
      throw conflict("That crossing's access changed. Review Move again.");
    const sharedPath = "path" in party && !party.playerTrespass && party.path;
    const accompanying = party.accompanying;
    const accessAt = sceneAccessContext(session, undefined, village.timeZone).at!;
    const trespassReason = trespass
      ? follow
        ? actorTrespassReason(
            village,
            venue,
            zone,
            { ...session, accompanying },
            "player",
            requireSceneZoneId(session),
            accessAt,
          )
        : sceneTrespassReason(village, venue, zone, session, accessAt)
      : undefined;
    if (trespass && !trespassReason) throw conflict("That crossing is currently unavailable.");
    if (
      !trespass &&
      !sharedPath &&
      !contactPath(
        village,
        venue,
        requireSceneZoneId(session),
        zone.id,
        "player",
        {
          ...session,
          accompanying,
        },
        accessAt,
      )
    )
      throw conflict(
        "There is no permitted connection route to that space; its controller may need to grant an invitation.",
      );
    const people = sceneZoneOccupants({ ...session, accompanying }, venue, zone.id);
    if (people.filter((person) => !person.characterId.startsWith("npc:")).length > MAX_ZONE_VILLAGERS)
      throw conflict(
        trespass
          ? "That crossing is currently unavailable."
          : "Five residents occupy this Zone in the Scene. Choose another Zone.",
      );
    const decision = evaluateZoneAccess(venue, zone, "player", {
      ...sceneAccessContext({ ...session, accompanying }, accessAt),
      accepting: true,
      unavailable: zoneClosed(zone),
      environment: village.narrative,
    });
    if (!trespass && !decision.allowed) throw conflict(decision.explanation);
    let visitEvent: VenueScene["visitEvent"];
    let reactionsEnabled = false;
    await mutateVillageState((state) => {
      const current = findLocation(state, venue.id);
      if (!current) throw conflict("That Zone is no longer available.");
      const liveParty = plan(state, current);
      if (JSON.stringify(liveParty) !== JSON.stringify(party))
        throw conflict("Your companions' route changed. Review Move again.");
      party = liveParty;
      reactionsEnabled = state.spontaneousEvents === true;
      for (const member of party.moves)
        for (const permission of "permissionIds" in member
          ? member.permissionIds
          : member.permissionId
            ? [member.permissionId]
            : [])
          claimVisitPermission(current, permission, session.id);
      if (trespass) {
        const destination = resolveVenueZone(current, zone.id);
        if (
          !destination ||
          !trespassReason ||
          !contactNeighbors(current, requireSceneZoneId(session)).includes(destination.id) ||
          sceneTrespassReason(
            state,
            current,
            destination,
            follow ? { ...session, accompanying } : session,
            accessAt,
          ) !== trespassReason
        )
          throw conflict("That crossing is currently unavailable.");
        return;
      }
      if (sharedPath && "playerPermissionIds" in party) {
        for (const permission of party.playerPermissionIds) claimVisitPermission(current, permission, session.id);
      } else {
        const permission = liveSceneMovePermission(
          state,
          current,
          zone.id,
          session,
          accompanying,
          accessAt,
          decision.permissionId,
          escort,
        );
        claimVisitPermission(current, permission, session.id);
      }
      visitEvent =
        session.visitEvent === "waiting" && state.spontaneousEvents && !session.submissions.length
          ? people.some(
              ({ characterId }) =>
                !party.moves.some(({ actorId }) => actorId === characterId) &&
                state.villagers.some((resident) => resident.characterId === characterId),
            )
            ? "opening"
            : "waiting"
          : undefined;
    });
    if (
      !trespass ||
      party.moves.some((member) => member.permissionId || ("permissionIds" in member && member.permissionIds.length))
    )
      await changeSceneVenues(session, (state) => {
        const captured = findLocation(state, venue.id)!;
        if (!trespass) {
          if (sharedPath && "playerPermissionIds" in party)
            for (const permission of party.playerPermissionIds) claimVisitPermission(captured, permission, session.id);
          else claimVisitPermission(captured, decision.permissionId, session.id);
        }
        for (const member of party.moves)
          for (const permission of "permissionIds" in member
            ? member.permissionIds
            : member.permissionId
              ? [member.permissionId]
              : [])
            claimVisitPermission(captured, permission, session.id);
      });
    const moved = await changeSession(sessionId, (state) => {
      if (state.navigationReceipts?.some((entry) => entry.id === operationId)) return;
      const originZoneId = requireSceneZoneId(state);
      const at = villageNow().toISOString();
      state.navigationReceipts ??= [];
      state.navigationReceipts.push({
        id: operationId,
        originZoneId,
        destinationZoneId: zone.id,
        at,
        ...(trespass ? { trespass: true as const } : {}),
        ...(sharedPath ? { path: sharedPath } : {}),
        ...(follow
          ? { follow: true as const, companions: party.moves.map((row) => row.actorId) }
          : companions.length
            ? { companions }
            : {}),
      });
      state.enteredFromZoneId = state.zoneId;
      state.zoneId = zone.id;
      if (trespassReason) state.trespass = { zoneId: zone.id, reason: trespassReason };
      else delete state.trespass;
      state.accessPreviousZones ??= {};
      for (const entry of accompanying ?? []) {
        const prior = contactPosition(state, entry.characterId);
        if (prior && prior !== entry.zoneId) state.accessPreviousZones[entry.characterId] = prior;
      }
      state.accompanying = accompanying ?? [];
      state.actorTrespasses = (state.actorTrespasses ?? []).filter(
        (row) => !party.moves.some((member) => member.actorId === row.actorId),
      );
      state.actorTrespasses.push(...party.moves.flatMap((member) => (member.trespass ? [member.trespass] : [])));
      state.companyRefusals = state.companyRefusals?.filter((row) => retainsCompanyRefusal(state, row));
      for (const row of state.companyRefusals ?? []) {
        if (Object.hasOwn(row.refusedAt, zone.id)) row.refusedAt[zone.id] = liveVenue.access!.revision;
      }
      state.movementAgreements = (state.movementAgreements ?? []).filter((row) =>
        row.outingVenue
          ? !!contactPosition(state, row.actorId)
          : row.following
            ? contactPosition(state, row.actorId) === zone.id
            : row.from === zone.id,
      );
      state.doorwayContacts = movedAttentionContacts(venue, session, state);
      for (const person of people) {
        if (!state.participants.some((entry) => entry.characterId === person.characterId))
          state.participants.push({ characterId: person.characterId, name: person.name, doing: person.doing });
      }
      state.activeIds = people.map((person) => person.characterId);
      const names = party.moves
        .map((member) => state.participants.find((person) => person.characterId === member.actorId)?.name)
        .filter(Boolean);
      const destinationName = zone.kind === "exterior" ? state.placeName : zone.name;
      state.lines.push({
        id: "arrival-" + memoryHash([state.id, operationId]).slice(0, 32),
        kind: "narration",
        role: "assistant",
        speakerId: "__venue_scene__",
        name: "Narration",
        content: names.length
          ? `You arrive at ${destinationName} with ${names.join(", ")}.`
          : `You arrive at ${destinationName}.`,
        at,
        zoneId: zone.id,
        heardBy: ["player"],
        physicalIdsAfter: [...state.activeIds],
      });
      state.visitEvent = visitEvent;
      if (visitEvent === "opening") state.status = "opening";
      queueTrespassReaction(state, reactionsEnabled);
      state.area = zoneArea(zone);
      state.privateOwnerId = zone.ownerId ?? "";
      state.lastActivityAt = at;
      state.recap = "";
    });
    await markZoneSeen(moved);
    return refreshZoneParticipants(moved, true);
  }
  async function markZoneSeen(session: VenueScene): Promise<void> {
    if (session.continuity) {
      await changeSceneVenues(session, (state) => {
        const venue = findLocation(state, session.placeId);
        const zone = venue && resolveVenueZone(venue, requireSceneZoneId(session));
        if (venue && zone && contactCanEnter(state, venue, zone.id, "player", session)) zone.seen = true;
      });
    }
    if (!findLocation(await readVillageState(), session.placeId)) return;
    const pointer = await readActive();
    const currentScene = await readSession(session.id);
    if (
      pointer.sessionId !== session.id ||
      pointer.placeId !== session.placeId ||
      currentScene.status === "closed" ||
      currentScene.villageSeed !== session.villageSeed ||
      currentScene.continuity?.setupAt !== session.continuity?.setupAt ||
      currentScene.zoneId !== session.zoneId ||
      narrationBlocker(currentScene)
    )
      return;
    const at = villageNow().toISOString();
    await mutateVillageState((state) => {
      if (state.seed !== session.villageSeed || state.setupAt !== session.continuity?.setupAt) return false;
      const venue = findLocation(state, session.placeId);
      const zone = venue && resolveVenueZone(venue, requireSceneZoneId(session));
      if (
        !venue ||
        !zone ||
        zoneClosed(zone) ||
        (venue.access &&
          !evaluateZoneAccess(venue, zone, "player", {
            ...sceneAccessContext(session, undefined, state.timeZone),
            unavailable: zoneClosed(zone),
            environment: state.narrative,
          }).allowed)
      )
        return;
      for (const local of session.accompanying ?? []) {
        const resident = state.villagers.find((row) => row.characterId === local.characterId);
        const visiting = resident && activeOuting(state, resident, new Date(at));
        if (visiting?.venue.id === venue.id && resolveVenueZone(venue, local.zoneId))
          visiting.row.zoneId = local.zoneId;
      }
      zone.seen = true;
      zone.observed = captureRoomObservation(state, venue, zone, at);
    });
  }
  async function queueZonePicture(session: VenueScene) {
    if (session.status !== "active" || hasVenueOperation(session.id)) return;
    const village = await readVillageState();
    const venue = village.venues.find((row) => row.id === session.placeId);
    if (!venue || !resolveVenueZone(venue, requireSceneZoneId(session))?.observed) return;
    outsideVenueOperation(() => {
      void loadPrivateSpaceImages()
        .then(({ requestZonePicture }) => requestZonePicture?.(session.placeId, requireSceneZoneId(session)))
        .catch(() => {});
    });
  }
  function enterVenue(
    placeId: string,
    requestedZoneId?: string,
    expectedSceneRevision?: number,
    follow = false,
  ): Promise<VenueScene> {
    return withSceneActivation(() =>
      serializedNavigation(() => enterVenueOnce(placeId, requestedZoneId, expectedSceneRevision, undefined, follow)),
    );
  }
  function travelVenue(
    sourceId: string,
    invitationId: string | undefined,
    expectedRevision: number,
    outing?: { venueId: string; companions: string[] },
  ): Promise<VenueScene> {
    const offerId = outing
      ? "outing-" + memoryHash([sourceId, expectedRevision, outing.venueId, outing.companions.toSorted()])
      : invitationId;
    if (!offerId) throw badRequest("Choose a destination.");
    return withSceneActivation(async () => {
      const destinationId = await withSceneWork(sourceId, async () => {
        const pointer = await readActive();
        if (!pointer.sessionId) throw conflict("That Scene is no longer active.");
        const current = await readSession(pointer.sessionId);
        if (current.id !== sourceId) {
          if (current.arrival?.sourceId === sourceId && current.arrival.offerId === offerId) return current.id;
          throw conflict("That Scene is no longer active.");
        }
        if (
          current.status !== "active" ||
          (current.arrival && !current.arrival.settled) ||
          hasVenueOperation(sourceId) ||
          current.pendingAccessClaim ||
          (current.operation && current.operation.status !== "complete") ||
          narrationBlocker(current)
        )
          throw conflict("Finish the current Scene action before travelling.");
        if (current.sceneRevision !== expectedRevision) throw conflict("The Scene changed. Refresh before travelling.");
        const offer = outing ? undefined : sceneTravelOffers(current).find((event) => event.id === offerId);
        if (!outing && !offer?.travel) throw conflict("That invitation is no longer offered here.");
        const { venueId, zoneId, grantId } = outing
          ? { venueId: outing.venueId, zoneId: "exterior", grantId: undefined }
          : offer!.travel!;
        const village = await readVillageState({ memories: !!offer });
        if (offer && !usableSceneVisit(village, current, offer, villageNow()))
          throw conflict("That invitation is no longer available.");
        const destination = village.worldPlaces.places[venueId];
        if (destination && !destination.prepared)
          throw conflict("Conclude this Scene, then Visit the Place from Places.");
        if (outing && !village.venues.some((place) => place.id === venueId))
          throw conflict("Choose an existing Venue.");
        if (!outing && venueId !== current.placeId) await prepareVisit(venueId);
        const session = await withFreshSceneAdmission(() =>
          withVillageSceneAcceptance(
            (village) =>
              enterVenueOnce(venueId, zoneId, undefined, {
                source: current,
                offerId,
                grantId,
                offer,
                outing,
                village,
              }),
            { memories: true },
          ),
        );
        return session.id;
      });
      const arrived = await activeVenueSession();
      if (arrived?.id !== destinationId) throw conflict("The active Scene changed. Refresh before travelling.");
      return arrived;
    });
  }

  async function prepareVisit(placeId: string): Promise<void> {
    const world = await readVillageState({ memories: true });
    const discovery = world.worldPlaces.places[placeId];
    if (!discovery || discovery.prepared) return;
    if (!foundingHistoryReady(world)) throw conflict("Finish starting history before opening a Scene.");
    await withFreshSceneAdmission(async () => {});
    const result = await preparePlace(
      {
        worldScope: villageWorldScope(world),
        requestId: "visit:" + randomUUID(),
        mapId: discovery.location.presentation.mapId,
        expectedRevision: discovery.revision,
        intent: "Visit this Place",
      },
      placeId,
    );
    if (result.status !== "ready") throw conflict("Could not enter this Place. Its discovery is retained.");
  }

  async function enterVenueOnce(
    placeId: string,
    requestedZoneId?: string,
    expectedSceneRevision?: number,
    travel?: {
      source: VenueScene;
      offerId: string;
      grantId?: string;
      offer?: import("../../domain/models/scene-model.js").VenueRecordEvent;
      village: VillageState;
      outing?: { venueId: string; companions: string[] };
    },
    follow = false,
  ): Promise<VenueScene> {
    const pointer = await readActive();
    if (pointer.sessionId && hasVenueOperation(pointer.sessionId))
      throw venueRefusal("SCENE_BUSY", "Wait for the scene reply before entering another Zone.");
    const existing = travel ? null : await activeVenueSession();
    if (!existing && !travel) {
      await rollActiveAgendas();
    }
    if (!existing && !travel) {
      await prepareVisit(placeId);
    }
    const source = travel?.village ?? (await readVillageState());
    const now = villageNow();
    const live = existing || travel ? source : ((await settleVisitorAttendance?.(source, now)) ?? source);
    let village = existing ? sceneContinuityView(live, existing) : live;
    const place = findLocation(village, placeId);
    if (!place) throw notFound("That place is not in this village.");
    if (travel && (travel.source.placeId === placeId || travel.source.villageSeed !== live.seed))
      throw conflict("That invitation belongs to a different Scene.");
    if (!place.access) throw conflict("That Place has no native access record.");
    const discovery = live.worldPlaces.places[placeId];
    if (discovery && (!discovery.knownBy.includes("player") || !discovery.prepared))
      throw conflict("Prepare this known Place before visiting.");
    if (!existing && !foundingHistoryReady(village))
      throw conflict(
        "Starting relationship history is not ready. Open Inspect → Relationships to check preparation, retry failed work, or clarify history before opening a Scene.",
      );
    const gathering =
      !existing && !travel && village.opening?.stage === "gathering" && village.opening.openingVenueId === placeId;
    const gatheringZones = gathering
      ? openingPlayspace(village, village.opening!.residentIds, now).find((row) => row.venueId === placeId)?.zoneIds
      : undefined;
    if (gathering && (!gatheringZones?.length || (requestedZoneId && !gatheringZones.includes(requestedZoneId))))
      throw conflict("Choose an available starting Zone everyone can enter.");
    const requested = requestedZoneId ?? gatheringZones?.[0] ?? defaultVenueZoneId(place, "public");
    let zone = resolveVenueZone(place, requested);
    if (!zone) throw notFound("That zone is not in this Venue.");
    if (zoneClosed(zone)) throw conflict("This Zone is unavailable.");
    if (existing) {
      if (existing.placeId !== placeId) throw conflict(`Finish the Scene in ${existing.placeName} first.`);
      if (existing.zoneId === zone.id) return existing;
      if (expectedSceneRevision === undefined)
        throw venueRefusal("SCENE_STALE", "Refresh this Scene before moving to another Zone.");
      return coordinateVenue(
        existing.id,
        `${follow ? "follow:" : ""}move:${zone.id}:${expectedSceneRevision}`,
        "move",
        { zoneId: zone.id, ...(follow ? { follow: true } : {}) },
        expectedSceneRevision,
        undefined,
        () => moveVenueZoneOnce(existing.id, zone.id, false, [], follow),
      );
    }
    if (!travel && visitorIntroductionDue(village, now)) {
      const saved = await readSession(visitorIntroductionId(village)).catch((error) => {
        if (error instanceof VillagesRequestError && error.statusCode === 404) return null;
        throw error;
      });
      if (saved?.visitorIntroduction) {
        if (saved.villageSeed !== village.seed || saved.continuity?.setupAt !== village.setupAt)
          throw conflict("That introduction belongs to another Village.");
        await withFreshSceneAdmission(() => selectActiveScene(saved.id, saved.placeId));
        await mutateVillageState((state) => completeVisitorIntroduction(state, saved));
        return saved.status === "closed" ? finishClosedScene(saved) : saved;
      }
    }
    let id = travel
      ? "travel-" + memoryHash([travel.source.id, travel.offerId]).slice(0, 32)
      : (gathering && village.opening!.gatheringSceneId) || randomUUID();
    if (gathering) {
      const existingGathering = await withSceneWork(id, async () => {
        const current = await mutateVillageState((state) => {
          if (
            state.seed !== village.seed ||
            state.setupAt !== village.setupAt ||
            state.opening?.stage !== "gathering" ||
            state.opening.id !== village.opening!.id ||
            state.opening.openingVenueId !== placeId
          )
            throw conflict("The opening changed. Refresh the Village.");
          state.opening.gatheringSceneId ||= id;
          if (state.opening.gatheringSceneId !== id) throw conflict("The gathering is already starting.");
        });
        const prior = await readSession(id).catch((error) => {
          if (error instanceof VillagesRequestError && error.statusCode === 404) return null;
          throw error;
        });
        if (!prior) return null;
        if (!matchesOpeningGathering(current, prior))
          throw conflict("The saved Scene does not belong to this opening gathering.");
        if (prior.status === "closed" || prior.endedAt) return finishClosedScene(prior);
        await selectActiveScene(id, placeId);
        return prior;
      });
      if (existingGathering)
        return existingGathering.status === "closed" || existingGathering.endedAt
          ? existingGathering
          : refreshZoneParticipants(existingGathering);
    }
    const entryAt = new ZonedDate(now, village.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone);
    const invitation =
      travel &&
      place.access.permissions.find(
        (grant) =>
          grant.id === travel.grantId &&
          grant.zoneId === zone.id &&
          grant.visitorId === "player" &&
          (grant.duration === "visit" || grant.duration === "standing") &&
          !grant.revoked &&
          grant.sceneId === null,
      );
    if (travel && !travel.outing && !invitation) throw conflict("That invitation is no longer available.");
    const escort = invitation
      ? (invitation.accompaniedBy ?? (zone.access?.accompanied ? invitation.issuerId : null))
      : null;
    const checkOuting = (state: VillageState) => {
      if (!travel?.outing) return;
      const { allowed, companions, maxCompanions } = playerOuting(state, travel.source, placeId, entryAt);
      const wanted = travel.outing.companions;
      if (
        !allowed ||
        wanted.length > maxCompanions ||
        wanted.some((id) => !companions.some((person) => person.id === id && person.available))
      ) {
        throw conflict("The group or its route changed. Open Move to see who can go.");
      }
    };
    checkOuting(village);
    const travelers = travel?.outing?.companions ?? (escort ? [escort] : []);
    const accompanying = travelers.map((characterId) => ({ characterId, zoneId: zone.id }));
    const sceneAttendance = captureSceneAttendance(
      village,
      placeId,
      now,
      accompanying.length
        ? new Map(
            accompanying.map(({ characterId }) => [
              characterId,
              {
                id: place.id,
                name: place.name,
                kind: "venue" as const,
                zoneId: zone.id,
                zoneName: zone.name,
                image: zone.image,
              },
            ]),
          )
        : undefined,
    );
    let introduction = false;
    if (
      !travel &&
      zone.kind === "exterior" &&
      visitorIntroductionDue(village, now) &&
      visitorIntroductionVenue(village, place, sceneAttendance, now) &&
      prepareIntroductionVisitor
    ) {
      village = await prepareIntroductionVisitor(village, now);
      introduction =
        !!village.visitors?.some((person) => person.characterId === PROFESSOR_MARI_ID) &&
        visitorIntroductionDue(village, now) &&
        visitorIntroductionVenue(village, place, sceneAttendance, now);
      if (introduction) id = visitorIntroductionId(village);
    }
    if (gathering) sceneAttendance.occupants = gatheringCast(village, zone.id);
    if (!startingHistoryReady(village, new Set(sceneAttendance.occupants.map((person) => person.characterId))))
      throw conflict("Starting relationship history needs preparation or clarification before a Scene can begin.");
    const entryAccessContext = {
      sceneId: id,
      at: entryAt,
      positions: Object.fromEntries(sceneAttendance.occupants.map((person) => [person.characterId, person.zoneId])),
      accepting: true,
      permissionId: travel?.grantId,
    };
    let initialPermissionId: string | undefined;
    const decision = evaluateZoneAccess(place, zone, "player", {
      ...entryAccessContext,
    });
    if (!decision.allowed) {
      if (requestedZoneId) throw conflict(decision.explanation);
      zone = resolveVenueZone(place, "exterior")!;
    } else
      await mutateVillageState(
        (state) => {
          const current = findLocation(state, place.id);
          const target = current && resolveVenueZone(current, zone!.id);
          if (!current || !target) throw conflict("That Zone is no longer available.");
          if (
            gathering &&
            !openingPlayspace(state, village.opening!.residentIds, villageNow()).some(
              (row) => row.venueId === place.id && row.zoneIds.includes(target.id),
            )
          )
            throw conflict("Choose an available starting Zone everyone can enter.");
          if (
            travel &&
            (state.seed !== live.seed ||
              state.setupAt !== live.setupAt ||
              (travel.offer && !usableSceneVisit(state, travel.source, travel.offer, now)) ||
              (travel.outing &&
                !contactPath(
                  state,
                  current,
                  "exterior",
                  target.id,
                  "player",
                  {
                    id,
                    startedAt: sceneAttendance.capturedAt,
                    zoneId: "exterior",
                    sceneAttendance,
                    accompanying,
                  } as VenueScene,
                  entryAt,
                )))
          )
            throw conflict("That route or invitation is no longer available.");
          checkOuting(state);
          const checked = evaluateZoneAccess(current, target, "player", {
            ...entryAccessContext,
            unavailable: zoneClosed(target),
            environment: state.narrative,
          });
          if (!checked.allowed) throw conflict(checked.explanation);
          initialPermissionId = current.access?.permissions.some(
            (grant) => grant.id === checked.permissionId && grant.duration === "visit",
          )
            ? checked.permissionId
            : undefined;
        },
        { memories: !!travel?.offer },
      );
    const participants = sceneAttendance.occupants
      .filter((person) => person.zoneId === zone.id)
      .map(({ characterId, name, doing }) => ({ characterId, name, doing }));
    if (
      participants.filter((person) => village.villagers.some((resident) => resident.characterId === person.characterId))
        .length > 4
    )
      throw conflict("Five residents occupy this Zone. Edit their agendas before starting a Scene.");
    const authoredOpening = introduction || gathering;
    const visitEvent =
      !travel && !authoredOpening && village.spontaneousEvents
        ? participants.some(({ characterId }) =>
            village.villagers.some((resident) => resident.characterId === characterId),
          )
          ? "place"
          : "waiting"
        : undefined;
    const departing = travel?.outing ? departureWitnesses(village, travel.source, entryAt) : [];
    const session: VenueScene = {
      openingGatheringId: gathering ? village.opening!.id : undefined,
      visitEvent,
      arrival: travel && {
        sourceId: travel.source.id,
        offerId: travel.offerId,
        ...(travel.outing && {
          outing: {
            from: travel.source.placeName,
            playerName: village.playerName || village.playerPersonaName || "The player",
            departureWitnesses: departing,
            identities: Object.fromEntries(
              [
                ...new Set(["player", ...travelers, ...departing, ...participants.map((person) => person.characterId)]),
              ].flatMap((id) => {
                const actor = continuityActor(village, id);
                return actor ? [[id, actor.incarnation]] : [];
              }),
            ),
            party: Object.fromEntries(
              travelers.map((id) => [
                id,
                outingPositionAt(
                  village,
                  village.villagers.find((person) => person.characterId === id)!,
                  placeId,
                  zone.id,
                  entryAt,
                  true,
                ),
              ]),
            ),
          },
        }),
      },
      movementAgreements:
        travel?.outing &&
        travel.source.movementAgreements
          ?.filter((row) => row.outingVenue === "*" && travelers.includes(row.actorId))
          .map(({ trespass: _originConsent, ...row }) => ({ ...row, from: zone.id, zoneId: zone.id })),
      pendingAccessClaim: initialPermissionId,
      version: 5,
      sceneRevision: 0,
      villageSeed: village.seed,
      id,
      placeId,
      placeName: place.name,
      zoneId: zone.id,
      accompanying,
      departedIds: [],
      area: zoneArea(zone),
      privateOwnerId: zone.ownerId ?? "",
      privateAccessOwnerId: "",
      startedAt: sceneAttendance.capturedAt,
      endedAt: "",
      lastActivityAt: villageNow().toISOString(),
      endReason: "",
      status: !travel && (authoredOpening || visitEvent === "place") ? "opening" : "active",
      // Pending entry cannot put the private cast into the playback index.
      participants: initialPermissionId ? [] : participants,
      sceneAttendance,
      activeIds: initialPermissionId ? [] : participants.map((person) => person.characterId),
      lines: [],
      submissions: [],
      recap: "",
    };
    const create = async () => {
      await mutateDocument(`${SESSION_PREFIX}${id}`, sessionSlot, async (value) => {
        if (introduction && value.id) throw conflict("Mari's introduction is already starting. Refresh the Scene.");
        if (gathering) {
          if (value.id || (await readTerminal(id)) || !matchesOpeningGathering(await readVillageState(), session))
            throw conflict("The opening changed. Refresh the Village.");
        }
        if (travel?.outing && value.id) {
          if (
            value.arrival?.sourceId !== travel.source.id ||
            value.arrival.offerId !== travel.offerId ||
            value.placeId !== placeId
          )
            throw conflict("This arrival already belongs to another journey.");
          Object.assign(session, value);
        } else Object.assign(value, session);
      });
      await selectActiveScene(id, placeId, travel?.source.id);
    };
    if (introduction) {
      return withSceneWork(id, () =>
        withFreshSceneAdmission(() =>
          withVillageSceneAcceptance(
            async (current) => {
              const at = villageNow();
              const currentPlace = findLocation(current, placeId);
              if (
                villageWorldScope(current) !== villageWorldScope(village) ||
                !visitorIntroductionDue(current, at) ||
                !currentPlace ||
                !currentPlace.zones?.some((row) => row.id === session.zoneId && row.kind === "exterior")
              )
                throw conflict("The Village changed. Refresh before entering.");
              const currentAttendance = captureSceneAttendance(current, placeId, at);
              if (!visitorIntroductionVenue(current, currentPlace, currentAttendance, at))
                throw conflict("The entrance is no longer quiet or available. Mari will visit another time.");
              session.placeName = currentPlace.name;
              session.startedAt = session.lastActivityAt = currentAttendance.capturedAt;
              session.sceneAttendance = currentAttendance;
              writeVisitorIntroduction(session, current);
              session.continuity = captureSceneContinuity(current, session, at.getTime());
              await create();
              await mutateVillageState((state) => completeVisitorIntroduction(state, session));
              return session;
            },
            { memories: true },
          ),
        ),
      );
    }
    const admit = () =>
      withFreshSceneAdmission(() =>
        withVillageSceneAcceptance(async (current) => {
          if (villageWorldScope(current) !== villageWorldScope(village))
            throw conflict("The Village changed. Refresh before entering.");
          await create();
        }),
      );
    if (travel) await create();
    else if (gathering) await withSceneWork(id, admit);
    else await admit();
    if (travel) return session;
    const settled = await refreshZoneParticipants(session);
    if (!participants.length && !authoredOpening) await queueZonePicture(settled);
    return settled;
  }
  async function greetVenue(id: string, retryOfAttemptId?: string, recovery = false): Promise<VenueScene> {
    return withSceneActivation(() => greetVenueInActivation(id, retryOfAttemptId, recovery));
  }
  async function greetVenueInActivation(id: string, retryOfAttemptId?: string, recovery = false): Promise<VenueScene> {
    const work = sceneWork();
    const inFlight = work.greetingTask(id);
    if (inFlight) return inFlight.task;
    const started = performance.now();
    const controller = new AbortController();
    const signal = controller.signal;
    let coordinated = false;
    let ownedOpening: VenueScene["operation"];
    let stage = "session read";
    const trace: GreetingTrace = (next, elapsedMs, detail = "") => {
      stage = next;
      villagesLogger().info("[villages] greeting %s %s took %dms %s", id, next, Math.round(elapsedMs), detail);
    };
    const onAbort = () => rejectAbort(signal);
    let rejectAbort: (signal: AbortSignal) => void = () => {};
    const aborted = new Promise<never>((_resolve, reject) => {
      rejectAbort = (current) => reject(current.reason);
      signal.addEventListener("abort", onAbort, { once: true });
    });
    const task = Promise.race([
      aborted,
      Promise.resolve().then(async () => {
        let admission = await readSession(id);
        if (
          admission.status !== "opening" &&
          !admission.submissions.some(
            (turn) => turn.id === "greeting" && ["pending", "held"].includes(turn.acceptance.status),
          )
        )
          return admission;
        const freshVisit =
          admission.status === "opening" && admission.visitEvent && admission.operation?.kind !== "greet";
        if (freshVisit) admission = await requireLiveVenueSession(id);
        assertCurrentSceneGeneration(admission);
        signal.throwIfAborted();
        const writingInput = {};
        signal.throwIfAborted();
        coordinated = true;
        return coordinateVenue(
          id,
          "greeting",
          "greet",
          writingInput,
          freshVisit ? admission.sceneRevision : undefined,
          retryOfAttemptId,
          async () => {
            if (freshVisit && !recovery && !retryOfAttemptId) {
              const captured = await readSession(id);
              assertVenueOwnership(captured);
              ownedOpening = captured.operation;
            }
            return greetVenueOnce(id, venueOperationSignal() ?? signal, trace);
          },
          { recovery },
        );
      }),
    ])
      .catch(async (error) => {
        villagesLogger().warn(
          "[villages] greeting %s failed at %s after %dms: %s",
          id,
          stage,
          Math.round(performance.now() - started),
          error instanceof Error ? error.message : String(error),
        );
        if (ownedOpening && !signal.aborted) {
          const current = (await readSession(id)).operation;
          if (
            current?.token === ownedOpening.token &&
            current.attemptId === ownedOpening.attemptId &&
            !Object.keys(current.checkpointClaims ?? {}).length &&
            Object.values(current.attempts).every(({ status }) => status === "complete" || status === "rejected")
          )
            return continueVenueWithoutGreetingInActivation(id, ownedOpening);
        }
        throw error;
      })
      .finally(() => {
        signal.removeEventListener("abort", onAbort);
        work.forgetGreeting(id);
      });
    work.rememberGreeting(id, task, () => {
      controller.abort();
      if (coordinated) void cancelVenueOperation(id).catch(() => {});
    });
    return task;
  }
  async function greetVenueOnce(id: string, signal: AbortSignal, trace: GreetingTrace): Promise<VenueScene> {
    let session = await requireLiveVenueSession(id);
    if (
      session.status !== "opening" &&
      !session.submissions.some(
        (turn) => turn.id === "greeting" && (turn.acceptance.status === "pending" || turn.acceptance.status === "held"),
      )
    )
      return session;
    if (
      session.visitEvent &&
      !session.submissions.some((turn) => turn.id === "greeting") &&
      !Object.keys(session.operation?.attempts ?? {}).length
    ) {
      const village = await readVillageStateWithoutPlaces();
      if (
        !village.spontaneousEvents ||
        !village.villagers.some(
          ({ characterId }) =>
            session.activeIds.includes(characterId) && contactPosition(session, characterId) === session.zoneId,
        )
      )
        return changeSession(id, (saved) => {
          saved.status = "active";
          delete saved.visitEvent;
        });
    }
    session = await publishNarration(
      session,
      { sessionId: id, submissionId: "greeting", mode: "chat", targetId: "", message: "" },
      "greet",
      signal,
      trace,
    );
    return changeSession(id, (saved) => {
      if (saved.status === "opening") saved.status = "active";
      delete saved.visitEvent;
    });
  }
  async function continueVenueWithoutGreeting(id: string): Promise<VenueScene> {
    return withSceneActivation(() => continueVenueWithoutGreetingInActivation(id));
  }
  async function continueVenueWithoutGreetingInActivation(
    id: string,
    owned?: VenueScene["operation"],
  ): Promise<VenueScene> {
    const before = await readSession(id);
    if (owned && (before.operation?.token !== owned.token || before.operation?.attemptId !== owned.attemptId)) {
      if (before.status === "active") return before;
      throw conflict("The Scene opening changed before it could be skipped.");
    }
    if (before.operation && before.operation.kind !== "greet" && before.operation.status !== "complete")
      throw conflict("Recover the current request before skipping the greeting.");
    const work = sceneWork();
    let expected = before.operation;
    if (expected?.kind === "greet") {
      await cancelVenueOperation(id, expected);
      const cancelled = await readSession(id);
      if (
        cancelled.operation?.id !== expected.id ||
        cancelled.operation.attemptId !== expected.attemptId ||
        cancelled.operation.status !== "complete"
      )
        throw conflict("The greeting changed before it could be skipped.");
      await abandonSavedExchange(cancelled, expected.id);
      expected = cancelled.operation;
    }
    await requireLiveVenueSession(id);
    const session = await changeSession(id, (state) => {
      if (state.operation?.token !== expected?.token || state.operation?.attemptId !== expected?.attemptId)
        throw conflict("The Scene request changed before the greeting could be skipped.");
      if (state.status === "opening") {
        appendVisitorIntroductionTutorial(state);
        state.status = "active";
      } else if (state.status !== "active") throw conflict("That Scene has already ended.");
      delete state.visitEvent;
      if (state.operation?.kind === "greet" && state.operation.status === "complete") {
        state.operation.error = "";
        delete state.operation.failure;
      }
    });
    work.abortGreeting(id);
    return session;
  }
  type VenueTurnInput = {
    trespassReaction?: string;
    sessionId: string;
    message: string;
    mode: "chat" | "leave" | "contact";
    contact?: ContactIntent;
    rememberFor?: string;
    plan?: import("../../../shared/contracts/agenda.js").ScenePlan;
    moveWithZoneId?: string;
    accessRequest?: import("../../../shared/contracts/village.js").SceneAccessRequest;
    sceneAction?: import("../../../shared/contracts/village.js").SceneAction;
    sayLength?: number;
    composition?: import("../../../shared/helpers/scene-composer.js").ScenePartEnd[];
    targetId: string;
    submissionId: string;
    expectedSceneRevision?: number;
    retryOfAttemptId?: string;
    replaceOfOperationId?: string;
  };
  function assertSceneTurnMode(mode: unknown): asserts mode is VenueTurnInput["mode"] {
    if (mode !== "chat" && mode !== "contact" && mode !== "leave")
      throw conflict("Unsupported Scene action. Its saved request is preserved.");
  }
  function venueTurnPayload(input: VenueTurnInput) {
    return {
      ...(input.trespassReaction ? { trespassReaction: input.trespassReaction } : {}),
      message: input.message,
      mode: input.mode,
      targetId: input.targetId,
      ...(input.contact ? { contact: input.contact } : {}),
      ...(input.plan ? { plan: input.plan } : {}),
      ...(input.moveWithZoneId ? { moveWithZoneId: input.moveWithZoneId } : {}),
      ...(input.accessRequest ? { accessRequest: input.accessRequest } : {}),
      ...(input.sceneAction ? { sceneAction: input.sceneAction } : {}),
      ...(input.rememberFor ? { rememberFor: input.rememberFor } : {}),
      ...(input.sayLength === undefined ? {} : { sayLength: input.sayLength }),
      ...(input.composition === undefined ? {} : { composition: input.composition }),
    };
  }
  async function abandonFailedRequest(
    scene: VenueScene,
    operationId: string,
    attemptId: string | undefined,
    expected: number | undefined,
    kind: "turn" | "close" | "dismiss",
  ) {
    const operation = scene.operation;
    if (
      kind === "turn" &&
      operation?.kind === "turn" &&
      operation.input.mode === "chat" &&
      !operation.input.trespassReaction
    )
      throw venueRefusal("SCENE_STALE", "Review the current Scene and send your draft as a new message.");
    if (
      !operation ||
      operation.id !== operationId ||
      operation.attemptId !== attemptId ||
      operation.status === "running" ||
      (kind === "close" && operation.status !== "interrupted") ||
      (kind !== "close" && operation.kind !== "turn") ||
      (kind !== "close" && operation.status === "complete" && !operation.error) ||
      (kind !== "close" && operation.sceneRevision !== scene.sceneRevision) ||
      scene.navigationReceipts?.some((row) => row.id === operationId) ||
      expected === undefined ||
      expected !== scene.sceneRevision
    )
      throw venueRefusal("OPERATION_INTERRUPTED", "The failed request changed. Review the Scene before continuing.");
    if (
      kind !== "close" &&
      scene.submissions.some((row) => row.id === operationId && row.acceptance.status === "pending")
    )
      throw venueRefusal("OPERATION_INTERRUPTED", "Recover the saved reply before replacing this turn.");
    if ((await abandonSavedExchange(scene, operationId)) === "applied")
      throw conflict("The saved reply already committed and has been recovered. Review the Scene before continuing.");
  }
  async function dismissFailedTurn(id: string, operationId: string, attemptId: string, expected: number | undefined) {
    const scene = await requireLiveVenueSession(id);
    const operation = scene.operation;
    const turn = scene.submissions.find((entry) => entry.id === operationId);
    if (
      scene.status !== "active" ||
      operation?.status !== "interrupted" ||
      operation.input.mode !== "chat" ||
      !!operation.input.trespassReaction ||
      turn?.acceptance.status !== "held" ||
      !turn.narration ||
      turn.narration.readset.source.operationId !== operationId ||
      turn.progressProcessedAt ||
      turn.episodeId ||
      turn.replyLineIds?.length
    )
      throw conflict("That failed reply cannot be cleared. Review the current Scene.");
    await abandonFailedRequest(scene, operationId, attemptId, expected, "dismiss");
    await cancelVenueOperation(id, operation);
    const cancelled = await readSession(id);
    const token = cancelled.operation?.token;
    return changeSession(id, (saved) => {
      if (
        saved.operation?.id !== operationId ||
        saved.operation.attemptId !== attemptId ||
        saved.operation.status !== "complete" ||
        saved.operation.token !== token ||
        token === operation.token ||
        saved.sceneRevision !== expected ||
        saved.submissions.find((entry) => entry.id === operationId)?.acceptance.status !== "abandoned"
      )
        throw conflict("The Scene request changed before its error could be cleared.");
      saved.operation.error = "";
      delete saved.operation.failure;
    });
  }

  async function reactToTrespass(
    id: string,
    reactionId: string,
    expectedSceneRevision?: number,
    retryOfAttemptId?: string,
  ) {
    const scene = await requireLiveVenueSession(id),
      reaction = scene.trespassReaction;
    if (retryOfAttemptId !== undefined) {
      const operation = scene.operation;
      if (
        operation?.id !== reactionId ||
        operation.kind !== "turn" ||
        operation.input?.trespassReaction !== reactionId ||
        operation.attemptId !== retryOfAttemptId
      )
        throw conflict("The saved trespass response changed. Refresh the Scene.");
      return sendVenueTurn({
        sessionId: id,
        submissionId: reactionId,
        message: "",
        mode: "chat",
        targetId: "",
        trespassReaction: reactionId,
        expectedSceneRevision,
        retryOfAttemptId,
      });
    }
    if (scene.operation?.id === reactionId) {
      if (scene.operation.status === "complete" && !scene.operation.error) return { session: scene, recordEvents: [] };
      throw conflict("Use Retry or Conclude to resolve the saved reaction.");
    }
    if (!reaction || reaction.id !== reactionId) return { session: scene, recordEvents: [] };
    const village = await readVillageStateWithoutPlaces();
    if (!village.spontaneousEvents || trespassEncounter(scene)?.key !== reaction.key)
      return {
        session: await changeSession(id, (saved) => {
          if (saved.trespassReaction?.id === reactionId) delete saved.trespassReaction;
        }),
        recordEvents: [],
      };
    return sendVenueTurn({
      sessionId: id,
      submissionId: reactionId,
      message: "",
      mode: "chat",
      targetId: "",
      trespassReaction: reactionId,
      expectedSceneRevision,
    });
  }
  async function sendVenueTurn(input: VenueTurnInput) {
    assertSceneTurnMode(input.mode);
    const scene = await readSession(input.sessionId);
    assertCurrentSceneGeneration(scene);
    const prior = scene.submissions.find((entry) => entry.id === input.submissionId);
    if (prior) runtimeDebug("submission replay", { sceneId: input.sessionId, submissionId: input.submissionId });
    if (!prior && scene.navigationReceipts?.some(({ id }) => id === input.submissionId))
      throw venueRefusal("SUBMISSION_MISMATCH", "That submission ID already belongs to a Zone move.");
    if (!prior) await requireLiveVenueSession(input.sessionId);
    const payload = venueTurnPayload(input);
    if (prior && prior.requestFingerprint !== requestFingerprint(input))
      throw venueRefusal("SUBMISSION_MISMATCH", "That submission ID belongs to a different contact attempt.");
    if (
      prior &&
      ((!prior.moveWithZoneId && !prior.plan && !prior.accessRequest && prior.message !== input.message) ||
        prior.mode !== input.mode ||
        prior.targetId !== input.targetId)
    )
      throw venueRefusal("SUBMISSION_MISMATCH", "That submission ID belongs to a different line.");
    if (!prior && input.replaceOfOperationId === input.submissionId)
      throw conflict("A replacement needs a new submission ID.");
    if (!prior && input.replaceOfOperationId)
      await abandonFailedRequest(
        scene,
        input.replaceOfOperationId,
        input.retryOfAttemptId,
        input.expectedSceneRevision,
        "turn",
      );
    return coordinateVenue(
      input.sessionId,
      input.submissionId,
      "turn",
      payload,
      input.expectedSceneRevision,
      input.retryOfAttemptId,
      () => sendVenueTurnOnce(input),
      {
        replay: !!prior,
        replaceOfOperationId: prior ? undefined : input.replaceOfOperationId,
        ...(!prior && !input.trespassReaction && input.mode !== "leave" ? { freshReply: true as const } : {}),
      },
    );
  }
  /** Generate a final beat once, then use the ordinary visit filing path. */
  async function leaveVenueSession(
    sessionId: string,
    submissionId: string,
    message = "",
    expectedSceneRevision?: number,
    retryOfAttemptId?: string,
    replaceOfOperationId?: string,
  ) {
    const scene = await readSession(sessionId);
    assertCurrentSceneGeneration(scene);
    const prior = scene.submissions.find((entry) => entry.id === submissionId);
    if (!prior && replaceOfOperationId === submissionId) throw conflict("A replacement needs a new submission ID.");
    if (!prior && replaceOfOperationId)
      await abandonFailedRequest(scene, replaceOfOperationId, retryOfAttemptId, expectedSceneRevision, "turn");
    if (!prior) await requireLiveVenueSession(sessionId);
    if (!prior && !findLocation(await readVillageState(), scene.placeId))
      throw conflict("This Venue is no longer available. End the Scene.");
    const payload = venueTurnPayload({ sessionId, submissionId, message, mode: "leave", targetId: "" });
    return coordinateVenue(
      sessionId,
      submissionId,
      "turn",
      payload,
      expectedSceneRevision,
      retryOfAttemptId,
      () => leaveVenueSessionOnce(sessionId, submissionId, message),
      { replay: !!prior, replaceOfOperationId: prior ? undefined : replaceOfOperationId },
    );
  }
  async function leaveVenueSessionOnce(sessionId: string, submissionId: string, message: string) {
    const started = performance.now();
    const result = await sendVenueTurn({
      sessionId,
      submissionId,
      message,
      mode: "leave",
      targetId: "",
    });
    const farewellMs = Math.round(performance.now() - started);
    const ending = await closeVenueSessionWithReceipts(sessionId);
    villagesLogger().debug(
      "[villages] Scene close: farewellMs=%d archiveMs=%d",
      farewellMs,
      Math.round(performance.now() - started - farewellMs),
    );
    const byId = new Map([...result.recordEvents, ...ending.recordEvents].map((event) => [event.id, event] as const));
    return {
      ...result,
      session: ending.session,
      recordEvents: await visibleNoticeEvents(ending.session, [...byId.values()]),
    };
  }
  async function sendVenueTurnOnce(input: VenueTurnInput) {
    if (sceneWork().isMoving(input.sessionId)) throw conflict("Wait for Zone navigation to finish.");
    let scene = await readSession(input.sessionId);
    if (scene.visitorIntroduction) throw conflict("Continue Mari's introduction before starting another conversation.");
    assertCurrentSceneGeneration(scene);
    const prior = scene.submissions.find((turn) => turn.id === input.submissionId);
    if (!prior) {
      scene = await requireLiveVenueSession(scene.id);
      const blocker = narrationBlocker(scene);
      if (blocker) throw conflict(blocker);
      if (scene.status !== "active") throw conflict("That Scene is not active.");
      if (input.mode !== "leave" && !input.message.trim() && !input.trespassReaction)
        throw badRequest("Write something before sending.");
      if (input.message.length > 4000) throw badRequest("A submission can be at most 4000 characters.");
      const snapshot = venueOperationSnapshot<unknown>();
      if (snapshot)
        scene = { ...(await createSceneHistory(villagesDocuments()).decode(snapshot)), operation: scene.operation };
    }
    const location = findLocation(await readVillageState(), scene.placeId);
    if (!location && !prior) throw conflict("This Place is unavailable; the request is retained.");
    if (
      !prior &&
      input.mode === "contact" &&
      input.contact?.boundaryZoneId &&
      !contactNeighbors(location!, requireSceneZoneId(scene), scene).includes(input.contact.boundaryZoneId)
    )
      throw badRequest("Choose a directly connected Zone for Contact.");
    const admitted = prior
      ? scene
      : zoneEventScene(scene, location!, {
          ...(input.trespassReaction ? { priorityIds: scene.trespassReaction?.witnesses } : {}),
          targetId: input.rememberFor || input.targetId,
          zoneId: input.contact?.boundaryZoneId,
          contactKind: input.contact?.kind,
          address: input.sceneAction?.kind === "address",
          callZoneId: input.sceneAction?.kind === "call" ? input.sceneAction.zoneId : undefined,
        });
    if (
      !prior &&
      input.sceneAction?.kind === "address" &&
      (admitted.contactGeneration?.leadSpeakerId !== input.targetId ||
        !admitted.doorwayContacts?.some((c) => c.characterId === input.targetId && c.playerZoneId === admitted.zoneId))
    )
      throw conflict("That voice is no longer within reach. Review who is here.", "SCENE_STALE");
    if (input.plan && !prior) admitted.contactGeneration!.plan = input.plan;
    if (input.moveWithZoneId && !prior)
      admitted.contactGeneration!.moveWith = { actorId: input.targetId, zoneId: input.moveWithZoneId };
    if (input.accessRequest && !prior) admitted.contactGeneration!.accessRequest = input.accessRequest;
    if (input.sceneAction && !prior) admitted.contactGeneration!.sceneAction = input.sceneAction;
    if (input.trespassReaction && !prior) {
      const reaction = admitted.trespassReaction;
      if (reaction?.id !== input.trespassReaction || trespassEncounter(admitted)?.key !== reaction.key)
        throw conflict("That trespass encounter changed. Review the Scene.");
      admitted.contactGeneration!.trespassReactionId = reaction.id;
      admitted.contactGeneration!.instruction +=
        "\nAutomatic trespass encounter: " +
        JSON.stringify({ intruders: reaction.intruders, witnesses: reaction.witnesses }) +
        '. Choose what this witness actually notices. Put choice:"encounter response" on their words or visible reaction. A witness dismissing or banning the player uses their access decision directly. If nobody reacts, use choice:"encounter quiet" on an ordinary visible setting detail. Warnings, reports and access decisions require their own evidence and authority.';
    }
    if (input.mode === "contact" && input.contact && admitted.contactGeneration)
      admitted.contactGeneration.instruction =
        "Contact context: " +
        JSON.stringify({
          kind: input.contact.kind === "call" ? "call" : undefined,
          targetId: input.contact.targetId || input.targetId,
          boundaryZoneId: input.contact.boundaryZoneId,
          delivery: input.contact.delivery,
        }) +
        ". Resolve the authored submission naturally; do not invent success or voluntary player speech.";
    const published = await publishNarration(
      admitted,
      input,
      input.mode === "leave" ? "leave" : "chat",
      venueOperationSignal(),
    );
    if (published.status === "closed") await finishClosedScene(published);
    const turn = published.submissions.find((turn) => turn.id === input.submissionId)!;
    return { session: published, recordEvents: await visibleNoticeEvents(published, sceneTurnNotices(turn)) };
  }
  async function changeSceneVenues(scene: VenueScene, change: (state: VillageState) => void) {
    if (!scene.continuity) return;
    const current = await readVillageState();
    await changeSession(scene.id, (saved) => {
      if (
        !saved.continuity ||
        saved.villageSeed !== scene.villageSeed ||
        saved.villageSeed !== current.seed ||
        saved.continuity.setupAt !== scene.continuity?.setupAt ||
        saved.continuity.setupAt !== current.setupAt
      )
        return;
      const view = { ...current, ...cloneSceneFacts(saved.continuity.facts) };
      change(view);
      saved.continuity = {
        ...saved.continuity,
        facts: { ...saved.continuity.facts, venues: view.venues, worldPlaces: view.worldPlaces },
      };
    });
  }
  async function endVenueSession(id: string, retryOfAttemptId?: string): Promise<VenueScene> {
    return coordinateVenue(id, "close", "close", {}, undefined, retryOfAttemptId, () => closeVenueSessionOnce(id));
  }
  /** Close the Scene and return its committed visible changes. */
  async function endVenueSessionWithReceipts(id: string, retryOfAttemptId?: string) {
    const session = await endVenueSession(id, retryOfAttemptId);
    return { session, recordEvents: await visibleNoticeEvents(session, sceneTurnNotices(session.submissions.at(-1))) };
  }
  /** Archive the Scene after recovering saved exchange work; no closing review. */
  async function closeVenueSession(
    id: string,
    expectedSceneRevision?: number,
    retryOfAttemptId?: string,
    abandonOperationId?: string,
  ): Promise<VenueScene> {
    const scene = await readSession(id);
    if (scene.status === "closed" && (scene.operation?.id !== "close" || scene.operation.status === "complete"))
      return finishClosedScene(scene);
    if (scene.visitorIntroduction && scene.status === "opening")
      throw conflict("Finish Mari's greeting or continue with the Visitor explanation before ending this Scene.");
    const resumingAbandon =
      scene.operation?.id === "close" && typeof scene.operation.input.abandonOperationId === "string";
    if (abandonOperationId && !resumingAbandon)
      await abandonFailedRequest(scene, abandonOperationId, retryOfAttemptId, expectedSceneRevision, "close");
    const closeInput = resumingAbandon ? scene.operation!.input : abandonOperationId ? { abandonOperationId } : {};
    return coordinateVenue(
      id,
      "close",
      "close",
      closeInput,
      expectedSceneRevision,
      retryOfAttemptId,
      async () => {
        if (!abandonOperationId && !resumingAbandon) return closeVenueSessionOnce(id);
        const current = await readSession(id);
        const blocker = narrationBlocker(current);
        if (blocker) throw conflict(blocker);
        return closeLiveScene(current);
      },
      { abandonOfOperationId: resumingAbandon ? undefined : abandonOperationId },
    );
  }
  async function closeVenueSessionOnce(id: string): Promise<VenueScene> {
    const session = await readSession(id);
    if (session.arrival && !session.arrival.settled) throw conflict("Travel is settling. Refresh the Scene.");
    for (const turn of session.submissions.filter((turn) => turn.acceptance.status === "pending")) {
      await processSavedExchange(id, turn.id).catch((error) =>
        villagesLogger().warn("[villages] deferred Scene recovery: %s", String(error)),
      );
    }
    const recovered = await readSession(id);
    const blocker = narrationBlocker(recovered);
    if (blocker) throw conflict(blocker);
    return closeLiveScene(recovered);
  }
  async function closeVenueSessionWithReceipts(
    id: string,
    expectedSceneRevision?: number,
    retryOfAttemptId?: string,
    abandonOperationId?: string,
  ) {
    const session = await closeVenueSession(id, expectedSceneRevision, retryOfAttemptId, abandonOperationId);
    return { session, recordEvents: await visibleNoticeEvents(session, sceneTurnNotices(session.submissions.at(-1))) };
  }
  async function closeLiveScene(session: VenueScene): Promise<VenueScene> {
    if (session.pendingAccessClaim) session = await requireLiveVenueSession(session.id);
    const closed = await changeSession(session.id, (state) => {
      if (state.visitorIntroduction && state.status === "opening")
        throw conflict("Finish Mari's greeting or continue with the Visitor explanation before ending this Scene.");
      state.status = "closed";
      state.endedAt ||= villageNow().toISOString();
      state.endReason ||= state.visitorIntroduction ? "scene" : "player";
    });
    return finishClosedScene(closed);
  }
  async function finishClosedScene(closed: VenueScene): Promise<VenueScene> {
    const countsAsMeeting = closed.status === "closed" && ["player", "scene"].includes(closed.endReason);
    if (closed.openingGatheringId || countsAsMeeting)
      await mutateVillageState(
        (state) => {
          if (closed.visitorIntroduction) {
            completeVisitorIntroduction(state, closed);
            return;
          }
          if (closed.openingGatheringId) completeOpeningGathering(state, closed);
          if (countsAsMeeting && state.seed === closed.villageSeed && closed.endedAt) {
            recordClosedRelationshipScene(state, closed);
            recordSceneFollowup(state, closed);
          }
        },
        { memories: true },
      );
    await clearActivePointer(closed.id, true);
    if (closed.visitorIntroduction) await queueStartingTies?.();
    if (countsAsMeeting) activityChanged?.();
    return closed;
  }
  const recoveredReturnAttempts = new Map<string, string>();
  async function settleReturnScene(): Promise<boolean> {
    const pointer = await readActive();
    const ids = [...new Set([pointer.settlingSourceId, pointer.sessionId].filter((id): id is string => !!id))];
    for (const id of recoveredReturnAttempts.keys()) if (!ids.includes(id)) recoveredReturnAttempts.delete(id);
    for (const id of ids) {
      if (sceneWorkBusy(id) || hasVenueOperation(id)) return false;
      const scene = await readSession(id);
      for (const turn of scene.submissions) {
        if (turn.acceptance.status === "pending" || turn.acceptance.status === "held")
          await processSavedExchange(id, turn.id, true);
      }
      const operation = (await readSession(id)).operation;
      if (operation && operation.status !== "complete" && recoveredReturnAttempts.get(id) !== operation.attemptId) {
        recoveredReturnAttempts.set(id, operation.attemptId);
        await recoverVenueSceneWork([id]);
      }
      for (const turn of (await readSession(id)).submissions) {
        if (turn.acceptance.status === "pending") await processSavedExchange(id, turn.id, true);
      }
      if (
        hasVenueOperation(id) ||
        (await readSession(id)).submissions.some((turn) => turn.acceptance.status === "pending")
      )
        return false;
    }
    await activeVenueSession();
    const current = await readActive();
    return (
      !current.settlingSourceId &&
      (!current.sessionId ||
        (current.sessionId === pointer.sessionId &&
          !hasVenueOperation(current.sessionId) &&
          !sceneWorkBusy(current.sessionId)))
    );
  }
  async function settleScene(id: string): Promise<void> {
    const scene = await readSession(id);
    for (const turn of scene.submissions.filter((turn) => turn.acceptance.status === "pending"))
      await processSavedExchange(id, turn.id);
  }
  async function discardVenueVisitDebug(id: string): Promise<void> {
    return withSceneActivation(() => discardVenueVisitDebugInActivation(id));
  }
  async function discardVenueVisitDebugInActivation(id: string): Promise<void> {
    if (!villagesDebugAgentsEnabled()) throw notFound("That debug action is unavailable.");
    const work = sceneWork();
    await cancelVenueOperation(id);
    const session = await requireLiveVenueSession(id);
    work.abortGreeting(id);
    await changeSession(id, (state) => {
      if (state.status === "closed") return;
      state.status = "closed";
      state.endedAt = villageNow().toISOString();
      state.endReason = "debug";
    });
    await clearActivePointer(id);
    const document = await villagesDocuments().getById(VILLAGES_PACKAGE_ID, `${SESSION_PREFIX}${session.id}`);
    if (document) await villagesDocuments().remove(VILLAGES_PACKAGE_ID, document.id, document.revision);
  }
  async function recoverVenueSceneWork(sceneIds?: readonly string[]) {
    await recoverVenueOperations(async (id, operation) => {
      if (operation.kind === "move")
        return coordinateVenue(
          id,
          operation.id,
          "move",
          operation.input,
          undefined,
          undefined,
          () =>
            moveVenueZoneOnce(
              id,
              String(operation.input.zoneId),
              operation.input.trespass === true,
              readMovementCompanions(operation.input.companions),
              operation.input.follow === true,
            ),
          { recovery: true },
        );
      if (operation.kind === "retry") return cancelVenueOperation(id, operation);
      if (operation.kind === "turn") {
        assertSceneTurnMode(operation.input.mode);
        assertCurrentSceneGeneration(await readSession(id));
        const input = { ...operation.input, sessionId: id, submissionId: operation.id } as VenueTurnInput;
        return coordinateVenue(
          id,
          operation.id,
          operation.kind,
          operation.input,
          undefined,
          undefined,
          () =>
            input.mode === "leave"
              ? leaveVenueSessionOnce(id, input.submissionId, input.message)
              : sendVenueTurnOnce(input),
          { recovery: true, replay: true },
        );
      }
      if (operation.kind === "close")
        return coordinateVenue(
          id,
          operation.id,
          operation.kind,
          operation.input,
          undefined,
          undefined,
          () => closeVenueSessionOnce(id),
          { recovery: true },
        );
      if (operation.kind === "greet") {
        assertCurrentSceneGeneration(await readSession(id));
        return coordinateVenue(
          id,
          operation.id,
          "greet",
          operation.input,
          undefined,
          undefined,
          () => greetVenueOnce(id, venueOperationSignal()!, () => {}),
          { recovery: true },
        );
      }
    }, sceneIds);
  }
  function withSceneActivation<T>(work: () => T): T {
    const owner = activationScope();
    return owner ? owner.run(work) : work();
  }
  return {
    async retryReply(id: string, operationId: string, token: string) {
      if (!retry) throw conflict("Reply Retry is unavailable.");
      return retry.retryReply(id, operationId, token);
    },
    moveVenueZone,
    reactToTrespass,
    enterVenue,
    travelVenue,
    greetVenue,
    continueVenueWithoutGreeting,
    dismissFailedTurn,
    sendVenueTurn,
    leaveVenueSession,
    endVenueSession,
    endVenueSessionWithReceipts,
    closeVenueSession,
    closeVenueSessionWithReceipts,
    discardVenueVisitDebug,
    recoverVenueSceneWork,
    settleReturnScene,
    settleScene,
  };
}
export type SceneCommands = ReturnType<typeof createSceneCommands>;
