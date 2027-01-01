import { useState, type ReactNode } from "react";
import { ModalDialog } from "../../shared/ModalDialog.js";
import { useLetterFont } from "../../shared/letter-font-css.js";
import { agendaPaperStyles } from "./agenda-paper-styles.js";
import type { Portrait } from "../../shared/types.js";
import { AvatarFace } from "./ResidentPanels.js";
import { messageFrom, request, villageAccessRevision } from "../../shared/api.js";
import type { AgendaWeek, AgendaTime } from "../../../shared/contracts/agenda.js";
export const calendar = (
  <svg
    width="20"
    height="20"
    className="mari-rgb-static-icon"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.7"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <rect x="3" y="5" width="18" height="16" rx="2.3" />
    <path d="M7.5 3v4m9-4v4M3 10h18M8 15h.1M12 15h.1M16 15h.1" />
  </svg>
);
export const pin = (
  <svg
    width="20"
    height="20"
    className="mari-rgb-static-icon"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.7"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M19.4 10c0 5.6-7.4 12-7.4 12S4.6 15.6 4.6 10a7.4 7.4 0 1 1 14.8 0Z" />
    <circle cx="12" cy="10" r="2.5" />
  </svg>
);
export const check = (
  <svg
    width="20"
    height="20"
    className="mari-rgb-static-icon"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.7"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <circle cx="12" cy="12" r="10" fill="#98621d" stroke="none" />
    <path d="m7.1 12.1 3.1 3.1 6.7-6.7" stroke="white" strokeWidth="2.5" />
  </svg>
);
export const close = (
  <svg
    width="20"
    height="20"
    className="mari-rgb-static-icon"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.7"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M6 6l12 12M6 18 18 6" />
  </svg>
);
export const chevron = (
  <svg
    width="20"
    height="20"
    className="mari-rgb-static-icon"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.7"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="m9 5 7 7-7 7" />
  </svg>
);
export const confirmed = (
  <svg
    width="20"
    height="20"
    className="mari-rgb-static-icon"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.7"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <circle cx="12" cy="12" r="10" />
    <path d="m7.1 12.1 3.1 3.1 6.7-6.7" strokeWidth="2.1" />
  </svg>
);
export const group = (
  <svg
    width="20"
    height="20"
    className="mari-rgb-static-icon"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.7"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <circle cx="9" cy="7" r="3.5" />
    <path d="M2 20v-2.5A4.5 4.5 0 0 1 6.5 13H11a4.5 4.5 0 0 1 4.5 4.5V20M16 4a3.5 3.5 0 0 1 0 6.6M18 13.2a4.7 4.7 0 0 1 4 4.7V20" />
  </svg>
);
export const down = (
  <svg
    width="20"
    height="20"
    className="mari-rgb-static-icon"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.7"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="m6 9 6 6 6-6" />
  </svg>
);
export const briefcase = (
  <svg
    width="20"
    height="20"
    className="mari-rgb-static-icon"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.7"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <rect x="2.5" y="6.5" width="19" height="14" rx="2.5" />
    <path d="M8 6V4.5Q8 3 9.5 3h5Q16 3 16 4.5V6M3 11q9 5 18 0M12 12v3" />
  </svg>
);
export const sprig = (
  <svg className="leaf" viewBox="0 0 100 49" fill="none" aria-hidden="true">
    <g stroke="#727945" strokeWidth="1.4">
      <path d="M3 34Q38 27 63 15Q77 10 94 16M24 29Q32 19 39 8M39 24Q52 31 69 29M56 18L68 4M76 13Q81 16 89 25M15 31 8 20" />
    </g>
    <path
      fill="#748c60"
      d="M30 21Q25 14 39 5Q41 14 30 21M44 26Q57 21 66 29Q55 33 44 26M63 10Q62 1 75 2Q72 11 63 10M79 14Q89 12 98 20Q84 21 79 14M38 24Q47 13 46 8Q36 10 38 24M1 32Q10 21 18 29Q14 33 1 32"
    />
    <path
      fill="#9da773"
      d="M52 29Q62 29 73 39Q60 40 52 29M60 17Q73 13 77 23Q64 23 60 17M23 30Q15 20 19 14Q26 18 23 30M45 23Q42 37 31 37Q36 27 45 23M68 13Q73 4 85 6Q78 15 68 13M12 33Q19 33 21 39Q13 39 12 33"
    />
    <g fill="#c98642">
      <circle cx="88" cy="25" r="3.7" />
      <circle cx="93" cy="30" r="2.5" />
      <circle cx="9" cy="21" r="3.2" />
      <circle cx="23" cy="41" r="3.5" />
    </g>
  </svg>
);
export function AgendaFace({ name, portrait }: { name: string; portrait?: Portrait }) {
  return <AvatarFace name={name} portrait={portrait} className="face" eager />;
}
export function Paper({
  title,
  children,
  onClose,
  busy,
  card = false,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  busy?: boolean;
  card?: boolean;
}) {
  useLetterFont("lora");
  return (
    <ModalDialog
      headerless
      title={title}
      className={"villages-agenda-paper " + (card ? "card" : "journal")}
      dismissible={!busy}
      onClose={onClose}
    >
      <style>{agendaPaperStyles}</style>
      <div className={card ? "inv-card" : "wrap"}>
        {card ? (
          <>
            <div className="grain" />
            {sprig}
            {children}
          </>
        ) : (
          <div className="book">
            <div className="grain" />
            <div className="book-inside">{children}</div>
          </div>
        )}
      </div>
    </ModalDialog>
  );
}
export function clockText(minute: number) {
  return (
    (Math.floor(minute / 60) % 12 || 12) +
    ":" +
    String(minute % 60).padStart(2, "0") +
    " " +
    (minute % 1440 < 720 ? "AM" : "PM")
  );
}
function timeRange(start: number, end: number) {
  const a = clockText(start),
    b = clockText(end);
  return (a.slice(-2) === b.slice(-2) ? a.slice(0, -3) : a) + "–" + b;
}
type Meeting = {
  actorId: string;
  name: string;
  activity?: string;
  place?: string;
  terms?: string;
  time?: Pick<AgendaTime, "date" | "startMinute" | "endMinute">;
};
export function MeetingCard({
  meeting,
  portrait,
  action,
  booked,
  onClose,
  onChange,
  onDiscuss,
  onRefresh,
  today,
  status,
  openPlace,
}: {
  openPlace?(): void;
  meeting: Meeting;
  portrait?: Portrait;
  action?: { id: string; token: string };
  booked?: boolean;
  onClose(): void;
  onChange?(): void;
  onDiscuss?(): void;
  onRefresh?(): void;
  today?: string;
  status?: ReactNode;
}) {
  const { name, time, activity, place, terms, actorId } = meeting;
  const [cancel, setCancel] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const inviting = action && !booked;
  const title = cancel
    ? "Cancel with " + name + "?"
    : inviting
      ? "Meet " + name + "?"
      : booked
        ? "You and " + name
        : name;
  const when =
    time?.date === today
      ? "Today"
      : time &&
        new Intl.DateTimeFormat(undefined, {
          timeZone: "UTC",
          weekday: "short",
          month: "short",
          day: "numeric",
        }).format(new Date(time.date + "T12:00:00Z"));
  async function decide() {
    if (!action || busy) return;
    if (booked && !cancel) {
      setCancel(true);
      return;
    }
    const revision = villageAccessRevision();
    setError("");
    setBusy(true);
    try {
      const week = await request<AgendaWeek>("/agendas/" + encodeURIComponent(actorId) + "/appointments", {
        method: "POST",
        body: JSON.stringify({ token: action.token, ...(cancel ? { cancel: true } : {}) }),
      });
      if (revision !== villageAccessRevision()) return;
      if (!Array.isArray(week.days) || Boolean(week.confirmed?.some((row) => row.id === action.id)) === cancel)
        throw new Error("Refresh the Agenda to check this meeting.");
      onChange?.();
    } catch (cause) {
      if (revision === villageAccessRevision())
        setError(messageFrom(cause, "Couldn’t save this meeting. Check the Agenda before trying again."));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Paper title={title} card onClose={onClose} busy={busy}>
      <div className="inv-head">
        <AgendaFace name={name} portrait={portrait} />
        <div className="inv-heading">
          <h2>{title}</h2>
          {activity && <p>{activity}</p>}
          {status}
        </div>
      </div>
      <div className="inv-list">
        {time ? (
          <div>
            {calendar}
            <span>
              {when}, {timeRange(time.startMinute, time.endMinute)}
            </span>
          </div>
        ) : (
          <p>{terms}</p>
        )}
        {place && (
          <div>
            {openPlace && !cancel ? (
              <button
                type="button"
                className="visit-site"
                aria-label={"Open " + place}
                disabled={busy}
                onClick={openPlace}
              >
                {pin}
                <span>{place}</span>
                <svg viewBox="0 0 16 16" width="16" height="16" className="tail" aria-hidden="true">
                  <path
                    d="M6 3l5 5-5 5"
                    fill="none"
                    stroke="currentColor"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth="1.7"
                  />
                </svg>
              </button>
            ) : (
              <>
                {pin}
                <span>{place}</span>
              </>
            )}
          </div>
        )}
        {error && (
          <p role="alert">
            {error}{" "}
            {onRefresh && (
              <button type="button" onClick={onRefresh}>
                Refresh
              </button>
            )}
          </p>
        )}
      </div>
      <div className="inv-options">
        <button type="button" disabled={busy} onClick={onClose}>
          {cancel ? "Keep it" : inviting ? "Not now" : "Close"}
        </button>
        {action && (
          <button
            type="button"
            className={cancel ? "long danger" : booked ? "long" : ""}
            disabled={busy}
            onClick={() => void decide()}
          >
            {cancel ? "Cancel meeting" : booked ? "Cancel meeting…" : "Confirm"}
          </button>
        )}
      </div>
      {onDiscuss && (
        <button type="button" disabled={busy} className="discuss" onClick={onDiscuss}>
          Discuss appointment
        </button>
      )}
    </Paper>
  );
}
