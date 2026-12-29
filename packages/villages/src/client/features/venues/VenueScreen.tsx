import { VenueProject } from "./VenueProject.js";
import { useZonePages } from "./VenueZonePages.js";
import { ErrorNotice } from "../../shared/ErrorNotice.js";
import {
  ArrangementSummary,
  arrangementBack,
  arrangementTitle,
  arrangementBackLabel,
  type ArrangementPage,
} from "./ArrangementNavigation.js";
import { VenuePeoplePanel } from "./VenuePeoplePanel.js";
import { useVillageLighting } from "../../shared/useVillageLighting.js";
import { useAgendaWaiting } from "../../shared/agenda-access.js";
import { useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from "react";
import type { PlaceDetail } from "../../../shared/contracts/places.js";
import { messageFrom, request } from "../../shared/api.js";
import { useVillageActivity } from "../../shared/activity.js";
import { VenueAccessPanel } from "./VenueAccessPanel.js";
import { useConfirmation } from "../../shared/confirmation.js";
import { connectionProblem } from "../../../shared/helpers/zone-contact.js";
import type { VillageVenue } from "../../../shared/contracts/village.js";
import { ELEMENT_TAG } from "../../shared/constants.js";
import { ZoneImageControls } from "../../shared/ZoneImageControls.js";
import { useVillageMutationLifetime } from "../../shared/mutation-lifetime.js";
import { WorkspaceShell } from "../../shared/WorkspaceShell.js";
import { useLetterFont } from "../../shared/letter-font-css.js";
import type { VenueScreenController } from "./screen-contracts.js";
import { venueDisplayZones, type VenueDisplayZone } from "./venue-view.js";
import { VenueLayoutEditor } from "./VenueLayoutEditor.js";
import { VenueZoneRow } from "../../shared/VenueNavigation.js";
import { VenueProfile } from "../../shared/VenueProfile.js";

function NameEditor({
  headingRef,
  place,
  zone,
  controller,
  onDirtyChange,
  saveRef,
}: {
  place: VillageVenue;
  zone?: VenueDisplayZone;
  headingRef?: Ref<HTMLHeadingElement>;
  controller: VenueScreenController;
  onDirtyChange(dirty: boolean): void;
  saveRef: Ref<{ save(): Promise<boolean> }>;
}) {
  const id = useId();
  const [zoneDraft, setZoneDraft] = useState<string | null>(null);
  const venueDraft = controller.venueEditDraft;
  const draft = zone ? zoneDraft : venueDraft?.id === place.id ? venueDraft.name : null;
  const savedName = zone?.name ?? place.name;
  const name = draft ?? savedName;
  const kind = zone ? "Zone" : "Venue";
  const editVersion = useRef(0);
  const setDraft = (value: string | null) => {
    editVersion.current++;
    if (zone) {
      setZoneDraft(value);
      onDirtyChange(value !== null && value !== savedName);
    } else {
      controller.setVenueEditError("");
      controller.setVenueEditDraft(value === null ? null : { ...place, name: value });
    }
    setError("");
  };
  const [busy, setBusy] = useState(false);
  const [validationError, setError] = useState("");
  const error = validationError || (!zone && controller.venueEditError);
  const pending = useRef<Promise<boolean> | null>(null);
  useLayoutEffect(() => {
    pending.current = null;
  }, [controller.snapshot.isFounded]);
  const lifetime = useVillageMutationLifetime(controller.snapshot.isFounded, setBusy);
  const save = (): Promise<boolean> => {
    if (pending.current) return pending.current;
    if (name.trim() === savedName) {
      setDraft(null);
      return Promise.resolve(true);
    }
    if (!name.trim()) {
      setError("Give the " + kind + " a name.");
      return Promise.resolve(false);
    }
    if (!zone) {
      const version = editVersion.current;
      const operation = controller
        .saveVenueName(place, name)
        .then((saved) => saved && version === editVersion.current)
        .finally(() => {
          if (pending.current === operation) pending.current = null;
        });
      pending.current = operation;
      return operation;
    }
    const claim = lifetime.begin();
    if (!claim) return Promise.resolve(false);
    claim.onRetire = () => {
      setBusy(false);
    };
    setBusy(true);
    setError("");
    const operation: Promise<boolean> = (async () => {
      try {
        const saved = await controller.saveVenueZone(place.id, zone.id, { name: name.trim() });
        if (!lifetime.owns(claim)) return false;
        if (saved) {
          setDraft(null);
        } else setError("The Zone name could not be saved.");
        return saved;
      } catch {
        if (lifetime.owns(claim)) setError("The Zone name could not be saved.");
        return false;
      } finally {
        if (pending.current === operation) pending.current = null;
        if (lifetime.finish(claim)) {
          setBusy(false);
        }
      }
    })();
    pending.current = operation;
    return operation;
  };
  useImperativeHandle(saveRef, () => ({ save }));
  return (
    <form
      autoComplete="off"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
      onBlur={(event) => {
        if (draft !== null && !event.currentTarget.contains(event.relatedTarget)) void save();
      }}
    >
      <h1
        className={`${ELEMENT_TAG}-storybook-heading`}
        aria-label={name}
        ref={headingRef}
        tabIndex={headingRef ? -1 : undefined}
      >
        <span aria-hidden="true">{name}</span>
        <input
          aria-label={kind + " name"}
          autoComplete="off"
          aria-describedby={error ? `${id}-error` : undefined}
          maxLength={controller.snapshot.settings.maxVenueNameLength}
          value={name}
          disabled={busy}
          readOnly={!zone && controller.venueEditBusy}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Escape" || draft === null) return;
            event.preventDefault();
            if (!pending.current) setDraft(null);
          }}
        />
      </h1>
      {error ? <ErrorNotice action="venue" message={error} id={`${id}-error`} /> : null}
    </form>
  );
}

function artworkStatus(zone: VenueDisplayZone) {
  if (zone.pictureUpdating) return "Updating artwork…";
  if (zone.pictureRetryAvailable) return "The artwork update failed.";
  if (zone.pictureProblem) return zone.pictureProblem;
  if (zone.pictureOutdated) return "Artwork is out of date.";
  if (zone.nightPending && zone.image && zone.daylightReady) return "Only the Day image is available.";
  return "";
}

function ZoneArtwork({
  place,
  zone,
  controller,
  artworkUrl,
  editable = true,
}: {
  artworkUrl?: string;
  editable?: boolean;
  place: VillageVenue;
  zone: VenueDisplayZone;
  controller: VenueScreenController;
}) {
  const { busy, placeBusyId, placeProblem, drawPlaceImage, keepPlaceImage, dropPlaceImage } = controller;
  const [generating, setGenerating] = useState(false);
  const requestProblem = placeProblem?.id === place.id && placeProblem.zoneId === zone.id ? placeProblem.text : "";
  const status = generating ? "Generating image…" : requestProblem || artworkStatus(zone);
  const disabled = busy || !!placeBusyId;
  return (
    <ZoneImageControls
      name={zone.name}
      imageUrl={artworkUrl}
      disabled={disabled}
      editable={editable}
      canGenerate={zone.pictureGenerateAvailable !== false}
      onGenerate={async () => {
        setGenerating(true);
        try {
          await drawPlaceImage(place.id, zone.id);
        } finally {
          setGenerating(false);
        }
      }}
      onUpload={(file) => void keepPlaceImage(place.id, zone.id, file)}
      onRemove={() => void dropPlaceImage(place.id, zone.id)}
    >
      {editable && (
        <div className={ELEMENT_TAG + "-zone-artwork-footer"}>
          <label className={ELEMENT_TAG + "-zone-picture-freeze"}>
            <input
              autoComplete="off"
              type="checkbox"
              role="switch"
              checked={zone.freezePicture !== true}
              disabled={disabled}
              onChange={(e) => void controller.setZonePictureFrozen(place, zone.id, !e.target.checked)}
            />
            Automatic artwork updates
          </label>
          {status && <p role="status">{status}</p>}
        </div>
      )}
    </ZoneImageControls>
  );
}

export function VenueScreen({
  controller,
  fromMap = false,
  storybookDaylight,
}: {
  controller: VenueScreenController;
  fromMap?: boolean;
  storybookDaylight?: boolean;
}) {
  const confirmVillages = useConfirmation();
  const agendaWaiting = useAgendaWaiting();
  const { viewing = true, visible } = useVillageActivity();
  const [arrangementPage, setArrangementPage] = useState<ArrangementPage | null>(null);
  const [arrangementBusy, setArrangementBusy] = useState(false);
  const [editingConnections, setEditingConnections] = useState(false);
  const [zoneDetails, setZoneDetails] = useState<"open" | "closed" | null>(null);
  const zoneDetailsOpen = zoneDetails === "open";
  const [zoneNameDirty, setZoneNameDirty] = useState(false);
  const nameEditor = useRef<{ save(): Promise<boolean> }>(null);
  const profile = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const connectionsButton = useRef<HTMLButtonElement>(null);
  const subpageBack = useRef<HTMLButtonElement>(null);
  const zoneReturn = useRef<{ row: HTMLButtonElement; scrollArea: HTMLElement | null; scrollTop: number }>(null);
  const [narrative, setNarrative] = useState<{ worldScope: string; detail: PlaceDetail } | null>(null);
  const [locationError, setLocationError] = useState("");
  useLetterFont(fromMap ? "lora" : undefined);
  const {
    snapshot,
    mobile,
    venueId,
    leaveVenue,
    venueSection: savedSection,
    setVenueSection,
    venueZoneKey,
    setVenueZoneKey,
    room,
    roomBusy,
    openRoom,
    setScreen,
    loadSnapshot,
  } = controller;
  const lighting = useVillageLighting(snapshot?.village);
  const venue = snapshot?.settings.venues.find((entry) => entry.id === venueId);
  const detail =
    narrative?.worldScope === snapshot?.worldScope && narrative?.detail.id === venueId ? narrative.detail : null;
  const place = venue ?? detail?.location;
  const venueSection = !venue && savedSection === "arrangements" ? "about" : savedSection;
  useEffect(() => {
    if (venue || !venueId || !snapshot || !viewing || !visible) return;
    let current = true;
    setLocationError("");
    void request<PlaceDetail | { promoted: true; id: string }>("/places/" + encodeURIComponent(venueId))
      .then(async (value) => {
        if (!current) return;
        if ("promoted" in value) {
          setNarrative(null);
          setLocationError("This location is now a Venue. Refresh the Village.");
          await loadSnapshot();
        } else setNarrative({ worldScope: snapshot.worldScope, detail: value });
      })
      .catch((cause) => {
        if (current) {
          setNarrative(null);
          setLocationError(messageFrom(cause, "Could not read this location."));
        }
      });
    return () => {
      current = false;
    };
  }, [venue, venueId, snapshot, viewing, visible, loadSnapshot]);
  useLayoutEffect(() => {
    if (fromMap) heading.current?.focus({ preventScroll: true });
  }, [fromMap, place?.id]);
  useLayoutEffect(() => {
    const returnToZone = venueSection === "zones" && zoneDetails === "closed";
    const scrollArea = zoneReturn.current?.scrollArea ?? profile.current?.parentElement;
    if (scrollArea) scrollArea.scrollTop = returnToZone ? (zoneReturn.current?.scrollTop ?? 0) : 0;
    if (editingConnections || zoneDetails === "open") subpageBack.current?.focus({ preventScroll: true });
    if (returnToZone) zoneReturn.current?.row.focus({ preventScroll: true });
  }, [venueSection, editingConnections, zoneDetails, arrangementPage]);
  const navigationSelection = useMemo(
    () => ({ venueId, venueZoneKey, venueSection }),
    [venueId, venueZoneKey, venueSection],
  );
  const navigation = useVillageMutationLifetime(snapshot?.isFounded, undefined, navigationSelection);
  const navigationBusy = controller.venueEditBusy || arrangementBusy;
  const canLeave = async (keepLayout = false) => {
    if (arrangementBusy) return false;
    const draft = controller.venueEditDraft;
    const venueNameDirty = !!draft && draft.id === place?.id && draft.name !== place.name;
    if (controller.venueEditBusy && !venueNameDirty) return false;
    const layout = !keepLayout && place ? controller.venueLayouts[place.id] : undefined;
    if (!venueNameDirty && !zoneNameDirty && !layout) return true;
    const claim = navigation.begin();
    if (!claim) return false;
    if ((zoneNameDirty || venueNameDirty) && !(await nameEditor.current?.save())) {
      navigation.finish(claim);
      return false;
    }
    if (!navigation.owns(claim)) return false;
    if (layout && place) {
      const invalid = connectionProblem(layout.change.connections);
      if (invalid) {
        const discard = await confirmVillages("Some Zones cannot be reached.", {
          cancel: "Keep editing",
          confirm: "Discard and leave",
        });
        if (!navigation.owns(claim) || !discard) {
          navigation.finish(claim);
          return false;
        }
        if (!(await controller.discardVenueZoneLayout(place.id))) {
          navigation.finish(claim);
          return false;
        }
      } else if (!room || room.status === "closed") {
        void controller.commitVenueZoneLayout(place.id);
      }
      if (!navigation.owns(claim)) return false;
    }
    navigation.finish(claim);
    return true;
  };
  const overview = !!venue && !arrangementPage && !zoneDetailsOpen && !editingConnections;
  const zones = place ? venueDisplayZones(place) : [];
  const page = useZonePages(profile, place?.id, zones, mobile && !!venue, overview && venueSection === "zones");
  const activeScene = !!room && room.status !== "closed";
  const back = async () => {
    if (!(await canLeave())) return;
    if (activeScene) setScreen("room");
    else leaveVenue();
  };
  if (!place || !snapshot)
    return (
      <div className={`${ELEMENT_TAG}-root`}>
        <h1>{locationError || "Loading location…"}</h1>
        {fromMap || !activeScene ? (
          <button type="button" onClick={back}>
            {activeScene ? "Return to Scene" : "Back"}
          </button>
        ) : null}
      </div>
    );
  const selected =
    zones.find((zone) => zone.id === venueZoneKey) ?? zones.find((zone) => zone.kind === "exterior") ?? zones[0];
  const exterior = zones.find((zone) => zone.kind === "exterior");
  const entrance = place.zones?.find((zone) => zone.kind === "exterior");
  const daylightBackdrop = storybookDaylight ?? lighting !== "night";
  const entranceArt =
    (snapshot.isFounded && !daylightBackdrop && entrance?.dayNight ? entrance.nightImage : null) ??
    entrance?.image ??
    place.presentation.image;
  const roomArtwork = (zone: VenueDisplayZone) =>
    zone.kind === "exterior"
      ? entranceArt
      : ((snapshot.isFounded && !daylightBackdrop && zone.dayNight ? zone.nightImage : null) ?? zone.image);
  const zoneArt = selected ? roomArtwork(selected) : null;
  const browsing = venueSection === "zones";
  const zoneBackdrop = browsing && zoneDetailsOpen && zoneArt?.url !== entranceArt?.url ? zoneArt : null;
  const storybookBackdrop = (zoneDetailsOpen && !zoneArt) || (!entranceArt && !zoneBackdrop);
  const managers = arrangementPage?.kind === "runners";
  const previousPage: ArrangementPage | null = managers
    ? { kind: "work" }
    : arrangementPage && arrangementBack(arrangementPage);
  const returnLabel = managers
    ? "Workers"
    : arrangementPage?.personId
      ? arrangementBackLabel(arrangementPage, place)
      : "Assignments";
  const about = venueSection === "about" && !zoneDetailsOpen;
  const description = venue ? place.form : detail?.description || place.description;
  const backToLocations = async () => {
    if (await canLeave()) leaveVenue("map");
  };
  const closeConnections = async () => {
    if (!(await canLeave())) return;
    setEditingConnections(false);
    requestAnimationFrame(() => connectionsButton.current?.focus({ preventScroll: true }));
  };
  const openZoneDetails = async (id: string, row: HTMLButtonElement) => {
    if (!(await canLeave(true))) return;
    page.remember(id);
    const scrollArea =
      mobile && !fromMap ? row.closest<HTMLElement>(`.${ELEMENT_TAG}-desk-stage`) : profile.current?.parentElement;
    zoneReturn.current = { row, scrollArea: scrollArea ?? null, scrollTop: scrollArea?.scrollTop ?? 0 };
    setVenueZoneKey(id);
    setZoneDetails("open");
  };
  const closeZoneDetails = async () => {
    if (await canLeave(true)) setZoneDetails("closed");
  };
  const selectRoom = async (id: string) => {
    if (id !== selected?.id && (await canLeave(true))) setVenueZoneKey(id);
  };
  const connections = overview && browsing && (
    <button
      ref={connectionsButton}
      type="button"
      className={ELEMENT_TAG + "-venue-back"}
      disabled={navigationBusy}
      onClick={async () => {
        if (await canLeave(true)) setEditingConnections(true);
      }}
    >
      {mobile && (
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          width="19"
          height="19"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
        >
          <rect x="2.5" y="9" width="6" height="6" rx="1.4" />
          <rect x="15.5" y="2" width="6" height="6" rx="1.4" />
          <rect x="15.5" y="16" width="6" height="6" rx="1.4" />
          <path d="M8.5 12H12M15.5 5h-2a1.5 1.5 0 0 0-1.5 1.5v11a1.5 1.5 0 0 0 1.5 1.5h2" />
        </svg>
      )}
      Zone connections{!mobile && <span aria-hidden="true">›</span>}
    </button>
  );
  return (
    <WorkspaceShell beforeLeave={canLeave} disabled={navigationBusy}>
      <VenueProfile
        details
        overview={overview}
        daylight={daylightBackdrop}
        profileRef={profile}
        headingRef={fromMap ? heading : undefined}
        name={
          arrangementPage
            ? managers
              ? "Venue managers"
              : arrangementPage.personId
                ? controller.nameOfCharacter(arrangementPage.personId)
                : arrangementTitle(arrangementPage, place)
            : zoneDetailsOpen
              ? selected.name
              : place.name
        }
        heading={
          venue && (zoneDetailsOpen || overview) ? (
            <NameEditor
              key={zoneDetailsOpen ? "zone:" + selected.id : "venue:" + place.id}
              headingRef={fromMap && !zoneDetailsOpen ? heading : undefined}
              place={place}
              zone={zoneDetailsOpen ? selected : undefined}
              controller={controller}
              onDirtyChange={setZoneNameDirty}
              saveRef={nameEditor}
            />
          ) : undefined
        }
        location={!venue}
        entranceImage={entranceArt?.url}
        zoneImage={zoneBackdrop ? { url: zoneBackdrop.url, name: selected.name } : undefined}
        fallback={storybookBackdrop ? (daylightBackdrop ? "day" : "night") : undefined}
        roomBackdrop={zoneDetailsOpen && !!zoneArt}
        onKeyDown={(event) => {
          if (
            (!fromMap && !zoneDetailsOpen && !arrangementPage) ||
            event.key !== "Escape" ||
            event.defaultPrevented ||
            (event.target instanceof Element && event.target.closest("dialog[open], details[open]"))
          )
            return;
          event.preventDefault();
          event.stopPropagation();
          if (arrangementPage) {
            if (!arrangementBusy) setArrangementPage(previousPage);
          } else if (zoneDetailsOpen) void closeZoneDetails();
          else if (editingConnections) void closeConnections();
          else void back();
        }}
        navigation={
          <>
            <button
              type="button"
              className={`${ELEMENT_TAG}-venue-back`}
              ref={zoneDetailsOpen ? subpageBack : undefined}
              aria-label={
                !arrangementPage && !zoneDetailsOpen && fromMap
                  ? activeScene
                    ? "Return to Scene"
                    : "Back to map"
                  : undefined
              }
              disabled={arrangementBusy}
              onClick={
                arrangementPage
                  ? () => {
                      if (!arrangementBusy) setArrangementPage(previousPage);
                    }
                  : zoneDetailsOpen
                    ? closeZoneDetails
                    : fromMap
                      ? back
                      : backToLocations
              }
            >
              {arrangementPage
                ? `← ${returnLabel}`
                : zoneDetailsOpen
                  ? `← ${place.name}`
                  : fromMap
                    ? activeScene
                      ? "← Scene"
                      : "← Map"
                    : "← Locations"}
            </button>
            {mobile && connections}
          </>
        }
        tabs={{
          hidden: !!arrangementPage,
          section: venueSection,
          zone: zoneDetailsOpen,
          manage: !!venue,
          disabled: arrangementBusy,
          onSelect: async (section) => {
            if (section === venueSection) {
              if (zoneDetailsOpen) await closeZoneDetails();
              else if (editingConnections) await closeConnections();
              return;
            }
            if (!(await canLeave())) return;
            setEditingConnections(false);
            setZoneDetails(null);
            zoneReturn.current = null;
            setZoneNameDirty(false);
            setVenueSection(section);
          },
        }}
      >
        {navigationBusy ? (
          <p className={controller.venueEditBusy ? ELEMENT_TAG + "-sr-only" : undefined} role="status">
            Saving…
          </p>
        ) : null}
        {about && !arrangementPage ? (
          <section
            className={`${ELEMENT_TAG}-workspace-about`}
            aria-label={venue ? "About this venue" : "About this location"}
          >
            <div className={`${ELEMENT_TAG}-venue-summary`}>
              {description ? <p>{description}</p> : null}
              <div className="villages-venue-actions">
                {!activeScene || room.placeId !== place.id ? (
                  <button
                    type="button"
                    className={`${ELEMENT_TAG}-venue-primary`}
                    aria-label={roomBusy ? undefined : venue ? "Visit venue" : "Visit location"}
                    disabled={arrangementBusy || roomBusy || agendaWaiting || activeScene}
                    onClick={async () => {
                      if (await canLeave()) void openRoom(place, exterior?.id);
                    }}
                  >
                    {roomBusy ? "Opening Scene…" : "Visit"}
                  </button>
                ) : null}
              </div>
              {venue && snapshot.isFounded && (
                <VenueProject
                  key={JSON.stringify([snapshot.worldScope, snapshot.placeProjectEpoch, venue.id])}
                  scope={snapshot.worldScope}
                  epoch={snapshot.placeProjectEpoch ?? 0}
                  venueId={venue.id}
                  project={snapshot.placeProjects?.find((entry) => entry.venueId === venue.id)}
                  onSaved={(saved) =>
                    controller.setSnapshot((current) => {
                      if (
                        !current ||
                        current.worldScope !== snapshot.worldScope ||
                        current.placeProjectEpoch !== snapshot.placeProjectEpoch ||
                        !current.settings.venues.some((place) => place.id === saved.venueId) ||
                        current.placeProjects?.some(
                          (item) => item.venueId === saved.venueId && item.revision >= saved.revision,
                        )
                      )
                        return current;
                      return {
                        ...current,
                        placeProjects: [
                          ...(current.placeProjects ?? []).filter((item) => item.venueId !== saved.venueId),
                          saved,
                        ],
                      };
                    })
                  }
                />
              )}
              {!venue && detail?.visited && detail.prepared ? (
                <button
                  type="button"
                  className={`${ELEMENT_TAG}-button`}
                  disabled={roomBusy || activeScene || detail.report}
                  onClick={() => controller.beginPlaceAdmission(detail)}
                >
                  Add as Venue
                </button>
              ) : null}
            </div>
          </section>
        ) : null}
        {!arrangementPage && browsing && !editingConnections ? (
          <div className={`${ELEMENT_TAG}-venue-zone-navigation`}>
            <section className={`${ELEMENT_TAG}-venue-zone-list`} inert={zoneDetailsOpen}>
              <section
                className={`${ELEMENT_TAG}-venue-zone-picker`}
                ref={page.picker}
                style={{ minHeight: page.height }}
                aria-label="Zones"
              >
                {page.zones.map((zone) => {
                  const image = zone.kind === "exterior" || zone.seen ? roomArtwork(zone) : undefined;
                  return (
                    <VenueZoneRow
                      key={zone.id}
                      name={zone.name}
                      image={image?.url}
                      icon={zone.accessLabel === "Invitation only" ? "lock" : "places"}
                      accessLabel={zone.accessLabel}
                      current={zone.id === selected?.id}
                      disabled={navigationBusy}
                      onOpen={(event) => openZoneDetails(zone.id, event.currentTarget)}
                    />
                  );
                })}
              </section>
              {mobile ? page.pager : connections && <div className="villages-people-actions">{connections}</div>}
            </section>
            <section
              className={`${ELEMENT_TAG}-venue-zone-editor`}
              aria-label="Edit room details"
              inert={!zoneDetailsOpen}
            >
              {zoneDetails && selected ? (
                <section className={`${ELEMENT_TAG}-venue-zone-details`} aria-label={selected.name}>
                  <>
                    {selected.seen && selected.description ? <p>{selected.description}</p> : null}
                    {venue && (
                      <VenueAccessPanel
                        place={place}
                        zone={selected}
                        controller={controller}
                        onBusyChange={setArrangementBusy}
                      />
                    )}
                    {
                      <>
                        <ZoneArtwork
                          key={selected.id}
                          place={place}
                          zone={selected}
                          controller={controller}
                          artworkUrl={zoneArt?.url}
                          editable={!!venue}
                        />
                        {venue && selected.preparation?.status === "failed" ? (
                          <>
                            <p>{selected.preparation.error}</p>
                            <button
                              type="button"
                              className={`${ELEMENT_TAG}-button`}
                              disabled={controller.busy}
                              onClick={() =>
                                void controller.retryPrivateSpacePreparation(selected.preparation?.touchesRetryToken)
                              }
                            >
                              Retry Room preparation
                            </button>
                          </>
                        ) : null}
                      </>
                    }
                  </>
                </section>
              ) : null}
            </section>
          </div>
        ) : null}
        {!arrangementPage && venueSection === "zones" && editingConnections && selected ? (
          <section className={`${ELEMENT_TAG}-venue-connections`} aria-label="Zone connections">
            <div className={`${ELEMENT_TAG}-venue-manage-heading`}>
              <h2>Zone connections</h2>
              <button
                ref={subpageBack}
                type="button"
                className={`${ELEMENT_TAG}-venue-back`}
                disabled={navigationBusy}
                onClick={closeConnections}
              >
                ← Zones
              </button>
            </div>
            <div className={`${ELEMENT_TAG}-venue-zones-layout`}>
              <VenueLayoutEditor
                key={place.id}
                place={place}
                controller={controller}
                zones={zones}
                selectedId={selected.id}
                onSelect={selectRoom}
              />
            </div>
          </section>
        ) : null}
        {arrangementPage && venue ? (
          <VenuePeoplePanel
            key={
              place.id +
              (zoneDetailsOpen ? selected.id : "venue") +
              arrangementPage.kind +
              (arrangementPage.personId ?? "")
            }
            place={place}
            controller={controller}
            page={arrangementPage}
            onPage={(page) => {
              if (page?.zoneId) setVenueZoneKey(page.zoneId);
              setArrangementPage(page);
            }}
            onBusyChange={setArrangementBusy}
          />
        ) : null}
        {!arrangementPage && !zoneDetailsOpen && venueSection === "arrangements" && venue ? (
          <ArrangementSummary
            place={place}
            disabled={navigationBusy}
            onOpen={async (kind) => {
              if (await canLeave(true)) setArrangementPage({ kind });
            }}
          />
        ) : null}
      </VenueProfile>
    </WorkspaceShell>
  );
}
