import type { VillageVenue } from "../../../shared/contracts/village.js";
import { createContext, useContext, useState, useEffect, useRef, type ReactNode } from "react";
import type { PlayerWeek, PlayerPlan } from "../../../shared/contracts/agenda.js";
import { request, messageFrom, VILLAGE_ACCESS_DENIED, villageAccessRevision } from "../../shared/api.js";
import { useVillageActivity, useFocusRevision } from "../../shared/activity.js";
import type { Portrait, PortraitMap } from "../../shared/types.js";
import { readPortraits } from "./ResidentPanels.js";
import {
  Paper,
  MeetingCard,
  AgendaFace,
  clockText,
  sprig,
  close,
  chevron,
  group,
  confirmed,
  check,
  calendar,
  briefcase,
  down,
} from "./AgendaPaper.js";

const mark: Partial<Record<PlayerPlan["source"], ReactNode>> = {
  work: <span className="entry-tick shift">{briefcase}Work</span>,
  invitation: <span className="entry-tick">{calendar}Invitation</span>,
  cancelled: <span className="entry-tick">Cancelled</span>,
};
const dateValue = (date: string) => new Date(date + "T12:00:00Z");
function Clock({ minute }: { minute: number }) {
  const [time, period] = clockText(minute).split(" ");
  return (
    <>
      {time} <small>{period}</small>
    </>
  );
}
function Turns({
  page,
  count,
  turn,
  mini = false,
}: {
  page: number;
  count: number;
  turn: (page: number) => void;
  mini?: boolean;
}) {
  if (count <= 1) return null;
  return (
    <nav className="page-turn" aria-label={mini ? "Filter pages" : "Agenda pages"}>
      <button
        type="button"
        className="earlier"
        aria-label={mini ? "Previous names" : "Earlier"}
        disabled={!page}
        onClick={() => turn(page - 1)}
      >
        {chevron}
        {!mini && "Earlier"}
      </button>
      <span className="folio" aria-live="polite">
        {!mini && sprig}
        <span>
          Page {page + 1} of {count}
        </span>
        {!mini && sprig}
      </span>
      <button
        type="button"
        className="later"
        aria-label={mini ? "Next names" : "Later"}
        disabled={page + 1 >= count}
        onClick={() => turn(page + 1)}
      >
        {!mini && "Later"}
        {chevron}
      </button>
    </nav>
  );
}
function layout() {
  const wide = window.innerWidth >= 960;
  const phone = window.innerWidth <= 600;
  const height = window.innerHeight;
  const rows = wide
    ? height >= 680
      ? 3
      : height >= 525
        ? 2
        : 1
    : Math.max(1, Math.min(6, Math.floor((height - (phone ? 226 : 292)) / (phone ? 82 : 91))));
  return { wide, phone, height, capacity: rows * (wide ? 2 : 1) };
}
export type AgendaBookmark = { date: string; filter: string; page: number };
export type AgendaLocation = (place: VillageVenue, bookmark: AgendaBookmark, close: () => void) => void;
export const AgendaPlaces = createContext<{ venues: VillageVenue[]; open: AgendaLocation } | null>(null);
type Props = {
  bookmark?: AgendaBookmark;
  actorId?: string;
  onClose: () => void;
  initialDate?: string;
  planning?: {
    disabled: boolean;
    error: string;
    ask?: (date: string) => void;
    propose?: (date: string, entry?: { startMinute?: number; endMinute: number }, portrait?: Portrait) => void;
  };
};
export function PlayerAgenda({ actorId, onClose, initialDate, planning, bookmark }: Props) {
  // The embedded picker belongs to an unfinished proposal. Keep its draft in place.
  const locations = useContext(AgendaPlaces);
  const { visible, backgroundRevision, worldScope, viewing } = useVillageActivity();
  const focus = useFocusRevision(visible);
  const [refresh, reload] = useState(0);
  const [loaded, setLoaded] = useState<PlayerWeek>();
  const week = loaded && (!worldScope || loaded.worldScope === worldScope) ? loaded : undefined;
  const [error, setError] = useState("");
  const [date, chooseDate] = useState(bookmark?.date ?? initialDate);
  const [filter, chooseFilter] = useState(bookmark?.filter ?? (actorId ? "actor:" + actorId : "all"));
  const [menu, setMenu] = useState<number>();
  const [page, turn] = useState(bookmark?.page ?? 0);
  const [portraits, setPortraits] = useState<PortraitMap>({});
  const [detail, select] = useState<{ entry: PlayerPlan; date: string }>();
  const [size, setSize] = useState(layout);
  const trigger = useRef<HTMLButtonElement>(null);
  const picker = useRef<HTMLDivElement>(null);
  const { wide, phone, height } = size;
  useEffect(() => {
    const resize = () => setSize(layout());
    const deny = () => {
      setLoaded(undefined);
      select(undefined);
      setError("Access denied.");
    };
    window.addEventListener("resize", resize);
    window.addEventListener(VILLAGE_ACCESS_DENIED, deny);
    return () => {
      window.removeEventListener("resize", resize);
      window.removeEventListener(VILLAGE_ACCESS_DENIED, deny);
    };
  }, []);
  useEffect(() => {
    if (!visible || viewing === false) return;
    const abort = new AbortController();
    const revision = villageAccessRevision();
    void request<PlayerWeek>("/agendas?player=true", { signal: abort.signal })
      .then((next) => {
        if (abort.signal.aborted || revision !== villageAccessRevision()) return;
        if (
          (worldScope && next.worldScope !== worldScope) ||
          !Array.isArray(next.days) ||
          next.days.length < 7 ||
          !Array.isArray(next.residents)
        )
          throw new Error("Couldn’t read the Agenda.");
        select((prior) =>
          prior &&
          next.days
            .find((d) => d.date === prior.date)
            ?.entries.some((e) => JSON.stringify(e) === JSON.stringify(prior.entry))
            ? prior
            : undefined,
        );
        setLoaded(next);
        setError("");
      })
      .catch((cause) => {
        if (abort.signal.aborted || revision !== villageAccessRevision()) return;
        setLoaded(undefined);
        select(undefined);
        setError(messageFrom(cause, "Couldn’t read the Agenda."));
      });
    return () => abort.abort();
  }, [visible, viewing, worldScope, backgroundRevision, focus, refresh]);
  const residents = week?.residents;
  const ids = JSON.stringify(residents?.map((r) => r.id) ?? []);
  useEffect(() => {
    const controller = new AbortController();
    void readPortraits(JSON.parse(ids) as string[], controller.signal)
      .then((next) => {
        if (!controller.signal.aborted) setPortraits(next);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [ids, worldScope]);
  useEffect(() => {
    if (menu === undefined) return;
    const dismiss = (e: Event) => {
      if (!e.composedPath().includes(picker.current!)) setMenu(undefined);
    };
    document.addEventListener("pointerdown", dismiss, true);
    return () => document.removeEventListener("pointerdown", dismiss, true);
  }, [menu]);
  if (viewing === false) return null;
  if (!week || !residents)
    return (
      <Paper title="Agenda" onClose={onClose}>
        <div className="book-top">
          <h1>Agenda</h1>
          <button type="button" className="paper-x" aria-label="Close Agenda" onClick={onClose}>
            {close}
          </button>
        </div>
        <p role="status">{error || "Reading Agenda…"}</p>
        {error && (
          <button type="button" onClick={() => reload((r) => r + 1)}>
            Try again
          </button>
        )}
      </Paper>
    );
  const day = week.days.find((d) => d.date === date) ?? week.days[0]!;
  const dates = week.days;
  const dayIndex = dates.indexOf(day);
  const start = dayIndex < 7 ? 0 : 7 + Math.floor((dayIndex - 7) / 5) * 5;
  const end = start + (start ? 5 : 7);
  const filters = [
    { key: "all", name: "Everyone", icon: group },
    { key: "mine", name: "With me", icon: confirmed },
    ...residents
      .map(({ id, name }) => ({ key: "actor:" + id, name, icon: <AgendaFace name={name} portrait={portraits[id]} /> }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  ];
  const active = filters.find((f) => f.key === filter) ?? filters[0]!;
  const choices = height < 550 ? 3 : 5;
  const open = menu !== undefined;
  const menuCount = Math.ceil(filters.length / choices);
  const menuPage = Math.min(menu ?? 0, menuCount - 1);
  const entries = day.entries.filter(
    (entry) =>
      active.key === "all" ||
      (active.key === "mine"
        ? ["agreed", "invitation", "cancelled"].includes(entry.source)
        : active.key === "actor:" + entry.actorId),
  );
  const actions = actorId && active.key === "actor:" + actorId ? planning : undefined;
  const canPick = (entry: PlayerPlan) =>
    entry.source === "free" && (dayIndex > 0 || entry.endMinute > week.minuteOfDay + 1);
  const hasHours = entries.some(canPick);
  const capacity = actions ? Math.max(1, size.capacity - (wide ? 2 : 1)) : size.capacity;
  const total = Math.max(1, Math.ceil(entries.length / capacity));
  const current = Math.min(total - 1, page);
  const site = !planning && detail?.entry.venueId && locations?.venues.find((v) => v.id === detail.entry.venueId);
  const pageSize = Math.ceil(entries.length / total);
  const items = entries.slice(current * pageSize, (current + 1) * pageSize);
  const two = wide && pageSize > 1;
  const rows = Math.max(1, Math.ceil(pageSize / (two ? 2 : 1)));
  const split = two ? Math.ceil(items.length / 2) : items.length;
  const roomy = wide ? height >= 746 : phone && height >= rows * 99 + 233;
  const go = (i: number) => {
    turn(i);
    setMenu(undefined);
  };
  const jump = (key: string) => {
    chooseDate(key);
    go(0);
  };
  const portion = (list: PlayerPlan[]) => (
    <div className="portion">
      {list.map((entry, index) => {
        const { source, name, actorId } = entry;
        const pick = canPick(entry) && !actions?.disabled && actions?.propose;
        return (
          <button
            key={index}
            type="button"
            className="plan"
            data-kind={source}
            onClick={() =>
              pick
                ? pick(
                    day.date,
                    {
                      startMinute: dayIndex || entry.startMinute > week.minuteOfDay ? entry.startMinute : undefined,
                      endMinute: entry.endMinute,
                    },
                    portraits[actorId],
                  )
                : select({ entry, date: day.date })
            }
          >
            <span className="clock">
              <b>
                <Clock minute={entry.startMinute} />
              </b>
              <span>
                to <Clock minute={entry.endMinute} />
              </span>
            </span>
            <AgendaFace name={name} portrait={portraits[actorId]} />
            <span className="entry-copy">
              <span className="entry-who">
                <span className="person-name">
                  {source === "agreed" || source === "cancelled" ? "You & " : ""}
                  {name}
                </span>
                {mark[source]}
              </span>
              <span className="entry-what">{entry.activity}</span>
              {entry.place && <span className="entry-place">{entry.place}</span>}
            </span>
            {pick && <span className="pick-hours">{chevron}</span>}
          </button>
        );
      })}
    </div>
  );
  return (
    <>
      <Paper title="Agenda" onClose={onClose}>
        <div
          className="book-top"
          onKeyDown={(e) => {
            if (e.key === "Escape" && open) {
              e.preventDefault();
              e.stopPropagation();
              setMenu(undefined);
              trigger.current?.focus();
            }
          }}
        >
          <span className="tab" />
          <h1>Agenda</h1>
          {sprig}
          <div className="filter" ref={picker}>
            <button
              type="button"
              className={"filter-trigger" + (active.key !== "all" ? " on" : "") + (open ? " open" : "")}
              aria-expanded={open}
              ref={trigger}
              onClick={() => setMenu(open ? undefined : Math.floor(filters.indexOf(active) / choices))}
            >
              {active.icon}
              <span className="name">{active.name}</span>
              {down}
            </button>
            {open && (
              <div className="choices" role="group" aria-label="Filter Agenda">
                {filters.slice(menuPage * choices, (menuPage + 1) * choices).map((option) => (
                  <button
                    type="button"
                    key={option.key}
                    className={active.key === option.key ? "active" : ""}
                    aria-pressed={active.key === option.key}
                    onClick={() => {
                      chooseFilter(option.key);
                      go(0);
                      trigger.current?.focus();
                    }}
                  >
                    {option.icon}
                    {option.name}
                    {active.key === option.key && check}
                  </button>
                ))}
                <Turns mini page={menuPage} count={menuCount} turn={setMenu} />
              </div>
            )}
          </div>
          <span className="month">
            {dateValue(day.date).toLocaleDateString(undefined, {
              timeZone: "UTC",
              month: phone ? "short" : "long",
              year: "numeric",
            })}
          </span>
          <button type="button" className="paper-x" aria-label="Close Agenda" onClick={onClose}>
            {close}
          </button>
        </div>
        <div className="agenda-body">
          <div
            className="date-strip"
            role="group"
            aria-label="Days"
            style={{
              gridTemplateColumns:
                "repeat(" +
                (Math.min(end, dates.length) - start + Number(start > 0) + Number(dates.length > end)) +
                ",minmax(0,1fr))",
            }}
          >
            {start > 0 && (
              <button
                type="button"
                className="earlier"
                aria-label={start === 7 ? "This week" : "Earlier meeting dates"}
                onClick={() => jump(dates[start === 7 ? 0 : start - 5]!.date)}
              >
                {chevron}
              </button>
            )}
            {dates.slice(start, end).map((d) => (
              <button
                type="button"
                key={d.date}
                aria-pressed={d.date === day.date}
                aria-label={
                  d.weekday +
                  ", " +
                  dateValue(d.date).toLocaleDateString(undefined, { timeZone: "UTC", month: "short", day: "numeric" })
                }
                onClick={() => jump(d.date)}
              >
                {start
                  ? dateValue(d.date).toLocaleDateString(undefined, { timeZone: "UTC", month: "short" })
                  : d.weekday.slice(0, 3)}{" "}
                <span>{Number(d.date.slice(-2))}</span>
              </button>
            ))}
            {dates.length > end && (
              <button type="button" aria-label="Later meeting dates" onClick={() => jump(dates[end]!.date)}>
                {chevron}
              </button>
            )}
          </div>
          <div
            className={"leaves" + (two ? " both" : "") + (roomy ? " roomy" : "")}
            role="group"
            aria-label={day.weekday + " Agenda"}
            style={{ "--rows": rows } as React.CSSProperties}
          >
            {items.length ? (
              <>
                {portion(items.slice(0, split))}
                {two && portion(items.slice(split))}
              </>
            ) : (
              <div className="empty-day">
                {sprig}
                <span>
                  {active.key === "mine"
                    ? "You have no meetings on "
                    : active.key === "all"
                      ? "No one has shared plans for "
                      : active.name + " hasn’t shared any plans for "}
                  {day.weekday}.
                </span>
              </div>
            )}
          </div>
          <Turns page={current} count={total} turn={go} />
          {actions && actorId && (
            <>
              {actions.error && <p role="alert">{actions.error}</p>}
              <div className="inv-options proposal-footer">
                {actions.ask && !hasHours && dayIndex < 7 && (
                  <button type="button" disabled={actions.disabled} onClick={() => actions.ask?.(day.date)}>
                    Ask when free
                  </button>
                )}
                {actions.propose && (
                  <button
                    type="button"
                    disabled={actions.disabled}
                    onClick={() => actions.propose?.(day.date, undefined, portraits[actorId])}
                  >
                    {hasHours ? "Propose another time" : "Propose a time"}
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      </Paper>
      {detail && (
        <MeetingCard
          meeting={{ ...detail.entry, time: { ...detail.entry, date: detail.date } }}
          today={week.days[0]!.date}
          portrait={portraits[detail.entry.actorId]}
          booked={detail.entry.source === "agreed"}
          openPlace={
            site && locations
              ? () => locations.open(site, { date: day.date, filter: active.key, page: current }, onClose)
              : undefined
          }
          action={detail.entry.action}
          status={!detail.entry.action ? mark[detail.entry.source] : undefined}
          onClose={() => select(undefined)}
          onRefresh={() => {
            select(undefined);
            reload((n) => n + 1);
          }}
          onChange={() => {
            select(undefined);
            reload((n) => n + 1);
          }}
        />
      )}
    </>
  );
}
