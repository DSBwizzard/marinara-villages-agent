import { useEffect, useState, useRef } from "react";
import type { ScenePlan, ScenePlanningOptions } from "../../../shared/contracts/agenda.js";
import { messageFrom, request } from "../../shared/api.js";
import { ModalDialog } from "../../shared/ModalDialog.js";
import { workTime } from "../../../shared/helpers/venue-work.js";
import { WeeklyAgenda } from "../../shared/WeeklyAgenda.js";

import { SceneComposer, type SceneComposerHandle } from "./SceneComposer.js";
import { sceneDraftSpeech, type SceneComposition, type SceneMode } from "../../../shared/helpers/scene-composer.js";
import { AvatarFace } from "../residents/ResidentPanels.js";
import type { Portrait } from "../../shared/types.js";
import type { AgendaTime } from "../../../shared/contracts/agenda.js";
export type PlanningActor = { id: string; name: string; initial?: ScenePlan };
const nextDay = (date: string) => new Date(Date.parse(date) + 86_400_000).toISOString().slice(0, 10);
export function appointmentDay(date: string, today?: string) {
  const label = new Date(date + "T12:00:00Z").toLocaleDateString(undefined, {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
  return (date === today ? "Today, " : today && date === nextDay(today) ? "Tomorrow, " : "") + label;
}
export function calendarWarning(
  time: Pick<AgendaTime, "date" | "startMinute" | "endMinute">,
  mine?: ScenePlanningOptions["myTimes"],
  replaces?: string,
) {
  const clash = mine?.find(
    (t) =>
      (!replaces || t.token !== replaces) &&
      time.date === t.date &&
      time.startMinute < t.endMinute &&
      time.endMinute > t.startMinute,
  );
  return (
    clash && (
      <p role="status" className="villages-plan-warning">
        You already have plans from {workTime(clash.startMinute)} to {workTime(clash.endMinute)}. You can keep both.
      </p>
    )
  );
}
const minute = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));

export function ScenePlanning({
  draft,
  composition,
  onDraft,
  sceneError,
  portrait,
  sceneId,
  actor,
  disabled,
  onPlan,
  onAvailability,
  onAccepted,
  onClose,
}: {
  sceneId: string;
  actor: PlanningActor;
  portrait?: Portrait;
  draft: string;
  composition: SceneComposition;
  onDraft: (value: string, composition: SceneComposition) => void;
  sceneError: string;
  disabled: boolean;
  onPlan: (plan: ScenePlan) => Promise<boolean | undefined>;
  onAccepted: () => void;
  onAvailability?: (date: string, message: string) => void;
  onClose: () => void;
}) {
  const [options, setOptions] = useState<ScenePlanningOptions>();
  const resident = actor.id;
  const editor = useRef<SceneComposerHandle>(null);
  const [mode, setMode] = useState<SceneMode>("say");
  const [initial, setInitial] = useState(actor.initial);
  const [activity, setActivity] = useState(initial?.activity ?? "");
  const [sent, setSent] = useState(false);
  const speech = sceneDraftSpeech(draft, composition);
  const fill = (plan: ScenePlan, result: ScenePlanningOptions) => {
    setInitial(plan);
    setActivity(plan.activity);
    const t = plan.time;
    setFrom(workTime(t.startMinute));
    setUntil(workTime(t.endMinute));
    setDate(t.date);
    const index = result.places
      .flatMap((v) => v.zones.map((z) => [v.id, z.id]))
      .findIndex(([v, z]) => v === t.venueId && z === (t.zoneId ?? "exterior"));
    setDestination(index < 0 ? "" : String(index));
    setError(index < 0 ? "Choose a new place for this meeting." : "");
  };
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
      "/rooms/" + encodeURIComponent(sceneId) + "/planning?actorId=" + encodeURIComponent(resident),
      {
        signal: controller.signal,
      },
    )
      .then((result) => {
        if (controller.signal.aborted) return;
        setOptions(result);
        if (actor.initial) fill(actor.initial, result);
        else setDate(nextDay(result.today));
      })
      .catch((cause) => {
        if (!controller.signal.aborted) setError(messageFrom(cause, "Unable to load planning options."));
      });
    return () => controller.abort();
  }, [sceneId, resident, actor.initial]);
  const locations = options?.places.flatMap((venue) => venue.zones.map((zone) => ({ venue, zone }))) ?? [];
  const place = destination ? locations[Number(destination)] : undefined;
  return (
    <ModalDialog
      title={
        initial?.replyTo
          ? "Suggest changes"
          : initial?.replaces
            ? "Reschedule with " + actor.name
            : "Plan a time with " + actor.name
      }
      headerContent={
        <>
          <AvatarFace portrait={portrait} name={actor.name} className="villages-plan-avatar" />
          <h3>
            {initial?.replyTo ? "Suggest changes" : initial?.replaces ? "Reschedule" : "Plan a time"} with {actor.name}
          </h3>
        </>
      }
      onClose={onClose}
      className="villages-scene-appointment villages-scene-planning"
      compact
      focusHeaderOnMobile
    >
      <form
        autoComplete="off"
        onSubmit={async (event) => {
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
          if (date === options.today && options.minute !== undefined && startMinute <= options.minute) {
            setError("Choose a later start in Village time.");
            return;
          }
          if (!speech.length) {
            setError("Put your invitation in double quotes so " + actor.name + " can hear it.");
            return;
          }
          const plan = {
            ...(initial?.replaces && { replaces: initial.replaces }),
            ...(initial?.replyTo && { replyTo: initial.replyTo }),
            actorId: resident,
            activity,
            time: { date, startMinute, endMinute, venueId: place.venue.id, zoneId: place.zone.id },
          };
          setError("");
          setSent(true);
          await onPlan(plan);
        }}
      >
        {(error || (sent && sceneError)) && <p role="alert">{error || sceneError}</p>}
        {!options && !error && <p role="status">Loading residents and places…</p>}
        {options?.residents.length && onAvailability && !initial ? (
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
                  {!!options.suggestions?.length && !initial && (
                    <details className="villages-plan-wide">
                      <summary>Possible times</summary>
                      <fieldset>
                        <p>Pick one or enter your own.</p>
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
                              onClick={(event) => {
                                const holder = event.currentTarget.closest("details");
                                if (holder) holder.open = false;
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
                    </details>
                  )}
                  <label>
                    Activity
                    <input
                      autoComplete="off"
                      name="activity"
                      value={activity}
                      onChange={(e) => setActivity(e.target.value)}
                      maxLength={240}
                      required
                    />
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
                  <label className="villages-plan-wide">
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

              {date && (
                <p className="villages-plan-day">
                  {appointmentDay(date, options.today)}
                  {options.timeZone ? " (" + options.timeZone + ")" : ""}
                </p>
              )}
              {!inquiry &&
                from &&
                until &&
                calendarWarning(
                  { date, startMinute: minute(from), endMinute: minute(until) },
                  options.myTimes,
                  initial?.replaces,
                )}
              {!inquiry && (
                <div className="villages-plan-wide">
                  <strong>Your reply to {actor.name}</strong>
                  <SceneComposer
                    ref={editor}
                    value={draft}
                    label="Your reply"
                    composition={composition}
                    enabled={!disabled}
                    sendOnEnter={false}
                    onDraft={onDraft}
                    onMode={setMode}
                    onSend={() => {}}
                  />
                  {(["say", "do"] as const).map((k) => (
                    <button type="button" key={k} aria-pressed={mode === k} onClick={() => editor.current?.switchTo(k)}>
                      {k === "say" ? "Say" : "Do"}
                    </button>
                  ))}
                  <p>
                    {speech.length
                      ? "Spoken " + speech.map((x) => "“" + x.text + "”").join(" ")
                      : "Use double quotes for spoken words."}
                  </p>
                  <p>
                    {initial?.replaces
                      ? "Your original plan stays until you agree on a change."
                      : "If " + actor.name + " accepts, this goes on your Agenda."}
                  </p>
                </div>
              )}
              <button type="button" aria-expanded={showWeek} onClick={() => setShowWeek(!showWeek)}>
                Known Agenda
              </button>
              <button type="submit" disabled={disabled}>
                {inquiry ? "Continue in Say" : "Send proposal"}
              </button>
            </>
          ))}
      </form>
      {showWeek && resident && (
        <WeeklyAgenda
          key={resident}
          actorId={resident}
          sceneId={sceneId}
          onAccepted={onAccepted}
          onReschedule={
            options
              ? (row) => {
                  if (!row.time) return;
                  fill({ actorId: resident, activity: row.activity, time: row.time, replaces: row.token }, options);
                  setShowWeek(false);
                  setInquiry(false);
                }
              : undefined
          }
          inspect={false}
          refresh={sceneId}
          request={request}
          date={date}
          onDate={(value) => setDate(value ?? "")}
        />
      )}
    </ModalDialog>
  );
}
