import type { VillageSnapshot, VillageVenue } from "../../../shared/contracts/village.js";
import { messageFrom, request, VillageApiError } from "../../shared/api.js";
import { readFileAsDataUrl } from "../../shared/presentation.js";

import type { ExplorationSheet, ExplorationTab } from "./villages-exploration.js";
import { type SetStateAction, useCallback, useRef } from "react";

export function useCloseExploration(ports: {
  element: HTMLElement;
  explorationOrigin: React.RefObject<HTMLElement>;
  explorationReturnTab: React.RefObject<ExplorationTab>;
  setExploreSheet: React.Dispatch<SetStateAction<ExplorationSheet>>;
  setOpenPlaceId: React.Dispatch<SetStateAction<string>>;
}) {
  const { element, explorationOrigin, explorationReturnTab, setExploreSheet, setOpenPlaceId } = ports;
  return useCallback(() => {
    setExploreSheet(null);
    setOpenPlaceId(null);
    requestAnimationFrame(() => {
      const target = explorationOrigin.current;
      if (target?.isConnected) target.focus({ preventScroll: true });
      else
        element
          .querySelector<HTMLElement>(`[data-explore-tab="${explorationReturnTab.current}"]`)
          ?.focus({ preventScroll: true });
    });
  }, [element, explorationOrigin, explorationReturnTab, setExploreSheet, setOpenPlaceId]);
}

export function useOpenPlace(ports: {
  venueId?: string | null;
  worldScope?: string;
  screen?: string;
  setVenueReturnTo?: React.Dispatch<SetStateAction<"home" | "menu" | "room" | "person">>;
  setVenueSection?: React.Dispatch<SetStateAction<"about" | "zones" | "arrangements">>;
  setVenueEditError?: (error: string) => void;
  setVenueEditNotice?: (notice: string) => void;
  setExploreSheet: React.Dispatch<SetStateAction<ExplorationSheet>>;
  setOpenPlaceId: React.Dispatch<SetStateAction<string>>;
  setScreen: React.Dispatch<SetStateAction<"menu" | "venue" | "home" | "setup" | "preparing" | "room" | "person">>;
  setVenueEditDraft: React.Dispatch<SetStateAction<VillageVenue>>;
  setVenueId: React.Dispatch<SetStateAction<string>>;
  setVenuePage: React.Dispatch<SetStateAction<"view" | "edit" | "proposal">>;
  setVenueZoneKey: React.Dispatch<SetStateAction<string>>;
}) {
  const { screen, setVenueReturnTo, setVenueSection, setVenueEditError, setVenueEditNotice } = ports;
  const { venueId, worldScope } = ports;
  const lastScope = useRef(worldScope);

  const { setExploreSheet, setOpenPlaceId, setScreen, setVenueEditDraft, setVenueId, setVenuePage, setVenueZoneKey } =
    ports;
  return useCallback(
    (place: VillageVenue) => {
      if (screen === "menu" || screen === "room" || screen === "person" || screen === "home")
        setVenueReturnTo?.(screen);
      setExploreSheet(null);
      setOpenPlaceId(null);
      setVenueId(place.id);
      setVenuePage("view");
      if (venueId !== place.id || lastScope.current !== worldScope) {
        setVenueSection?.("about");
        setVenueZoneKey("exterior");
      }
      lastScope.current = worldScope;
      setVenueEditDraft((current) => (current?.id === place.id ? current : null));
      setVenueEditError?.("");
      setVenueEditNotice?.("");
      setScreen("venue");
    },
    [
      screen,
      venueId,
      worldScope,
      setExploreSheet,
      setOpenPlaceId,
      setScreen,
      setVenueEditDraft,
      setVenueEditError,
      setVenueEditNotice,
      setVenueId,
      setVenuePage,
      setVenueReturnTo,
      setVenueSection,
      setVenueZoneKey,
    ],
  );
}

export function useDrawPlaceImage(ports: {
  placeBusyId: string;
  setPlaceBusyId: React.Dispatch<SetStateAction<string>>;
  setPlaceProblem: React.Dispatch<SetStateAction<{ id: string; zoneId?: string; text: string }>>;
  setSettingsError: React.Dispatch<SetStateAction<string>>;
  setSnapshot: React.Dispatch<SetStateAction<VillageSnapshot>>;
}) {
  const { placeBusyId, setPlaceBusyId, setPlaceProblem, setSettingsError, setSnapshot } = ports;
  return useCallback(
    async (venueId: string, zoneId: string) => {
      if (placeBusyId) return;
      setPlaceBusyId(venueId);
      setPlaceProblem(null);
      setSettingsError("");
      try {
        setSnapshot(
          await request<VillageSnapshot>("/locations/venue/image", {
            method: "POST",
            body: JSON.stringify({ venueId, zoneId }),
          }),
        );
      } catch (cause) {
        const message = messageFrom(cause, "That place could not be drawn.");
        const unavailable =
          cause instanceof VillageApiError &&
          (cause.status === 503 || /image generation failed \(503\)/i.test(message));
        setPlaceProblem({
          id: venueId,
          zoneId,
          text: unavailable ? "The image service is unavailable. Try again later." : message,
        });
      } finally {
        setPlaceBusyId("");
      }
    },
    [placeBusyId, setPlaceBusyId, setPlaceProblem, setSettingsError, setSnapshot],
  );
}

export function useKeepPlaceImage(ports: {
  placeBusyId: string;
  setPlaceBusyId: React.Dispatch<SetStateAction<string>>;
  setPlaceProblem: React.Dispatch<SetStateAction<{ id: string; zoneId?: string; text: string }>>;
  setSettingsError: React.Dispatch<SetStateAction<string>>;
  setSnapshot: React.Dispatch<SetStateAction<VillageSnapshot>>;
  snapshot: VillageSnapshot;
}) {
  const { placeBusyId, setPlaceBusyId, setPlaceProblem, setSettingsError, setSnapshot, snapshot } = ports;
  return useCallback(
    async (venueId: string, zoneId: string, file: File | undefined) => {
      if (!file || !snapshot || placeBusyId) return;
      setPlaceBusyId(venueId);
      setPlaceProblem(null);
      setSettingsError("");
      try {
        const mb = (bytes: number) => Math.round(bytes / 100_000) / 10;
        if (file.size > snapshot.settings.maxVenueImageBytes) {
          setPlaceProblem({
            id: venueId,
            zoneId,
            text: `That picture is ${mb(file.size)} MB and a place holds ${mb(
              snapshot.settings.maxVenueImageBytes,
            )} MB. Try a smaller copy.`,
          });
          return;
        }
        const image = await readFileAsDataUrl(file);
        setSnapshot(
          await request<VillageSnapshot>("/locations/venue/image", {
            method: "PUT",
            body: JSON.stringify({ venueId, zoneId, image }),
          }),
        );
      } catch (cause) {
        setPlaceProblem({ id: venueId, zoneId, text: messageFrom(cause, "That picture could not be kept.") });
      } finally {
        setPlaceBusyId("");
      }
    },
    [placeBusyId, setPlaceBusyId, setPlaceProblem, setSettingsError, setSnapshot, snapshot],
  );
}

export function useDropPlaceImage(ports: {
  placeBusyId: string;
  setPlaceBusyId: React.Dispatch<SetStateAction<string>>;
  setPlaceProblem: React.Dispatch<SetStateAction<{ id: string; zoneId?: string; text: string }>>;
  setSettingsError: React.Dispatch<SetStateAction<string>>;
  setSnapshot: React.Dispatch<SetStateAction<VillageSnapshot>>;
}) {
  const { placeBusyId, setPlaceBusyId, setPlaceProblem, setSettingsError, setSnapshot } = ports;
  return useCallback(
    async (venueId: string, zoneId: string) => {
      if (placeBusyId) return;
      setPlaceBusyId(venueId);
      setPlaceProblem(null);
      setSettingsError("");
      try {
        setSnapshot(
          await request<VillageSnapshot>("/locations/venue/image", {
            method: "DELETE",
            body: JSON.stringify({ venueId, zoneId }),
          }),
        );
      } catch (cause) {
        setPlaceProblem({ id: venueId, zoneId, text: messageFrom(cause, "That picture could not be taken away.") });
      } finally {
        setPlaceBusyId("");
      }
    },
    [placeBusyId, setPlaceBusyId, setPlaceProblem, setSettingsError, setSnapshot],
  );
}
