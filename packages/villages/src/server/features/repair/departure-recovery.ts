import { activationScope } from "../../adapters/engine/activation-scope.js";
import type { RepairGate } from "../../adapters/storage/repair-gate.js";
import type { VillageState } from "../../domain/models/world.js";
import { VillagesRequestError } from "../../domain/rules/errors.js";
import type { RepairService } from "./repair-service.js";

type RecoveryTarget = Parameters<RepairService["recoverDeparture"]>[0];
type RecoveryStatus = "recovering" | "unmatched" | "failed";
type Attempt = { key: string; target: RecoveryTarget; status: RecoveryStatus; finished: boolean };

/** A status poll can queue recovery. The repair takes its own storage admission after the poll releases its lease. */
export function createDepartureRecovery(
  gate: Pick<RepairGate, "isIdle" | "outside" | "whenIdle">,
  recover: RepairService["recoverDeparture"],
  onFailure: (error: unknown) => void,
) {
  let current: Attempt | undefined;
  let running = false;
  let disposed = false;
  function start() {
    if (disposed || running || !current || current.finished || !gate.isIdle()) return;
    const attempt = current;
    running = true;
    void recover(attempt.target)
      .then((result) => {
        if (result === "unmatched") attempt.status = "unmatched";
        attempt.finished = true;
      })
      .catch((error: unknown) => {
        if (error instanceof VillagesRequestError && error.code === "STORAGE_SETTLING") return;
        attempt.status = "failed";
        attempt.finished = true;
        onFailure(error);
      })
      .finally(() => {
        running = false;
      });
  }
  const stop = gate.whenIdle(activationScope()?.bind(start) ?? start);
  return {
    request(state: VillageState): RecoveryStatus | undefined {
      if (disposed) return;
      const tracking = state.returnCatchup;
      const batch = tracking?.batch;
      if (
        !batch ||
        ["completed", "cancelled"].includes(batch.status) ||
        (tracking?.capture && !tracking.deferredCaptureDamaged)
      ) {
        current = undefined;
        return;
      }
      const target = { seed: state.seed, setupAt: state.setupAt, batchId: batch.id };
      const key = JSON.stringify([target, !tracking?.capture, !!tracking?.deferredCaptureDamaged]);
      if (current?.key !== key) current = { key, target, status: "recovering", finished: false };
      gate.outside(start);
      return current.status;
    },
    dispose() {
      disposed = true;
      stop();
      current = undefined;
    },
  };
}
