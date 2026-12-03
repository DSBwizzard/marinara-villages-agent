import { ErrorNotice } from "../../shared/ErrorNotice.js";
import { useEffect, useMemo, useRef, useState } from "react";
import { ArtworkImage } from "../../shared/ArtworkImage.js";
import { VillageIcon } from "../../shared/VillageIcon.js";
import type {
  PlaceDetail,
  PlaceDirectory,
  PlaceKind,
  PlaceOperationView,
  PlaceSummary,
} from "../../../shared/contracts/places.js";
import type { VillageSnapshot, VillageVenue } from "../../../shared/contracts/village.js";
import { request, messageFrom, VillageApiError } from "../../shared/api.js";
import { useVillageActivity } from "../../shared/activity.js";
import { createVillagesClientId } from "../../shared/request-id.js";
import { ELEMENT_TAG as P } from "../../shared/constants.js";
import { StorybookHeading, StorybookSearchIcon } from "../../shared/StorybookHeading.js";
import { LocationDirectoryRow } from "../../shared/LocationDirectoryRow.js";
import { MapIcon } from "./villages-exploration.js";
import { LOCATIONS_DIRECTORY_STYLES } from "./locations-directory-styles.js";

const kinds = [
  ["all", "All"],
  ["venues", "Venues"],
  ["other", "Other locations"],
] as const;
const venuesPerPage = 4;
const phoneTabs = [
  ["venues", "Venues"],
  ["other", "Other places"],
] as const;

export function PlacesDirectory({
  snapshot,
  mapId,
  search,
  onSearch,
  mobile = false,
  night = false,
  inScene,
  onReturnToScene,
  onMap,
  onLocation,
}: {
  snapshot: VillageSnapshot;
  mapId: string;
  search: string;
  onSearch(value: string): void;
  mobile?: boolean;
  night?: boolean;
  inScene: boolean;
  onReturnToScene?(): void;
  onMap(mapId: string): void;
  onLocation(place: VillageVenue): void;
}) {
  const { viewing = true, visible } = useVillageActivity();
  const active = viewing && visible;
  const lifetime = useRef({ mounted: true, exploring: false, navigation: 0 });
  const owner = lifetime.current;
  const [kind, setKind] = useState<PlaceKind>("all");
  const [filterMap, setFilterMap] = useState("");
  const [paging, setPaging] = useState({ view: "", scope: "", cursor: "" });
  const [result, setResult] = useState<{ key: string; page: PlaceDirectory } | null>(null);
  const [error, setError] = useState("");
  const [exploreError, setExploreError] = useState("");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [discoverOpen, setDiscoverOpen] = useState(false);
  const [intent, setIntent] = useState("");
  const [noNewPlace, setNoNewPlace] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const scroll = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const exploreAction = useRef<HTMLButtonElement>(null);
  const [phoneView, setPhoneView] = useState<"venues" | "other" | "explore">("venues");
  const [venuePage, setVenuePage] = useState({ mapId, offset: 0 });
  const view = mobile ? phoneView : "desktop";
  const query = view === "desktop" ? search : "";
  const scope = view === "desktop" ? filterMap : view === "venues" ? mapId : "";
  const category = view === "other" ? "other" : kind;
  const cursor = paging.view === view && paging.scope === scope ? paging.cursor : "";
  const mapName = snapshot.settings.maps.find((map) => map.id === mapId)?.name;
  const key = JSON.stringify([snapshot.worldScope, view, query, scope, category, cursor]);
  const page = result?.key === key ? result.page : null;
  const venues = useMemo(
    () =>
      mobile
        ? snapshot.settings.venues
            .filter((venue) => !mapId || venue.presentation.mapId === mapId)
            .sort(
              (a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }) || a.id.localeCompare(b.id, "en"),
            )
        : [],
    [mobile, snapshot.settings.venues, mapId],
  );
  const venueOffset = Math.min(
    venuePage.mapId === mapId ? venuePage.offset : 0,
    Math.max(0, Math.ceil(venues.length / venuesPerPage) - 1) * venuesPerPage,
  );
  const pagination =
    view === "venues"
      ? {
          previousCursor: venueOffset > 0 ? String(venueOffset - venuesPerPage) : null,
          nextCursor: venueOffset + venuesPerPage < venues.length ? String(venueOffset + venuesPerPage) : null,
        }
      : page;
  useEffect(() => {
    owner.mounted = true;
    return () => {
      owner.mounted = false;
      owner.navigation++;
    };
  }, [owner]);
  useEffect(() => {
    owner.navigation++;
  }, [active, key, owner]);
  useEffect(() => {
    if (!active || view === "explore" || view === "venues") return;
    let current = true;
    const abort = new AbortController();
    setLoading(true);
    const timer = setTimeout(() => {
      void request<PlaceDirectory>(
        "/places?" + new URLSearchParams({ query, mapId: scope, kind: category, cursor, limit: "50" }),
        { signal: abort.signal },
      )
        .then((value) => {
          if (current) {
            setResult({ key, page: value });
            setError("");
          }
        })
        .catch((cause) => {
          if (current) setError(messageFrom(cause, "Could not read locations."));
        })
        .finally(() => {
          if (current) setLoading(false);
        });
    }, 150);
    return () => {
      current = false;
      clearTimeout(timer);
      abort.abort();
    };
  }, [active, view, query, scope, category, cursor, key, refresh]);
  const firstPage = () => {
    setPaging({ view, scope, cursor: "" });
    if (scroll.current) scroll.current.scrollTop = 0;
  };
  const enterPhoneView = (next: typeof phoneView) => {
    if (next === view) return;
    owner.navigation++;
    setPhoneView(next);
    setError("");
    setExploreError("");
    scroll.current?.scrollTo({ top: 0 });
    if (next === "explore") requestAnimationFrame(() => heading.current?.focus({ preventScroll: true }));
    else if (view === "explore") requestAnimationFrame(() => exploreAction.current?.focus({ preventScroll: true }));
  };
  const turnPage = (value: string | null) => {
    if (value === null) return;
    if (view === "venues") setVenuePage({ mapId, offset: Number(value) });
    else setPaging({ view, scope, cursor: value });
    if (scroll.current) scroll.current.scrollTop = 0;
  };
  const select = async (place: PlaceSummary) => {
    const ticket = ++owner.navigation;
    setError("");
    setExploreError("");
    if (place.venue) {
      const venue = snapshot.settings.venues.find((row) => row.id === place.id);
      if (venue) onLocation(venue);
      else setError("Refresh the Village to open this Venue.");
      return;
    }
    try {
      const row = await request<PlaceDetail | { promoted: true; id: string }>(
        "/places/" + encodeURIComponent(place.id),
      );
      if (ticket !== owner.navigation) return;
      if ("promoted" in row) {
        setError("This location is now a Venue. Refresh Locations.");
        setRefresh((n) => n + 1);
      } else onLocation(row.location);
    } catch (cause) {
      if (ticket === owner.navigation) setError(messageFrom(cause, "Could not read this location."));
    }
  };
  const explore = async () => {
    if (owner.exploring) return;
    owner.exploring = true;
    const ticket = ++owner.navigation;
    setBusy(true);
    setError("");
    setExploreError("");
    setNoNewPlace(false);
    let opening = false;
    try {
      const result = await request<PlaceOperationView>("/places/explore", {
        method: "POST",
        body: JSON.stringify({
          worldScope: snapshot.worldScope,
          requestId: createVillagesClientId(),
          mapId: scope || mapId,
          intent,
        }),
      });
      if (!owner.mounted) return;
      if (result.status !== "ready") {
        if (ticket === owner.navigation) setExploreError("Couldn’t explore this map.");
        return;
      }
      setRefresh((n) => n + 1);
      if (ticket !== owner.navigation) return;
      if (!result.placeId) setNoNewPlace(true);
      else {
        opening = true;
        const row = await request<PlaceDetail | { promoted: true; id: string }>(
          "/places/" + encodeURIComponent(result.placeId),
        );
        if (ticket !== owner.navigation) return;
        if ("promoted" in row) setNoNewPlace(true);
        else onLocation(row.location);
      }
    } catch (cause) {
      if (!owner.mounted) return;
      const refused =
        cause instanceof VillageApiError &&
        cause.status >= 400 &&
        cause.status < 500 &&
        cause.code !== "RESPONSE_READ_FAILED";
      if (!opening && !refused) setRefresh((n) => n + 1);
      if (ticket === owner.navigation)
        setExploreError(
          opening
            ? "Couldn’t open the location."
            : refused
              ? "Couldn’t explore this map."
              : "Couldn’t confirm the discovery.",
        );
    } finally {
      owner.exploring = false;
      if (owner.mounted) setBusy(false);
    }
  };
  const searchInput = (
    <label className={P + "-locations-search"}>
      <span className={P + "-sr-only"}>Search locations</span>
      <StorybookSearchIcon />
      <input
        autoComplete="off"
        type="search"
        data-skip-focus-restore
        maxLength={200}
        value={search}
        onChange={(event) => {
          onSearch(event.target.value);
          firstPage();
        }}
        placeholder="Search known locations"
      />
    </label>
  );
  const discoverForm = (
    <form
      className={P + "-locations-discover"}
      autoComplete="off"
      onSubmit={(event) => {
        event.preventDefault();
        void explore();
      }}
    >
      <label htmlFor={P + "-location-intent"}>{mobile ? "New location" : "Discover somewhere new"}</label>
      <div>
        <input
          id={P + "-location-intent"}
          autoComplete="off"
          value={intent}
          maxLength={1000}
          onChange={(event) => setIntent(event.target.value)}
          placeholder="New location (optional)"
        />
        <button disabled={busy}>Explore</button>
      </div>
    </form>
  );
  const pageControls = pagination && (pagination.previousCursor || pagination.nextCursor) && (
    <>
      {!mobile && page && <span>{`${page.offset + 1}–${page.offset + page.items.length} of ${page.total}`}</span>}
      <div>
        <button
          type="button"
          aria-label="Previous"
          disabled={(view !== "venues" && loading) || !pagination.previousCursor}
          onClick={() => turnPage(pagination.previousCursor)}
        >
          {mobile ? <PagingArrow previous /> : "Previous"}
        </button>
        <button
          type="button"
          aria-label="Next"
          disabled={(view !== "venues" && loading) || !pagination.nextCursor}
          onClick={() => turnPage(pagination.nextCursor)}
        >
          {mobile ? (
            <PagingArrow />
          ) : (
            <>
              Next <span aria-hidden="true">→</span>
            </>
          )}
        </button>
      </div>
    </>
  );
  const phonePager = mobile && pageControls && (
    <nav className={P + "-locations-pagination"} aria-label="Location pages">
      {pageControls}
    </nav>
  );
  return (
    <section
      className={P + "-locations-directory"}
      data-view={view}
      aria-label="Locations directory"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        if (mobile && view !== "venues") {
          event.preventDefault();
          event.stopPropagation();
          enterPhoneView(view === "explore" ? "other" : "venues");
        } else if (mobile && inScene) {
          event.stopPropagation();
          onReturnToScene?.();
        } else if (!inScene) {
          event.stopPropagation();
          if (discoverOpen) setDiscoverOpen(false);
          else if (filtersOpen) setFiltersOpen(false);
          else onMap(scope);
        }
      }}
    >
      <style>{LOCATIONS_DIRECTORY_STYLES}</style>
      {mobile &&
        (view === "explore" ? (
          <header className={P + "-locations-phone-header"}>
            <button
              type="button"
              className={P + "-locations-back"}
              aria-label="Back to Other places"
              onClick={() => enterPhoneView("other")}
            >
              ←
            </button>
            <h1 ref={heading} tabIndex={-1}>
              Explore somewhere new
            </h1>
          </header>
        ) : (
          <>
            <header className={P + "-directory-head"}>
              <StorybookHeading>Locations</StorybookHeading>
            </header>
            <nav className={P + "-locations-phone-tabs"} aria-label="Location sections">
              {phoneTabs.map(([tab, label]) => (
                <button key={tab} type="button" aria-pressed={view === tab} onClick={() => enterPhoneView(tab)}>
                  {label}
                </button>
              ))}
            </nav>
            {view === "other" && (
              <button
                ref={exploreAction}
                type="button"
                className={P + "-locations-phone-explore"}
                onClick={() => enterPhoneView("explore")}
              >
                Explore somewhere new <span aria-hidden="true">→</span>
              </button>
            )}
          </>
        ))}
      <div ref={scroll} className={P + "-locations-scroll"}>
        {!mobile && (
          <>
            <header className={P + "-locations-header"}>
              <StorybookHeading>Locations</StorybookHeading>
              <button type="button" className={P + "-locations-map"} onClick={() => onMap(filterMap)}>
                <MapIcon name="map" />
                Map
              </button>
            </header>
            <div className={P + "-locations-toolbar"}>
              {searchInput}
              <button type="button" aria-expanded={filtersOpen} onClick={() => setFiltersOpen(!filtersOpen)}>
                Filters{(filterMap || kind !== "all") && " (" + (Number(!!filterMap) + Number(kind !== "all")) + ")"}
              </button>
            </div>
            {filtersOpen && (
              <>
                <label className={P + "-locations-map-filter"}>
                  <span className={P + "-sr-only"}>Filter by map</span>
                  <select
                    value={filterMap}
                    onChange={(event) => {
                      setFilterMap(event.target.value);
                      firstPage();
                    }}
                  >
                    <option value="">All maps</option>
                    {snapshot.settings.maps.map((map) => (
                      <option key={map.id} value={map.id}>
                        {map.name}
                      </option>
                    ))}
                  </select>
                </label>
                <nav className={P + "-locations-filters"} aria-label="Location categories">
                  {kinds.map(([value, label]) => (
                    <button
                      key={value}
                      type="button"
                      aria-pressed={kind === value}
                      onClick={() => {
                        setKind(value);
                        firstPage();
                      }}
                    >
                      <span>{label}</span>
                      {value !== "all" ? <small>{page?.counts[value] ?? "…"}</small> : null}
                    </button>
                  ))}
                </nav>
              </>
            )}
          </>
        )}
        {view === "explore" || (!mobile && discoverOpen) ? discoverForm : null}
        {busy ? <p role="status">Exploring…</p> : null}
        {noNewPlace ? <p role="status">No new location found.</p> : null}
        {exploreError || error ? <ErrorNotice action="navigate" message={exploreError || error} /> : null}
        {view !== "venues" && !page && loading ? <p role="status">Loading…</p> : null}
        {page && page.total === 0 && view !== "venues" ? (
          <p role="status">
            {query || scope || (view === "desktop" && kind !== "all") ? "No matching locations." : "No locations yet."}
          </p>
        ) : null}

        {mobile && (
          <section
            className={P + "-locations-group"}
            aria-label={mapName || "Venues"}
            data-tiles
            hidden={view !== "venues"}
          >
            <header>
              <h2>{mapName || "Venues"}</h2>
            </header>
            {venues.length === 0 && <p role="status">No Venues here yet.</p>}
            {[venueOffset, venueOffset + venuesPerPage, venueOffset - venuesPerPage]
              .filter((offset) => offset >= 0 && offset < venues.length)
              .map((offset) => (
                <ul key={offset} hidden={offset !== venueOffset}>
                  {venues.slice(offset, offset + venuesPerPage).map((venue) => (
                    <li key={venue.id}>
                      <VenueTile
                        venue={venue}
                        night={night}
                        eager={active && view === "venues"}
                        disabled={busy}
                        onOpen={() => onLocation(venue)}
                      />
                    </li>
                  ))}
                </ul>
              ))}
          </section>
        )}
        {view !== "venues" &&
          ([true, false] as const).map((venue) => {
            const items = page?.items.filter((place) => place.venue === venue) ?? [];
            if (!items.length) return null;
            const label = venue ? "Village Venues" : "Other locations";
            return (
              <section className={P + "-locations-group"} key={String(venue)} aria-label={label}>
                {view === "desktop" && (
                  <header>
                    <h2>{label}</h2>
                    <small>A–Z</small>
                  </header>
                )}
                <ul>
                  {items.map((place) => (
                    <li key={place.id}>
                      <LocationDirectoryRow
                        id={place.id}
                        name={place.name}
                        mapName={
                          !scope && snapshot.settings.maps.length > 1
                            ? snapshot.settings.maps.find((map) => map.id === place.mapId)?.name
                            : undefined
                        }
                        venue={place.venue}
                        report={place.report}
                        visited={place.visited}
                        disabled={busy}
                        onOpen={() => void select(place)}
                      />
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}

        {view === "other" && phonePager}
      </div>
      {view === "venues" && phonePager}
      {mobile && inScene && (
        <button type="button" className={P + "-locations-scene-return"} onClick={onReturnToScene}>
          Return to Scene
        </button>
      )}
      {!mobile && (
        <footer className={P + "-locations-pagination"}>
          <button
            type="button"
            aria-expanded={discoverOpen}
            onClick={() => {
              setDiscoverOpen(!discoverOpen);
              if (!discoverOpen) scroll.current?.scrollTo({ top: 0 });
            }}
          >
            Explore somewhere new
          </button>
          {pageControls}
        </footer>
      )}
    </section>
  );
}

function PagingArrow({ previous = false }: { previous?: boolean }) {
  return (
    <span aria-hidden="true">
      <svg
        className="mari-rgb-static-icon"
        viewBox="0 0 24 24"
        width="22"
        height="22"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        focusable="false"
      >
        <path d="M3.5 12h17M14 6l6.5 6-6.5 6" transform={previous ? "rotate(180 12 12)" : undefined} />
      </svg>
    </span>
  );
}

function VenueTile({
  venue,
  night,
  eager,
  disabled,
  onOpen,
}: {
  venue: VillageVenue;
  night: boolean;
  eager: boolean;
  disabled: boolean;
  onOpen(): void;
}) {
  const { id, name } = venue;
  const entrance = venue.zones?.find((zone) => zone.kind === "exterior");
  const image =
    (night && entrance?.dayNight ? entrance.nightImage : undefined) ??
    (entrance?.image === undefined ? venue.presentation.image : entrance.image);
  return (
    <button type="button" data-exploration-row={id} aria-label={name + ", Venue"} disabled={disabled} onClick={onOpen}>
      <span className={P + "-locations-tile-art"} aria-hidden="true">
        <VillageIcon name="places" />
        {image?.url && <ArtworkImage src={image.url} alt="" tile eager={eager} />}
      </span>
      <strong>{name}</strong>
    </button>
  );
}
