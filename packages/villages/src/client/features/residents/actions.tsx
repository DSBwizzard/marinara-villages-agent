import { type SetStateAction, useCallback, useLayoutEffect, useRef } from "react";
import type {
  AgendaListResponse,
  VillagerAgendaView,
  VillagerRefreshPreview,
  VillageSnapshot,
} from "../../../shared/contracts/village.js";
import { invalidatesRead, messageFrom, request, VILLAGE_ACCESS_DENIED } from "../../shared/api.js";

export function useLoadAgendas(ports: {
  worldScope: string;
  agendaRevision: React.RefObject<number>;
  setAgendas: React.Dispatch<SetStateAction<VillagerAgendaView[]>>;
  setError: React.Dispatch<SetStateAction<string>>;
}) {
  const { setAgendas, setError, worldScope, agendaRevision } = ports;
  const scope = useRef(worldScope);
  scope.current = worldScope;
  const active = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    setAgendas(null);
    const denied = () => {
      active.current?.abort();
      setAgendas(null);
    };
    window.addEventListener(VILLAGE_ACCESS_DENIED, denied);
    return () => {
      active.current?.abort();
      window.removeEventListener(VILLAGE_ACCESS_DENIED, denied);
    };
  }, [worldScope, setAgendas]);
  return useCallback(
    async (signal?: AbortSignal) => {
      if (scope.current !== worldScope) return;
      active.current?.abort();
      const controller = new AbortController();
      active.current = controller;
      const requestSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
      const revision = agendaRevision.current;
      try {
        const response = await request<AgendaListResponse>("/agendas", { signal: requestSignal });
        if (requestSignal.aborted || revision !== agendaRevision.current) return;
        setAgendas(response.villagers);
      } catch (cause) {
        if (requestSignal.aborted || revision !== agendaRevision.current) return;
        if (invalidatesRead(cause)) setAgendas(null);
        setError(messageFrom(cause, "Could not read the Agenda status."));
      }
    },
    [setAgendas, setError, worldScope, agendaRevision],
  );
}

export function usePreviewVillagerRefresh(ports: {
  setError: React.Dispatch<SetStateAction<string>>;
  setRefreshBusyId: React.Dispatch<SetStateAction<string>>;
  setRefreshPreviews: React.Dispatch<SetStateAction<Record<string, VillagerRefreshPreview>>>;
}) {
  const { setError, setRefreshBusyId, setRefreshPreviews } = ports;
  return useCallback(
    async (characterId: string) => {
      setRefreshBusyId(characterId);
      try {
        const preview = await request<VillagerRefreshPreview>(`/villagers/${encodeURIComponent(characterId)}/refresh`);
        setRefreshPreviews((current) => ({ ...current, [characterId]: preview }));
        setError("");
      } catch (cause) {
        setError(messageFrom(cause, "That villager's card could not be compared."));
      } finally {
        setRefreshBusyId("");
      }
    },
    [setError, setRefreshBusyId, setRefreshPreviews],
  );
}

export function useApplyVillagerRefresh(ports: {
  setError: React.Dispatch<SetStateAction<string>>;
  setRefreshBusyId: React.Dispatch<SetStateAction<string>>;
  setRefreshPreviews: React.Dispatch<SetStateAction<Record<string, VillagerRefreshPreview>>>;
  setSnapshot: React.Dispatch<SetStateAction<VillageSnapshot>>;
}) {
  const { setError, setRefreshBusyId, setRefreshPreviews, setSnapshot } = ports;
  return useCallback(
    async (characterId: string) => {
      setRefreshBusyId(characterId);
      try {
        setSnapshot(
          await request<VillageSnapshot>(`/villagers/${encodeURIComponent(characterId)}/refresh`, {
            method: "POST",
          }),
        );
        setRefreshPreviews((current) => {
          const next = { ...current };
          delete next[characterId];
          return next;
        });
        setError("");
      } catch (cause) {
        setError(messageFrom(cause, "That villager's card could not be refreshed."));
      } finally {
        setRefreshBusyId("");
      }
    },
    [setError, setRefreshBusyId, setRefreshPreviews, setSnapshot],
  );
}
