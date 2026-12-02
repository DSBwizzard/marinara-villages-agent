import { useEffect, useRef, useState } from "react";
import { request, messageFrom } from "../../shared/api.js";
import type { AgendaWeek } from "../../../shared/contracts/agenda.js";

type Appointment = { id: string; actorId: string; name: string; token: string; terms: string };
type Offers = { offers: { token: string; terms: string; canWithdraw: boolean }[]; appointments?: Appointment[] };

export function SceneOffers({ sceneId, disabled }: { sceneId: string; disabled: boolean }) {
  const path = "/rooms/" + encodeURIComponent(sceneId) + "/offers";
  const [choices, setChoices] = useState<Offers["offers"]>([]);
  const [appointments, setAppointments] = useState<Appointment[]>([]);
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
    setBusy(true);
    try {
      const week = await request<AgendaWeek>(`/agendas/${encodeURIComponent(offer.actorId)}/appointments`, {
        method: "POST",
        body: JSON.stringify({ token: offer.token }),
      });
      if (mounted.current) {
        if (!week.confirmed?.some((entry) => entry.id === offer.id))
          throw new Error("Refresh to check the appointment.");
        setAppointments([]);
        setConfirmed(`Appointment confirmed with ${offer.name}.`);
        setError("");
        setRefresh((n) => n + 1);
      }
    } catch (cause) {
      if (mounted.current) setError(messageFrom(cause, "Couldn’t confirm the appointment."));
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
      }
    } catch (cause) {
      if (mounted.current) setError(messageFrom(cause, "Couldn’t record the decision."));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }
  return (
    <>
      {!disabled &&
        appointments.map((offer) => (
          <section aria-label="Appointment" key={offer.token}>
            <strong>{offer.name}</strong> <span>{offer.terms}</span>
            <button type="button" disabled={busy} onClick={() => void confirm(offer)}>
              Confirm appointment
            </button>
          </section>
        ))}
      {confirmed && <p role="status">{confirmed}</p>}
      {choices.map(({ token, terms, canWithdraw }) => (
        <section aria-label="Offer" key={token}>
          <strong>Offer</strong> <span>{terms}</span>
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
        </section>
      ))}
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
