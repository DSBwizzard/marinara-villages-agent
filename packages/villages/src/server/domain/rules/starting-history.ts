import type { StartingHistoryState } from "../models/starting-history-model.js";
import type { VillageState, VillageVillager, VillageVisitor } from "../models/world.js";
import { cardCharacters } from "./visitors.js";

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
export function startingHistoryReady(state: Pick<VillageState, "villagers" | "visitors" | "startingHistory">) {
  return cardCharacters(state).every((person) => historyReviewed(state.startingHistory, person));
}
