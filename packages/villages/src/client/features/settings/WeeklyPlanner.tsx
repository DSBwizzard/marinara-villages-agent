import { useEffect, useState, type ReactNode } from "react";
import {
  plannerDate,
  plannerMonday,
  type PlannerEvent,
  type PlannerWeek,
} from "../../../shared/contracts/weekly-planner.js";
import { request, messageFrom } from "../../shared/api.js";
import { PLANNER_STYLES } from "./weekly-planner-styles.js";

const icons = {
  back: "M20 12H4m8-8-8 8 8 8",
  r: "M9 5l7 7-7 7",
  l: "M15 5l-7 7 7 7",
  ar: "M4 12h16m-6-6 6 6-6 6",
  done: "M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 0 1 19 0M7.5 12l3 3 6-6",
  chat: "M20 13q0 4-4 4h-6l-6 4 1-5q-2-1-2-4V8q0-4 4-4h9q4 0 4 4ZM7 9h9M7 12h5",
  moon: "M20.5 14a9.2 9.2 0 1 1-11-11 8 8 0 0 0 11 11Z",
  sun: "M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0M12 1v3m0 16v3M1 12h3m16 0h3M4 4l2 2m12 12 2 2M4 20l2-2M18 6l2-2",
  heart: "M12 21S2 14 2 8c0-5 7-7 10-2 3-5 10-3 10 2 0 6-10 13-10 13Z",
  mail: "M3 5h18v14H3ZM3 6l9 7 9-7",
  lock: "M5 10h14v11H5zM8 10V7a4 4 0 1 1 8 0v3m-4 4v3",
  cal: "M5 5h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V7q0-2 2-2ZM3 10h18M8 3v4m8-4v4M7 14h2m3 0h1m3 0h1M7 17h2m3 0h1",
  leaf: "M3 21l13-13M6 18C-2 5 15 5 20 2c0 11-2 20-14 16Z",
  tools: "M15 3a6 6 0 0 0-6 8l-6 6a3 3 0 0 0 4 4l6-6a6 6 0 0 0 8-7l-4 4-4-4 4-4Z",
  play: "M6 3 20 12 6 21Z",
};
const symbols = {
  thought: "moon",
  meeting: "chat",
  letter: "mail",
  invitation: "cal",
  plan: "cal",
  world: "sun",
  relationship: "heart",
  quiet: "leaf",
} as const;
function Icon({ name, size = 18 }: { name: keyof typeof icons; size?: number }) {
  return (
    <svg
      data-icon={name}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      stroke="currentColor"
      strokeWidth="1.65"
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={icons[name]} />
    </svg>
  );
}
export type DebugNavigation = {
  back: () => void;
  repair: (person?: { id: string; name: string }, relationships?: boolean, memoryId?: string) => void;
  portrait: (id: string, name: string) => ReactNode;
};
const tabs = ["Simulation", "History", "Token usage", "Tools"] as const;
export type DebugPage = (typeof tabs)[number];
export function DebugHeader({
  back,
  page,
  open,
  busy,
}: {
  back: () => void;
  page: DebugPage;
  open: (page: DebugPage) => void;
  busy: boolean;
}) {
  return (
    <>
      <style>{PLANNER_STYLES}</style>
      <header className="wp-header">
        <div className="wp-brand">
          <button type="button" aria-label="Back to Settings" className="wp-back" onClick={back}>
            <Icon name="back" size={19} />
            <span className="wp-wide">Settings</span>
          </button>
          <h1>Debug</h1>
          <small className="wp-phone">
            <Icon name="lock" size={15} />
            Private view
          </small>
        </div>
        <nav aria-label="Debug">
          {tabs.map((tab) => (
            <button
              key={tab}
              aria-current={page === tab ? "page" : undefined}
              disabled={busy}
              type="button"
              onClick={() => open(tab)}
            >
              {tab === "Token usage" ? (
                <>
                  <span className="wp-wide">Token usage</span>
                  <span className="wp-phone">Usage</span>
                </>
              ) : (
                tab
              )}
            </button>
          ))}
        </nav>
      </header>
    </>
  );
}

const format = (date: string, options: Intl.DateTimeFormatOptions) =>
  new Date(date + "T00:00:00Z").toLocaleDateString("en-US", { ...options, timeZone: "UTC" });
const time = (minute: number) =>
  (Math.floor(minute / 60) % 12 || 12) + ":" + String(minute % 60).padStart(2, "0") + (minute < 720 ? " AM" : " PM");
const dayTitle = (date: string) => format(date, { weekday: "long" }) + " " + Number(date.slice(-2));
const month = (day: string) => format(day, { month: "long" });
type View = Pick<DebugNavigation, "portrait" | "repair"> & { week: PlannerWeek };
function name(week: PlannerWeek, id: string) {
  return id === "player" ? "Player" : (week.residents.find((p) => p.id === id)?.name ?? "Former resident");
}
function EventViewer({ week, event, portrait, repair, back }: View & { event: PlannerEvent; back: () => void }) {
  const [mode, view] = useState<"summary" | "lines" | "memories">("summary");
  const label = (id: string) => name(week, id);
  const resident =
    week.residents.find((r) => r.id === event.people[0]) ?? week.residents.find((r) => event.people.includes(r.id));
  const hasMore = event.lines.length > 2 || event.lines.some((line) => line.text.length > 200);
  return (
    <article className="wp-paper wp-event" aria-label="Event details">
      <button type="button" className="wp-phone wp-link" onClick={back}>
        <Icon name="back" />
        {dayTitle(event.date)}
      </button>
      <div className="wp-event-head">
        <div className="wp-row">
          {event.people.length > 0 && (
            <div className="wp-pair">
              {event.people.slice(0, 2).map((id, i) => (
                <span key={i}>{portrait(id, label(id))}</span>
              ))}
            </div>
          )}
          <div>
            <h3>{event.title}</h3>
            <small>
              {time(event.minute)}
              {event.people.length > 0 && <> &nbsp; / &nbsp; {event.people.map(label).join(" and ")}</>}
            </small>
          </div>
        </div>
        {(resident || event.kind === "world") && (
          <button
            type="button"
            className="wp-button"
            onClick={() => repair(resident, mode !== "memories" && event.changes.some((c) => c.from === resident?.id))}
          >
            <Icon name="tools" />
            Open in REPAIR
          </button>
        )}
      </div>
      <div className="wp-read" key={mode} tabIndex={0}>
        {mode === "memories" ? (
          event.memories.map((m, i) => (
            <div className="wp-speech" key={i}>
              {m.owner && portrait(m.owner, label(m.owner))}
              <div>
                <b>{m.owner ? label(m.owner) : "Memory"}</b>{" "}
                <small>
                  {m.evidence ? "Private reaction" : m.kind === "motivation" ? "Motivation" : m.kind}
                  {m.status ? " (" + m.status + ")" : ""}
                </small>
                <p>{m.text}</p>
                {m.evidence && (
                  <details>
                    <summary>Witnessed words</summary>
                    <p>{m.evidence}</p>
                  </details>
                )}
                {m.rootId && m.owner && week.residents.some((r) => r.id === m.owner) && (
                  <button
                    className="wp-link"
                    type="button"
                    onClick={() =>
                      repair(
                        week.residents.find((r) => r.id === m.owner),
                        false,
                        m.rootId,
                      )
                    }
                  >
                    Review this memory in REPAIR
                  </button>
                )}
              </div>
            </div>
          ))
        ) : (
          <>
            {(mode === "summary" ? event.lines.slice(0, 2) : event.lines).map((line, i) => (
              <div key={i} className="wp-speech">
                {line.author && portrait(line.author, label(line.author))}
                <div>
                  {line.author && <b>{label(line.author)}</b>}
                  <p className={mode === "summary" && hasMore ? "wp-excerpt" : undefined}>{line.text}</p>
                </div>
              </div>
            ))}
            {event.facts.map((fact, i) => (
              <p key={i}>{fact}</p>
            ))}
            {!event.lines.length && !event.facts.length && <p>{event.memories[0]?.text}</p>}
          </>
        )}
      </div>
      {event.changes.length > 0 && (
        <div className="wp-changes">
          {event.changes.map((change, i) => (
            <div className="wp-row" key={i}>
              <Icon name={change.kind === "Warmth" ? "sun" : "heart"} size={20} />
              <div>
                <b>
                  {label(change.from)} → {label(change.to)}
                </b>
                <small>{change.kind}</small>
              </div>
              <span>
                {change.before} → {change.after} &nbsp;
                <b>
                  {change.after > change.before ? "+" : ""}
                  {change.after - change.before}
                </b>
              </span>
            </div>
          ))}
        </div>
      )}
      <div className="wp-between">
        {event.lines.length > 0 && (hasMore || event.kind === "meeting") && (
          <button type="button" className="wp-link" onClick={() => view(mode === "lines" ? "summary" : "lines")}>
            {mode === "lines"
              ? "Back to summary"
              : event.kind === "meeting"
                ? "Read full conversation"
                : "Read in full"}
            <Icon name="r" />
          </button>
        )}
        {event.memories.length > 0 && (
          <button type="button" className="wp-link" onClick={() => view(mode === "memories" ? "summary" : "memories")}>
            {mode === "memories" ? "Back to event" : "See memories"}
            <Icon name="r" />
          </button>
        )}
      </div>
    </article>
  );
}

export function WeeklyPlanner({
  navigation,
  start,
  ready,
  blocked,
}: {
  navigation: DebugNavigation;
  start: () => void;
  ready: boolean;
  blocked: boolean;
}) {
  const [week, setWeek] = useState<PlannerWeek>();
  const [requestDate, load] = useState("");
  const [error, fail] = useState("");
  const [day, select] = useState("");
  const [chosen, choose] = useState("");
  const [filter, filterBy] = useState("");
  const [summaryOpen, showSummary] = useState(true);
  const [full, expand] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    setWeek(undefined);
    fail("");
    void request<PlannerWeek>("/debug/weekly-planner" + (requestDate ? "?date=" + requestDate : ""), {
      signal: controller.signal,
    })
      .then((data) => {
        if (controller.signal.aborted) return;
        setWeek(data);
        select(data.selected);
        choose("");
      })
      .catch((cause) => {
        if (!controller.signal.aborted) fail(messageFrom(cause, "Could not open private history."));
      });
    return () => controller.abort();
  }, [requestDate]);
  if (error) return <p role="alert">{error}</p>;
  if (!week) return <p role="status">Reading private history…</p>;
  const first = plannerMonday(day),
    last = plannerDate(first, 6);
  const range =
    month(first) +
    " " +
    Number(first.slice(-2)) +
    "–" +
    (month(first) !== month(last) ? month(last) + " " : "") +
    Number(last.slice(-2));
  const events = week.events.filter((row) => row.date === day && (!filter || row.people.includes(filter)));
  const current = events.find((e) => e.id === chosen) ?? events[0];
  const activity = filter ? week.activity?.[filter] : undefined;
  const villagerFilter = (mode: string) => (
    <select
      aria-label="Filter by villager"
      className={"wp-button " + mode}
      value={filter}
      onChange={(e) => {
        filterBy(e.target.value);
        choose("");
      }}
    >
      <option value="">All villagers</option>
      {week.residents.map((p) => (
        <option value={p.id} key={p.id}>
          {p.name}
        </option>
      ))}
    </select>
  );
  const newRun = (
    <button type="button" onClick={start} className="wp-button wp-primary">
      <Icon name="play" />
      New simulation
    </button>
  );
  return (
    <div className="wp-planner" aria-label="Weekly planner">
      <div className="wp-between wp-toolbar">
        <div className="wp-row">
          <h2 className="wp-wide">{range}</h2>
          <h2 className="wp-phone">{format(day, { year: "numeric", month: "long" })}</h2>
          {([-1, 1] as const).map((n) => (
            <button
              type="button"
              key={n}
              aria-label={n < 0 ? "Previous week" : "Next week"}
              className="wp-button wp-arrow"
              onClick={() => load(plannerDate(day, n * 7))}
            >
              <Icon name={n < 0 ? "l" : "r"} />
            </button>
          ))}
        </div>
        <div className="wp-row wp-wide">
          {week.complete && ready && (
            <small className="wp-complete">
              <Icon name="done" size={16} />
              Week complete
            </small>
          )}
          {villagerFilter("wp-wide")}
          {newRun}
        </div>
      </div>
      <div className="wp-calendar" role="group" aria-label="Choose a day">
        {Array.from({ length: 7 }, (_, i) => plannerDate(first, i)).map((date) => (
          <button
            key={date}
            type="button"
            aria-pressed={date === day}
            aria-label={format(date, { dateStyle: "full" })}
            onClick={() => {
              select(date);
              choose("");
            }}
          >
            <span>{format(date, { weekday: "short" })}</span>
            <b>{Number(date.slice(-2))}</b>
          </button>
        ))}
      </div>
      <div className="wp-viewers" data-detail={!!chosen} data-full={full || !current}>
        <section className="wp-paper wp-day" aria-label="Day events">
          <div className="wp-between">
            <h3>{dayTitle(day)}</h3>
            {villagerFilter("wp-phone")}
            <small className="wp-wide">
              {events.length} {events.length === 1 ? "event" : "events"}
            </small>
          </div>
          <div className="wp-list" key={day + filter} tabIndex={0}>
            {activity && (
              <details className="wp-summary" open={summaryOpen} onToggle={(e) => showSummary(e.currentTarget.open)}>
                <summary>Week at a glance</summary>
                <dl>
                  {Object.entries({
                    "Personal decisions": activity.decisions,
                    "Chances to invite": activity.opportunities ?? "Unknown",
                    "Invitations sent": activity.sent,
                    "Invitations received": activity.received,
                    "Outings planned": activity.outings,
                    "Shared encounters": activity.encounters,
                    "Personal changes": activity.developments,
                  }).map(([label, count]) => (
                    <div key={label}>
                      <dt>{label}</dt>
                      <dd>{count}</dd>
                    </div>
                  ))}
                </dl>
                <small>
                  Counts cover retained reviews. Personal changes include a new Wish, a private perspective or a
                  relationship change.
                </small>
              </details>
            )}
            {events.map((row) => (
              <button
                type="button"
                className="wp-item"
                key={row.id}
                aria-pressed={current === row && !full}
                onClick={() => {
                  choose(row.id);
                  expand(false);
                }}
              >
                <span className="wp-icon">
                  <Icon name={symbols[row.kind]} size={21} />
                </span>
                <span>
                  <b>{row.title}</b>
                  <small>{row.people.map((id) => name(week, id)).join(" & ") || "Village"}</small>
                </span>
                <small>{time(row.minute)}</small>
                <Icon name="r" size={15} />
              </button>
            ))}
            {!events.length && (
              <p>
                {filter ? "No events match this villager." : "No events recorded for this day."}{" "}
                {blocked && "Open Simulation to check unfinished work."}
              </p>
            )}
          </div>
          <div className="wp-between wp-wide">
            <small>
              <Icon name="lock" size={15} />
              Private history
            </small>
            {!!events.length && (
              <button type="button" className="wp-link" onClick={() => expand(!full)}>
                {full ? "Show details" : "Full day"}
                <Icon name="ar" />
              </button>
            )}
          </div>
        </section>
        {current && (
          <EventViewer key={current.id} {...navigation} event={current} week={week} back={() => choose("")} />
        )}
      </div>
      <div className="wp-phone wp-action">{newRun}</div>
    </div>
  );
}
