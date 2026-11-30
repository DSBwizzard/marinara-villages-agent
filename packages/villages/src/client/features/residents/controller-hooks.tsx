import type { VillageVillagerView } from "../../../shared/contracts/village.js";
import { useCallback } from "react";

export function useResidentsStandingAt(ports: {
  snapshot: import("../../../shared/contracts/village.js").VillageSnapshot;
}) {
  const { snapshot } = ports;
  return useCallback(
    (placeId: string): VillageVillagerView[] =>
      (snapshot?.villagers ?? []).filter((villager) => villager.place?.id === placeId),
    [snapshot],
  );
}

export function useResidentsNameOfCharacter(ports: {
  catalog: import("../../../shared/contracts/village.js").CatalogEntry[];
  snapshot: import("../../../shared/contracts/village.js").VillageSnapshot;
}) {
  const { catalog, snapshot } = ports;
  return useCallback(
    (characterId: string | null): string => {
      if (!characterId) return "";
      return (
        catalog?.find((entry) => entry.id === characterId)?.name ??
        snapshot?.villagers.find((villager) => villager.characterId === characterId)?.name ??
        ""
      );
    },
    [catalog, snapshot],
  );
}
