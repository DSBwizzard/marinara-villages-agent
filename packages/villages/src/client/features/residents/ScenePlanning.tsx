import { useEffect, useState } from "react";
import type { ScenePlan, ScenePlanningOptions } from "../../../shared/contracts/agenda.js";
import { workTime } from "../../../shared/helpers/venue-work.js";
import { messageFrom, request } from "../../shared/api.js";
import type { Portrait } from "../../shared/types.js";
import { AgendaFace, Paper } from "./AgendaPaper.js";
import { PlayerAgenda } from "./PlayerAgenda.js";

export function ScenePlanning({
  sceneId,
  mailScope,
  actor,
  disabled,
  onPlan,
  onAvailability,
  onClose,
  prior,
}: {
  sceneId?: string;
  mailScope?: string;
  actor: { id: string; name: string };
  disabled: boolean;
  onPlan: (plan: ScenePlan, message: string) => void;
  onAvailability?: (date: string, message: string) => void;
  onClose: () => void;
  prior?: ScenePlan;
}) {
  const resident = actor.id;
  const [options, setOptions] = useState<ScenePlanningOptions>();
  const [error, setError] = useState("");
  const [draft, setDraft] = useState<{ date: string; from: string; until: string; portrait?: Portrait } | undefined>(
    prior
      ? { date: prior.time.date, from: workTime(prior.time.startMinute), until: workTime(prior.time.endMinute % 1440) }
      : undefined,
  );
  const [activity, setActivity] = useState(prior?.activity ?? "");
  const [placeId, setPlaceId] = useState("");
  const [issue, setIssue] = useState("");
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
        if (prior) {
          const index = result.places
            .flatMap((v) => v.zones.map((z) => [v.id, z.id]))
            .findIndex(([venue, zone]) => venue === prior.time.venueId && zone === prior.time.zoneId);
          if (index >= 0) setPlaceId(String(index));
        }
      })
      .catch((cause) => {
        if (!controller.signal.aborted) setError(messageFrom(cause, "Unable to load planning options."));
      });
    return () => controller.abort();
  }, [sceneId, resident, mailScope, prior]);
  const locations = options?.places.flatMap((venue) => venue.zones.map((zone) => ({ venue, zone }))) ?? [];

  const place = placeId ? locations[Number(placeId)] : undefined;
  const eligible = options?.residents.some(({ id }) => id === resident);
  const back = () => {
    setDraft(undefined);
    setIssue("");
  };
  return (
    <>
      <PlayerAgenda
        actorId={resident}
        onClose={onClose}
        initialDate={prior?.time.date}
        planning={{
          disabled: disabled || !eligible,
          error:
            error ||
            (options && !eligible
              ? "This resident is unavailable."
              : options && !locations.length
                ? "No known meeting place is available."
                : ""),
          ask: onAvailability && ((date) => onAvailability(date, "Availability on " + date)),
          propose: locations.length
            ? (date, entry, portrait) => {
                setDraft({
                  date,
                  portrait,
                  from: entry?.startMinute !== undefined ? workTime(entry.startMinute) : "",
                  until: entry ? workTime(entry.endMinute % 1440) : "",
                });
              }
            : undefined,
        }}
      />
      {draft && options && eligible && locations.length > 0 && (
        <Paper title={"Propose a time with " + actor.name} card onClose={back}>
          <form
            autoComplete="off"
            className="proposal"
            onChange={() => setIssue("")}
            onSubmit={(event) => {
              event.preventDefault();
              if (disabled || !eligible || !draft.date || !place || !activity.trim() || !draft.from || !draft.until)
                return;
              const minute = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
              const startMinute = minute(draft.from),
                endMinute = minute(draft.until) || 1440;
              if (endMinute <= startMinute || draft.until === draft.from) {
                setIssue("Choose an end time after the start.");
                return;
              }
              onPlan(
                {
                  actorId: resident,
                  activity: activity.trim(),
                  time: { date: draft.date, startMinute, endMinute, venueId: place.venue.id, zoneId: place.zone.id },
                },
                [activity.trim(), place.venue.name, place.zone.name, draft.date, draft.from + "–" + draft.until].join(
                  " — ",
                ),
              );
            }}
          >
            <div className="inv-head">
              <AgendaFace name={actor.name} portrait={draft.portrait} />
              <div className="inv-heading">
                <h2
                  tabIndex={-1}
                  ref={(heading) => {
                    if (heading) heading.autofocus = true;
                  }}
                >
                  {actor.name}
                </h2>
                <label className="proposal-date">
                  {draft.date
                    ? new Date(draft.date + "T12:00:00Z").toLocaleDateString("en-US", {
                        weekday: "long",
                        month: "long",
                        day: "numeric",
                        year: draft.date.slice(0, 4) === options.today.slice(0, 4) ? undefined : "numeric",
                        timeZone: "UTC",
                      })
                    : "Choose a date"}
                  <input
                    autoComplete="off"
                    aria-label="Village date"
                    type="date"
                    required
                    min={options.today}
                    value={draft.date}
                    onChange={(e) => setDraft({ ...draft, date: e.target.value })}
                  />
                </label>
              </div>
            </div>
            <div className="inv-list proposal-fields">
              <label>
                From
                <input
                  autoComplete="off"
                  name="start"
                  type="time"
                  required
                  value={draft.from}
                  onChange={(e) => setDraft({ ...draft, from: e.target.value })}
                />
              </label>
              <label>
                Until
                <input
                  autoComplete="off"
                  name="end"
                  type="time"
                  required
                  value={draft.until}
                  onChange={(e) => setDraft({ ...draft, until: e.target.value })}
                />
              </label>
              <label>
                Activity
                <input
                  autoComplete="off"
                  name="activity"
                  maxLength={240}
                  required
                  value={activity}
                  onChange={(e) => setActivity(e.target.value)}
                />
              </label>
              <label>
                Place
                <select autoComplete="off" required value={placeId} onChange={(e) => setPlaceId(e.target.value)}>
                  <option value="">Choose a place</option>
                  {locations.map(({ venue, zone }, i) => (
                    <option key={i} value={i}>
                      {venue.name} — {zone.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {issue && <p role="alert">{issue}</p>}
            <div className="inv-options">
              <button type="button" onClick={back}>
                Back
              </button>
              <button
                type="submit"
                disabled={
                  disabled || !eligible || !place || !activity.trim() || !draft.from || !draft.until || !draft.date
                }
              >
                {mailScope ? "Attach to letter" : "Continue in Say"}
              </button>
            </div>
          </form>
        </Paper>
      )}
    </>
  );
}
