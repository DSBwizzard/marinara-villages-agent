import { chooseLetterFont } from "../../../shared/helpers/letter-font-selection.js";
import type { SpriteManagerState } from "../../../shared/contracts/sprites.js";
import { randomUUID } from "node:crypto";
import { MAX_IDENTITY_DESCRIPTION_LENGTH } from "../../../shared/contracts/resident-description.js";
import { EMPTY_RESIDENT_ADMISSION, readResidentAdmission } from "../../../shared/helpers/resident-admission.js";
import { villageNow } from "../../adapters/time/clock-gate.js";
import type { VillagerCard } from "../../domain/models/catalog-model.js";
import { PROFESSOR_MARI_ID } from "../../domain/rules/visitor-introduction.js";
import type { VillageState } from "../../domain/models/world.js";
import { unwrittenVillageAgenda } from "../../domain/rules/agenda-plan.js";
import { badRequest, conflict, notFound } from "../../domain/rules/errors.js";
import { initialIdentityDescription } from "../../domain/rules/resident-description.js";
import { venueResidentIds } from "../../domain/rules/venue-model.js";
import { venueZones } from "../../domain/rules/venue-zones.js";
import { randomVillageSeed } from "../../domain/rules/village-clock.js";
import { MAX_VILLAGERS } from "../../domain/rules/village-limits.js";
import { snapshotFromCard } from "../../domain/rules/resident-card-snapshot.js";
import { historyReviewed } from "../../domain/rules/starting-history.js";
import { canEnterFoundedVillage } from "../../domain/rules/founding-tasks.js";
import { isVillageFounded } from "../../domain/rules/world-snapshot.js";
import { villageWorldScope } from "../../domain/rules/village-identity.js";
import { clearVisitorLodging, setVisitorVisits } from "../../domain/rules/visitors.js";
import { clearSleepingZoneTouches } from "../../domain/rules/sleeping-zone-touches.js";
import type { VillageMemoryWrite } from "../../domain/models/world-repository.js";

export interface ResidentRosterPorts {
  automaticSprites?(id: string): Promise<SpriteManagerState | null>;
  preparedSpriteManager?(
    id: string,
    revision?: number,
  ): Promise<import("../../../shared/contracts/sprites.js").SpriteManagerState | null>;
  readVillageState(): Promise<VillageState>;
  mutateVillageState(update: (state: VillageState) => void, options?: VillageMemoryWrite): Promise<VillageState>;
  findVillagerCard(id: string): Promise<VillagerCard | null>;
  queueVillagerAgenda(characterId: string): Promise<void>;
  queueStartingTies?(): Promise<void>;
  retireBackgroundResident(state: VillageState, characterId: string): void;
}

/** Roster commands own their saved-world, library and background connections. Construction is inert. */
export function createResidentRoster({
  preparedSpriteManager,
  automaticSprites,
  readVillageState,
  mutateVillageState,
  findVillagerCard,
  queueVillagerAgenda,
  queueStartingTies,
  retireBackgroundResident,
}: ResidentRosterPorts) {
  /**
   * Move a card into the village.
   *
   * The complete card snapshot is captured at this moment so the village keeps
   * working if the source card is later deleted.
   *
   * Nothing is written to the transcript here, and that is the whole of the
   * change from how this used to work: the card's own opening line is NOT the
   * villager's greeting any more. See `greetVillager` for why.
   */
  async function addVillager(
    characterId: string,
    spriteSetupRevision?: number,
    admissionValue?: unknown,
    source?: { kind: "library" | "visitor"; scope: string },
  ): Promise<void> {
    const admission =
      admissionValue === undefined ? { ...EMPTY_RESIDENT_ADMISSION } : readResidentAdmission(admissionValue);
    if (!admission)
      throw badRequest("Use a homeworld within 120 characters and starting situation within 1,200 characters.");
    const movingVisitor = source?.kind === "visitor";
    const card = movingVisitor ? null : await findVillagerCard(characterId);
    if (!movingVisitor && !card) throw notFound("That character is not in your library.");
    const village = await readVillageState();
    if (characterId === PROFESSOR_MARI_ID && village.visitorIntroduction && !village.visitorIntroduction.completedAt)
      throw badRequest("Meet Professor Mari on her first visit before moving her in.");
    const worldScope = villageWorldScope(village);
    if (source && (worldScope !== source.scope || !isVillageFounded(village))) throw conflict("The Village changed.");
    if (source?.kind === "library" && !canEnterFoundedVillage(village))
      throw conflict("Finish Founding before adding Villagers.");
    const expectedVisitor = village.visitors?.find((person) => person.characterId === characterId);
    const alreadyResident = village.villagers.some((villager) => villager.characterId === characterId);
    if (movingVisitor && !expectedVisitor && !alreadyResident) throw notFound("That Visitor is no longer here.");
    if (expectedVisitor && !movingVisitor) throw conflict("Use Move in from this Visitor’s profile.");
    if (!alreadyResident && village.villagers.length >= MAX_VILLAGERS) {
      throw badRequest(`A village holds at most ${MAX_VILLAGERS} villagers.`);
    }

    let movedIn = false;
    let promoted = false;
    if (!alreadyResident) {
      const spriteManager = expectedVisitor
        ? null
        : ((await preparedSpriteManager?.(characterId, spriteSetupRevision)) ??
          (await automaticSprites?.(characterId)));
      const addedAt = villageNow().toISOString();
      const incarnation = randomUUID();
      const letterFontId = chooseLetterFont(randomVillageSeed());
      await mutateVillageState((state) => {
        movedIn = false;
        promoted = false;
        if (villageWorldScope(state) !== worldScope || (source && !isVillageFounded(state)))
          throw conflict("The Village changed.");
        if (source?.kind === "library" && !canEnterFoundedVillage(state))
          throw conflict("Finish Founding before adding Villagers.");
        if (characterId === state.playerPersonaId) throw badRequest("Your Persona already lives here.");
        if (state.villagers.some((villager) => villager.characterId === characterId)) return;
        if (state.villagers.length >= MAX_VILLAGERS) {
          throw badRequest(`A village holds at most ${MAX_VILLAGERS} villagers.`);
        }
        // Begin with a complete local agenda, then replace it with the village's
        // authored answer. A model outage cannot leave a resident without a day.
        // "somebody moves in" and then "and here is what they are after". A move
        // that failed because the model was down would be a villager who exists
        // everywhere except on the map.
        const visitor = state.visitors?.find((person) => person.characterId === characterId);
        if (visitor?.incarnation !== expectedVisitor?.incarnation)
          throw conflict("This Visitor changed. Reopen People.");
        if (visitor && !visitor.firstMetAt) throw badRequest("Meet this Visitor before moving them in.");
        state.villagers.push({
          incarnation: visitor?.incarnation ?? incarnation,
          characterId,
          letterFontId:
            visitor?.letterFontId ??
            (state.formerLetterFonts && Object.hasOwn(state.formerLetterFonts, characterId)
              ? state.formerLetterFonts[characterId]
              : undefined) ??
            letterFontId,
          admission,
          spriteManager: visitor?.spriteManager ?? spriteManager,
          ...(visitor?.sprite ? { sprite: visitor.sprite } : {}),
          ...(visitor?.signature ? { signature: visitor.signature } : {}),
          identityDescription: visitor?.identityDescription ?? initialIdentityDescription(),
          agendaGeneration: "arrival-" + addedAt,
          cardSnapshot: visitor?.cardSnapshot ?? { ...snapshotFromCard(card!, 1), capturedAt: addedAt },
          addedAt: visitor?.addedAt ?? addedAt,
          agenda: unwrittenVillageAgenda(villageNow()),
        });
        if (visitor) {
          clearVisitorLodging(state, visitor);
          state.visitors = state.visitors!.filter((person) => person.characterId !== characterId);
        }
        if (visitor && historyReviewed(state.startingHistory, visitor)) {
          state.startingHistory.reviewed[characterId] = visitor.incarnation;
          promoted = true;
        }
        movedIn = true;
      });
    }

    // Only for a villager who actually moved in just now, and never fatal. A
    // failure here leaves the null that the tick's backfill is looking for, so the
    // only cost is that this villager has nothing to say for themselves until the
    // next part of the day.
    if (movedIn) {
      await queueVillagerAgenda(characterId);
      if (!promoted) await queueStartingTies?.();
    }
  }

  async function setVisitor(characterId: string, scope: string, visitsEnabled: boolean) {
    const village = await readVillageState();
    if (characterId === PROFESSOR_MARI_ID && village.visitorIntroduction && !village.visitorIntroduction.completedAt)
      throw badRequest("Professor Mari will introduce Visitors on her first visit.");
    if (!village.foundedAt || villageWorldScope(village) !== scope) throw conflict("The Village changed.");
    const existing = village.visitors?.some((person) => person.characterId === characterId);
    const card = existing ? null : await findVillagerCard(characterId);
    const spriteManager = card && visitsEnabled ? await automaticSprites?.(characterId) : undefined;
    const addedAt = villageNow().toISOString();
    const incarnation = randomUUID();
    const letterFontId = chooseLetterFont(randomVillageSeed());
    const updated = await mutateVillageState((state) => {
      if (villageWorldScope(state) !== scope) throw conflict("The Village changed.");
      if (
        state.villagers.some((person) => person.characterId === characterId) ||
        characterId === state.playerPersonaId ||
        characterId === "player" ||
        characterId.startsWith("npc:")
      )
        throw badRequest("Choose an unused Character Card.");
      const visitor = state.visitors?.find((person) => person.characterId === characterId);
      if (visitor) {
        setVisitorVisits(state, visitor, visitsEnabled, incarnation, addedAt);
        return;
      }
      if (!visitsEnabled || !card) throw notFound("That character is not in your library.");
      state.startingHistory.reviewed[characterId] = null;
      (state.visitors ??= []).push({
        characterId,
        incarnation,
        letterFontId,
        addedAt,
        cardSnapshot: { ...snapshotFromCard(card, 1), capturedAt: addedAt },
        ...(spriteManager ? { spriteManager } : {}),
        visitsEnabled,
        visitsRevision: incarnation,
      });
    });
    if (updated.visitors?.some((person) => person.incarnation === incarnation)) await queueStartingTies?.();
  }

  /** Remove a villager from the village roster. */
  async function removeVillager(characterId: string): Promise<void> {
    let removed = false;
    const remove = (state: VillageState) => {
      const departing = state.villagers.find((villager) => villager.characterId === characterId);
      if (departing) {
        clearSleepingZoneTouches(state, departing);
        if (state.startingHistory.cardPassages) delete state.startingHistory.cardPassages[characterId];
        state.startingHistory.conflicts = state.startingHistory.conflicts.filter(
          (row) => !row.actorIds.includes(characterId),
        );
        for (const answer of state.startingHistory.clarifications)
          if (answer.actorIds.includes(characterId)) answer.retired = true;
        state.formerLetterFonts ??= {};
        Object.defineProperty(state.formerLetterFonts, characterId, {
          value: departing.letterFontId,
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
      const remaining = state.villagers.filter((villager) => villager.characterId !== characterId);
      removed = remaining.length !== state.villagers.length;
      if (removed) state.villagers = remaining;
      state.residences = state.residences.filter((move) => move.characterId !== characterId);
      for (const venue of state.venues) {
        if (venueResidentIds(venue).includes(characterId)) {
          const at = villageNow().toISOString();
          venue.zones ??= venueZones(venue);
          venue.layoutVersion = 1;
          const personal = venue.privateSpaces?.filter((space) => space.ownerId === characterId) ?? [];
          if (personal.length)
            venue.archivedPrivateSpaces = [
              ...(venue.archivedPrivateSpaces ?? []),
              ...personal.map((space) => ({ ownerId: characterId, archivedAt: at, space: structuredClone(space) })),
            ].slice(-32);
          for (const zone of venue.zones.filter((zone) => zone.ownerId === characterId)) {
            zone.ownerId = undefined;
            if (zone.access) {
              zone.access.managerIds = zone.access.managerIds?.filter((id) => id !== characterId) ?? null;
              zone.access.inviterIds = zone.access.inviterIds.filter((id) => id !== characterId);
              zone.access.memberIds = zone.access.memberIds.filter((id) => id !== characterId);
            }
          }
          venue.residentIds = venueResidentIds(venue).filter((id) => id !== characterId);
          venue.occupancy.residentCharacterId = venue.residentIds[0] ?? null;
        }
        if (venue.destinations) delete venue.destinations[characterId];
        venue.workerIds = venue.workerIds?.filter((id) => id !== characterId);
        if (venue.access) {
          venue.access.work = venue.access.work?.filter((row) => row.characterId !== characterId);
          venue.access.workOffers = venue.access.workOffers?.filter((row) => !row.requiredIds.includes(characterId));
        }
        for (const zone of venue.zones ?? [])
          zone.controllerIds = zone.controllerIds?.filter((id) => id !== characterId);
      }
      retireBackgroundResident(state, characterId);
    };
    await mutateVillageState(remove, {
      memories: (state) =>
        state.villagers.some(
          (resident) => resident.characterId === characterId && resident.sleepingZoneTouches?.status === "ready",
        ),
    });
    if (!removed) throw notFound("That villager does not live here.");
  }
  async function editIdentityDescription(characterId: string, value: unknown): Promise<void> {
    const body = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
    if (
      typeof body.text !== "string" ||
      body.text.length > MAX_IDENTITY_DESCRIPTION_LENGTH ||
      typeof body.revision !== "string"
    )
      throw badRequest("Use a description of at most 240 characters.");
    const text = body.text.trim();
    await mutateVillageState((state) => {
      const resident = state.villagers.find((row) => row.characterId === characterId);
      if (!resident) throw notFound("That villager does not live here.");
      if ((resident.identityDescription?.revision ?? "") !== body.revision)
        throw conflict("Description changed. Reopen the editor to try again.");
      resident.identityDescription = { text, revision: randomVillageSeed(), initialGenerationComplete: true };
    });
  }
  return { addVillager, setVisitor, removeVillager, editIdentityDescription };
}
export type ResidentRoster = ReturnType<typeof createResidentRoster>;
