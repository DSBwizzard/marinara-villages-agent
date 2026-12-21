import type { StartingHistoryState } from "../models/starting-history-model.js";
import type { VillageState, VillageVillager, VillageVisitor } from "../models/world.js";

export const emptyStartingHistory = (): StartingHistoryState => ({
  reviewed: {},
  sourceHash: "",
  clarifications: [],
  conflicts: [],
});
export function historyReviewed(history: StartingHistoryState, person: VillageVillager | VillageVisitor) {
  // Older saves admitted Visitors without a history job. Only new admissions start pending.
  return (
    history.reviewed[person.characterId] === person.incarnation ||
    ("visitsEnabled" in person && !Object.hasOwn(history.reviewed, person.characterId))
  );
}
export function startingHistoryReady(
  state: Pick<VillageState, "villagers" | "visitors" | "startingHistory">,
  participants?: ReadonlySet<string>,
) {
  const ready = (person: VillageVillager | VillageVisitor) =>
    (participants && !participants.has(person.characterId)) || historyReviewed(state.startingHistory, person);
  return state.villagers.every(ready) && (state.visitors ?? []).every(ready);
}

// A finished, unusable reply can release the Village, never the unreviewed person.
export function founderCanWait(state: VillageState, person: VillageVillager) {
  return (
    historyReviewed(state.startingHistory, person) ||
    state.startingHistory.deferredFounders?.includes(person.incarnation) === true
  );
}
export function foundingHistoryReady(state: VillageState) {
  if (state.founderIncarnations)
    return state.villagers.every(
      (person) => !state.founderIncarnations!.includes(person.incarnation) || founderCanWait(state, person),
    );
  if (state.opening && state.opening.stage !== "gathering") return true;
  const marker = state.foundingPreparation;
  // Established older worlds may have relationship history but no saved Founding roster.
  if (!marker && !state.opening && Object.values(state.startingHistory.reviewed).some(Boolean)) return true;
  const ids = state.opening?.residentIds ?? [...Object.keys(marker?.tasks ?? {}), ...(marker?.completedIds ?? [])];
  const founders = ids.length ? new Set(ids) : undefined;
  return state.villagers.every(
    (person) => (founders && !founders.has(person.characterId)) || founderCanWait(state, person),
  );
}

/** Deferred founders can play but have no access to private planning until history is ready. */
export function allResidentHistoriesPending(state: VillageState) {
  return (
    state.villagers.length > 0 &&
    (!state.foundingPreparation || foundingHistoryReady(state)) &&
    state.villagers.every((person) => !historyReviewed(state.startingHistory, person))
  );
}
