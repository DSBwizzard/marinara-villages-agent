import { villageNow } from "../../adapters/time/clock-gate.js";
import type { VillageSnapshot } from "../../domain/models/world.js";
import { completeResidenceMove } from "../../domain/rules/residence-move.js";
import { residenceCharacterId } from "../../domain/rules/world-input.js";
import type { buildVillageSnapshot } from "../world/snapshot.js";
import type { mutateVillageState } from "../world/village-store.js";
export interface ResidencePorts {
  mutateVillageState: typeof mutateVillageState;
  buildVillageSnapshot: typeof buildVillageSnapshot;
}
/** Commit the reviewed assignment and queue its Room details in the same Village write. */
export function createResidences(ports: ResidencePorts) {
  const { mutateVillageState, buildVillageSnapshot } = ports;

  /** Settle an approved move when the Village clock reaches it. */
  async function completeVillageResidence(
    characterValue: unknown,
    force = false,
    now = villageNow(),
  ): Promise<VillageSnapshot> {
    const characterId = residenceCharacterId(characterValue);
    await mutateVillageState(
      (state) => {
        completeResidenceMove(state, characterId, force, now);
      },
      {
        memories: (state) =>
          state.villagers.some(
            (resident) => resident.characterId === characterId && resident.sleepingZoneTouches?.status === "ready",
          ),
      },
    );
    return buildVillageSnapshot(now);
  }

  return {
    completeVillageResidence,
  };
}
export type Residences = ReturnType<typeof createResidences>;
