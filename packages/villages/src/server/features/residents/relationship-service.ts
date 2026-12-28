import { readPlayerIdentity } from "../../domain/rules/player-identity.js";
import { historyReviewed, startingHistoryReady } from "../../domain/rules/starting-history.js";
import {
  continuityRelationships,
  inspectContinuityRelationships,
  inspectPerspectiveHeads,
} from "../../domain/rules/continuity-library.js";
import type { RelationshipInspectView, RelationshipView } from "../../../shared/contracts/relationships.js";
import type { readVillageState } from "../world/village-store.js";
import { findCardCharacter, knownCardCharacters } from "../../domain/rules/visitors.js";
export type RelationshipPorts = {
  backgroundWorkSummaries?: typeof import("../../jobs/background-work.js").backgroundWorkSummaries;
  chooseStartingLore?: (value: unknown) => Promise<void>;
  clarifyStartingTies?: (value: unknown) => Promise<void>;
  readVillageState: typeof readVillageState;
  now(): Date;
};
/** Both reads are pure projections. Inspect is an explicit, separate privacy boundary. */
export function createRelationships(ports: RelationshipPorts) {
  async function readRelationshipsView(): Promise<RelationshipView> {
    const village = await ports.readVillageState();
    return {
      profiles: continuityRelationships(village, ports.now().toISOString()),
      starting: {
        pending: !startingHistoryReady(village),
        ...(!startingHistoryReady(village) && village.startingHistory.loreReview
          ? { loreReview: village.startingHistory.loreReview }
          : {}),
      },
    };
  }
  async function readRelationshipsInspect(): Promise<RelationshipInspectView> {
    const village = await ports.readVillageState(),
      at = ports.now().toISOString(),
      currentPerspective = inspectPerspectiveHeads(village);
    const name = (id: string) =>
      id === "player"
        ? readPlayerIdentity(village).name || "Player"
        : (findCardCharacter(village, id)?.cardSnapshot.name ?? "Former resident");
    return {
      processing: ((await ports.backgroundWorkSummaries?.()) ?? [])
        .filter((row) => ["starting-ties", "resident-planning", "personal-mail"].includes(row.kind))
        .map((row) => ({
          id: row.id,
          kind: row.kind,
          instanceId: row.instanceId,
          attempt: row.attempt,
          label: row.label,
          status: row.status,
          message: row.error,
          requests: row.requests,
          tokens: row.tokens,
        })),
      residents: knownCardCharacters(village).map((person) => ({
        characterId: person.characterId,
        name: name(person.characterId),
        initialized: historyReviewed(village.startingHistory, person),
        entries: inspectContinuityRelationships(village, person.characterId, at, currentPerspective),
      })),
      conflicts: village.startingHistory.conflicts.map((row) => ({
        question: row.question,
        residents: row.actorIds.map(name),
        sourceIds: row.citations.map((citation) => citation.sourceId),
        actorIds: row.actorIds,
        sourceHash: village.startingHistory.sourceHash,
      })),
    };
  }
  async function clarifyRelationships(value: unknown) {
    if (!ports.clarifyStartingTies) throw new Error("History clarification unavailable.");
    await ports.clarifyStartingTies(value);
    return readRelationshipsInspect();
  }
  async function chooseStartingLore(value: unknown) {
    if (!ports.chooseStartingLore) throw new Error("Starting lore preparation is unavailable.");
    await ports.chooseStartingLore(value);
    return { ok: true };
  }
  return { chooseStartingLore, readRelationshipsView, readRelationshipsInspect, clarifyRelationships };
}
export type RelationshipService = ReturnType<typeof createRelationships>;
