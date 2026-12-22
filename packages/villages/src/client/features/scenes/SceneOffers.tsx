import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { request, messageFrom } from "../../shared/api.js";
import { SceneActionDialog } from "./SceneActionDialog.js";
import type { SceneAction } from "../../../shared/contracts/village.js";
import { ModalDialog } from "../../shared/ModalDialog.js";
import { appointmentDay, calendarWarning, type PlanningActor } from "./ScenePlanning.js";
import { AvatarFace } from "../residents/ResidentPanels.js";
import type { PortraitMap } from "../../shared/types.js";
import type { AgendaTime, AgendaWeek, ScenePlanningOptions } from "../../../shared/contracts/agenda.js";
import { workTime } from "../../../shared/helpers/venue-work.js";

type Appointment = {
  id: string;
  actorId: string;
  name: string;
  token: string;
  terms: string;
  activity?: string;
  place?: string;
  time?: AgendaTime;
  replaces?: string;
};
type Offers = {
  today?: string;
  myTimes?: ScenePlanningOptions["myTimes"];
  offers: {
    token: string;
    terms: string;
    actorIds?: string[];
    permission?: true;
    move?: { actorId: string; zoneId: string };
  }[];
  appointments?: Appointment[];
  residents?: { id: string; name: string; suggestsPlan?: true }[];
};

export function SceneOffers({
  sceneId,
  disabled,
  noticeChips,
  portraits,
  onPlan,
  onMove,
  onAccess,
  onSceneAction,
}: {
  sceneId: string;
  disabled: boolean;
  noticeChips: HTMLDivElement | null;
  portraits: PortraitMap;
  onPlan?: (actor: PlanningActor) => void;
  onMove: (zoneId: string, trespass: boolean, companions: string[]) => void;
  onAccess?: () => Promise<void>;
  onSceneAction?: (action: SceneAction, message: string) => Promise<boolean | undefined>;
}) {
  const path = "/rooms/" + encodeURIComponent(sceneId) + "/offers";
  const [discussion, setDiscussion] = useState<{ token?: string; actorIds?: string[] }>();
  const [residents, setResidents] = useState<NonNullable<Offers["residents"]>>([]);
  const [choices, setChoices] = useState<Offers["offers"]>([]);
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [calendar, setCalendar] = useState<Pick<Offers, "today" | "myTimes">>({});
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
          setCalendar({ today: reply.today, myTimes: reply.myTimes });
          setError("");
        }
      })
      .catch((cause) => {
        if (!controller.signal.aborted) setError(messageFrom(cause, "Couldn’t load invitations."));
      });
    return () => {
      mounted.current = false;
      controller.abort();
    };
  }, [path, refresh]);
  async function confirm(offer: Appointment, decline = false) {
    setAppointmentError("");
    setBusy(true);
    try {
      const week = await request<AgendaWeek>(`/agendas/${encodeURIComponent(offer.actorId)}/appointments`, {
        method: "POST",
        body: JSON.stringify({ sceneId, token: offer.token, ...(decline && { decline: true }) }),
      });
      if (mounted.current) {
        if (!decline && !week.confirmed?.some((entry) => entry.id === offer.id))
          throw new Error("Refresh to check the appointment.");
        setAppointments((entries) => entries.filter((entry) => entry.id !== offer.id));
        setAppointmentsOpen(false);
        setConfirmed(decline ? "Invitation declined." : `Appointment confirmed with ${offer.name}.`);
        setRefresh((n) => n + 1);
      }
    } catch (cause) {
      if (mounted.current) setAppointmentError(messageFrom(cause, "Couldn’t confirm the appointment."));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }
  async function acceptAccess(token: string) {
    setBusy(true);
    try {
      const reply = await request<Offers>(path, { method: "POST", body: JSON.stringify({ token, act: "accept" }) });
      if (mounted.current) {
        if (!Array.isArray(reply.offers)) throw new Error("Refresh the Scene to check your access.");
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
      if (mounted.current) setError(messageFrom(cause, "Couldn’t save permission."));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }
  const bookings = onSceneAction
    ? choices.filter((choice) => choice.actorIds?.length && residents.some(({ id }) => choice.actorIds?.includes(id)))
    : [];
  const planCount = appointments.length + bookings.length;
  return (
    <>
      {noticeChips &&
        createPortal(
          <>
            {!disabled &&
              onPlan &&
              residents.map(
                ({ id, name, suggestsPlan }) =>
                  suggestsPlan &&
                  !appointments.some((offer) => offer.actorId === id) && (
                    <button
                      key={id}
                      type="button"
                      className="villages-scene-appointment-chip"
                      aria-haspopup="dialog"
                      onClick={() => onPlan({ id, name })}
                    >
                      Plan with {name}
                    </button>
                  ),
              )}
            {!disabled && planCount > 0 && (
              <button
                type="button"
                className="villages-scene-appointment-chip"
                aria-haspopup="dialog"
                onClick={() => {
                  setAppointmentError("");
                  setAppointmentsOpen(true);
                }}
              >
                {planCount === 1 ? "Appointment" : "Appointments"}
              </button>
            )}
            {confirmed && (
              <span className="villages-scene-appointment-status" role="status">
                {confirmed}
              </span>
            )}
            {appointmentsOpen && planCount > 0 && (
              <ModalDialog
                compact
                title={planCount === 1 ? "Appointment" : "Appointments"}
                className="villages-scene-appointment"
                onClose={() => setAppointmentsOpen(false)}
              >
                {appointments.length > 0 && (
                  <p>{appointments.length > 1 ? "Choose an invitation." : "Accept to add this to your Agenda."}</p>
                )}
                {appointments.map((offer) => (
                  <section key={offer.token}>
                    <div className="villages-plan-person">
                      <AvatarFace
                        portrait={portraits[offer.actorId]}
                        name={offer.name}
                        className="villages-plan-avatar"
                      />
                      <strong>{offer.activity ? offer.activity + " with " + offer.name : offer.name}</strong>
                    </div>
                    {offer.time && offer.place ? (
                      <>
                        <div className="villages-plan-card">
                          <time dateTime={offer.time.date}>{appointmentDay(offer.time.date, calendar.today)}</time>
                          <span>
                            {workTime(offer.time.startMinute)}–{workTime(offer.time.endMinute)}
                          </span>
                          <span>{offer.place}</span>
                        </div>
                        {calendarWarning(offer.time, calendar.myTimes, offer.replaces)}
                      </>
                    ) : (
                      <p>{offer.terms}</p>
                    )}
                    {offer.replaces && <p>Accepting replaces your original appointment.</p>}
                    <div className="villages-plan-actions">
                      <button type="button" disabled={disabled || busy} onClick={() => void confirm(offer, true)}>
                        Decline
                      </button>
                      {onPlan &&
                        offer.time?.venueId &&
                        offer.activity &&
                        residents.some((r) => r.id === offer.actorId) && (
                          <button
                            type="button"
                            disabled={disabled || busy}
                            onClick={() => {
                              setAppointmentsOpen(false);
                              onPlan({
                                id: offer.actorId,
                                name: offer.name,
                                initial: {
                                  actorId: offer.actorId,
                                  time: offer.time!,
                                  activity: offer.activity!,
                                  replyTo: offer.token,
                                  ...(offer.replaces && { replaces: offer.replaces }),
                                },
                              });
                            }}
                          >
                            Suggest changes
                          </button>
                        )}
                      <button
                        type="button"
                        className="villages-plan-accept"
                        disabled={disabled || busy}
                        onClick={() => void confirm(offer)}
                      >
                        Accept
                      </button>
                    </div>
                    {onSceneAction && residents.some(({ id }) => id === offer.actorId) && (
                      <button
                        type="button"
                        disabled={disabled || busy}
                        onClick={() => {
                          setAppointmentsOpen(false);
                          setDiscussion({ token: offer.token, actorIds: [offer.actorId] });
                        }}
                      >
                        Discuss appointment
                      </button>
                    )}
                  </section>
                ))}
                {bookings.map(({ token, actorIds, terms }) => (
                  <section key={token}>
                    <strong>{residents.find(({ id }) => actorIds?.includes(id))?.name}</strong>
                    <p>{terms}</p>
                    <button
                      type="button"
                      disabled={disabled || busy}
                      onClick={() => {
                        setAppointmentsOpen(false);
                        setDiscussion({ token, actorIds });
                      }}
                    >
                      Discuss appointment
                    </button>
                  </section>
                ))}
                {appointmentError && <p role="alert">{appointmentError}</p>}
              </ModalDialog>
            )}
          </>,
          noticeChips,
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
      {choices.map(({ token, terms, move, permission }) =>
        move || permission ? (
          <section className="villages-scene-invitation" aria-label="Invitation" key={token}>
            <button
              type="button"
              disabled={disabled || busy}
              onClick={() => (move ? onMove(move.zoneId, false, [move.actorId]) : void acceptAccess(token))}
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
        ) : null,
      )}
      {error && (
        <p role="alert">
          {error}{" "}
          <button type="button" onClick={() => setRefresh((n) => n + 1)}>
            Refresh invitations
          </button>
        </p>
      )}
    </>
  );
}
