import { ErrorNotice } from "../../shared/ErrorNotice.js";
import { useEffect, useRef, useState } from "react";
import type { VillageClockView, VillageTimeAdvance } from "../../../shared/contracts/clock.js";
import type { VillageSnapshot } from "../../../shared/contracts/village.js";
import { messageFrom, request } from "../../shared/api.js";
import { ELEMENT_TAG } from "../../shared/constants.js";
import { createVillagesClientId } from "../../shared/request-id.js";

type SimulationReport = {
  busy: boolean;
  blocked: boolean;
  requests: number;
  events: { people: string; result: string; historical: boolean; at: string; kind: string; updates: number }[];
  meetings: { people: string; date: string; minute: number; status: string }[];
};
const units = { minutes: 60_000, hours: 3_600_000, days: 86_400_000, weeks: 604_800_000 };

/** Temporary development tool; remove before active playtesters are admitted. */
export function VillageTimeControl({
  snapshot,
  onAdvanced,
}: {
  snapshot: VillageSnapshot | null;
  onAdvanced: (snapshot: VillageSnapshot) => void;
}) {
  const [readClock, setClock] = useState<VillageClockView | null>(null);
  const clock =
    snapshot?.clock?.worldId &&
    snapshot.clock.worldId === readClock?.worldId &&
    (snapshot.clock.revision > readClock.revision ||
      (snapshot.clock.revision === readClock.revision &&
        Date.parse(snapshot.clock.instant ?? "") >= Date.parse(readClock.instant ?? "")))
      ? snapshot.clock
      : readClock;
  const [amount, setAmount] = useState("1");
  const [unit, setUnit] = useState<keyof typeof units>("days");
  const [busy, setBusy] = useState<"advance" | "realtime" | "simulate" | "save" | "restore" | null>(null);
  const [error, setError] = useState("");
  const [result, setResult] = useState("");
  const [needsNewAction, setNeedsNewAction] = useState(false);
  const [history, showHistory] = useState<SimulationReport | null>(null);
  const [startId, saveId] = useState("");
  const [review, setReview] = useState<{ id: string; token: string } | null>(null);
  const pause = useRef(false);
  const storageKey = clock?.worldId ? "villages-simulation:" + clock.worldId : "";
  useEffect(() => {
    try {
      saveId(storageKey ? (sessionStorage.getItem(storageKey) ?? "") : "");
    } catch {
      saveId("");
    }
    setReview(null);
    showHistory(null);
    return () => {
      pause.current = true;
    };
  }, [storageKey]);
  const pending = useRef<VillageTimeAdvance | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void request<VillageClockView>("/clock", { signal: controller.signal })
      .then(setClock)
      .catch((cause) => {
        if (!controller.signal.aborted) setError(messageFrom(cause, "Village time could not be read."));
      });
    return () => controller.abort();
  }, []);
  async function advance(milliseconds = Math.round(Number(amount) * units[unit])) {
    if (!clock?.worldId || !Number.isSafeInteger(milliseconds) || milliseconds <= 0) {
      setError("Choose a positive duration.");
      return;
    }
    const action =
      pending.current?.milliseconds === milliseconds && pending.current.worldId === clock.worldId
        ? pending.current
        : { worldId: clock.worldId, revision: clock.revision, milliseconds, actionId: createVillagesClientId() };
    pending.current = action;
    setBusy("advance");
    setError("");
    setResult("");
    try {
      const next = await request<VillageSnapshot>("/clock/advance", { method: "POST", body: JSON.stringify(action) });
      setClock(next.clock ?? null);
      onAdvanced(next);
      pending.current = null;
      setResult("Time advanced. Check Background work for model requests.");
    } catch (cause) {
      setError(messageFrom(cause, "Time advancement could not finish. Check the current time before retrying."));
      try {
        const current = await request<VillageClockView>(`/clock?actionId=${encodeURIComponent(action.actionId)}`);
        setClock(current);
        if (
          current.worldId !== action.worldId ||
          (current.revision !== action.revision && current.advanceReceipt?.actionId !== action.actionId)
        )
          setNeedsNewAction(true);
      } catch {
        /* Retain the original failure and retry identity. */
      }
    } finally {
      setBusy(null);
    }
  }
  async function historyReport() {
    const report = await request<SimulationReport>("/debug/return-catchup?simulation=1");
    showHistory(report);
    return report;
  }
  async function simulate(hours: number) {
    if (!clock?.worldId || busy) return;
    pause.current = false;
    setBusy("simulate");
    setError("");
    setReview(null);
    let current = clock;
    try {
      for (let half = 0; half <= hours * 2; half++) {
        let report = await historyReport();
        const deadline = Date.now() + 180_000;
        while (report.busy && !pause.current && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 1000));
          report = await historyReport();
        }
        if (pause.current) {
          setResult("Simulation paused. Current work can finish.");
          return;
        }
        if (report.busy || report.blocked)
          throw new Error("Simulation paused. Check Background work before continuing.");
        if (half === hours * 2) {
          setResult(
            "Simulated " +
              hours +
              " of " +
              hours +
              " hours. " +
              report.requests +
              " requests in the last 24 real hours.",
          );
          return;
        }
        const action = {
          worldId: clock.worldId,
          revision: current.revision,
          milliseconds: units.minutes * 30,
          actionId: createVillagesClientId(),
        };
        pending.current = action;
        const next = await request<VillageSnapshot>("/clock/advance?simulate=1", {
          method: "POST",
          body: JSON.stringify(action),
        });
        if (next.clock?.worldId !== clock.worldId) throw new Error("Village time changed. Refresh before continuing.");
        pending.current = null;
        current = next.clock;
        setClock(current);
        onAdvanced(next);
        setResult(
          "Simulated " +
            (half + 1) / 2 +
            " of " +
            hours +
            " hours. " +
            report.requests +
            " requests in the last 24 real hours.",
        );
      }
    } catch (cause) {
      if (pending.current) setNeedsNewAction(true);
      setError(messageFrom(cause, "Check Village time and Background work before resuming."));
    } finally {
      setBusy(null);
    }
  }
  async function checkpoint(restore: boolean) {
    if (!clock?.worldId || busy) return;
    setBusy(restore ? "restore" : "save");
    setError("");
    setResult("");
    try {
      const operationId = createVillagesClientId();
      if (!restore) {
        const saved = await request<{ id: string }>("/repair/checkpoints", {
          method: "POST",
          body: JSON.stringify({ title: "Simulation starting point", operationId }),
        });
        saveId(saved.id);
        setReview(null);
        setResult("Saved a starting point in Village snapshots.");
        try {
          sessionStorage.setItem(storageKey, saved.id);
        } catch {
          /* The Village keeps the snapshot. */
        }
      } else if (!review) {
        setReview(
          await request<{ id: string; token: string }>("/repair/restore", {
            method: "POST",
            body: JSON.stringify({ id: startId, operationId }),
          }),
        );
      } else {
        await request("/repair/apply", {
          method: "POST",
          body: JSON.stringify({ id: review.id, token: review.token }),
        });
        setReview(null);
        showHistory(null);
        const next = await request<VillageSnapshot>("/reconcile", { method: "POST", body: "{}" });
        setClock(next.clock ?? null);
        onAdvanced(next);
        setResult("Restored Village progress. Time and spending stay current.");
      }
    } catch (cause) {
      setReview(null);
      setError(messageFrom(cause, "Check Village snapshots before continuing."));
    } finally {
      setBusy(null);
    }
  }
  async function returnToRealTime() {
    if (!clock?.worldId) return;
    setBusy("realtime");
    setError("");
    setResult("");
    try {
      const next = await request<VillageSnapshot>("/clock/realtime", {
        method: "POST",
        body: JSON.stringify({ worldId: clock.worldId, revision: clock.revision }),
      });
      setClock(next.clock ?? null);
      onAdvanced(next);
      pending.current = null;
      setNeedsNewAction(false);
      setResult("Village time is back to real time.");
    } catch (cause) {
      setError(messageFrom(cause, "Village time could not return to real time. Refresh the clock before retrying."));
      try {
        setClock(await request<VillageClockView>("/clock"));
      } catch {
        /* Keep the failed reset visible. */
      }
    } finally {
      setBusy(null);
    }
  }
  return (
    <section className={`${ELEMENT_TAG}-panel`} aria-label="Development time">
      <h3>Simulation</h3>
      <p>
        Simulate in 30-minute steps while this panel stays open. Absence uses one time jump and your catch-up rules.
        Automatic reviews can use paid requests.
      </p>
      <div className={ELEMENT_TAG + "-row"} style={{ flexWrap: "wrap" }}>
        <button
          className={ELEMENT_TAG + "-button"}
          type="button"
          disabled={!!busy || !clock?.worldId || !snapshot?.isFounded}
          onClick={() => void checkpoint(false)}
        >
          Save starting point
        </button>
        {startId && (
          <button
            className={ELEMENT_TAG + "-button"}
            type="button"
            disabled={!!busy || !!review}
            onClick={() => void checkpoint(true)}
          >
            Restore starting point
          </button>
        )}
        {[1, 24, 168].map((hours) => (
          <button
            className={ELEMENT_TAG + "-button"}
            type="button"
            disabled={!!busy || !!review || needsNewAction || !clock?.worldId || !snapshot?.isFounded}
            key={hours}
            onClick={() => void simulate(hours)}
          >
            {hours === 1 ? "Simulate 1 hour" : hours === 24 ? "Simulate 1 day" : "Simulate 7 days"}
          </button>
        ))}
        <button
          className={ELEMENT_TAG + "-button"}
          type="button"
          disabled={!!busy || !!review || needsNewAction || !clock?.worldId || !snapshot?.isFounded}
          onClick={() => void advance(units.weeks)}
        >
          Simulate absence (7 days)
        </button>
        {busy === "simulate" && (
          <button
            className={ELEMENT_TAG + "-button"}
            type="button"
            onClick={() => {
              pause.current = true;
            }}
          >
            Pause simulation
          </button>
        )}
        <button
          className={ELEMENT_TAG + "-button"}
          type="button"
          disabled={!!busy}
          onClick={() =>
            void historyReport().catch((cause) => setError(messageFrom(cause, "Activity history unavailable.")))
          }
        >
          Activity history
        </button>
      </div>
      {review && (
        <>
          <p>
            Replace current Village progress with the saved starting point? The clock, request history and spending
            limits stay current. Villages saves a backup first.
          </p>
          <button type="button" disabled={!!busy} onClick={() => void checkpoint(true)}>
            Confirm restore
          </button>
          <button type="button" disabled={!!busy} onClick={() => setReview(null)}>
            Cancel
          </button>
        </>
      )}
      {history && (
        <details>
          <summary>Private simulation history ({history.requests} requests in 24 real hours)</summary>
          {history.meetings.map((row, index) => (
            <p key={index}>
              {row.date} {Math.floor(row.minute / 60)}:{String(row.minute % 60).padStart(2, "0")} {row.people} —{" "}
              {row.status}
            </p>
          ))}
          {history.events.map((row, index) => (
            <p key={index}>
              {new Date(row.at).toLocaleString(undefined, { timeZone: clock?.timeZone })}{" "}
              {row.historical ? "Catch-up" : row.kind} — {row.people}. {row.result}. {row.updates} continuity updates.
            </p>
          ))}
          {!history.events.length && !history.meetings.length && <p>No recorded decisions or meetings yet.</p>}
        </details>
      )}
      <h3>Advance Village time</h3>
      <p>
        {clock?.instant
          ? new Date(clock.instant).toLocaleString(undefined, {
              timeZone: clock.timeZone,
              dateStyle: "medium",
              timeStyle: "short",
            })
          : "Reading Village time…"}
      </p>
      {clock ? (
        <p>
          {clock.timeZone}
          {clock.advanceMs
            ? ` (advanced by ${(clock.advanceMs / 86_400_000).toLocaleString(undefined, { maximumFractionDigits: 3 })} days)`
            : " (real time)"}
        </p>
      ) : null}
      <div className={`${ELEMENT_TAG}-row`} style={{ flexWrap: "wrap" }}>
        <label>
          Amount{" "}
          <input
            autoComplete="off"
            aria-label="Time amount"
            type="number"
            min="0"
            step="any"
            value={amount}
            disabled={!!busy}
            onChange={(event) => setAmount(event.currentTarget.value)}
            style={{ width: "6em" }}
          />
        </label>
        <select
          autoComplete="off"
          aria-label="Time unit"
          value={unit}
          disabled={!!busy}
          onChange={(event) => setUnit(event.currentTarget.value as keyof typeof units)}
        >
          {Object.keys(units).map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
        <button
          type="button"
          className={`${ELEMENT_TAG}-button`}
          disabled={!!busy || needsNewAction || !clock?.worldId || !snapshot?.isFounded}
          onClick={() => void advance()}
        >
          {busy === "advance" ? "Advancing…" : "Advance time"}
        </button>
        {needsNewAction ? (
          <button
            type="button"
            className={`${ELEMENT_TAG}-button`}
            onClick={() => {
              pending.current = null;
              setNeedsNewAction(false);
              setError("");
            }}
          >
            New advance
          </button>
        ) : null}
      </div>
      {clock?.advanceMs ? (
        <div className={`${ELEMENT_TAG}-row`}>
          <button
            type="button"
            className={`${ELEMENT_TAG}-button`}
            disabled={!!busy || !clock.worldId || !snapshot?.isFounded}
            onClick={() => void returnToRealTime()}
          >
            {busy === "realtime" ? "Returning…" : "Return to real time"}
          </button>
          <span className={`${ELEMENT_TAG}-hint`}>Appointments keep their booked date and time.</span>
        </div>
      ) : null}
      <p className={`${ELEMENT_TAG}-hint`}>Normal background work may use models. Days are 24 hours.</p>
      {result ? <p role="status">{result}</p> : null}
      {error ? <ErrorNotice action="settings" message={error} /> : null}
    </section>
  );
}
