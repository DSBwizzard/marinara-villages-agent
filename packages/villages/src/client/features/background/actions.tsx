import type { BackgroundWork, VillageSnapshot } from "../../../shared/contracts/village.js";
import { request } from "../../shared/api.js";
import { createVillagesClientId } from "../../shared/request-id.js";
import { useCallback, useRef } from "react";

export function useResidentsRetryWork(ports: {
  loadAgendas: (signal?: AbortSignal) => Promise<void>;
  setSnapshot: React.Dispatch<React.SetStateAction<import("../../../shared/contracts/village.js").VillageSnapshot>>;
}) {
  const { loadAgendas, setSnapshot } = ports;
  const backgroundRetryActions = useRef(new Map<string, { id: string; instanceId: string; attempt: number }>());
  return useCallback(
    async (job: BackgroundWork, skip = false) => {
      const simulationAction = job.simulation ? (skip ? "skip" : job.savedWork ? "recover" : "retry") : undefined;
      const key = job.id + "/" + (simulationAction ?? "");
      let action = backgroundRetryActions.current.get(key);
      if (!action || action.instanceId !== job.instanceId || action.attempt !== job.attempt) {
        action = { id: createVillagesClientId(), instanceId: job.instanceId, attempt: job.attempt };
        backgroundRetryActions.current.set(key, action);
      }
      const next = await request<VillageSnapshot>("/background/retry", {
        method: "POST",
        body: JSON.stringify({
          id: job.id,
          simulationAction,
          expectedInstanceId: action.instanceId,
          expectedAttempt: action.attempt,
          actionId: action.id,
        }),
      });
      setSnapshot(next);
      if (backgroundRetryActions.current.get(key) === action) backgroundRetryActions.current.delete(key);
      await loadAgendas();
    },
    [loadAgendas, setSnapshot],
  );
}
