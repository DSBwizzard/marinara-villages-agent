import { MAX_ZONE_OVERVIEW_LENGTH } from "../../../shared/contracts/village.js";
import { rememberZoneArtwork, observedPictureKey } from "../../domain/rules/zone-observation.js";
import { sceneActorIds } from "../../domain/rules/places.js";
import { villageNow } from "../../adapters/time/clock-gate.js";
import type { VenueScene } from "../../domain/models/scene-model.js";
import type { VillageSnapshot, VillageState, VillageVenueImage } from "../../domain/models/world.js";
import { badRequest, conflict, notFound, VillagesRequestError } from "../../domain/rules/errors.js";
import { boundText, MAX_VENUE_NAME_LENGTH } from "../../domain/rules/prompt-preset.js";
import { keepAgendaPlaces } from "../../domain/rules/resident-agenda.js";
import { sceneryImageKey } from "../../domain/rules/scenery-context.js";
import { applyAccessCommand, managesAccess, readAccessCommand } from "../../domain/rules/venue-access.js";
import { venueAssignedCount, venueResidentIds } from "../../domain/rules/venue-model.js";
import { resolveVenueZone, zoneClosed } from "../../domain/rules/venue-zones.js";
import { readVenueImageContext } from "../../domain/rules/village-projections.js";
import { readHomeBuildingNames } from "../../domain/rules/world-input.js";
import { isVillageFounded } from "../../domain/rules/world-snapshot.js";
import { zonePictureBaseline, zonePictureContext } from "../../domain/rules/zone-picture.js";
import { applyVenueZoneLayout } from "../../domain/rules/venue-layout.js";
export type VillageVenueDeletionDependencies = {
  venueId: string;
  venueName: string;
  residentCharacterIds: string[];
  playerHome: boolean;
  workerCharacterIds: string[];
  pendingResidenceCharacterIds: string[];
  roomPresent: boolean;
};

/** Effectful reads remain explicit: Scene queries can reconcile an existing visit. */
export interface VenueCommandPorts {
  withSceneNavigation<T>(operation: () => Promise<T>): Promise<T>;
  readVillageState(): Promise<VillageState>;
  mutateVillageState: typeof import("../world/village-store.js").mutateVillageState;
  buildVillageSnapshot(): Promise<VillageSnapshot>;
  sceneQueries(): {
    activeVenueSession(): Promise<Pick<VenueScene, "id" | "placeId" | "zoneId"> | null>;
  };
}

/** Venue commands own their coordination; construction starts no work. */
export function createVenueCommands({
  readVillageState,
  mutateVillageState,
  buildVillageSnapshot,
  sceneQueries,
  withSceneNavigation,
}: VenueCommandPorts) {
  /** Artwork rechecks its Zone and generation context inside the mutation. */
  async function setVillageVenueImage(
    venueId: string,
    zoneId: string,
    image: VillageVenueImage | null,
    onlyIfEmpty = false,
    expectedContext?: string,
    daylight = false,
    guard?: (state: VillageState) => boolean,
    fromObservation = false,
  ): Promise<VillageSnapshot> {
    await assertVenueImageAccess(venueId, zoneId, fromObservation);
    await mutateVillageState(
      (state) => {
        const at = villageNow().toISOString();
        const venue = state.venues.find((entry) => entry.id === venueId);
        if (!venue) throw notFound("That place is no longer in the village.");
        if (guard && !guard(state))
          throw conflict("The scenery changed while its image was generated. Generate again.");
        if (!fromObservation && expectedContext && expectedContext !== sceneryImageKey(state, venue, at, zoneId))
          throw conflict("The scenery changed while its image was generated. Generate again.");

        const zone = resolveVenueZone(venue, zoneId);
        if (!zone) throw notFound("That zone no longer exists.");
        if (
          fromObservation &&
          (!zone.observed || (expectedContext && observedPictureKey(state, zone) !== expectedContext))
        )
          throw conflict("The remembered artwork changed. Generate again.");
        const renderedContext = fromObservation ? zone.observed!.context : zonePictureContext(state, venue, zone, at);
        if (onlyIfEmpty && (state.automaticZonePictures === false || zone.freezePicture || zone.picture?.removed))
          return;
        if (onlyIfEmpty && zone.image) return;
        zone.image = image;
        zone.pictureRevision = (zone.pictureRevision ?? 0) + 1;
        zone.picture = {
          reference: image ? zone.picture?.reference : undefined,
          referenceAppliedId: image ? zone.picture?.reference?.id : undefined,
          base: image,
          daylight: !!image && daylight,
          removed: !image,
          baseline: image ? zonePictureBaseline(renderedContext) : undefined,
          context: image ? renderedContext : undefined,
          lastAutomaticAt: zone.picture?.lastAutomaticAt,
          dirty: fromObservation && renderedContext !== zonePictureContext(state, venue, zone, at),
        };
        rememberZoneArtwork(zone, fromObservation);
        if (!image) zone.initialImageAttemptedAt = new Date().toISOString();
        if (zone.kind === "exterior") venue.presentation.image = image;
      },
      { memories: true },
    );
    return buildVillageSnapshot();
  }

  async function assertVenueImageAccess(venueId: string, zoneId: string, fromObservation = false): Promise<void> {
    const village = await readVillageState();
    const venue = village.venues.find((entry) => entry.id === venueId);
    if (!venue) throw notFound("That Venue is no longer here.");

    const zone = resolveVenueZone(venue, zoneId);
    if (!zone) throw notFound("That Zone no longer exists.");
    if (fromObservation) {
      if (!zone.observed) throw conflict("Reload this Zone before generating its artwork.");
    } else if (zoneClosed(village, venue, zone)) throw conflict("This Zone is not physically available yet.");
  }

  async function setVillageHomeBuildingNames(value: unknown): Promise<VillageSnapshot> {
    const names = readHomeBuildingNames(value);
    await mutateVillageState((state) => {
      state.homeBuildingNames = names;
    });
    return buildVillageSnapshot();
  }

  async function previewVillageVenueDeletion(venueId: string): Promise<VillageVenueDeletionDependencies> {
    const village = await readVillageState();
    const venue = village.venues.find((entry) => entry.id === venueId);
    if (!venue) throw notFound("That place is no longer in the village.");
    return {
      venueId,
      venueName: venue.name,
      residentCharacterIds: venueResidentIds(venue),
      playerHome: venue.occupancy.playerHome,
      workerCharacterIds: venue.workerIds ?? [],
      pendingResidenceCharacterIds: village.residences
        .filter((residence) => residence.status === "pending" && residence.proposedVenueId === venueId)
        .map((residence) => residence.characterId),
      roomPresent: (await activeVisitAtVenue(venueId)) === true,
    };
  }

  async function activeVisitAtVenue(venueId: string): Promise<boolean> {
    const { activeVenueSession } = sceneQueries();
    return (await activeVenueSession())?.placeId === venueId;
  }

  /** Host authentication identifies the player; the request cannot impersonate an NPC. */
  async function changeVenueAccess(venueId: string, value: unknown): Promise<VillageSnapshot> {
    const command = readAccessCommand(value);
    if ("sceneId" in command && command.sceneId) throw badRequest("The server resolves the active Scene.");
    const { activeVenueSession } = sceneQueries();
    const scene = await activeVenueSession();
    if (command.action === "refuse-entry" || command.action === "leave-now") {
      if (!scene || scene.placeId !== venueId)
        throw conflict("Open a Scene in this Venue before changing permission for this visit.");
      command.sceneId = scene.id;
    }
    if (command.action === "invite" && scene?.placeId === venueId) command.sceneId = scene.id;
    await mutateVillageState(
      (state) => {
        const venue = state.venues.find((row) => row.id === venueId);
        if (!venue) throw notFound("That Venue is no longer here.");
        applyAccessCommand(
          venue,
          command,
          "player",
          villageNow().toISOString(),
          ["player", ...sceneActorIds(state)],
          [],
          state.villagers.map((row) => row.characterId),
        );
      },
      { memories: true },
    );
    await activeVenueSession(); // Reconcile recorded exits before returning the next snapshot.
    return buildVillageSnapshot();
  }

  async function updateVillageVenue(venueId: string, value: unknown): Promise<VillageSnapshot> {
    await mutateVillageState((state) => {
      const index = state.venues.findIndex((venue) => venue.id === venueId);
      if (index < 0) throw notFound("That place is no longer in the village.");
      const posted =
        value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
      const disallowed = Object.keys(posted).filter(
        (key) => !["id", "name", "venueType", "imageContext"].includes(key),
      );
      if (disallowed.length) throw badRequest("Physical changes need a Project, natural gameplay, or REPAIR.");
      const current = state.venues[index]!;
      if (current.constructionStatus === "worksite") throw conflict("The worksite is governed by its build project.");
      const name = boundText(posted.name ?? current.name, MAX_VENUE_NAME_LENGTH);
      if (!name) throw badRequest("A venue needs a name.");
      if (state.venues.some((venue) => venue.id !== venueId && venue.name.toLowerCase() === name.toLowerCase()))
        throw conflict("A venue with that name already exists.");
      if (
        state.projects.some(
          (project) =>
            project.kind === "new-venue" &&
            project.status !== "complete" &&
            project.venueDraft?.name.toLowerCase() === name.toLowerCase(),
        )
      )
        throw conflict("That name is reserved by a build project.");
      current.name = name;
      current.venueType = boundText(posted.venueType ?? current.venueType, 100);
      if (posted.imageContext !== undefined) current.imageContext = readVenueImageContext(posted.imageContext);
    });
    return buildVillageSnapshot();
  }

  async function updateVenueZoneLayout(venueId: string, value: unknown): Promise<VillageSnapshot> {
    return withSceneNavigation(async () => {
      const sceneActive = !!(await sceneQueries().activeVenueSession());
      await mutateVillageState((state) => {
        const venue = state.venues.find((entry) => entry.id === venueId);
        if (!venue) throw notFound("That Venue no longer exists.");
        applyVenueZoneLayout(state, venue, value, sceneActive);
      });
      return buildVillageSnapshot();
    });
  }

  async function renameVillageZone(venueId: string, zoneId: string, value: unknown): Promise<VillageSnapshot> {
    const row = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
    if (
      Object.keys(row).some((key) => key !== "name") ||
      typeof row.name !== "string" ||
      !row.name.trim() ||
      row.name.length > MAX_VENUE_NAME_LENGTH
    )
      throw badRequest("This control changes the Zone name only.");
    await mutateVillageState((state) => {
      const venue = state.venues.find((entry) => entry.id === venueId);
      const zone = venue && resolveVenueZone(venue, zoneId);
      if (!zone) throw notFound("That Zone is no longer here.");
      zone.name = (row.name as string).trim();
      if (zone.observed) zone.observed.name = zone.name;
    });
    return buildVillageSnapshot();
  }
  async function describeVillageZone(venueId: string, zoneId: string, value: unknown): Promise<VillageSnapshot> {
    const row = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
    if (
      typeof row.overview !== "string" ||
      row.overview.length > MAX_ZONE_OVERVIEW_LENGTH ||
      typeof row.expectedOverview !== "string"
    )
      throw badRequest(`Keep the Zone description within ${MAX_ZONE_OVERVIEW_LENGTH} characters.`);
    const overview = row.overview.trim();
    await mutateVillageState((state) => {
      const venue = state.venues.find((entry) => entry.id === venueId);
      const zone = venue && resolveVenueZone(venue, zoneId);
      if (!venue || !zone) throw notFound("That Zone is no longer here.");
      if (!managesAccess(venue, zone.kind === "exterior" ? null : zone.id, "player"))
        throw new VillagesRequestError(403, "You do not manage this Zone.");
      if (!zone.observed) throw conflict("Visit this Zone before editing its description.");
      const currentOverview = zone.overview ?? "";
      if (currentOverview === overview) return false;
      if (currentOverview !== row.expectedOverview)
        throw conflict("The Zone description changed. Reopen the Zone to edit it.");
      if (overview) {
        zone.overview = overview;
        zone.observed.overview = overview;
      } else {
        delete zone.overview;
        delete zone.observed.overview;
      }
    });
    return buildVillageSnapshot();
  }
  async function deleteVillageVenue(venueId: string, confirmed: boolean): Promise<VillageSnapshot> {
    if (!confirmed) throw badRequest("Deleting a venue requires confirmation.");
    const dependencies = await previewVillageVenueDeletion(venueId);
    if (dependencies.residentCharacterIds.length || dependencies.playerHome)
      throw conflict("Move every resident, including yourself, before deleting this Residence.");
    if (dependencies.roomPresent) throw conflict("End the active Scene before deleting this venue.");
    await mutateVillageState((state) => {
      if (isVillageFounded(state)) throw conflict("Removing a founded Venue requires a Project.");
      const current = state.venues.find((venue) => venue.id === venueId);
      if (!current) throw notFound("That Venue no longer exists.");
      if (current.buildProjectId)
        throw conflict("A project-built venue requires an explicit future demolition project.");
      if (venueAssignedCount(current) > 0) throw conflict("Move every resident before deleting this Residence.");
      state.venues = state.venues.filter((venue) => venue.id !== venueId);
      keepAgendaPlaces(state);
      state.residences = state.residences.filter(
        (residence) => residence.venueId !== venueId && residence.proposedVenueId !== venueId,
      );
    });
    return buildVillageSnapshot();
  }
  return {
    setVillageVenueImage,
    assertVenueImageAccess,
    setVillageHomeBuildingNames,
    previewVillageVenueDeletion,
    changeVenueAccess,
    updateVillageVenue,
    renameVillageZone,
    describeVillageZone,
    updateVenueZoneLayout,
    deleteVillageVenue,
  };
}
export type VenueCommands = ReturnType<typeof createVenueCommands>;
