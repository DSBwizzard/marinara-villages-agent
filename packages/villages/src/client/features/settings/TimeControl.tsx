import {
  AUTOMATIC_INPUT_LIMIT,
  type AutomaticActivity,
  type AutomaticReport,
  type TokenBreakdown,
  type TokenTotals,
} from "../../../shared/contracts/automatic-usage.js";
import { DebugHeader, WeeklyPlanner, type DebugPage, type DebugNavigation } from "./WeeklyPlanner.js";
import { ErrorNotice } from "../../shared/ErrorNotice.js";
import { useEffect, useRef, useState } from "react";
import type { SimulationStep, VillageClockView, VillageTimeAdvance } from "../../../shared/contracts/clock.js";
import {
  MAX_SIMULATION_REQUESTS,
  VILLAGE_ACTIVITY_POLICY,
  VILLAGE_BACKGROUND_PACES,
  isVillageBackgroundPace,
  villageLifeReviews,
} from "../../../shared/helpers/activity-policy.js";
import type { VillageBackgroundPace, VillageSnapshot } from "../../../shared/contracts/village.js";
import { messageFrom, request } from "../../shared/api.js";
import { ELEMENT_TAG } from "../../shared/constants.js";
import { createVillagesClientId } from "../../shared/request-id.js";

type Run = Omit<SimulationStep, "pace"> & { pace?: VillageBackgroundPace; used: number; actionId: string };
type SimulationReport = {
  tokens?: AutomaticReport | null;
  busy: boolean;
  blocked: boolean;
  requests: number;
  simulation?: Run;
  problem?: { kind: string; paused: boolean; saved: boolean; diagnostic?: unknown; attempts: number };
  events: {
    lastRun?: boolean;
    people: string;
    result: string;
    historical: boolean;
    at: string;
    kind: string;
    updates: number;
  }[];
  meetings: { people: string; date: string; minute: number; status: string }[];
};
function RunReport({ report }: { report: SimulationReport }) {
  const { simulation: run, problem } = report;
  const complete = run && run.step === run.steps && !report.busy && !report.blocked;
  const activity =
    problem?.kind === "resident-planning"
      ? "Resident activity"
      : problem?.kind === "weekly-agenda"
        ? "Weekly Agendas"
        : "World developments";
  const decisions = report.events.filter((row) => row.lastRun);
  return (
    <>
      {run && (
        <p>
          <strong>
            {complete
              ? run.steps === 336
                ? "Week complete"
                : run.steps === 1
                  ? "Absence complete"
                  : "Simulation complete"
              : report.blocked
                ? "Simulation blocked"
                : report.busy
                  ? "Waiting for work"
                  : "Simulation progress"}
          </strong>
          {" — "}
          {run.step} of {run.steps} steps
          {run.steps === 1 ? " (7 days away)" : " (" + run.step / 2 + " of " + run.steps / 2 + " hours)"}. {run.used} of{" "}
          {run.limit} simulation requests.
          {decisions.length > 0 && (
            <>
              {" "}
              {decisions.length} recent resident {decisions.length === 1 ? "decision" : "decisions"} in this run.
            </>
          )}
          {!complete &&
            !report.blocked &&
            !report.busy &&
            run.limit > 0 &&
            run.used >= run.limit &&
            " Request limit reached."}
        </p>
      )}
      {report.blocked && (
        <ErrorNotice
          action="work"
          message={{
            action: problem ? "work" : "catchup",
            outcome: problem?.saved ? "held" : undefined,
            diagnostic: problem?.diagnostic ?? { code: "WORK_FAILED" },
            attempts: problem?.attempts,
            message: problem
              ? activity +
                (problem.saved ? " has a saved reply to review." : " needs attention.") +
                " Open REPAIR → Recover work → " +
                (problem.paused ? "Paused." : "Needs attention.") +
                " Then refresh Activity history."
              : "Check Village catch-up before continuing. Then refresh Activity history.",
          }}
        />
      )}
    </>
  );
}
const labels: Record<AutomaticActivity, string> = {
  initiative: "Personal plans and invitations",
  encounter: "Encounters",
  relationship: "Relationships",
  followup: "Follow-ups",
  routine: "Other resident activity",
  world: "World developments",
  agenda: "Weekly Agendas",
  room: "Room preparation",
};
const count = (value: number) => value.toLocaleString("en-US");
function TokenStats({ row }: { row: TokenTotals }) {
  if (!row.requests && !row.blocked) return <p>No requests or blocked prompts.</p>;
  const stats: [string, string][] = [["Requests", count(row.requests)]];
  if (row.requests)
    stats.push(
      ["Input tokens", count(row.input)],
      ["Output tokens", row.missingOutput === row.requests ? "Unknown" : count(row.output)],
      ["Average input", count(Math.round(row.input / row.requests))],
      ["Largest input", count(row.largest)],
    );
  stats.push(["Reduced", count(row.reduced)], ["Blocked", count(row.blocked)]);
  if (row.estimated) stats.push(["Estimated inputs", count(row.estimated)]);
  if (row.missingOutput) stats.push(["Missing outputs", count(row.missingOutput)]);
  return (
    <dl style={{ margin: "0.4em 0 0.8em", maxWidth: "26em", fontVariantNumeric: "tabular-nums" }}>
      {stats.map(([label, value]) => (
        <div key={label} style={{ display: "flex", justifyContent: "space-between", gap: "0.5em" }}>
          <dt>{label}</dt>
          <dd style={{ margin: 0 }}>{value}</dd>
        </div>
      ))}
    </dl>
  );
}
function TokenGroup({ label, group }: { label: string; group: TokenBreakdown }) {
  return (
    <div>
      <strong style={{ display: "block", marginTop: "0.65em" }}>{label}</strong>
      <TokenStats row={group.totals} />
      {group.activities.length > 0 && (
        <details>
          <summary>{label} by activity</summary>
          {group.activities.map((row) => (
            <div key={row.activity}>
              <strong>{labels[row.activity]}</strong>
              <TokenStats row={row} />
            </div>
          ))}
        </details>
      )}
    </div>
  );
}
function TokenReport({ report }: { report: AutomaticReport }) {
  return (
    <div>
      <h3>Token usage</h3>
      <p>
        Each automatic prompt allows up to {count(AUTOMATIC_INPUT_LIMIT)} estimated input tokens. Provider counts may
        differ.
      </p>
      {report.incomplete && <p>Some usage records are unavailable. Totals may be incomplete.</p>}
      <TokenGroup label="Last simulation" group={report.simulation} />
      <TokenGroup label="Normal Village Life (24 hours)" group={report.ordinary} />
      <TokenGroup label="Separate preparation (24 hours)" group={report.preparation} />
      <p>
        Reduced prompts omit optional context. Blocked prompts use no requests. Totals include estimated inputs when the
        provider omits counts and exclude missing outputs.
      </p>
    </div>
  );
}
const units = { minutes: 60_000, hours: 3_600_000, days: 86_400_000, weeks: 604_800_000 };

/** Temporary development tool; remove before active playtesters are admitted. */
export function VillageTimeControl({
  snapshot,
  onAdvanced,
  navigation,
  tools,
}: {
  navigation: DebugNavigation;
  tools: import("react").ReactNode;
  snapshot: VillageSnapshot | null;
  onAdvanced: (snapshot: VillageSnapshot) => void;
}) {
  const [page, show] = useState<DebugPage>("Simulation");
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
  const [busy, setBusy] = useState<"advance" | "realtime" | "simulate" | "absence" | "save" | "restore" | null>(null);
  const [error, setError] = useState("");
  const [result, setResult] = useState("");
  const [needsNewAction, setNeedsNewAction] = useState(false);
  const [history, showHistory] = useState<SimulationReport | null>(null);
  const [startId, saveId] = useState("");
  const [review, setReview] = useState<{ id: string; token: string } | null>(null);
  const [proposal, propose] = useState<{ hours: number; absence: boolean; limit: string; resume?: Run } | null>(null);
  const [pace, setPace] = useState<VillageBackgroundPace>("balanced");
  const paid = pace !== "off";
  const limit = Number(proposal?.limit);
  const valid =
    !!proposal?.limit && Number.isSafeInteger(limit) && limit >= 0 && limit <= (paid ? MAX_SIMULATION_REQUESTS : 0);
  function chooseRun(hours: number, absence = false, selected = pace) {
    const daily = villageLifeReviews(selected, snapshot?.villagers.length ?? 0);
    const reviews = absence ? daily : hours === 1 ? Math.min(daily * 2, 2) : daily * (1 + hours / 24);
    propose({ hours, absence, limit: String(2 * reviews) });
    setError("");
    setResult("");
  }
  const last = history?.simulation;
  const resumable =
    last &&
    last.step < last.steps &&
    last.pace &&
    !!clock?.advanceMs &&
    last.actionId === clock.lastAdvanceActionId &&
    (!last.limit || last.used < last.limit) &&
    !history?.busy &&
    !history?.blocked;
  const pause = useRef(false);
  const storageKey = clock?.worldId ? "villages-simulation:" + clock.worldId : "";
  useEffect(() => {
    try {
      saveId(storageKey ? (sessionStorage.getItem(storageKey) ?? "") : "");
    } catch {
      saveId("");
    }
    setReview(null);
    propose(null);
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
    propose(null);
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
  useEffect(() => {
    if (!storageKey || page === "Tools") return;
    showHistory(null);
    const controller = new AbortController();
    void request<SimulationReport>("/debug/return-catchup?simulation=1", { signal: controller.signal })
      .then((report) => {
        if (!controller.signal.aborted && Array.isArray(report.events)) showHistory(report);
      })
      .catch((cause) => {
        if (!controller.signal.aborted) setError(messageFrom(cause, "Activity history unavailable."));
      });
    return () => controller.abort();
  }, [storageKey, page]);
  async function historyReport() {
    const report = await request<SimulationReport>("/debug/return-catchup?simulation=1");
    showHistory(report);
    return report;
  }
  async function refreshRun() {
    const action = pending.current;
    if (!action?.simulation || !needsNewAction) {
      await historyReport();
      return;
    }
    const current = await request<VillageClockView>("/clock?actionId=" + encodeURIComponent(action.actionId));
    if (current.worldId !== action.worldId) throw new Error("The Village changed. Reopen Debug.");
    const report = await historyReport();
    if (
      current.advanceReceipt?.actionId === action.actionId &&
      current.lastAdvanceActionId === action.actionId &&
      report.simulation?.actionId !== action.actionId
    )
      throw new Error("The run changed. Refresh Activity history again.");
    setClock(current);
    pending.current = null;
    setNeedsNewAction(false);
    setResult(
      current.advanceReceipt?.actionId === action.actionId
        ? "Villages saved the step. Check the run below."
        : "Villages refreshed the clock. Check the run below.",
    );
  }
  async function simulate() {
    if (!clock?.worldId || busy || !valid || !proposal) return;
    const { hours, absence, resume } = proposal;
    const steps = absence ? 1 : hours * 2;
    const id = resume?.id ?? createVillagesClientId();
    propose(null);
    pause.current = false;
    setBusy(absence ? "absence" : "simulate");
    setResult("");
    setError("");
    setReview(null);
    let current = clock;
    try {
      for (let half = resume?.step ?? 0; half <= steps; half++) {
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
        if (report.blocked) {
          setResult("");
          return;
        }
        if (report.busy) {
          setResult("Still waiting for work. Refresh Activity history before continuing.");
          return;
        }
        const run = report.simulation;
        if (
          half &&
          (run?.id !== id ||
            run.step !== half ||
            run.steps !== steps ||
            run.pace !== pace ||
            run.limit !== limit ||
            !current.advanceMs ||
            run.actionId !== current.lastAdvanceActionId ||
            (half === resume?.step && run.used !== resume.used))
        )
          throw new Error("This simulation changed. Refresh Activity history before continuing.");
        const used = half ? run!.used : 0;
        const usage = used + " of " + limit + " simulation requests.";
        if (half === steps || (limit > 0 && used >= limit)) {
          const progress = absence ? "Simulated 7 days away." : "Simulated " + half / 2 + " of " + hours + " hours.";
          setResult(
            progress + " " + usage + (half < steps ? " Request limit reached. Start a new run to continue." : ""),
          );
          return;
        }
        const action: VillageTimeAdvance = {
          worldId: clock.worldId,
          revision: current.revision,
          milliseconds: absence ? units.weeks : units.minutes * 30,
          actionId: half ? createVillagesClientId() : id,
          simulation: { id, steps, step: half + 1, limit, pace },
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
          (absence ? "Checking 7 days away." : "Checking step " + (half + 1) + " of " + steps + ".") + " " + usage,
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
    propose(null);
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
    propose(null);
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
    <div className={ELEMENT_TAG + "-weekly-debug"} role="main">
      <DebugHeader
        back={navigation.back}
        page={page}
        busy={!!busy || !!review}
        open={(next) => {
          show(next);
        }}
      />
      <section aria-label="Development time" className="wp-body" data-page={page}>
        {page === "History" ? (
          <WeeklyPlanner
            navigation={navigation}
            start={() => show("Simulation")}
            ready={!!history && !history.busy && !history.blocked}
            blocked={!!history?.blocked}
          />
        ) : (
          <div className="wp-controls">
            {page === "Simulation" && (
              <>
                <h3>Simulation</h3>
                <p>
                  Keep this panel open for 30-minute steps. Village time holds between steps, including during a pause.
                  Absence jumps seven days and reviews the return once. Each run has its own Pace and paid request
                  limit.{" "}
                  {snapshot?.settings.backgroundPace === "off"
                    ? "Normal activity stays on Agendas only."
                    : "Normal Village Life settings stay unchanged."}
                </p>
                <label className={ELEMENT_TAG + "-label"} htmlFor={ELEMENT_TAG + "-simulation-pace"}>
                  Simulation Pace
                </label>
                <select
                  id={ELEMENT_TAG + "-simulation-pace"}
                  autoComplete="off"
                  value={pace}
                  disabled={!!busy || !!review || !!proposal?.resume}
                  onChange={(event) => {
                    const selected = event.currentTarget.value;
                    if (!isVillageBackgroundPace(selected)) return;
                    setPace(selected);
                    if (proposal) chooseRun(proposal.hours, proposal.absence, selected);
                  }}
                >
                  {VILLAGE_BACKGROUND_PACES.map((key) => (
                    <option key={key} value={key}>
                      {VILLAGE_ACTIVITY_POLICY[key].label}
                    </option>
                  ))}
                </select>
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
                      onClick={() => chooseRun(hours)}
                    >
                      {hours === 1 ? "Simulate 1 hour" : hours === 24 ? "Simulate 1 day" : "Simulate 7 days"}
                    </button>
                  ))}
                  <button
                    className={ELEMENT_TAG + "-button"}
                    type="button"
                    disabled={!!busy || !!review || needsNewAction || !clock?.worldId || !snapshot?.isFounded}
                    onClick={() => chooseRun(168, true)}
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
                    onClick={() => {
                      setResult("");
                      setError("");
                      propose(null);
                      void refreshRun().catch((cause) => setError(messageFrom(cause, "Activity history unavailable.")));
                    }}
                  >
                    Activity history
                  </button>
                </div>
                {result ? <p role="status">{result}</p> : null}
                {error ? <ErrorNotice action="settings" message={error} /> : null}
                {needsNewAction && (
                  <p>
                    {pending.current?.simulation
                      ? "Refresh Activity history to check the last step."
                      : "Open Tools to check your last time advance."}
                  </p>
                )}
                {history && <RunReport report={history} />}
                {resumable && !proposal && (
                  <button
                    type="button"
                    className={ELEMENT_TAG + "-button"}
                    disabled={!!busy || !!review || needsNewAction || !clock?.worldId || !snapshot?.isFounded}
                    onClick={() => {
                      setPace(last.pace!);
                      propose({ hours: last.steps / 2, absence: false, limit: String(last.limit), resume: last });
                      setError("");
                      setResult("");
                    }}
                  >
                    Continue simulation
                  </button>
                )}
                {proposal && (
                  <div className={ELEMENT_TAG + "-field"}>
                    <strong>
                      {proposal.absence
                        ? "Seven days away"
                        : proposal.hours === 168
                          ? "Seven days"
                          : proposal.hours === 24
                            ? "One day"
                            : "One hour"}
                      {" — "}
                      {VILLAGE_ACTIVITY_POLICY[pace].label}
                    </strong>
                    {proposal.absence && (
                      <p>Once you start, the whole catch-up can finish even if you close this panel.</p>
                    )}
                    {proposal.resume ? (
                      <p>
                        Continue at step {proposal.resume.step + 1} with the original Pace and allowance. Weekly Agendas
                        use their own settings.
                      </p>
                    ) : paid ? (
                      <>
                        <label>
                          Requests for this run{" "}
                          <input
                            type="number"
                            autoComplete="off"
                            min={0}
                            max={MAX_SIMULATION_REQUESTS}
                            style={{ width: "6em" }}
                            value={proposal.limit}
                            onChange={(event) => propose({ ...proposal, limit: event.currentTarget.value })}
                          />
                        </label>
                        <p>
                          Allow up to {villageLifeReviews(pace, snapshot?.villagers.length ?? 0)} reviews per Village
                          day. Paid resident and world requests include retries. Set 0 for routines only. Weekly Agendas
                          use their own settings.
                        </p>
                        {!valid && <p>Enter a whole number from 0 to {MAX_SIMULATION_REQUESTS}.</p>}
                      </>
                    ) : (
                      <p>Routines only. Weekly Agendas use their own settings.</p>
                    )}
                    <div className={ELEMENT_TAG + "-row"} style={{ flexWrap: "wrap" }}>
                      <button
                        type="button"
                        className={ELEMENT_TAG + "-button"}
                        disabled={!valid || !!busy || !!review || !clock?.worldId || needsNewAction}
                        onClick={() => void simulate()}
                      >
                        {proposal.resume
                          ? limit
                            ? "Continue with up to " +
                              (limit - proposal.resume.used) +
                              (limit - proposal.resume.used === 1 ? " more request" : " more requests")
                            : "Continue routine only"
                          : valid && limit
                            ? "Start with up to " + limit + (limit === 1 ? " request" : " requests")
                            : "Start routine only"}
                      </button>
                      <button className={ELEMENT_TAG + "-button"} type="button" onClick={() => propose(null)}>
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
                {review && (
                  <>
                    <p>
                      Replace current Village progress with the saved starting point? The clock, request history and
                      spending limits stay current. Villages saves a backup first.
                    </p>
                    <button type="button" disabled={!!busy} onClick={() => void checkpoint(true)}>
                      Confirm restore
                    </button>
                    <button type="button" disabled={!!busy} onClick={() => setReview(null)}>
                      Cancel
                    </button>
                  </>
                )}
              </>
            )}
            {page === "Token usage" && (
              <>
                {history?.tokens && <TokenReport report={history.tokens} />}
                {history && <p>Normal Village Life used {history.requests} requests in 24 real hours.</p>}
                {history?.tokens === null && <p>Token usage unavailable. Check Activity history again.</p>}
                {!history && !error && <p>Reading token usage…</p>}
              </>
            )}
            {page !== "Simulation" && error && <ErrorNotice action="settings" message={error} />}
            {page === "Tools" && (
              <>
                <h3>Advance Village time</h3>
                {result ? <p role="status">{result}</p> : null}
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
                    {clock.simulationHeld ? " (paused between steps)" : ""}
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
                {tools}
              </>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
