import { useEffect, useState } from "react";
import type { ScenePlan, ScenePlanningOptions } from "../../../shared/contracts/agenda.js";
import { messageFrom, request } from "../../shared/api.js";
import { ModalDialog } from "../../shared/ModalDialog.js";
import { WeeklyAgenda } from "../../shared/WeeklyAgenda.js";

export function ScenePlanning({
  sceneId,
  actor,
  disabled,
  onDiscuss,
  onPlan,
  onAvailability,
  onClose,
}: {
  sceneId: string;
  actor: { id: string; name: string };
  disabled: boolean;
  onDiscuss?: (message: string) => void;
  onPlan: (plan: ScenePlan, message: string) => void;
  onAvailability?: (date: string, message: string) => void;
  onClose: () => void;
}) {
  const [options, setOptions] = useState<ScenePlanningOptions>();
  const resident = actor.id;
  const [destination, setDestination] = useState("");
  const [date, setDate] = useState("");
  const [weekDate, setWeekDate] = useState<string>();
  const [showWeek, setShowWeek] = useState(false);
  const [error, setError] = useState("");
  const [discussion, setDiscussion] = useState("");
  const [inquiry, setInquiry] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void request<ScenePlanningOptions>(
      "/rooms/" + encodeURIComponent(sceneId) + "/planning?actorId=" + encodeURIComponent(resident),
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
  }, [sceneId, resident]);
  const locations = options?.places.flatMap((venue) => venue.zones.map((zone) => ({ venue, zone }))) ?? [];
  const place = locations[Number(destination)];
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
          const message = String(fields.get("message")).trim();
          if (inquiry && !message) return;
          if ((event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "discuss") {
            onDiscuss?.(message);
            return;
          }
          if (inquiry) {
            onAvailability?.(date, message);
            return;
          }
          if (!place || message) return;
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
                    <input autoComplete="off" type="time" name="start" required />
                  </label>
                  <label>
                    Until
                    <input autoComplete="off" type="time" name="end" required />
                  </label>
                </>
              )}
              <label>
                {inquiry ? "What do you say?" : "Discuss in Say (optional)"}
                <textarea
                  autoComplete="off"
                  name="message"
                  maxLength={4000}
                  required={inquiry}
                  value={discussion}
                  onChange={(e) => setDiscussion(e.target.value)}
                />
              </label>
              <button type="button" aria-expanded={showWeek} onClick={() => setShowWeek(!showWeek)}>
                Known Agenda
              </button>
              {!inquiry && (
                <button
                  type="submit"
                  value="discuss"
                  formNoValidate
                  disabled={disabled || !onDiscuss || !discussion.trim()}
                  title={onDiscuss ? "Move these words to Say" : "Finish your current draft first"}
                >
                  Discuss instead
                </button>
              )}
              {!inquiry && discussion.trim() && (
                <p>Discuss these words in Say. Clear them to propose the selected terms.</p>
              )}
              <button type="submit" disabled={disabled || (!inquiry && !!discussion.trim())}>
                {inquiry ? "Ask about availability" : "Propose time"}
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
