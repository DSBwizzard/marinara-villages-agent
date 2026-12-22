import type { VillageBackgroundPace } from "./village.js";
export type VillageClockRecord = {
  revision: number;
  trustedAt: string;
  /** Persist the exact instant until the next DEBUG step or release. */
  simulationAt?: number;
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
  simulationHeld?: boolean;
  advanceMs?: number;
  worldId?: string;
  lastAdvanceActionId?: string;
  /** Receipt for the action explicitly requested by a client after an uncertain response. */
  advanceReceipt?: { actionId: string; milliseconds: number };
};
export type SimulationRepeat = {
  runId: string;
  revision: number;
  pace: VillageBackgroundPace;
  residents: number;
};
export type VillageClockRevision = { worldId: string; revision: number; finishSimulation?: string };
export type SimulationStep = {
  pace: VillageBackgroundPace;
  id: string;
  steps: number;
  step: number;
  startingPoint?: string;
};
export type VillageTimeAdvance = VillageClockRevision & {
  actionId: string;
  milliseconds: number;
  simulation?: SimulationStep;
};
