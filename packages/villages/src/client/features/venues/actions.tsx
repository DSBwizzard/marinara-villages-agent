import { type SetStateAction, useCallback, useLayoutEffect, useRef } from "react";
import type { VillageSnapshot, VillageVenue } from "../../../shared/contracts/village.js";
import { messageFrom, request } from "../../shared/api.js";
import { useConfirmation } from "../../shared/confirmation.js";
import { useVillageMutationLifetime } from "../../shared/mutation-lifetime.js";
import type { ExplorationSheet, ExplorationTab } from "../exploration/villages-exploration.js";

export function useOpenVenue(ports: {
  openPlace: (place: VillageVenue) => void;
  exploreSheet: ExplorationSheet;
  explorationOrigin: React.RefObject<HTMLElement>;
  explorationReturnTab: React.RefObject<ExplorationTab>;
  setExploreSheet: React.Dispatch<SetStateAction<ExplorationSheet>>;
  setMovePrivateZoneId: React.Dispatch<SetStateAction<string>>;
  setOpenPlaceId: React.Dispatch<SetStateAction<string>>;
  setPlayerMovePrivateZoneId: React.Dispatch<SetStateAction<string>>;
  setScreen: React.Dispatch<SetStateAction<"menu" | "venue" | "home" | "setup" | "preparing" | "room" | "person">>;
}) {
  const {
    explorationOrigin,
    explorationReturnTab,
    exploreSheet,
    setExploreSheet,
    setMovePrivateZoneId,
    setPlayerMovePrivateZoneId,
    openPlace,
  } = ports;
  return useCallback(
    (place: VillageVenue) => {
      setPlayerMovePrivateZoneId("");
      setMovePrivateZoneId("");
      setExploreSheet(null);
      if (!(document.activeElement instanceof HTMLHeadingElement)) {
        explorationReturnTab.current = exploreSheet?.tab === "places" ? "places" : "map";
        explorationOrigin.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      }
      openPlace(place);
    },
    [
      explorationOrigin,
      explorationReturnTab,
      exploreSheet,
      openPlace,
      setExploreSheet,
      setMovePrivateZoneId,
      setPlayerMovePrivateZoneId,
    ],
  );
}

export function useLeaveVenue(ports: {
  screen?: string;
  venueId?: string | null;
  element?: HTMLElement;
  explorationOrigin?: React.RefObject<HTMLElement>;
  explorationReturnTab?: React.RefObject<ExplorationTab>;
  venueReturnTo?: "home" | "menu" | "room" | "person";
  setExploreSheet: React.Dispatch<SetStateAction<ExplorationSheet>>;
  setOpenPlaceId: React.Dispatch<SetStateAction<string>>;
  setScreen: React.Dispatch<SetStateAction<"menu" | "venue" | "home" | "setup" | "preparing" | "room" | "person">>;
  setVenueEditDraft: React.Dispatch<SetStateAction<VillageVenue>>;
  setVenueId: React.Dispatch<SetStateAction<string>>;
  setVenuePage: React.Dispatch<SetStateAction<"view" | "edit" | "proposal">>;
  setVenueZoneKey: React.Dispatch<SetStateAction<string>>;
}) {
  const { screen, element, explorationReturnTab, venueId, explorationOrigin, venueReturnTo } = ports;

  const { setExploreSheet, setOpenPlaceId, setScreen, setVenueEditDraft, setVenuePage } = ports;
  const focusSelector = useRef("");
  useLayoutEffect(() => {
    if (screen !== "home" || !focusSelector.current) return;
    if (!element) return;
    const restore = () => {
      if (!focusSelector.current) return true;
      const target = element.querySelector<HTMLElement>(focusSelector.current);
      if (!target) return false;
      target.focus({ preventScroll: true });
      focusSelector.current = "";
      return true;
    };
    if (restore()) return;
    // Map pins arrive after the image has loaded and its geometry has been measured.
    const observer = new MutationObserver(() => {
      if (restore()) observer.disconnect();
    });
    observer.observe(element, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [screen, element]);
  return useCallback(
    (destination?: "map") => {
      const returnTo = destination === "map" ? "home" : (venueReturnTo ?? "home");
      const places = returnTo === "home" && (destination === "map" || explorationReturnTab?.current === "places");
      const pinId =
        explorationReturnTab?.current === "map" ? venueId : explorationOrigin?.current?.getAttribute("data-pin-id");
      setExploreSheet(places ? { tab: "places" } : null);
      setVenuePage("view");
      setVenueEditDraft(null);
      setOpenPlaceId(null);
      setScreen(returnTo);
      if (returnTo === "home")
        focusSelector.current =
          places && venueId
            ? `[data-exploration-row="${CSS.escape(venueId)}"]`
            : pinId
              ? `[data-pin-id="${CSS.escape(pinId)}"]`
              : `[data-explore-tab="${explorationReturnTab?.current ?? "map"}"]`;
    },
    [
      explorationReturnTab,
      venueId,
      explorationOrigin,
      setExploreSheet,
      setVenuePage,
      setVenueEditDraft,
      setOpenPlaceId,
      setScreen,
      venueReturnTo,
    ],
  );
}

export function useRemoveVenue(ports: {
  setBusy: React.Dispatch<SetStateAction<boolean>>;
  setSettingsError: React.Dispatch<SetStateAction<string>>;
  setSnapshot: React.Dispatch<SetStateAction<VillageSnapshot>>;
  setVenuesDraft: React.Dispatch<SetStateAction<VillageVenue[]>>;
  snapshot: VillageSnapshot;
}) {
  const confirmVillages = useConfirmation();
  const { setBusy, setSettingsError, setSnapshot, setVenuesDraft, snapshot } = ports;
  const lifetime = useVillageMutationLifetime(snapshot?.isFounded, setBusy);
  return useCallback(
    async (id: string) => {
      const claim = lifetime.begin();
      if (!claim) return;
      const existing = snapshot?.settings.venues.find((venue) => venue.id === id);
      if (!existing) {
        try {
          setVenuesDraft((rows) => rows.filter((row) => row.id !== id));
        } finally {
          lifetime.finish(claim);
        }
        return;
      }
      setBusy(true);
      setSettingsError("");
      try {
        const dependencies = await request<{
          residentCharacterIds: string[];
          playerHome: boolean;
          workerCharacterIds: string[];
          pendingResidenceCharacterIds: string[];
          roomPresent: boolean;
        }>(`/locations/venue/${encodeURIComponent(id)}/dependencies`);
        if (!lifetime.owns(claim)) return;
        if (dependencies.roomPresent || dependencies.playerHome || dependencies.residentCharacterIds.length) {
          setSettingsError(
            dependencies.roomPresent
              ? "End the active Scene before deleting this Venue."
              : "Move every resident, including yourself, before deleting this Residence.",
          );
          return;
        }
        const affected = dependencies.residentCharacterIds.length + dependencies.pendingResidenceCharacterIds.length;
        const note =
          affected || dependencies.workerCharacterIds.length
            ? `This place is referenced by ${affected} pending moves and ${dependencies.workerCharacterIds.length} workers. Delete it?`
            : `Delete ${existing.name}?`;
        if (!(await confirmVillages(note)) || !lifetime.owns(claim)) return;
        const next = await request<VillageSnapshot>(`/locations/venue/${encodeURIComponent(id)}`, {
          method: "DELETE",
          body: JSON.stringify({ confirmed: true }),
        });
        if (!lifetime.owns(claim)) return;
        setSnapshot(next);
        setVenuesDraft((rows) => rows.filter((row) => row.id !== id));
      } catch (cause) {
        if (lifetime.owns(claim)) setSettingsError(messageFrom(cause, "That place could not be removed."));
      } finally {
        if (lifetime.finish(claim)) setBusy(false);
      }
    },
    [snapshot, setBusy, setSettingsError, setSnapshot, setVenuesDraft, lifetime, confirmVillages],
  );
}
