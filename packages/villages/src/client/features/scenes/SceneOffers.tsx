import { useEffect, useRef, useState } from "react";
import { request, messageFrom } from "../../shared/api.js";

type Offers = { offers: { token: string; terms: string; canWithdraw: boolean }[] };

export function SceneOffers({ sceneId, disabled }: { sceneId: string; disabled: boolean }) {
  const path = "/rooms/" + encodeURIComponent(sceneId) + "/offers";
  const [choices, setChoices] = useState<Offers["offers"]>([]);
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
