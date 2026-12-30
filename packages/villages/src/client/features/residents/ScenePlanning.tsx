import { useEffect, useState } from "react";
import type { ScenePlan, ScenePlanningOptions } from "../../../shared/contracts/agenda.js";
import { messageFrom, request } from "../../shared/api.js";
import { ModalDialog } from "../../shared/ModalDialog.js";
import { workTime } from "../../../shared/helpers/venue-work.js";
import { PlayerAgenda } from "./PlayerAgenda.js";

export function ScenePlanning({
  sceneId,
  mailScope,
  actor,
  disabled,
  onPlan,
  onAvailability,
  onClose,
}: {
  sceneId?: string;
  mailScope?: string;
  actor: { id: string; name: string };
  disabled: boolean;
  onPlan: (plan: ScenePlan, message: string) => void;
  onAvailability?: (date: string, message: string) => void;
  onClose: () => void;
}) {
  const [options, setOptions] = useState<ScenePlanningOptions>();
  const resident = actor.id;
  const [destination, setDestination] = useState("");
  const [from, setFrom] = useState("");
  const [until, setUntil] = useState("");
  const [date, setDate] = useState("");
  const [showWeek, setShowWeek] = useState(false);
  const [error, setError] = useState("");
  const [inquiry, setInquiry] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void request<ScenePlanningOptions>(
      (mailScope
        ? "/mailbox/planning?scope=" + encodeURIComponent(mailScope) + "&actorId="
        : "/rooms/" + encodeURIComponent(sceneId!) + "/planning?actorId=") + encodeURIComponent(resident),
      {
        signal: controller.signal,
      },
    )
      .then((result) => {
        if (controller.signal.aborted) return;
        setOptions(result);
        setDate(result.today);
      })
      .catch((cause) => {
        if (!controller.signal.aborted) setError(messageFrom(cause, "Unable to load planning options."));
      });
    return () => controller.abort();
  }, [sceneId, resident, mailScope]);
  const locations = options?.places.flatMap((venue) => venue.zones.map((zone) => ({ venue, zone }))) ?? [];
  const place = destination ? locations[Number(destination)] : undefined;
  return (
    <ModalDialog
      title={"Plan a time with " + actor.name}
      onClose={onClose}
      className="villages-scene-appointment villages-scene-planning"
      compact
      focusHeaderOnMobile
    >
      <form
        autoComplete="off"
        onSubmit={(event) => {
          event.preventDefault();
          if (!options?.residents.some(({ id }) => id === resident) || disabled) return;
          const fields = new FormData(event.currentTarget);
          if (inquiry) {
            onAvailability?.(date, "Availability on " + date);
            return;
          }
          if (!place) return;
          const start = String(fields.get("start")),
            end = String(fields.get("end"));
          const minute = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
          const startMinute = minute(start),
            endMinute = minute(end);
          if (endMinute <= startMinute) {
            setError("Choose an end time after the start.");
            return;
          }
          const activity = String(fields.get("activity")).trim();
          if (!activity) {
            setError("Enter an activity.");
            return;
          }
          const plan = {
            actorId: resident,
            activity,
            time: { date, startMinute, endMinute, venueId: place.venue.id, zoneId: place.zone.id },
          };
          onPlan(plan, [activity, place.venue.name, place.zone.name, date, start + "–" + end].join(" — "));
        }}
      >
        {error && <p role="alert">{error}</p>}
        {!options && !error && <p role="status">Loading residents and places…</p>}
        {options?.residents.length && onAvailability ? (
          <button
            type="button"
            onClick={() => {
              setInquiry(!inquiry);
              setError("");
            }}
          >
            {inquiry ? "Propose a time" : "Ask about availability"}
          </button>
        ) : null}
        {options &&
          (!options.residents.length ? (
            <p>No resident is here to make plans.</p>
          ) : !inquiry && !locations.length ? (
            <p>No known meeting place is available.</p>
          ) : (
            <>
              {!inquiry && (
                <>
                  {!!options.suggestions?.length && (
                    <fieldset>
                      <legend>Possible times</legend>
                      <p>Pick one or enter your own. You’ll confirm after you both agree.</p>
                      {options.suggestions.map((time) => {
                        const index = locations.findIndex(
                          ({ venue, zone }) => venue.id === time.venueId && zone.id === time.zoneId,
                        );
                        const location = locations[index];
                        if (!location) return null;
                        const start = workTime(time.startMinute),
                          end = workTime(time.endMinute);
                        return (
                          <button
                            key={time.date}
                            type="button"
                            onClick={() => {
                              setDate(time.date);
                              setDestination(String(index));
                              setFrom(start);
                              setUntil(end);
                              setError("");
                            }}
                          >
                            {new Date(time.date + "T00:00:00Z").toLocaleDateString(undefined, {
                              weekday: "short",
                              month: "short",
                              day: "numeric",
                              timeZone: "UTC",
                            })}{" "}
                            {start}–{end} — {location.venue.name}, {location.zone.name}
                          </button>
                        );
                      })}
                    </fieldset>
                  )}
                  <label>
                    Activity
                    <input autoComplete="off" name="activity" maxLength={240} required />
                  </label>
                  <label>
                    Place
                    <select required value={destination} onChange={(e) => setDestination(e.target.value)}>
                      <option value="">Choose a place</option>
                      {locations.map(({ venue, zone }, i) => (
                        <option key={i} value={i}>
                          {venue.name} — {zone.name}
                        </option>
                      ))}
                    </select>
                  </label>
                </>
              )}
              <label>
                Village date
                <input
                  autoComplete="off"
                  type="date"
                  value={date}
                  min={options.today}
                  max={
                    inquiry
                      ? new Date(Date.parse(options.today) + 6 * 86_400_000).toISOString().slice(0, 10)
                      : undefined
                  }
                  onChange={(e) => setDate(e.target.value)}
                  required
                />
              </label>
              {!inquiry && (
                <>
                  <label>
                    From
                    <input
                      autoComplete="off"
                      type="time"
                      name="start"
                      value={from}
                      onChange={(e) => setFrom(e.target.value)}
                      required
                    />
                  </label>
                  <label>
                    Until
                    <input
                      autoComplete="off"
                      type="time"
                      name="end"
                      value={until}
                      onChange={(e) => setUntil(e.target.value)}
                      required
                    />
                  </label>
                </>
              )}

              <button type="button" aria-expanded={showWeek} onClick={() => setShowWeek(!showWeek)}>
                Known Agenda
              </button>
              <button type="submit" disabled={disabled}>
                {mailScope ? "Attach to letter" : "Continue in Say"}
              </button>
            </>
          ))}
      </form>
      {showWeek && resident && (
        <PlayerAgenda
          key={resident}
          actorId={resident}
          initialDate={date}
          onDate={setDate}
          onClose={() => setShowWeek(false)}
        />
      )}
    </ModalDialog>
  );
}
