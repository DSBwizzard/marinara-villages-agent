import type { VillageBackgroundPace } from "./village.js";
export type VillageClockRecord = {
  revision: number;
  trustedAt: string;
  replayUntilDate: string;
  advanceMs?: number;
  lastAdvance?: { actionId: string; milliseconds: number };
  /** Durable development-clock action identities, retained for replay protection. */
  advanceReceipts?: { actionId: string; milliseconds: number }[];
};
export type VillageClockView = {
  revision: number;
  timeZone: string;
  instant?: string;
  advanceMs?: number;
  worldId?: string;
  lastAdvanceActionId?: string;
  /** Receipt for the action explicitly requested by a client after an uncertain response. */
  advanceReceipt?: { actionId: string; milliseconds: number };
};
export type VillageClockRevision = { worldId: string; revision: number };
export type SimulationStep = { pace: VillageBackgroundPace; id: string; steps: number; step: number; limit: number };
export type VillageTimeAdvance = VillageClockRevision & {
  actionId: string;
  milliseconds: number;
  simulation?: SimulationStep;
};
