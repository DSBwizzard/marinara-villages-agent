import { useId, useLayoutEffect, useRef, useState } from "react";
import type { SceneView } from "../../../shared/contracts/village.js";
import { ArtworkImage } from "../../shared/ArtworkImage.js";
import { VillageIcon } from "../../shared/VillageIcon.js";
import type { ZoneLayout } from "../../../shared/helpers/zone-layout.js";
import { contactNeighborIds } from "../../../shared/helpers/zone-contact.js";
import { ELEMENT_TAG } from "../../shared/constants.js";
import { useLetterFont } from "../../shared/letter-font-css.js";
import { ModalDialog } from "../../shared/ModalDialog.js";
import { ZoneMap } from "../../shared/ZoneMap.js";

export type SceneMoveZone = {
  id: string;
  label: string;
  connectedTo?: string[];
  status?: string;
  allowed?: boolean;
  canTrespass?: boolean;
  image?: string;
  companions?: { id: string; name: string; trespass?: true; staying?: true }[];
  automaticReactions?: boolean;
};
export type SceneMoveDestination = NonNullable<SceneView["outingVenues"]>[number] & { image?: string };

const venuesPerPage = 4;

export function SceneMoveDialog({
  zones,
  destinations = [],
  mapName,
  onTravel,
  positions,
  currentId,
  trespassing,
  lighting,
  busy,
  onClose,
  onMove,
}: {
  zones: SceneMoveZone[];
  destinations?: SceneMoveDestination[];
  mapName?: string;
  onTravel?: (choice: { venueId: string; companions: string[] }) => void;
  positions?: ZoneLayout;
  currentId?: string;
  trespassing?: boolean;
  lighting: "day" | "night";
  busy: boolean;
  onClose(): void;
  onMove(id: string, trespass?: boolean): void;
}) {
  useLetterFont("lora");
  const [selected, setSelected] = useState<string | null>(null);
  const [trespass, setTrespass] = useState(false);
  const [showVenues, setShowVenues] = useState(false);
  const [offset, setOffset] = useState(0);
  const [venueId, setVenueId] = useState("");
  const panelId = useId();
  const venuePanel = useRef<HTMLDivElement>(null);
  const returnToCard = useRef("");
  const sortedDestinations = [...destinations].sort(
    (a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }) || a.id.localeCompare(b.id, "en"),
  );
  const pageOffset = Math.min(
    offset,
    Math.max(0, Math.ceil(sortedDestinations.length / venuesPerPage) - 1) * venuesPerPage,
  );
  useLayoutEffect(() => {
    const selector = venueId
      ? "[data-all-venues]"
      : returnToCard.current && "[data-destination=" + CSS.escape(returnToCard.current) + "]";
    if (selector) venuePanel.current?.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true });
    if (!venueId) returnToCard.current = "";
  }, [venueId]);
  const [leftBehind, setLeftBehind] = useState<string[]>([]);
  const destination = destinations.find((place) => place.id === venueId);
  const coming = destination?.companions.filter((person) => person.available) ?? [];
  const staying = destination?.companions.filter((person) => !person.available) ?? [];
  const selectedParty = coming.filter((person) => !leftBehind.includes(person.id)).map((person) => person.id);
  const target = zones.find((zone) => zone.id === selected && zone.id !== currentId);
  return (
    <ModalDialog
      title="Move"
      onClose={onClose}
      className={"villages-scene-move villages-scene-move-" + lighting}
      compact
    >
      <nav className="villages-scene-move-tabs" aria-label="Move options">
        <button type="button" aria-pressed={!showVenues} aria-controls={panelId} onClick={() => setShowVenues(false)}>
          Zones
        </button>
        <button type="button" aria-pressed={showVenues} aria-controls={panelId} onClick={() => setShowVenues(true)}>
          Venues
        </button>
      </nav>
      <div className="villages-founding-editor-body" id={panelId}>
        {showVenues ? (
          <div className="villages-scene-move-venues" ref={venuePanel}>
            {destination && onTravel ? (
              <>
                <button
                  type="button"
                  className="villages-scene-move-all"
                  data-all-venues
                  onClick={() => {
                    returnToCard.current = venueId;
                    setVenueId("");
                  }}
                >
                  ← All venues
                </button>
                <h4>{destination.name}</h4>
                {destination.image && (
                  <ArtworkImage src={destination.image} alt="" className="villages-scene-move-entrance" />
                )}
                {coming.length > 0 && (
                  <fieldset>
                    <legend>Coming with you</legend>
                    {coming.map((person) => (
                      <label key={person.id}>
                        <input
                          autoComplete="off"
                          type="checkbox"
                          disabled={busy}
                          checked={selectedParty.includes(person.id)}
                          onChange={(event) =>
                            setLeftBehind((ids) =>
                              event.target.checked ? ids.filter((id) => id !== person.id) : [...ids, person.id],
                            )
                          }
                        />
                        {person.name}
                      </label>
                    ))}
                  </fieldset>
                )}
                {staying.map((person) => (
                  <p key={person.id}>
                    {person.name} will stay here. {person.reason}.
                  </p>
                ))}
                {!destination.allowed && <p>You cannot take this route.</p>}
                {selectedParty.length > destination.maxCompanions && (
                  <p>The Entrance has room for {destination.maxCompanions} companions.</p>
                )}
                {destination.allowed && (
                  <button
                    type="button"
                    className="villages-scene-move-primary"
                    disabled={busy || selectedParty.length > destination.maxCompanions}
                    onClick={() => onTravel({ venueId, companions: selectedParty })}
                  >
                    Move to Entrance{!selectedParty.length && coming.length ? " alone" : ""}
                  </button>
                )}
              </>
            ) : (
              <>
                {mapName && <h4 className="villages-scene-move-map-name">{mapName}</h4>}
                {onTravel && sortedDestinations.length ? (
                  <>
                    <ul className="villages-scene-move-cards" aria-label="Venues on this map">
                      {sortedDestinations.slice(pageOffset, pageOffset + venuesPerPage).map((place) => (
                        <li key={place.id}>
                          <button
                            type="button"
                            data-destination={place.id}
                            disabled={busy}
                            onClick={() => {
                              setVenueId(place.id);
                              setLeftBehind([]);
                            }}
                          >
                            <span aria-hidden="true">
                              <VillageIcon name="places" />
                              {place.image && <ArtworkImage src={place.image} alt="" tile />}
                            </span>
                            <strong>{place.name}</strong>
                          </button>
                        </li>
                      ))}
                    </ul>
                    {sortedDestinations.length > venuesPerPage && (
                      <nav aria-label="Venue pages" className="villages-scene-move-pages">
                        <button
                          type="button"
                          aria-label="Previous Venues"
                          disabled={pageOffset === 0}
                          onClick={() => setOffset(pageOffset - venuesPerPage)}
                        >
                          ←
                        </button>
                        <button
                          type="button"
                          aria-label="Next Venues"
                          disabled={pageOffset + venuesPerPage >= sortedDestinations.length}
                          onClick={() => setOffset(pageOffset + venuesPerPage)}
                        >
                          →
                        </button>
                      </nav>
                    )}
                  </>
                ) : (
                  <p>No other Venues on this map.</p>
                )}
              </>
            )}
          </div>
        ) : (
          <>
            {trespassing && (
              <p className="villages-scene-move-location" role="status">
                You are trespassing.
              </p>
            )}
            <ZoneMap
              zones={zones.map((zone) => ({ ...zone, name: zone.label }))}
              positions={positions}
              angular
              artwork={(zone) => zone.image}
              currentId={currentId}
              selectedId={selected ?? currentId}
              disabled={busy}
              onSelect={(id) => {
                setSelected(id === currentId ? null : id);
                setTrespass(false);
              }}
              labels={(zone) => (
                <>
                  <small
                    data-zone-access={
                      zone.id === currentId
                        ? "current"
                        : zone.allowed
                          ? "allowed"
                          : zone.canTrespass
                            ? "trespass"
                            : "blocked"
                    }
                  >
                    {zone.id === currentId ? "You are here" : (zone.status ?? "Unavailable")}
                  </small>
                  <span className={ELEMENT_TAG + "-visually-hidden"}>
                    Connected to{" "}
                    {contactNeighborIds(zones, zone.id)
                      .map((id) => zones.find((row) => row.id === id)?.label)
                      .join(", ") || "no other Zones"}
                    .
                  </span>
                </>
              )}
            />
            {target && (
              <div className="villages-scene-move-zone">
                {target.companions?.length ? (
                  <div className="villages-scene-move-companions">
                    {target.companions.some((row) => !row.staying) && (
                      <p>
                        Coming with you:{" "}
                        {target.companions
                          .filter((row) => !row.staying)
                          .map((row) => row.name + (row.trespass ? " (trespassing)" : ""))
                          .join(", ")}
                      </p>
                    )}
                    {target.companions.some((row) => row.staying) && (
                      <p>
                        Staying here:{" "}
                        {target.companions
                          .filter((row) => row.staying)
                          .map((row) => row.name)
                          .join(", ")}
                      </p>
                    )}
                  </div>
                ) : null}
                {target.allowed || (target.canTrespass && trespass) ? (
                  <div className="villages-scene-move-confirm">
                    <p>
                      {target.allowed ? `Move to ${target.label}?` : `Enter ${target.label} without permission?`}
                      {target.automaticReactions &&
                      (!target.allowed || target.companions?.some((row) => row.trespass && !row.staying)) ? (
                        <small>May start a GM response.</small>
                      ) : null}
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        if (target.allowed) setSelected(null);
                        setTrespass(false);
                      }}
                    >
                      Stay here
                    </button>
                    <button
                      type="button"
                      className="villages-scene-move-primary"
                      disabled={busy}
                      onClick={() => {
                        onClose();
                        onMove(target.id, target.allowed ? undefined : true);
                      }}
                    >
                      {target.allowed ? "Move" : "Attempt entry"}
                    </button>
                  </div>
                ) : (
                  <div className="villages-scene-move-confirm">
                    <p>
                      <strong>{target.label}</strong>
                      {target.status && <small>{target.status}</small>}
                    </p>
                    {target.canTrespass && (
                      <button type="button" disabled={busy} onClick={() => setTrespass(true)}>
                        Trespass…
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </ModalDialog>
  );
}
