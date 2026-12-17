import { captureRoomObservation, zoneObservationKey } from "../../domain/rules/zone-observation.js";
import { zonePictureContext } from "../../domain/rules/zone-picture.js";
import { retainNativeFact } from "../../domain/rules/native-continuity.js";
import { nativeEpisodeId } from "../../domain/rules/episode-sources.js";
import { continuityActor } from "../../domain/rules/continuity-actors.js";
import { findLocation, hasAssociatedNpc } from "../../domain/rules/places.js";
import { randomUUID } from "node:crypto";
import { observeVillageClock, villageNow } from "../../adapters/time/clock-gate.js";
import type { VenueScene } from "../../domain/models/scene-model.js";
import type { VillageCardCharacter, VillageState } from "../../domain/models/world.js";
import type { SpriteManagerState } from "../../../shared/contracts/sprites.js";
import { managerResidentSprite } from "../../domain/rules/sprite-manager-model.js";
import { villageWorldScope } from "../../domain/rules/village-identity.js";
import { cardCharacters } from "../../domain/rules/visitors.js";
import { conflict } from "../../domain/rules/errors.js";
import { recordClosedRelationshipScene } from "../../domain/rules/continuity-library.js";
import { recordSceneFollowup } from "../../domain/rules/activity-followup.js";
import { completeVisitorIntroduction, PROFESSOR_MARI_ID } from "../../domain/rules/visitor-introduction.js";
import { queueTrespassReaction } from "../../domain/rules/scene-trespass.js";

import {
  accessExits,
  captureSceneAttendance,
  sceneZoneOccupants,
  projectLiveAttendance,
} from "../../domain/rules/scene-attendance.js";
import { captureSceneContinuity, sceneContinuityView } from "../../domain/rules/scene-continuity.js";
import { requireSceneZoneId, captureSceneLayout } from "../../domain/rules/scene-layout.js";
import { deriveVillageMoment } from "../../domain/rules/village-clock.js";
import { expirePlayerVisitsOnReturn, playerVisitAbsenceElapsed } from "../../domain/rules/return-catchup-state.js";
import { narrationBlocker } from "../../domain/rules/scene-submissions.js";
import { appendLine } from "../../domain/rules/scene-record.js";
import { claimVisitPermission, evaluateZoneAccess } from "../../domain/rules/venue-access.js";
import {
  contactPath,
  contactPosition,
  retainsCompanyRefusal,
  sceneAccessContext,
} from "../../domain/rules/venue-contact.js";
import { resolveVenueZone, zoneArea, zoneClosed } from "../../domain/rules/venue-zones.js";
import { ZonedDate } from "../../../shared/helpers/zoned-date.js";
export interface LiveScenePorts {
  releaseFailedDraft?(scene: VenueScene): Promise<void>;
  readActive: typeof import("../../adapters/storage/scene-store.js").readActive;
  readSession: typeof import("../../adapters/storage/scene-store.js").readSession;
  changeSession: typeof import("../../adapters/storage/scene-store.js").changeSession;
  clearActivePointer: typeof import("../../adapters/storage/scene-store.js").clearActivePointer;
  hasVenueOperation: typeof import("../../jobs/venue-coordinator.js").hasVenueOperation;
  withSceneWork<T>(id: string, work: () => Promise<T>): Promise<T>;
  withIdleSceneWork(id: string, work: () => Promise<void>): Promise<void>;
  readVillageState: typeof import("../world/village-store.js").readVillageState;
  mutateVillageState: typeof import("../world/village-store.js").mutateVillageState;
  activityChanged?(): void;
  settleVisitorAttendance?(state: VillageState, at: Date): VillageState | Promise<VillageState>;
  initializeCharacterSprites?(
    scope: string,
    character: VillageCardCharacter,
  ): Promise<SpriteManagerState | null | undefined>;
}
const ACTIVITY_WRITE_MS = 15 * 1000;
/** Inert active-Scene lifecycle and attendance coordination with originating connections. */
export function createLiveScenes({
  releaseFailedDraft,
  activityChanged,
  readActive,
  readSession,
  changeSession,
  clearActivePointer,
  hasVenueOperation,
  withSceneWork,
  withIdleSceneWork,
  initializeCharacterSprites,
  settleVisitorAttendance,
  readVillageState: readVillageStateWithoutPlaces,
  mutateVillageState: mutateVillageStateWithoutPlaces,
}: LiveScenePorts) {
  const readVillageState: typeof readVillageStateWithoutPlaces = (options) =>
    readVillageStateWithoutPlaces({ ...options, memories: true });
  const mutateVillageState: typeof mutateVillageStateWithoutPlaces = (change, options) =>
    mutateVillageStateWithoutPlaces(change, { ...options, memories: true });
  async function canGenerateZonePicture(
    venueId: string,
    zoneId: string,
    guard?: (state: import("../../domain/models/world.js").VillageState) => boolean,
    fromObservation = false,
  ): Promise<boolean> {
    await observeVillageClock();
    if (fromObservation) {
      const state = await readVillageState();
      const zone = state.venues.find((row) => row.id === venueId)?.zones?.find((row) => row.id === zoneId);
      return !!zone?.observed && (!guard || guard(state));
    }
    const pointer = await readActive();
    if (!pointer.sessionId) return false;
    const scene = await readSession(pointer.sessionId),
      state = await readVillageState();
    const at = villageNow().toISOString();
    const venue = state.venues.find((row) => row.id === venueId);
    const zone = venue && resolveVenueZone(venue, zoneId);
    if (
      !venue ||
      !venue.access ||
      !zone ||
      (guard && !guard(state)) ||
      scene.status !== "active" ||
      scene.placeId !== venueId ||
      scene.zoneId !== zoneId ||
      scene.villageSeed !== state.seed ||
      (scene.continuity && scene.continuity.setupAt !== state.setupAt) ||
      narrationBlocker(scene) ||
      (scene.operation && (scene.operation.status !== "complete" || scene.operation.error)) ||
      zoneClosed(zone) ||
      zone.observed?.context !== zonePictureContext(state, venue, zone, at)
    )
      return false;
    const captured = findLocation(scene.continuity?.facts, venueId);
    const capturedZone = captured && resolveVenueZone(captured, zoneId);
    if (captured && (!capturedZone || captured.form !== venue.form)) return false;
    if (
      !evaluateZoneAccess(venue, zone, "player", {
        ...sceneAccessContext(scene, undefined, state.timeZone),
        unavailable: zoneClosed(zone),
        environment: state.narrative,
      }).allowed
    )
      return false;
    if ((await readActive()).sessionId !== scene.id) return false;
    const latest = await readSession(scene.id);
    return (
      latest.placeId === scene.placeId &&
      latest.zoneId === scene.zoneId &&
      latest.status === "active" &&
      !narrationBlocker(latest) &&
      (!latest.operation || (latest.operation.status === "complete" && !latest.operation.error))
    );
  }

  async function activeVenueSession(): Promise<VenueScene | null> {
    const active = await readActive();
    if (!active.sessionId) return null;
    let session = await readSession(active.sessionId);
    await observeVillageClock();
    if (session.arrival && !session.arrival.settled) {
      const arrival = session.arrival;
      await withSceneWork(arrival.sourceId, async () => {
        session = await readSession(session.id);
        if (session.arrival?.settled) return;
        const source = await changeSession(arrival.sourceId, (state) => {
          if (state.status === "closed") return;
          state.status = "closed";
          state.endedAt = session.startedAt;
          state.endReason = "player";
        });
        if (arrival.outing) {
          const { party, from, identities, playerName, departureWitnesses } = arrival.outing;
          await mutateVillageState(
            (world) => {
              if (
                world.seed !== source.villageSeed ||
                (source.continuity && world.setupAt !== source.continuity.setupAt)
              )
                throw conflict("This journey belongs to a different Village.");
              const receiptId = nativeEpisodeId(world.seed, arrival.offerId + "-journey");
              if (world.episodes.records.some((episode) => episode.id === receiptId)) return false;
              const sameIdentity = (id: string) =>
                !!identities[id] && continuityActor(world, id)?.incarnation === identities[id];
              const ids = Object.keys(party);
              const names = ids.map(
                (id) => source.participants.find((person) => person.characterId === id)?.name ?? id,
              );
              for (const [id, position] of Object.entries(party)) {
                if (world.villagers.some((row) => row.characterId === id && row.incarnation === position.incarnation))
                  (world.residentPlans.outings ??= {})[id] = position;
              }
              const who = [playerName, ...names].join(", ");
              const travelers = ["player", ...ids];
              const save = (kind: string, text: string, witnesses: string[]) => {
                witnesses = witnesses.filter(sameIdentity);
                if (witnesses.length)
                  retainNativeFact(
                    world,
                    {
                      kind: "meeting",
                      id: arrival.offerId + "-" + kind,
                      targetId: session.id,
                      revision: 1,
                      text,
                      witnesses,
                      observedBy: witnesses,
                    },
                    session.startedAt,
                    { about: travelers.filter(sameIdentity), current: false },
                  );
              };
              save(
                "journey",
                who + " traveled from " + from + " to " + session.placeName + (ids.length ? " together." : "."),
                travelers,
              );
              save(
                "departure",
                who + " left " + from + ".",
                departureWitnesses.filter((id) => !ids.includes(id)),
              );
              save(
                "arrival",
                who + " arrived at " + session.placeName + ".",
                session.activeIds.filter((id) => !ids.includes(id)),
              );
            },
            { memories: true },
          );
        }
        await recordClosure(source);
        // Publish the marker under the source fence so a concurrent refresh cannot redo the closure.
        session = await changeSession(session.id, (state) => {
          state.arrival = { ...arrival, settled: true };
        });
      });
    }
    if (session.status === "closed") {
      await recordClosure(session);
      await clearActivePointer(session.id, true);
      return null;
    }
    if (hasVenueOperation(session.id) && !session.pendingAccessClaim) return session;
    const refreshed = await refreshZoneParticipants(session);
    return refreshed.status === "closed" ? null : refreshed;
  }

  async function recordClosure(session: VenueScene) {
    if (!["player", "scene"].includes(session.endReason)) return;
    await mutateVillageState((state) => {
      if (session.visitorIntroduction) {
        completeVisitorIntroduction(state, session);
        return;
      }
      if (state.seed === session.villageSeed && session.endedAt && ["player", "scene"].includes(session.endReason)) {
        recordClosedRelationshipScene(state, session);
        recordSceneFollowup(state, session);
      }
    });
    activityChanged?.();
  }

  async function requireLiveVenueSession(id: string): Promise<VenueScene> {
    const session = await readSession(id);
    if (session.status === "closed") throw conflict("That Scene has already ended.");
    if ((await readActive()).sessionId !== id) throw conflict("That Scene is not active.");
    if (session.arrival && !session.arrival.settled) throw conflict("Travel is settling. Refresh the Scene.");
    const refreshed = await refreshZoneParticipants(session);
    if (refreshed.status === "closed") throw conflict("That Scene has already ended.");
    return refreshed;
  }

  /** Only a deliberate client action updates this server-owned clock. */
  async function touchVenueSession(id: string): Promise<VenueScene> {
    const session = await requireLiveVenueSession(id);
    if (villageNow().getTime() - Date.parse(session.lastActivityAt) < ACTIVITY_WRITE_MS) return session;
    return changeSession(id, (state) => {
      if (state.status === "closed") throw conflict("That Scene has already ended.");
      if (villageNow().getTime() - Date.parse(state.lastActivityAt) >= ACTIVITY_WRITE_MS)
        state.lastActivityAt = villageNow().toISOString();
    });
  }

  async function refreshZoneParticipants(
    session: VenueScene,
    completing = false,
    firstAdmission = false,
  ): Promise<VenueScene> {
    await observeVillageClock();
    if (session.status === "closed") return session;
    if (session.visitorIntroduction) {
      // This fixed introduction resumes its admitted cast instead of live routines.
      const state = await readVillageState();
      if (session.villageSeed !== state.seed || session.continuity?.setupAt !== state.setupAt)
        throw conflict("That introduction belongs to another Village.");
      if (
        state.visitorIntroduction &&
        (!state.visitorIntroduction.sceneId ||
          (session.status === "active" &&
            !state.visitors?.find((person) => person.characterId === PROFESSOR_MARI_ID)?.trip))
      )
        await mutateVillageState((current) => completeVisitorIntroduction(current, session));
      return session;
    }
    if (!findLocation(await readVillageState(), session.placeId)) {
      if (hasVenueOperation(session.id)) return session;
      let ended = session;
      await withIdleSceneWork(session.id, async () => {
        ended = await changeSession(session.id, (saved) => {
          if (saved.placeId !== session.placeId || saved.status === "closed") return;
          saved.status = "closed";
          saved.endedAt = villageNow().toISOString();
          saved.endReason = "inactivity";
        });
        if (ended.status === "closed") await clearActivePointer(ended.id, true);
      });
      return ended;
    }
    if (session.pendingAccessClaim) {
      const settled = await withSceneWork(session.id, () => settleEntryInvitation(session));
      return refreshZoneParticipants(settled, completing, true);
    }
    if (!completing && hasVenueOperation(session.id)) return session;
    const failed = session.operation;
    if (
      !completing &&
      releaseFailedDraft &&
      failed?.kind === "turn" &&
      failed.input.mode === "chat" &&
      !failed.input.trespassReaction &&
      failed.status !== "running" &&
      failed.error
    ) {
      await releaseFailedDraft(session);
      session = await readSession(session.id);
    }
    if (!completing) {
      // Durable failed work owns its admitted context even after the in-memory operation has gone.
      if (session.operation && (session.operation.status !== "complete" || session.operation.error)) return session;
      if (narrationBlocker(session)) return session;
    }
    if (!session.zoneId || !session.sceneAttendance) throw conflict("That Scene has no current live admission.");
    if (!completing) {
      session = await refreshLiveScene(session, firstAdmission);
      await withIdleSceneWork(session.id, () => rememberCurrentZone(session));
      if (hasVenueOperation(session.id)) return session;
    }
    const village = sceneContinuityView(await readVillageState(), session),
      venue = findLocation(village, session.placeId);
    if (session.status === "closed") return session;
    if (!venue?.access) throw conflict("That Place has no native access record.");
    if (session.sceneAttendance && !session.sceneAttendance.layout) {
      const captured = await changeSession(session.id, (state) => {
        if (state.sceneAttendance && !state.sceneAttendance.layout)
          state.sceneAttendance.layout = captureSceneLayout(venue);
      });
      return refreshZoneParticipants(captured, completing);
    }
    const zoneId = requireSceneZoneId(session);
    const trespassZone = session.trespass && resolveVenueZone(venue, session.trespass.zoneId);
    if (
      trespassZone &&
      evaluateZoneAccess(venue, trespassZone, "player", {
        ...sceneAccessContext(session, undefined, village.timeZone),
        unavailable: zoneClosed(trespassZone),
        environment: village.narrative,
      }).allowed
    ) {
      session = await changeSession(session.id, (saved) => {
        if (saved.zoneId === trespassZone.id) delete saved.trespass;
      });
    }
    if (venue.access && session.sceneAttendance) {
      const retained = (session.actorTrespasses ?? []).filter((row) => {
        const target = resolveVenueZone(venue, row.zoneId);
        return (
          target &&
          contactPosition(session, row.actorId) === row.zoneId &&
          !evaluateZoneAccess(venue, target, row.actorId, {
            ...sceneAccessContext(session, undefined, village.timeZone),
            environment: village.narrative,
          }).allowed
        );
      });
      if (retained.length !== (session.actorTrespasses ?? []).length)
        session = await changeSession(session.id, (saved) => {
          saved.actorTrespasses = retained;
        });
      const exits = accessExits(session, village, venue);
      if (exits.length) {
        const displaced = await changeSession(session.id, (state) => {
          // Recompute from committed positions, so retries cannot record an exit twice.
          for (const exit of accessExits(state, village, venue)) {
            const witnesses = [
              ...new Set(
                Object.entries(sceneAccessContext(state).positions ?? {})
                  .filter(([, position]) => position === exit.from || position === exit.to)
                  .map(([actor]) => actor),
              ),
            ].filter((actor) => actor !== "player");
            const playerPosition = requireSceneZoneId(state);
            appendLine(state, {
              id: (exit.actor === "player" ? "arrival-" : "") + randomUUID(),
              role: "assistant",
              speakerId: "__venue_scene__",
              name: "Narration",
              kind: "narration",
              content: `${exit.actor === "player" ? "You" : (state.sceneAttendance?.occupants.find((person) => person.characterId === exit.actor)?.name ?? "A visitor")} leave ${resolveVenueZone(venue, exit.from)?.name ?? "the Zone"}${exit.to ? ` and return to ${resolveVenueZone(venue, exit.to)?.name ?? "Entrance"}` : " and depart the Venue"} because access has ended.`,
              at: villageNow().toISOString(),
              heardBy: exit.actor === "player" ? ["player", ...witnesses] : witnesses,
              zoneId: exit.actor === "player" ? exit.to : exit.from,
              ...(exit.actor === "player"
                ? {
                    physicalIdsAfter: sceneZoneOccupants(state, venue, exit.to).map((person) => person.characterId),
                  }
                : {}),
              contactHidden: exit.actor !== "player" && playerPosition !== exit.from && playerPosition !== exit.to,
            });
            state.accessPreviousZones ??= {};
            state.accessPreviousZones[exit.actor] = exit.from;
            state.actorTrespasses = state.actorTrespasses?.filter((row) => row.actorId !== exit.actor);
            state.companyRefusals = state.companyRefusals?.filter((row) => row.actorId !== exit.actor);
            state.movementAgreements = state.movementAgreements?.filter((row) => row.actorId !== exit.actor);
            if (exit.actor === "player") {
              state.movementAgreements = [];
              delete state.companyRefusals;
              const destination = resolveVenueZone(venue, exit.to)!;
              state.enteredFromZoneId = exit.from;
              state.zoneId = exit.to;
              delete state.trespass;
              state.area = zoneArea(destination);
              state.privateOwnerId = destination.ownerId ?? "";
              state.recap = "";
              state.doorwayContacts = [];
            } else if (!exit.to) {
              if (exit.destinationVenueId) {
                state.departureDestinations ??= {};
                state.departureDestinations[exit.actor] = { venueId: exit.destinationVenueId, zoneId: "exterior" };
              }
              state.departedIds = [...new Set([...(state.departedIds ?? []), exit.actor])];
              state.activeIds = state.activeIds.filter((id) => id !== exit.actor);
            } else
              state.accompanying = [
                ...(state.accompanying ?? []).filter((row) => row.characterId !== exit.actor),
                { characterId: exit.actor, zoneId: exit.to },
              ];
          }
        });
        return refreshZoneParticipants(displaced, completing);
      }
    }
    if (!session.continuity) {
      // The document exists before its expiry hold; interrupted setup can retry.
      const now = villageNow().getTime();
      if (!session.villageSeed)
        session = await changeSession(session.id, (state) => {
          state.villageSeed ||= village.seed;
        });
      let continuity!: NonNullable<VenueScene["continuity"]>;
      await mutateVillageState(
        (state) => {
          // Capture while relationship authority is hydrated. The public world
          // mutation result intentionally strips that transient context.
          continuity = captureSceneContinuity(state, session, now);
        },
        { memories: true },
      );
      session = await changeSession(session.id, (state) => {
        if (state.status === "closed" || (!completing && hasVenueOperation(session.id))) return;
        state.continuity ??= continuity;
      });
    }
    const people = sceneZoneOccupants(session, venue, zoneId);
    if (people.filter((person) => !person.characterId.startsWith("npc:")).length > 4)
      throw conflict("Five residents occupy this Zone in the Scene. Choose another Zone.");
    const activeIds = people.map((person) => person.characterId);
    const projected = structuredClone(session);
    queueTrespassReaction(projected);
    if (
      session.zoneId === zoneId &&
      JSON.stringify(activeIds) === JSON.stringify(session.activeIds) &&
      JSON.stringify(projected.unawareOccupants) === JSON.stringify(session.unawareOccupants) &&
      JSON.stringify(projected.trespassReaction) === JSON.stringify(session.trespassReaction) &&
      JSON.stringify(projected.trespassEncounterKeys) === JSON.stringify(session.trespassEncounterKeys)
    )
      return session;
    return changeSession(session.id, (state) => {
      if (!completing && hasVenueOperation(session.id)) return;
      state.zoneId = zoneId;
      for (const person of people) {
        if (!state.participants.some((entry) => entry.characterId === person.characterId))
          state.participants.push({ characterId: person.characterId, name: person.name, doing: person.doing });
      }
      if (activeIds.some((id) => !state.activeIds.includes(id))) state.recap = "";
      state.activeIds = activeIds;
      queueTrespassReaction(state);
    });
  }
  async function settleEntryInvitation(admission: VenueScene): Promise<VenueScene> {
    const scene = await readSession(admission.id);
    if (scene.status === "closed" || !scene.pendingAccessClaim) return scene;
    const permissionId = scene.pendingAccessClaim;
    if (
      permissionId !== admission.pendingAccessClaim ||
      scene.villageSeed !== admission.villageSeed ||
      scene.placeId !== admission.placeId ||
      scene.zoneId !== admission.zoneId ||
      scene.submissions.length ||
      (await readActive()).sessionId !== scene.id
    )
      throw conflict("The saved invitation changed. Refresh the Scene.");
    let claimed = false;
    const wallTime = Date.now();
    const authority = await mutateVillageState((state) => {
      claimed = false;
      if (state.seed !== scene.villageSeed || (scene.continuity && state.setupAt !== scene.continuity.setupAt))
        throw conflict("That Village changed. Its saved Scene is preserved.");
      expirePlayerVisitsOnReturn(state, wallTime);
      const venue = findLocation(state, scene.placeId);
      const target = venue && resolveVenueZone(venue, requireSceneZoneId(scene));
      if (!venue) throw conflict("That Place is no longer available.");
      if (!target) return;
      const decision = evaluateZoneAccess(venue, target, "player", {
        ...sceneAccessContext(scene, undefined, state.timeZone),
        accepting: true,
        permissionId,
        unavailable: zoneClosed(target),
        environment: state.narrative,
      });
      const stillReachable =
        !scene.arrival ||
        (contactPath(state, venue, "exterior", target.id, "player", scene) &&
          (scene.accompanying ?? []).every(({ characterId }) =>
            contactPath(state, venue, "exterior", target.id, characterId, scene),
          ));
      claimed = !!stillReachable && decision.allowed && decision.permissionId === permissionId;
      if (claimed) claimVisitPermission(venue, permissionId, scene.id);
    });
    return changeSession(scene.id, (saved) => {
      if (
        saved.status === "closed" ||
        saved.sceneRevision !== scene.sceneRevision ||
        saved.pendingAccessClaim !== permissionId
      )
        return;
      const venue = findLocation(authority, scene.placeId)!;
      const now = villageNow();
      if (!claimed) {
        const entrance = resolveVenueZone(venue, "exterior")!;
        saved.zoneId = entrance.id;
        delete saved.trespass;
        saved.area = zoneArea(entrance);
        saved.privateOwnerId = "";
        saved.privateAccessOwnerId = "";
        if (saved.arrival) saved.accompanying = [];
        saved.sceneAttendance = captureSceneAttendance(authority, venue.id, now);
      } else if (saved.sceneAttendance) saved.sceneAttendance.layout = captureSceneLayout(venue);
      const people = sceneZoneOccupants(saved, venue, requireSceneZoneId(saved));
      saved.participants = people.map(({ characterId, name, doing }) => ({ characterId, name, doing }));
      saved.activeIds = people.map((person) => person.characterId);
      if (!claimed && saved.visitEvent === "opening") {
        saved.visitEvent = "waiting";
        saved.status = "active";
      } else if (
        !people.length &&
        saved.status === "opening" &&
        !saved.visitEvent &&
        !hasAssociatedNpc(authority, venue.id)
      )
        saved.status = "active";
      saved.continuity = captureSceneContinuity(authority, saved, now.getTime());
      saved.pendingAccessClaim = undefined;
    });
  }
  async function rememberCurrentZone(session: VenueScene): Promise<void> {
    if (session.status === "closed" || narrationBlocker(session) || hasVenueOperation(session.id)) return;
    const captured = findLocation(session.continuity?.facts, session.placeId);
    const source = captured && resolveVenueZone(captured, requireSceneZoneId(session));
    if (!source || !captured || (await readActive()).sessionId !== session.id) return;
    const latest = await readSession(session.id);
    if (
      latest.sceneRevision !== session.sceneRevision ||
      latest.zoneId !== session.zoneId ||
      latest.status === "closed" ||
      narrationBlocker(latest) ||
      (latest.operation && (latest.operation.status !== "complete" || latest.operation.error))
    )
      return;
    const village = await readVillageState({ memories: true }),
      venue = findLocation(village, session.placeId);
    const zone = venue && resolveVenueZone(venue, source.id);
    const at = villageNow();
    const access = (state: typeof village, location: NonNullable<typeof venue>, area: NonNullable<typeof zone>) =>
      evaluateZoneAccess(location, area, "player", {
        ...sceneAccessContext(latest, new ZonedDate(at, state.timeZone || "UTC")),
        unavailable: zoneClosed(area),
        environment: state.narrative,
      }).allowed;
    if (
      !zone ||
      !venue ||
      village.seed !== session.villageSeed ||
      village.setupAt !== session.continuity?.setupAt ||
      captured.form !== venue.form ||
      !access(village, venue, zone)
    )
      return;
    const instant = at.toISOString();
    const observed = captureRoomObservation(village, venue, zone, instant);
    const place = village.worldPlaces.places[session.placeId];
    if (zone.seen && JSON.stringify(zone.observed) === JSON.stringify(observed) && (!place || place.visited)) return;
    await mutateVillageState(
      (state) => {
        const current = findLocation(state, session.placeId),
          target = current && resolveVenueZone(current, source.id);
        const currentObservation = current && target && captureRoomObservation(state, current, target, instant);
        if (
          state.seed === session.villageSeed &&
          state.setupAt === village.setupAt &&
          current &&
          target &&
          currentObservation &&
          access(state, current, target) &&
          zoneObservationKey(currentObservation) === zoneObservationKey(observed)
        ) {
          target.seen = true;
          target.observed = currentObservation;
          const place = state.worldPlaces.places[session.placeId];
          if (place && !place.visited) {
            place.visited = true;
            place.report = false;
            place.revision++;
            state.worldPlaces.revision++;
          }
        }
      },
      { memories: true },
    );
  }

  async function refreshLiveScene(session: VenueScene, firstAdmission: boolean): Promise<VenueScene> {
    if (session.status === "closed") return session;
    let village = await readVillageState({ memories: true });
    const wallTime = Date.now();
    if (playerVisitAbsenceElapsed(village, wallTime)) {
      await mutateVillageState((state) => {
        if (state.seed !== session.villageSeed || state.setupAt !== village.setupAt) return false;
        return expirePlayerVisitsOnReturn(state, wallTime);
      });
      village = await readVillageState({ memories: true });
    }
    const now = villageNow();
    if (village.seed !== session.villageSeed) throw conflict("That Village changed. Its saved Scene is preserved.");
    village = (await settleVisitorAttendance?.(village, now)) ?? village;
    const venue = findLocation(village, session.placeId);
    if (!venue) return session;
    if (!venue.access) throw conflict("That Place has no native access record.");
    const moment = (at: Date) =>
      deriveVillageMoment({
        foundedAt: village.foundedAt,
        seed: village.seed,
        environment: village.narrative,
        timeZone: village.timeZone || undefined,
        now: at,
      });
    const currentMoment = moment(now);
    // A staged cast in an unstarted legacy gathering was never witnessed.
    // Clear it before deriving attendance, atomically with the first ordinary visit.
    const retiredOpening =
      !!session.openingGatheringId &&
      session.status === "opening" &&
      !session.operation &&
      !session.submissions.length &&
      !session.lines.length;
    if (retiredOpening && session.sceneAttendance) {
      session = {
        ...session,
        activeIds: [],
        participants: [],
        sceneAttendance: { ...session.sceneAttendance, occupants: [] },
      };
    }
    const previousAt = session.sceneAttendance?.capturedAt ?? session.startedAt;
    const previousMoment = moment(new Date(previousAt));
    const { attendance, accompanying, departedIds, sameRoutine, doorwayContacts } = projectLiveAttendance(
      village,
      session,
      venue,
      now,
    );
    const untouched = cardCharacters(village).filter(
      (person) =>
        !person.spriteManager &&
        !person.sprite &&
        attendance.occupants.some((row) => row.characterId === person.characterId) &&
        (firstAdmission ||
          !session.continuity ||
          !session.sceneAttendance?.occupants.some((row) => row.characterId === person.characterId) ||
          !sameRoutine(person.characterId)),
    );
    const managers = new Map(
      await Promise.all(
        untouched.map(
          async (person) =>
            [person.characterId, await initializeCharacterSprites?.(villageWorldScope(village), person)] as const,
        ),
      ),
    );
    const initialize = <T extends VillageCardCharacter>(person: T): T => {
      const manager = managers.get(person.characterId);
      return manager
        ? { ...person, spriteManager: manager, sprite: managerResidentSprite(manager, person.characterId) }
        : person;
    };
    const appearance = managers.size
      ? {
          ...village,
          villagers: village.villagers.map(initialize),
          visitors: village.visitors?.map(initialize),
        }
      : village;
    const continuity = captureSceneContinuity(appearance, { ...session, sceneAttendance: attendance }, now.getTime());
    if (
      !retiredOpening &&
      session.continuity &&
      Math.floor(Date.parse(session.continuity.capturedAt) / 60_000) === Math.floor(now.getTime() / 60_000) &&
      JSON.stringify(session.continuity.facts) === JSON.stringify(continuity.facts) &&
      JSON.stringify(session.sceneAttendance?.occupants) === JSON.stringify(attendance.occupants) &&
      JSON.stringify(session.accompanying ?? []) === JSON.stringify(accompanying) &&
      JSON.stringify(session.departedIds ?? []) === JSON.stringify(departedIds) &&
      JSON.stringify(session.doorwayContacts ?? []) === JSON.stringify(doorwayContacts)
    )
      return session;
    return changeSession(session.id, (state) => {
      if (
        state.sceneRevision !== session.sceneRevision ||
        hasVenueOperation(state.id) ||
        (state.operation && (state.operation.status !== "complete" || state.operation.error)) ||
        narrationBlocker(state)
      )
        return;
      if (retiredOpening) {
        if (state.operation || state.status !== "opening" || state.submissions.length || state.lines.length) return;
        state.status = "active";
        state.activeIds = [];
        state.participants = [];
      }
      state.sceneAttendance = attendance;
      state.continuity = continuity;
      state.accompanying = accompanying;
      state.departedIds = departedIds;
      state.companyRefusals = state.companyRefusals?.filter(
        (row) => sameRoutine(row.actorId) && retainsCompanyRefusal(state, row),
      );
      state.movementAgreements = state.movementAgreements?.filter(
        (row) =>
          sameRoutine(row.actorId) &&
          (row.outingVenue
            ? !!contactPosition(state, row.actorId)
            : contactPosition(state, row.actorId) === state.zoneId) &&
          (row.following || row.from === state.zoneId),
      );
      state.departureDestinations = Object.fromEntries(
        Object.entries(state.departureDestinations ?? {}).filter(([id]) => departedIds.includes(id)),
      );
      state.doorwayContacts = doorwayContacts;
      // Let the access-exit path move the player before publishing any new occupancy.
      if (accessExits(state, village, venue).some((exit) => exit.actor === "player")) return;
      const people = sceneZoneOccupants(state, venue, requireSceneZoneId(state));
      if (
        people.filter((person) => village.villagers.some((resident) => resident.characterId === person.characterId))
          .length > 4
      )
        throw conflict("This Zone is full. Move to another Zone.");
      const activeIds = people.map((row) => row.characterId);
      const departed = state.activeIds.filter((id) => !activeIds.includes(id));
      const arrived = people.filter((row) => !state.activeIds.includes(row.characterId));
      for (const person of people) {
        const existing = state.participants.findIndex((row) => row.characterId === person.characterId);
        const participant = { characterId: person.characterId, name: person.name, doing: person.doing };
        if (existing < 0) state.participants.push(participant);
        else state.participants[existing] = participant;
      }
      state.activeIds = activeIds;
      if (
        state.status === "opening" &&
        !state.visitEvent &&
        activeIds.length === 0 &&
        !hasAssociatedNpc(village, venue.id)
      )
        state.status = "active";
      if (
        !retiredOpening &&
        (departed.length || arrived.length || currentMoment.dayIndex !== previousMoment.dayIndex)
      ) {
        // Report current presence, never fabricate witnessed departures or player activity during an absence.
        appendLine(state, {
          id: randomUUID(),
          role: "assistant",
          kind: "narration",
          speakerId: "__venue_scene__",
          name: "Narration",
          at: now.toISOString(),
          heardBy: ["player"],
          physicalIdsAfter: activeIds,
          presenceChange: true,
          content: [
            currentMoment.dayIndex !== previousMoment.dayIndex
              ? `${currentMoment.weekday}, ${currentMoment.dateLabel}, ${currentMoment.localTime}.`
              : `${currentMoment.localTime} ·`,
            ...departed.map(
              (id) =>
                `${state.participants.find((row) => row.characterId === id)?.name ?? "A resident"} is no longer here.`,
            ),
            ...arrived.map((person) => `${person.name} is here.`),
          ]
            .filter(Boolean)
            .join(" "),
        });
        state.recap = "";
      }
    });
  }
  return {
    canGenerateZonePicture,
    activeVenueSession,
    requireLiveVenueSession,
    touchVenueSession,
    refreshZoneParticipants,
  };
}
export type LiveScenes = ReturnType<typeof createLiveScenes>;
