import { ErrorNotice } from "../../shared/ErrorNotice.js";
import { createVillagesClientId } from "../../shared/request-id.js";
import type { VillageSnapshot, VillageVenue } from "../../../shared/contracts/village.js";
import { MapStage } from "./MapStage.js";
import { ExplorationNavigation, MapIcon } from "./villages-exploration.js";
import { messageFrom, request } from "../../shared/api.js";
import { ELEMENT_TAG } from "../../shared/constants.js";
import { VillageIcon } from "../../shared/VillageIcon.js";
import { ArtworkImage } from "../../shared/ArtworkImage.js";
import { HomeDateWeather, placeSpot } from "../../shared/presentation.js";
import { RetainedView } from "../../shared/RetainedView.js";
import { useLetterFont } from "../../shared/letter-font-css.js";
import { useVillageLighting } from "../../shared/useVillageLighting.js";
import type { ExplorationScreenController } from "./screen-contracts.js";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { PlacesDirectory } from "./PlacesDirectory.js";
import { PlayerAgenda } from "../residents/PlayerAgenda.js";

type MarkerDraft = {
  mapId: string;
  revision: number;
  placements: Record<string, { x: number | null; y: number | null }>;
  original: string;
  selected: string;
};

export function ExplorationScreen({
  controller,
  openMapVenue,
  daylight,
  arrival,
}: {
  controller: ExplorationScreenController;
  openMapVenue: (place: VillageVenue) => void;
  daylight: boolean;
  arrival?: ReactNode;
}) {
  const lighting = useVillageLighting(controller.snapshot?.village);
  const {
    selectedMap,
    setSelectedMapId,
    showAllMaps: overviewRequested,
    setShowAllMaps,
    room,
    returnToScene,
    busy,
    closeExploration,
    error,
    explorationOrigin,
    explorationReturnTab,
    explorationSearch,
    exploreSheet,
    lastSceneEnding,
    mobile,
    navigationView,
    openMenu,
    openPlace,
    openPlaceId,
    placingPlace,
    setPlacingPlace,
    savedPins,
    savedTownMapShape,
    savedTownMapView,
    setBusy,
    setError,
    setExplorationSearch,
    setExploreSheet,
    setNavigationView,
    setOpenPlaceId,
    setSnapshot,
    settingsError,
    snapshot,
    townMapImage,
  } = controller;
  useLetterFont("lora");
  const inScene = !!room && room.status !== "closed";
  const [agendaOpen, setAgendaOpen] = useState(false);
  const showAllMaps = overviewRequested && !inScene;
  const directoryVenue = useRef<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRoot = useRef<HTMLDivElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  function closeHeaderMenu() {
    setMenuOpen(false);
    menuButton.current?.focus({ preventScroll: true });
  }
  useEffect(() => {
    if (!menuOpen) return;
    const dismiss = (event: Event) => {
      if (menuRoot.current && !event.composedPath().includes(menuRoot.current)) setMenuOpen(false);
    };
    document.addEventListener("pointerdown", dismiss, true);
    document.addEventListener("focusin", dismiss, true);
    return () => {
      document.removeEventListener("pointerdown", dismiss, true);
      document.removeEventListener("focusin", dismiss, true);
    };
  }, [menuOpen]);
  const mapHeading = useRef<HTMLHeadingElement>(null);
  const choosingMap = useRef(showAllMaps);
  useEffect(() => {
    if (showAllMaps) mapHeading.current?.focus({ preventScroll: true });
    else if (choosingMap.current) menuButton.current?.focus({ preventScroll: true });
    choosingMap.current = showAllMaps;
  }, [showAllMaps]);
  const [markerDraft, setMarkerDraft] = useState<MarkerDraft | null>(null);
  const [markerError, setMarkerError] = useState("");
  const [hasSavedMarkers, setHasSavedMarkers] = useState(false);
  const markerKey =
    selectedMap && snapshot?.settings.maps[0]?.id
      ? `villages-marker-draft:${snapshot.settings.maps[0].id}:${selectedMap.id}`
      : "";
  useEffect(() => {
    try {
      setHasSavedMarkers(!!markerKey && !!sessionStorage.getItem(markerKey));
    } catch {
      setHasSavedMarkers(false);
    }
  }, [markerKey]);
  const updateMarkerDraft = (draft: MarkerDraft) => {
    try {
      if (!markerKey) throw new Error("Missing map");
      sessionStorage.setItem(markerKey, JSON.stringify(draft));
      setHasSavedMarkers(true);
      setMarkerDraft(draft);
      setMarkerError("");
      return true;
    } catch {
      setMarkerError("Marker draft could not be saved on this device. Try again or cancel.");
      return false;
    }
  };
  const places = (snapshot?.settings.venues ?? []).filter((venue) => venue.presentation.mapId === selectedMap?.id);
  const startMarkers = () => {
    if (!selectedMap || !snapshot) return;
    try {
      const saved = markerKey && sessionStorage.getItem(markerKey);
      if (saved) {
        const draft = JSON.parse(saved) as MarkerDraft;
        if (draft.mapId === selectedMap.id && draft.placements && typeof draft.original === "string") {
          setMarkerError("");
          setExploreSheet(null);
          setOpenPlaceId(null);
          setMarkerDraft(draft);
          return;
        }
      }
    } catch {
      setMarkerError("Could not restore the marker draft on this device.");
      return;
    }
    const placements = Object.fromEntries([
      ...places.map((venue) => [venue.id, { x: venue.presentation.x, y: venue.presentation.y }]),
    ]);
    if (
      !updateMarkerDraft({
        mapId: selectedMap.id,
        revision: selectedMap.revision,
        placements,
        original: JSON.stringify(placements),
        selected: "",
      })
    )
      return;
    setExploreSheet(null);
    setOpenPlaceId(null);
  };
  const moveMarker = (id: string, x: number, y: number) => {
    if (!markerDraft?.placements[id]) return;
    updateMarkerDraft({ ...markerDraft, selected: id, placements: { ...markerDraft.placements, [id]: { x, y } } });
  };
  const saveMarkers = async () => {
    if (!markerDraft || busy) return;
    setBusy(true);
    setMarkerError("");
    try {
      const next = await request<VillageSnapshot>(`/maps/${encodeURIComponent(markerDraft.mapId)}`, {
        method: "PUT",
        body: JSON.stringify({
          expectedRevision: markerDraft.revision,
          placements: Object.entries(markerDraft.placements).map(([venueId, point]) => ({ venueId, ...point })),
        }),
      });
      setSnapshot(next);
      try {
        sessionStorage.removeItem(markerKey);
      } catch {
        setMarkerError("Markers saved, but the local draft could not be cleared. Cancel it when storage is available.");
        return;
      }
      setHasSavedMarkers(false);
      setMarkerDraft(null);
    } catch (cause) {
      setMarkerError(messageFrom(cause, "The marker positions could not be saved."));
    } finally {
      setBusy(false);
    }
  };
  const navigatorOpen = exploreSheet?.tab === "places";
  const pins = markerDraft
    ? places.flatMap((place) => {
        const point = markerDraft.placements[place.id];
        if (point?.x == null || point.y == null) return [];
        return [
          {
            id: place.id,
            x: point.x,
            y: point.y,
            text: place.name,
            tone: "venue" as const,
            selected: place.id === markerDraft.selected,
            onSelect: !busy ? () => updateMarkerDraft({ ...markerDraft, selected: place.id }) : undefined,
          },
        ];
      })
    : savedPins
        .filter((pin) => pin.kind !== "person")
        .map((pin) => {
          const place = places.find((entry) => entry.id === pin.id);
          return {
            ...pin,
            text: place?.name ?? pin.text,
            selected: pin.id === openPlaceId,
            onSelect: place && !busy && !placingPlace ? () => openMapVenue(place) : undefined,
          };
        });
  const navigation = (
    <ExplorationNavigation
      active={mobile ? (exploreSheet?.tab ?? "map") : "map"}
      compact={mobile}
      disabled={!snapshot || busy || !!arrival}
      onChoose={(tab, button) => {
        explorationOrigin.current = button;
        explorationReturnTab.current = tab;
        setShowAllMaps(false);
        if (tab === "map") {
          closeExploration();
        } else if (tab === "places") {
          setExploreSheet({ tab: "places" });
        } else {
          openMenu(tab === "people" ? "villagers" : "index");
        }
      }}
    />
  );
  return (
    <div
      className={`${ELEMENT_TAG}-root ${ELEMENT_TAG}-home ${ELEMENT_TAG}-home-full`}
      data-mobile={mobile ? "true" : "false"}
      data-theme={daylight ? "day" : "night"}
    >
      <div
        className={`${ELEMENT_TAG}-home-bar`}
        inert={!!arrival}
        style={arrival ? { visibility: "hidden" } : undefined}
      >
        <span className={`${ELEMENT_TAG}-map-identity`}>
          <strong>{snapshot?.village.name}</strong>
          <HomeDateWeather
            compact={mobile}
            night={lighting === "night"}
            weather={snapshot?.village.weather ?? ""}
            village={snapshot?.village}
          />
          {!mobile && (
            <span role="img" aria-label={lighting} title={lighting}>
              {lighting === "night" ? "🌙" : lighting === "evening" ? "🌇" : lighting === "morning" ? "🌅" : "☀️"}
            </span>
          )}
        </span>
        {!mobile && !markerDraft ? navigation : null}
        <div
          className={ELEMENT_TAG + "-home-bar-actions"}
          ref={menuRoot}
          onKeyDown={(event) => {
            if (event.key === "Escape" && menuOpen) {
              event.preventDefault();
              event.stopPropagation();
              closeHeaderMenu();
            }
          }}
        >
          <button
            type="button"
            ref={menuButton}
            className={ELEMENT_TAG + "-menu-launch"}
            aria-label={snapshot?.mailboxUnread ? "Village menu, unread mail" : "Village menu"}
            title="Village menu"
            aria-expanded={menuOpen}
            disabled={!!markerDraft}
            onClick={() => setMenuOpen(!menuOpen)}
          >
            <MapIcon name="menu" />
            {snapshot?.mailboxUnread && !menuOpen ? (
              <span className={ELEMENT_TAG + "-mailbox-dot"} aria-hidden="true" />
            ) : null}
          </button>
          {menuOpen && (
            <nav className={ELEMENT_TAG + "-header-menu"} aria-label="Village menu">
              <button
                type="button"
                disabled={busy || !snapshot}
                aria-haspopup="dialog"
                onClick={() => {
                  closeHeaderMenu();
                  setAgendaOpen(true);
                }}
              >
                <VillageIcon name="calendar" />
                Agenda
              </button>
              <button
                type="button"
                aria-label={snapshot?.mailboxUnread ? "Mailbox, unread mail" : "Mailbox"}
                onClick={() => {
                  closeHeaderMenu();
                  controller.setMailboxOpen(true);
                }}
              >
                <VillageIcon name="mailbox" />
                Mailbox
                {snapshot?.mailboxUnread ? <span className={ELEMENT_TAG + "-mailbox-dot"} aria-hidden="true" /> : null}
              </button>
              {!inScene && (
                <button
                  type="button"
                  disabled={busy || !snapshot}
                  onClick={() => {
                    closeHeaderMenu();
                    setOpenPlaceId(null);
                    setExploreSheet(null);
                    setShowAllMaps(true);
                  }}
                >
                  <MapIcon name="map" />
                  Maps
                </button>
              )}
            </nav>
          )}
        </div>
      </div>
      {agendaOpen && snapshot ? <PlayerAgenda onClose={() => setAgendaOpen(false)} /> : null}
      {placingPlace || markerDraft ? (
        <div className={ELEMENT_TAG + "-maps-toolbar"}>
          {placingPlace ? (
            <>
              <span>Choose a map position for {placingPlace.name}.</span>
              <button type="button" onClick={() => setPlacingPlace(null)}>
                Cancel placement
              </button>
            </>
          ) : null}
          {!showAllMaps && selectedMap ? (
            markerDraft ? (
              <>
                <label>
                  Venue{" "}
                  <select
                    aria-label="Move Venue"
                    disabled={busy}
                    value={markerDraft.selected}
                    onChange={(event) => updateMarkerDraft({ ...markerDraft, selected: event.target.value })}
                  >
                    <option value="">Choose Venue</option>
                    {places.map((place) => (
                      <option key={place.id} value={place.id}>
                        {place.name}
                      </option>
                    ))}
                  </select>
                </label>
                <span>Choose a Venue, then tap the map or use arrow keys on the map or marker.</span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    try {
                      sessionStorage.removeItem(markerKey);
                    } catch {
                      setMarkerError("Could not discard the marker draft. Try again.");
                      return;
                    }
                    setHasSavedMarkers(false);
                    setMarkerDraft(null);
                    setMarkerError("");
                  }}
                >
                  Cancel
                </button>
                <button type="button" disabled={busy} onClick={() => void saveMarkers()}>
                  Save markers
                </button>
              </>
            ) : null
          ) : null}
        </div>
      ) : null}
      <div className={ELEMENT_TAG + "-room"}>
        <RetainedView active={navigatorOpen && !showAllMaps && !markerDraft && !arrival}>
          {snapshot ? (
            <PlacesDirectory
              key={snapshot.worldScope}
              discover={exploreSheet?.discover}
              snapshot={snapshot}
              mapId={selectedMap?.id ?? ""}
              mobile={mobile}
              night={lighting === "night"}
              onReturnToScene={returnToScene}
              inScene={inScene}
              search={explorationSearch.places}
              onSearch={(value) => setExplorationSearch((current) => ({ ...current, places: value }))}
              onMap={async (mapId) => {
                if (mapId && mapId !== selectedMap?.id) {
                  setSelectedMapId(mapId);
                  setExplorationSearch(explorationSearch);
                }
                await closeExploration();
                setOpenPlaceId(
                  snapshot.settings.venues.find(
                    (venue) =>
                      venue.id === directoryVenue.current && venue.presentation.mapId === (mapId || selectedMap?.id),
                  )?.id ?? null,
                );
              }}
              onLocation={(place) => {
                directoryVenue.current = snapshot.settings.venues.some((venue) => venue.id === place.id)
                  ? place.id
                  : null;
                if (snapshot.settings.venues.some((venue) => venue.id === place.id)) {
                  if (place.presentation.mapId !== selectedMap?.id) {
                    setSelectedMapId(place.presentation.mapId);
                    setExplorationSearch(explorationSearch);
                  } else {
                    const point = placeSpot(place);
                    if (point)
                      setNavigationView((current) => ({
                        zoom: current?.zoom,
                        centerX: point.x,
                        centerY: point.y,
                      }));
                  }
                }
                openPlace(place);
              }}
            />
          ) : null}
        </RetainedView>
        {showAllMaps ? (
          <div className={ELEMENT_TAG + "-maps-overview"}>
            <div className={ELEMENT_TAG + "-maps-heading"}>
              <h2 tabIndex={-1} ref={mapHeading}>
                Maps
              </h2>
              {!mobile && selectedMap && !placingPlace ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setShowAllMaps(false);
                    startMarkers();
                  }}
                >
                  {hasSavedMarkers ? "Resume marker edits" : "Move markers"}
                </button>
              ) : null}
              <button type="button" onClick={() => openMenu("village")}>
                Manage maps
              </button>
            </div>
            <div className={ELEMENT_TAG + "-maps-grid"}>
              {snapshot?.settings.maps.map((map) => {
                const count = snapshot.settings.venues.filter((venue) => venue.presentation.mapId === map.id).length;
                return (
                  <button
                    type="button"
                    key={map.id}
                    aria-current={map.id === selectedMap?.id ? "true" : undefined}
                    onClick={() => setSelectedMapId(map.id)}
                  >
                    <ArtworkImage src={map.artwork.url} alt="" tile />
                    <strong>{map.name}</strong>
                    <small>
                      {count} {count === 1 ? "Venue" : "Venues"}
                    </small>
                  </button>
                );
              })}
            </div>
          </div>
        ) : (
          <RetainedView active={!navigatorOpen || !!markerDraft || !!arrival}>
            <div className={`${ELEMENT_TAG}-home-map-paper`}>
              {inScene && !markerDraft && !arrival ? (
                <button type="button" className={`${ELEMENT_TAG}-map-scene-return`} onClick={returnToScene}>
                  <span aria-hidden="true">←</span> Return to Scene
                </button>
              ) : null}
              <div className={`${ELEMENT_TAG}-home-map-viewport`}>
                <MapStage
                  inert={!!arrival}
                  key={selectedMap?.id}
                  lighting={snapshot?.settings.mapTintEnabled === false ? "day" : lighting}
                  src={townMapImage || null}
                  alt={`A map of ${selectedMap?.name ?? snapshot?.village.name ?? "the village"}.`}
                  pins={pins}
                  placing={(!!placingPlace || !!markerDraft?.selected) && !busy}
                  view={savedTownMapView}
                  shape={savedTownMapShape}
                  onPlace={(x, y) => {
                    if (placingPlace && !busy) {
                      const place = placingPlace;
                      setBusy(true);
                      setError("");
                      void request<VillageSnapshot>("/places/" + encodeURIComponent(place.id) + "/admit", {
                        method: "POST",
                        body: JSON.stringify({
                          worldScope: snapshot!.worldScope,
                          requestId: createVillagesClientId(),
                          expectedRevision: place.revision,
                          expectedMapRevision: selectedMap?.revision,
                          mapId: selectedMap?.id,
                          x,
                          y,
                        }),
                      })
                        .then((next) => {
                          setSnapshot(next);
                          setPlacingPlace(null);
                        })
                        .catch((cause) => setError(messageFrom(cause, "Could not place this location.")))
                        .finally(() => setBusy(false));
                      return;
                    }
                    if (markerDraft?.selected && !busy) {
                      moveMarker(markerDraft.selected, x, y);
                      return;
                    }
                  }}
                  onDismiss={() => {
                    if (markerDraft) return;
                    setExploreSheet(null);
                    setOpenPlaceId(null);
                  }}
                  mobile={mobile}
                  exploration
                  gameplayNavigation
                  navigationView={navigationView}
                  onNavigationView={setNavigationView}
                  keyboardPlacementId={markerDraft?.selected}
                  onNudgePin={
                    markerDraft && !busy
                      ? (id, dx, dy) => {
                          const point = markerDraft.placements[id];
                          if (!point) return;
                          moveMarker(
                            id,
                            Math.round(Math.max(0, Math.min(1, (point.x ?? 0.5) + dx)) * 10000) / 10000,
                            Math.round(Math.max(0, Math.min(1, (point.y ?? 0.5) + dy)) * 10000) / 10000,
                          );
                        }
                      : undefined
                  }
                >
                  {error || settingsError || lastSceneEnding || markerError ? (
                    <div className={`${ELEMENT_TAG}-notice`}>
                      {error ? (
                        <ErrorNotice action="artwork" message={error} className={`${ELEMENT_TAG}-error`} />
                      ) : null}
                      {markerError ? (
                        <ErrorNotice action="artwork" message={markerError} className={`${ELEMENT_TAG}-error`} />
                      ) : null}
                      {settingsError ? (
                        <ErrorNotice action="settings" message={settingsError} className={`${ELEMENT_TAG}-error`} />
                      ) : null}
                      {lastSceneEnding ? <p className={`${ELEMENT_TAG}-status`}>{lastSceneEnding}</p> : null}
                    </div>
                  ) : null}
                  {!places.length && !markerDraft && !placingPlace ? (
                    <div className={ELEMENT_TAG + "-maps-empty"}>
                      No Venues on this map.{" "}
                      {selectedMap && !inScene ? (
                        <button
                          type="button"
                          className={ELEMENT_TAG + "-button"}
                          disabled={busy}
                          onClick={(event) => {
                            explorationOrigin.current = event.currentTarget;
                            explorationReturnTab.current = "places";
                            setExploreSheet({ tab: "places", discover: selectedMap.id });
                          }}
                        >
                          Explore
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                </MapStage>
              </div>
            </div>
          </RetainedView>
        )}
      </div>
      {arrival ? (
        <div className={ELEMENT_TAG + "-venue-arrival"} data-arrival>
          {arrival}
        </div>
      ) : null}
      {mobile && !markerDraft ? navigation : null}
    </div>
  );
}
