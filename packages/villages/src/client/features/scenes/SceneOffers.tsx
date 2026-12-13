import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { request, messageFrom } from "../../shared/api.js";
import { SceneActionDialog } from "./SceneActionDialog.js";
import type { SceneAction } from "../../../shared/contracts/village.js";
import { ModalDialog } from "../../shared/ModalDialog.js";
import type { AgendaTime, AgendaWeek } from "../../../shared/contracts/agenda.js";
import { workTime } from "../../../shared/helpers/venue-work.js";

type Appointment = {
  id: string;
  actorId: string;
  name: string;
  token: string;
  terms: string;
  activity?: string;
  place?: string;
  time?: Pick<AgendaTime, "date" | "startMinute" | "endMinute">;
};
type Offers = {
  offers: {
    token: string;
    terms: string;
    canWithdraw: boolean;
    canDecide?: boolean;
    actorIds?: string[];
    permission?: true;
    move?: { actorId: string; zoneId: string };
  }[];
  appointments?: Appointment[];
  residents?: { id: string; name: string }[];
};

const appointmentDate = new Intl.DateTimeFormat(undefined, {
  weekday: "long",
  month: "long",
  day: "numeric",
  timeZone: "UTC",
});

export function SceneOffers({
  sceneId,
  disabled,
  noticeChips,
  onMove,
  onAccess,
  onSceneAction,
}: {
  sceneId: string;
  disabled: boolean;
  noticeChips: HTMLDivElement | null;
  onMove: (zoneId: string, trespass: boolean, companions: string[]) => void;
  onAccess?: () => Promise<void>;
  onSceneAction?: (action: SceneAction, message: string) => Promise<boolean | undefined>;
}) {
  const path = "/rooms/" + encodeURIComponent(sceneId) + "/offers";
  const [discussion, setDiscussion] = useState<{ token?: string; actorIds?: string[] }>();
  const [residents, setResidents] = useState<NonNullable<Offers["residents"]>>([]);
  const [choices, setChoices] = useState<Offers["offers"]>([]);
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [appointmentsOpen, setAppointmentsOpen] = useState(false);
  const [appointmentError, setAppointmentError] = useState("");
  const [confirmed, setConfirmed] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    const controller = new AbortController();
    void request<Offers>(path, { signal: controller.signal })
      .then((reply) => {
        if (!controller.signal.aborted) {
          setChoices(reply.offers ?? []);
          setResidents(reply.residents ?? []);
          setAppointments(reply.appointments ?? []);
          setError("");
        }
      })
      .catch((cause) => {
        if (!controller.signal.aborted) setError(messageFrom(cause, "Couldn’t load offers."));
      });
    return () => {
      mounted.current = false;
      controller.abort();
    };
  }, [path, refresh]);
  async function confirm(offer: Appointment) {
    setAppointmentError("");
    setBusy(true);
    try {
      const week = await request<AgendaWeek>(`/agendas/${encodeURIComponent(offer.actorId)}/appointments`, {
        method: "POST",
        body: JSON.stringify({ token: offer.token }),
      });
      if (mounted.current) {
        if (!week.confirmed?.some((entry) => entry.id === offer.id))
          throw new Error("Refresh to check the appointment.");
        setAppointments((entries) => entries.filter((entry) => entry.id !== offer.id));
        setAppointmentsOpen(false);
        setConfirmed(`Appointment confirmed with ${offer.name}.`);
        setRefresh((n) => n + 1);
      }
    } catch (cause) {
      if (mounted.current) setAppointmentError(messageFrom(cause, "Couldn’t confirm the appointment."));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }
  async function choose(token: string, act: "accept" | "refuse" | "withdraw") {
    setBusy(true);
    try {
      const reply = await request<Offers>(path, { method: "POST", body: JSON.stringify({ token, act }) });
      if (mounted.current) {
        if (!Array.isArray(reply.offers)) throw new Error("Refresh the offer to check the saved decision.");
        setChoices(reply.offers);
        setError("");
        if (choices.some((o) => o.token === token && o.permission)) {
          setConfirmed("Permission saved.");
          try {
            await onAccess?.();
          } catch {
            if (mounted.current) setError("Permission saved. Refresh the Scene to update destinations.");
          }
        }
      }
    } catch (cause) {
      if (mounted.current) setError(messageFrom(cause, "Couldn’t record the decision."));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }
  return (
    <>
      {noticeChips &&
        createPortal(
          <>
            {!disabled && appointments.length > 0 && (
              <button
                type="button"
                className="villages-scene-appointment-chip"
                aria-haspopup="dialog"
                onClick={() => {
                  setAppointmentError("");
                  setAppointmentsOpen(true);
                }}
              >
                {appointments.length === 1 ? "Appointment" : "Appointments"}
              </button>
            )}
            {confirmed && (
              <span className="villages-scene-appointment-status" role="status">
                {confirmed}
              </span>
            )}
            {appointmentsOpen && appointments.length > 0 && (
              <ModalDialog
                compact
                title={appointments.length === 1 ? "Appointment" : "Appointments"}
                className="villages-scene-appointment"
                onClose={() => setAppointmentsOpen(false)}
              >
                {appointments.map((offer) => (
                  <section key={offer.token}>
                    <strong>{offer.activity ? `${offer.activity} with ${offer.name}` : offer.name}</strong>
                    {offer.time && offer.place ? (
                      <>
                        <p>
                          <time dateTime={offer.time.date}>
                            {appointmentDate.format(new Date(offer.time.date + "T00:00:00Z"))}
                          </time>
                          <span>
                            {workTime(offer.time.startMinute)}–{workTime(offer.time.endMinute)}
                          </span>
                        </p>
                        <p>{offer.place}</p>
                      </>
                    ) : (
                      <p>{offer.terms}</p>
                    )}
                    <button type="button" disabled={disabled || busy} onClick={() => void confirm(offer)}>
                      Confirm appointment
                    </button>
                    {onSceneAction && residents.some(({ id }) => id === offer.actorId) && (
                      <button
                        type="button"
                        disabled={disabled || busy}
                        onClick={() => {
                          setAppointmentsOpen(false);
                          setDiscussion({ token: offer.token, actorIds: [offer.actorId] });
                        }}
                      >
                        Discuss offer
                      </button>
                    )}
                  </section>
                ))}
                {appointmentError && <p role="alert">{appointmentError}</p>}
              </ModalDialog>
            )}
          </>,
          noticeChips,
        )}
      {onSceneAction && residents.length > 0 && (
        <button type="button" disabled={disabled || busy} onClick={() => setDiscussion({})}>
          Ask about an offer
        </button>
      )}
      {discussion && onSceneAction && (
        <SceneActionDialog
          sceneId={sceneId}
          kind="offer"
          token={discussion.token}
          residents={residents.filter(({ id }) => !discussion.actorIds || discussion.actorIds.includes(id))}
          disabled={disabled || busy}
          onClose={() => setDiscussion(undefined)}
          onSend={onSceneAction}
        />
      )}
      {choices.map(({ token, terms, canWithdraw, canDecide, actorIds, move, permission }) =>
        move || permission ? (
          <section className="villages-scene-invitation" aria-label="Invitation" key={token}>
            <button
              type="button"
              disabled={disabled || busy}
              onClick={() => (move ? onMove(move.zoneId, false, [move.actorId]) : void choose(token, "accept"))}
            >
              {move ? terms : "Accept access to " + terms}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => setChoices((current) => current.filter((row) => row.token !== token))}
            >
              Dismiss
            </button>
          </section>
        ) : (
          <section aria-label="Offer" key={token}>
            <strong>Offer</strong> <span>{terms}</span>
            {onSceneAction && residents.some(({ id }) => actorIds?.includes(id)) && (
              <button type="button" disabled={disabled || busy} onClick={() => setDiscussion({ token, actorIds })}>
                Discuss offer
              </button>
            )}
            {canDecide !== false && (
              <>
                <button type="button" disabled={disabled || busy} onClick={() => void choose(token, "accept")}>
                  {canWithdraw ? "Confirm terms" : "Accept"}
                </button>
                <button
                  type="button"
                  disabled={disabled || busy}
                  onClick={() => void choose(token, canWithdraw ? "withdraw" : "refuse")}
                >
                  {canWithdraw ? "Withdraw" : "Decline"}
                </button>
              </>
            )}
          </section>
        ),
      )}
      {error && (
        <p role="alert">
          {error}{" "}
          <button type="button" onClick={() => setRefresh((n) => n + 1)}>
            Refresh offers
          </button>
        </p>
      )}
    </>
  );
}
