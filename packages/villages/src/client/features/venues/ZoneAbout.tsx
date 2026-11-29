import { useEffect, useLayoutEffect, useState } from "react";
import type { VillageVenue } from "../../../shared/contracts/village.js";
import { messageFrom, request } from "../../shared/api.js";
import type { VenueScreenController } from "./screen-contracts.js";

type Zone = NonNullable<VillageVenue["zones"]>[number];

export function ZoneAbout({
  place,
  zone,
  controller,
  onDirtyChange,
}: {
  place: VillageVenue;
  zone: Zone;
  controller: VenueScreenController;
  onDirtyChange(dirty: boolean): void;
}) {
  const [details, setDetails] = useState<string[] | null>(null);
  const [purpose, setPurpose] = useState<string | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    const abort = new AbortController();
    void request<{ details: string[] | null }>(
      "/projects/rooms/" + encodeURIComponent(place.id) + "/" + encodeURIComponent(zone.id),
      { signal: abort.signal },
    ).then(
      (result) => {
        if (abort.signal.aborted) return;
        setDetails(result.details ?? null);
        setError(result.details ? "" : "Visit this Zone to see current details.");
      },
      (cause) => {
        if (abort.signal.aborted) return;
        setDetails(null);
        setError(messageFrom(cause, "Zone details are unavailable."));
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

  const knownDetails = details ?? (zone.description ? [zone.description] : []);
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
        <section className="villages-zone-details" aria-label="Description">
          <h2>Description</h2>
          {knownDetails.length > 0 ? (
            <div className="villages-zone-details-current">
              {knownDetails.map((text, index) => (
                <p key={index}>{text}</p>
              ))}
            </div>
          ) : null}
          {error ? <p role="status">{error}</p> : null}
        </section>
        <button
          type="button"
          disabled={(!changedPurpose && !details) || controller.venueEditBusy}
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
