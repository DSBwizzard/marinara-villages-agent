import { useEffect, useState } from "react";
import type { ScenePlan, ScenePlanningOptions } from "../../../shared/contracts/agenda.js";
import { messageFrom, request } from "../../shared/api.js";
import { ModalDialog } from "../../shared/ModalDialog.js";
import { WeeklyAgenda } from "../../shared/WeeklyAgenda.js";

export function ScenePlanning({
  sceneId,
  disabled,
  onPlan,
  onClose,
}: {
  sceneId: string;
  disabled: boolean;
  onPlan: (plan: ScenePlan, message: string) => void;
  onClose: () => void;
}) {
  const [options, setOptions] = useState<ScenePlanningOptions>();
  const [resident, setResident] = useState("");
  const [destination, setDestination] = useState("");
  const [date, setDate] = useState("");
  const [weekDate, setWeekDate] = useState<string>();
  const [showWeek, setShowWeek] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    void request<ScenePlanningOptions>("/rooms/" + encodeURIComponent(sceneId) + "/planning", {
      signal: controller.signal,
    })
      .then((result) => {
        if (controller.signal.aborted) return;
        setOptions(result);
        setResident(result.residents[0]?.id ?? "");
        setDate(result.today);
      })
      .catch((cause) => {
        if (!controller.signal.aborted) setError(messageFrom(cause, "Unable to load planning options."));
      });
    return () => controller.abort();
  }, [sceneId]);
  const locations = options?.places.flatMap((venue) => venue.zones.map((zone) => ({ venue, zone }))) ?? [];
  const place = locations[Number(destination)];
  return (
    <ModalDialog
      title="Plan a time"
      onClose={onClose}
      className="villages-scene-appointment villages-scene-planning"
      compact
      focusHeaderOnMobile
    >
      <form
        autoComplete="off"
        onSubmit={(event) => {
          event.preventDefault();
          if (!place || !resident || disabled) return;
          const fields = new FormData(event.currentTarget);
          const start = String(fields.get("start")),
            end = String(fields.get("end"));
          const minute = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
          const startMinute = minute(start),
            endMinute = minute(end);
          if (endMinute <= startMinute || endMinute - startMinute > 180) {
            setError("Choose an end time within three hours after the start.");
            return;
          }
          const activity = String(fields.get("activity")).trim();
          if (!activity) {
            setError("Enter an activity.");
            return;
          }
          const person = options!.residents.find((row) => row.id === resident)!;
          const plan = {
            actorId: resident,
            activity,
            time: { date, startMinute, endMinute, venueId: place.venue.id, zoneId: place.zone.id },
          };
          onPlan(
            plan,
            "Propose " +
              activity +
              " with " +
              person.name +
              " on " +
              date +
              ", " +
              start +
              "–" +
              end +
              ", at " +
              place.venue.name +
              " (" +
              place.zone.name +
              ").",
          );
        }}
      >
        {error && <p role="alert">{error}</p>}
        {!options && !error && <p role="status">Loading residents and places…</p>}
        {options &&
          (!options.residents.length ? (
            <p>No resident is here to make plans.</p>
          ) : !locations.length ? (
            <p>No known meeting place is available.</p>
          ) : (
            <>
              <label>
                Resident
                <select
                  value={resident}
                  onChange={(e) => {
                    setResident(e.target.value);
                    setWeekDate(undefined);
                  }}
                >
                  {options.residents.map((row) => (
                    <option key={row.id} value={row.id}>
                      {row.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Activity
                <input autoComplete="off" name="activity" maxLength={240} required />
              </label>
              <label>
                Place
                <select value={destination || "0"} onChange={(e) => setDestination(e.target.value)}>
                  {locations.map(({ venue, zone }, i) => (
                    <option key={i} value={i}>
                      {venue.name} — {zone.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Village date
                <input
                  autoComplete="off"
                  type="date"
                  value={date}
                  min={options.today}
                  onChange={(e) => setDate(e.target.value)}
                  required
                />
              </label>
              <label>
                From
                <input autoComplete="off" type="time" name="start" required />
              </label>
              <label>
                Until
                <input autoComplete="off" type="time" name="end" required />
              </label>
              <button type="button" aria-expanded={showWeek} onClick={() => setShowWeek(!showWeek)}>
                Known Agenda
              </button>
              <button type="submit" disabled={disabled}>
                Propose time
              </button>
            </>
          ))}
      </form>
      {showWeek && resident && (
        <WeeklyAgenda
          key={resident}
          actorId={resident}
          inspect={false}
          refresh={sceneId}
          request={request}
          date={weekDate}
          onDate={setWeekDate}
        />
      )}
    </ModalDialog>
  );
}
