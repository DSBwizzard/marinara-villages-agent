import { useEffect, useLayoutEffect, useState } from "react";
import type { VillageVenue } from "../../../shared/contracts/village.js";
import { splitVillagesParagraphs } from "../../../shared/helpers/scene-paragraphs.js";
import { request } from "../../shared/api.js";
import type { VenueScreenController } from "./screen-contracts.js";

type Zone = NonNullable<VillageVenue["zones"]>[number];

export function ZoneDescription({
  zone,
  present,
  showDescription = true,
}: {
  zone: Zone;
  present: boolean;
  showDescription?: boolean;
}) {
  const details = splitVillagesParagraphs(zone.description ?? "");
  return (
    <>
      {showDescription && (
        <section className="villages-zone-details" aria-label="Description">
          <h2>Description</h2>
          {details.length > 0 && (
            <div className="villages-zone-details-current">
              {details.map((text, index) => (
                <p key={index}>{text}</p>
              ))}
            </div>
          )}
        </section>
      )}
      <section className="villages-zone-details" aria-label="Status">
        <h2>Status</h2>
        {zone.statuses?.length ? (
          <>
            {!present && <small>Last observed</small>}
            <ul className="villages-zone-details-current villages-zone-status-list">
              {zone.statuses.map((status) => (
                <li key={status.id}>
                  {present && status.lastObserved && <small>Last observed</small>}
                  <p>{status.text}</p>
                  {status.restricted && <small>Ordinary use restricted</small>}
                </li>
              ))}
            </ul>
          </>
        ) : (
          <small>No current updates.</small>
        )}
      </section>
    </>
  );
}

export function ZoneAbout({
  place,
  zone,
  present,
  controller,
  onDirtyChange,
}: {
  place: VillageVenue;
  zone: Zone;
  present: boolean;
  controller: VenueScreenController;
  onDirtyChange(dirty: boolean): void;
}) {
  const [canPlan, setCanPlan] = useState(false);
  const [purpose, setPurpose] = useState<string | null>(null);

  useEffect(() => {
    const abort = new AbortController();
    void request<{ details: string[] | null }>(
      "/projects/rooms/" + encodeURIComponent(place.id) + "/" + encodeURIComponent(zone.id),
      { signal: abort.signal },
    ).then(
      (result) => {
        if (!abort.signal.aborted) setCanPlan(!!result.details);
      },
      () => {
        if (!abort.signal.aborted) setCanPlan(false);
      },
    );
    return () => abort.abort();
  }, [place.id, zone.id, zone.description]);

  const usedFor = purpose ?? zone.purpose ?? "";
  const changedPurpose = usedFor !== (zone.purpose ?? "");
  useLayoutEffect(() => {
    onDirtyChange(changedPurpose);
    return () => onDirtyChange(false);
  }, [changedPurpose, onDirtyChange]);

  return (
    <section className="villages-manage" aria-label="Zone profile">
      <div className="villages-manage-form villages-zone-fields">
        {zone.kind !== "exterior" ? (
          <label>
            Used for
            <textarea
              autoComplete="off"
              aria-label="Used for"
              rows={1}
              maxLength={240}
              value={usedFor}
              onChange={(event) => setPurpose(event.target.value)}
            />
          </label>
        ) : null}
        <ZoneDescription zone={zone} present={present} />
        <button
          type="button"
          disabled={(!changedPurpose && !canPlan) || controller.venueEditBusy}
          onClick={() => {
            onDirtyChange(false);
            const allZones = place.zones ?? [];
            controller.planVenueRenovation(place, {
              title: "Renovate " + zone.name,
              detail: "Update " + zone.name + ".",
              zones: allZones
                .filter((row) => row.kind !== "exterior")
                .map((row) => (row.id === zone.id && changedPurpose ? { ...row, purpose: usedFor } : row)),
              base: structuredClone({ zones: place.zones, form: place.form }),
              roomEdits: [],
            });
          }}
        >
          Plan a renovation
        </button>
      </div>
    </section>
  );
}
