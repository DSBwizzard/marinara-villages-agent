import { ErrorNotice } from "../../shared/ErrorNotice.js";
import { createVillagesClientId } from "../../shared/request-id.js";
import type { VillageSnapshot, VillageVenue } from "../../../shared/contracts/village.js";
import { MapStage } from "./MapStage.js";
import { ExplorationNavigation, MapIcon } from "./villages-exploration.js";
import { messageFrom, request } from "../../shared/api.js";
import { ELEMENT_TAG } from "../../shared/constants.js";
import { ArtworkImage } from "../../shared/ArtworkImage.js";
import { HomeDateWeather, placeSpot } from "../../shared/presentation.js";
import { RetainedView } from "../../shared/RetainedView.js";
import { useLetterFont } from "../../shared/letter-font-css.js";
import { useVillageLighting } from "../../shared/useVillageLighting.js";
import type { ExplorationScreenController } from "./screen-contracts.js";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { PlacesDirectory } from "./PlacesDirectory.js";
import { ModalDialog } from "../../shared/ModalDialog.js";
import { VILLAGE_ACTIVITY_POLICY } from "../../../shared/helpers/activity-policy.js";

function villageHour(minutes: number) {
  return String(Math.floor(minutes / 60)).padStart(2, "0") + ":" + String(minutes % 60).padStart(2, "0");
}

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
  const [todayOpen, setTodayOpen] = useState(false);
  const project = snapshot?.placeProjects?.findLast((entry) => !entry.finished && entry.next.trim());
  const projectPlace = project && snapshot.settings.venues.find((place) => place.id === project.venueId);
  const meetings = [snapshot?.currentAppointment, snapshot?.nextAppointment].filter((entry) => !!entry);
  const visit = snapshot?.visitorNotice;
  const visitorPlace = snapshot?.settings.venues.find((place) => place.id === visit?.venueId);
  const pace = snapshot?.settings.backgroundPace ?? "off";
  const showAllMaps = overviewRequested && !inScene && !mobile;
  const directoryVenue = useRef<string | null>(null);
  const mapChoice = useRef<HTMLButtonElement>(null);
  const mapHeading = useRef<HTMLHeadingElement>(null);
  const choosingMap = useRef(showAllMaps);
  useEffect(() => {
    if (showAllMaps) mapHeading.current?.focus({ preventScroll: true });
    else if (choosingMap.current) mapChoice.current?.focus({ preventScroll: true });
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
        if (tab === "map") {
          closeExploration();
          setShowAllMaps(false);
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
        <span className={`${ELEMENT_TAG}-home-bar-actions`}>
          <button
            type="button"
            className={ELEMENT_TAG + "-today"}
            disabled={!!markerDraft || busy || !snapshot}
            onClick={() => setTodayOpen(true)}
            aria-haspopup="dialog"
          >
            Today{meetings.length ? " •" : ""}
          </button>
          <button
            type="button"
            className={ELEMENT_TAG + "-mailbox-launch"}
            aria-label={snapshot?.mailboxUnread ? "Mailbox, unread mail" : "Mailbox"}
            title="Mailbox"
            disabled={!!markerDraft}
            onClick={() => controller.setMailboxOpen(true)}
          >
            <svg className="mari-rgb-static-icon" viewBox="0 0 24 24" aria-hidden="true">
              <rect x="3" y="5" width="18" height="14" rx="2" />
              <path d="m3 6 9 7 9-7" />
            </svg>
            {snapshot?.mailboxUnread ? <span className={ELEMENT_TAG + "-mailbox-dot"} aria-hidden="true" /> : null}
          </button>
        </span>
      </div>
      {todayOpen && snapshot ? (
        <ModalDialog title="Today" compact scrollBody onClose={() => setTodayOpen(false)}>
          <div className={ELEMENT_TAG + "-today-page"}>
            <strong>
              {snapshot.village.dateLabel} — {snapshot.village.weather}
            </strong>
            {meetings.length ? (
              meetings.map((meeting) => (
                <section key={meeting.date + "/" + meeting.startMinute}>
                  <h3>{meeting === snapshot.currentAppointment ? "Happening now" : "Next appointment"}</h3>
                  <p>
                    {meeting.name} — {meeting.activity}
                  </p>
                  <p>
                    {meeting.date} {villageHour(meeting.startMinute)}–{villageHour(meeting.endMinute)} at{" "}
                    {meeting.place}
                  </p>
                </section>
              ))
            ) : (
              <p>No upcoming appointments to show.</p>
            )}
            {visit ? (
              <p>
                {visit.name ?? "A visitor"} at{" "}
                {visitorPlace && !inScene ? (
                  <button
                    type="button"
                    className={ELEMENT_TAG + "-button"}
                    disabled={busy}
                    onClick={() => {
                      setTodayOpen(false);
                      openMapVenue(visitorPlace);
                    }}
                  >
                    {visit.venueName}
                  </button>
                ) : (
                  visit.venueName
                )}
              </p>
            ) : null}
            {project && projectPlace ? (
              <section>
                <h3>{project.goal}</h3>
                <p>{project.next}</p>
                {inScene ? (
                  projectPlace.name
                ) : (
                  <button
                    type="button"
                    className={ELEMENT_TAG + "-button"}
                    disabled={busy}
                    onClick={() => {
                      setTodayOpen(false);
                      openMapVenue(projectPlace);
                    }}
                  >
                    Open {projectPlace.name}
                  </button>
                )}
              </section>
            ) : null}
            {snapshot.mailboxUnread ? (
              <button
                type="button"
                className={ELEMENT_TAG + "-button"}
                onClick={() => {
                  setTodayOpen(false);
                  controller.setMailboxOpen(true);
                }}
              >
                Read new mail
              </button>
            ) : null}
            <section>
              <h3>Activity — {VILLAGE_ACTIVITY_POLICY[pace]?.label ?? "Check settings"}</h3>
              <p>
                {!VILLAGE_ACTIVITY_POLICY[pace]
                  ? "Open Simulation to check this Village’s Activity setting."
                  : pace === "off"
                    ? "Agendas still run. Turn on Activity for independent outings, conversations and letters."
                    : snapshot.settings.villageLife?.mode === "visible"
                      ? "Residents make independent plans while you play."
                      : snapshot.settings.villageLife?.returnLimit === 0
                        ? snapshot.settings.villageLife.mode === "continuous"
                          ? "Residents can meet while Marinara runs. Offline catch-up is off."
                          : "Offline catch-up is off."
                        : "Residents can make plans and meet while you’re away. You may hear about it later."}
              </p>
              <button
                type="button"
                className={ELEMENT_TAG + "-button"}
                disabled={busy}
                onClick={() => {
                  setTodayOpen(false);
                  openMenu("simulation");
                }}
              >
                Review Activity costs and settings
              </button>
            </section>
          </div>
        </ModalDialog>
      ) : null}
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
              <button type="button" onClick={() => openMenu("village")}>
                Manage maps
              </button>
            </div>
            <div className={ELEMENT_TAG + "-maps-grid"}>
              {(snapshot?.settings.maps ?? []).map((map) => (
                <button type="button" key={map.id} onClick={() => setSelectedMapId(map.id)}>
                  <ArtworkImage src={map.artwork.url} alt="" tile />
                  <strong>{map.name}</strong>
                  <small>
                    {snapshot.settings.venues.filter((venue) => venue.presentation.mapId === map.id).length} Venues
                  </small>
                </button>
              ))}
            </div>
          </div>
        ) : (
          <RetainedView active={!navigatorOpen || !!markerDraft || !!arrival}>
            <div className={`${ELEMENT_TAG}-home-map-paper`}>
              {inScene && !markerDraft && !arrival ? (
                <button type="button" className={`${ELEMENT_TAG}-map-scene-return`} onClick={returnToScene}>
                  <span aria-hidden="true">←</span> Return to Scene
                </button>
              ) : !mobile && !markerDraft && !arrival ? (
                <div className={`${ELEMENT_TAG}-map-tools`}>
                  <button
                    type="button"
                    aria-label={selectedMap ? `Switch map, ${selectedMap.name}` : "Switch map"}
                    ref={mapChoice}
                    disabled={busy}
                    onClick={() => setShowAllMaps(true)}
                  >
                    <MapIcon name="map" />
                    <span>
                      <strong>Switch map</strong>
                      {selectedMap ? <small>{selectedMap.name}</small> : null}
                    </span>
                  </button>
                  <details
                    onClick={(event) => {
                      if (event.target instanceof Element && event.target.closest("button"))
                        event.currentTarget.open = false;
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Escape") {
                        event.preventDefault();
                        event.currentTarget.open = false;
                        event.currentTarget.querySelector("summary")?.focus();
                      }
                    }}
                  >
                    <summary role="button" aria-label="Map options">
                      <MapIcon name="more" />
                    </summary>
                    <div className={`${ELEMENT_TAG}-map-options`}>
                      {selectedMap ? (
                        <button type="button" disabled={busy} onClick={startMarkers}>
                          {hasSavedMarkers ? "Resume marker edits" : "Move markers"}
                        </button>
                      ) : null}
                    </div>
                  </details>
                </div>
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
