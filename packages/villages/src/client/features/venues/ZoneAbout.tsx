import { useEffect, useLayoutEffect, useState } from "react";
import {
  MAX_ZONE_OVERVIEW_LENGTH,
  type VillageSnapshot,
  type VillageVenue,
} from "../../../shared/contracts/village.js";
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
  const [description, setDescription] = useState<{ value: string; expected: string } | null>(null);
  const [purpose, setPurpose] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [saving, setSaving] = useState(false);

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

  const original = zone.overview ?? "";
  const overview = description?.value ?? original;
  const usedFor = purpose ?? zone.purpose ?? "";
  const changedDescription = !!description && overview.trim() !== description.expected;
  const changedPurpose = usedFor !== (zone.purpose ?? "");
  const canDescribe = zone.kind === "exterior" ? place.accessView?.canManage : zone.accessView?.decision.canManage;
  useLayoutEffect(() => {
    onDirtyChange(changedDescription || changedPurpose);
    return () => onDirtyChange(false);
  }, [changedDescription, changedPurpose, onDirtyChange]);

  const saveDescription = async () => {
    if (!description) return;
    setSaving(true);
    setSaveError("");
    try {
      controller.setSnapshot(
        await request<VillageSnapshot>(
          "/venues/" + encodeURIComponent(place.id) + "/zones/" + encodeURIComponent(zone.id) + "/description",
          { method: "PUT", body: JSON.stringify({ overview, expectedOverview: description.expected }) },
        ),
      );
      setDescription(null);
    } catch (cause) {
      setSaveError(messageFrom(cause, "Couldn’t save the Zone description."));
    } finally {
      setSaving(false);
    }
  };
  const knownDetails = details ?? (zone.description ? [zone.description] : []);
  return (
    <section className="villages-manage" aria-label="Zone profile">
      <div className="villages-manage-form villages-zone-fields">
        <label>
          Description
          <textarea
            autoComplete="off"
            aria-label="Description"
            rows={1}
            maxLength={MAX_ZONE_OVERVIEW_LENGTH}
            readOnly={!canDescribe || saving}
            value={overview}
            onChange={(event) => {
              const value = event.target.value;
              setDescription((draft) => ({ value, expected: draft?.expected ?? original }));
            }}
          />
        </label>
        {changedDescription ? (
          <button type="button" disabled={saving || !canDescribe} onClick={() => void saveDescription()}>
            {saving ? "Saving…" : "Save description"}
          </button>
        ) : null}
        {saveError ? <p role="status">{saveError}</p> : null}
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
        <section className="villages-zone-details" aria-label="Zone details">
          <h2>Zone details</h2>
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
          disabled={changedDescription || saving || (!changedPurpose && !details) || controller.venueEditBusy}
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
