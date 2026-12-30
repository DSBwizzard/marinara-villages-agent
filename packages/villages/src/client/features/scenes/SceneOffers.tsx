import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { request, messageFrom, villageAccessRevision, VILLAGE_ACCESS_DENIED } from "../../shared/api.js";
import { SceneActionDialog } from "./SceneActionDialog.js";
import type { SceneAction } from "../../../shared/contracts/village.js";
import type { AgendaTime } from "../../../shared/contracts/agenda.js";
import type { PortraitMap } from "../../shared/types.js";
import { MeetingCard, calendar, confirmed as confirmedIcon, clockText } from "../residents/AgendaPaper.js";

type Appointment = {
  id: string;
  actorId: string;
  name: string;
  token: string;
  terms: string;
  today?: string;
  activity?: string;
  place?: string;
  time?: Pick<AgendaTime, "date" | "startMinute" | "endMinute">;
};
type Offers = {
  offers: {
    token: string;
    terms: string;
    permission?: true;
    move?: { actorId: string; zoneId: string };
  }[];
  appointments?: Appointment[];
  residents?: { id: string; name: string; suggestsPlan?: true }[];
};

export function SceneOffers({
  portraits,
  sceneId,
  disabled,
  noticeChips,
  onPlan,
  onMove,
  onAccess,
  onSceneAction,
}: {
  portraits: PortraitMap;
  sceneId: string;
  disabled: boolean;
  noticeChips: HTMLDivElement | null;
  onPlan?: (actor: { id: string; name: string }) => void;
  onMove: (zoneId: string, trespass: boolean, companions: string[]) => void;
  onAccess?: () => Promise<void>;
  onSceneAction?: (action: SceneAction, message: string) => Promise<boolean | undefined>;
}) {
  const path = "/rooms/" + encodeURIComponent(sceneId) + "/offers";
  const [discussion, setDiscussion] = useState<{ token?: string; actorIds?: string[] }>();
  const [residents, setResidents] = useState<NonNullable<Offers["residents"]>>([]);
  const [choices, setChoices] = useState<Offers["offers"]>([]);
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [selected, select] = useState<string>();
  const offer = appointments.find((row) => row.token === selected);
  const [confirmed, setConfirmed] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    const revision = villageAccessRevision();
    const deny = () => {
      setChoices([]);
      setResidents([]);
      setAppointments([]);
      select(undefined);
      setDiscussion(undefined);
      setConfirmed("");
      setError("Access denied.");
    };
    window.addEventListener(VILLAGE_ACCESS_DENIED, deny);
    const controller = new AbortController();
    void request<Offers>(path, { signal: controller.signal })
      .then((reply) => {
        if (!controller.signal.aborted && revision === villageAccessRevision()) {
          setChoices(reply.offers ?? []);
          setResidents(reply.residents ?? []);
          setAppointments(reply.appointments ?? []);
          setError("");
        }
      })
      .catch((cause) => {
        if (!controller.signal.aborted && revision === villageAccessRevision())
          setError(messageFrom(cause, "Couldn’t load invitations."));
      });
    return () => {
      mounted.current = false;
      controller.abort();
      window.removeEventListener(VILLAGE_ACCESS_DENIED, deny);
    };
  }, [path, refresh]);
  async function acceptAccess(token: string) {
    const revision = villageAccessRevision();
    setBusy(true);
    try {
      const reply = await request<Offers>(path, { method: "POST", body: JSON.stringify({ token, act: "accept" }) });
      if (mounted.current && revision === villageAccessRevision()) {
        if (!Array.isArray(reply.offers)) throw new Error("Refresh the Scene to check your access.");
        setChoices(reply.offers);
        setError("");
        if (choices.some((o) => o.token === token && o.permission)) {
          setConfirmed("Permission saved.");
          try {
            await onAccess?.();
          } catch {
            if (mounted.current && revision === villageAccessRevision())
              setError("Permission saved. Refresh the Scene to update destinations.");
          }
        }
      }
    } catch (cause) {
      if (mounted.current && revision === villageAccessRevision())
        setError(messageFrom(cause, "Couldn’t save permission."));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }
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
            {!disabled &&
              appointments.map((row) => (
                <button
                  type="button"
                  key={row.token}
                  className="villages-scene-appointment-chip"
                  aria-haspopup="dialog"
                  disabled={busy}
                  onClick={() => select(row.token)}
                >
                  {calendar}
                  {row.name}’s invitation
                </button>
              ))}
            {confirmed && (
              <span className="villages-scene-appointment-status" role="status">
                {confirmedIcon}
                {confirmed}
              </span>
            )}
            {offer && !disabled && !busy && (
              <MeetingCard
                key={offer.token}
                meeting={offer}
                action={offer}
                portrait={portraits[offer.actorId]}
                today={offer.today}
                onClose={() => select(undefined)}
                onRefresh={() => {
                  select(undefined);
                  setRefresh((n) => n + 1);
                }}
                onChange={() => {
                  setAppointments((entries) => entries.filter((entry) => entry.id !== offer.id));
                  select(undefined);
                  setConfirmed((offer.time ? clockText(offer.time.startMinute) : "Confirmed") + " with " + offer.name);
                  setRefresh((n) => n + 1);
                }}
                onDiscuss={
                  onSceneAction && residents.some(({ id }) => id === offer.actorId)
                    ? () => {
                        select(undefined);
                        setDiscussion({ token: offer.token, actorIds: [offer.actorId] });
                      }
                    : undefined
                }
              />
            )}
          </>,
          noticeChips,
        )}
      {discussion && onSceneAction && (
        <SceneActionDialog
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
