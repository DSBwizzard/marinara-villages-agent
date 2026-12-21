import {
  AUTOMATIC_INPUT_LIMIT,
  type AutomaticActivity,
  type AutomaticReport,
  type TokenBreakdown,
  type TokenTotals,
} from "../../../shared/contracts/automatic-usage.js";
import { StartingHistoryPreparation } from "../../shared/StartingHistoryPreparation.js";
import { DebugHeader, WeeklyPlanner, type DebugPage, type DebugNavigation } from "./WeeklyPlanner.js";
import { ErrorNotice } from "../../shared/ErrorNotice.js";
import { useEffect, useRef, useState } from "react";
import type { SimulationStep, VillageClockView, VillageTimeAdvance } from "../../../shared/contracts/clock.js";
import {
  simulationAllowance,
  VILLAGE_ACTIVITY_POLICY,
  VILLAGE_BACKGROUND_PACES,
  villageLifeReviews,
} from "../../../shared/helpers/activity-policy.js";
import type { VillageBackgroundPace, VillageSnapshot } from "../../../shared/contracts/village.js";
import { messageFrom, request } from "../../shared/api.js";
import { ELEMENT_TAG } from "../../shared/constants.js";
import { createVillagesClientId } from "../../shared/request-id.js";

import { Action, ActionLine, Choice, Icon, Total } from "./DebugControls.js";
import { DEBUG_FLOW_STYLES } from "./debug-flow-styles.js";

type Run = Omit<SimulationStep, "pace"> & {
  pace?: VillageBackgroundPace;
  limit: number;
  startedAt?: string;
  restored?: true;
  repeatOf?: string;
  meetings?: number;
  used: number;
  actionId: string;
};
type SimulationReport = {
  tokens?: AutomaticReport | null;
  busy: boolean;
  blocked: boolean;
  requests: number;
  simulation?: Run;
  replayThrough?: string;
  missingAgendas?: number;
  canRepeat?: boolean;
  problem?: { kind: string; paused: boolean; saved: boolean; diagnostic?: unknown; attempts: number };
  events: {
    lastRun?: boolean;
    outcome?: string;
    newWishes?: number;
    people: string;
    result: string;
    historical: boolean;
    at: string;
    kind: string;
    updates: number;
  }[];
  meetings: { people: string; date: string; minute: number; status: string }[];
};
function Blocked({ report }: { report: SimulationReport }) {
  const problem = report.problem;
  const activity =
    problem?.kind === "resident-planning"
      ? "Resident activity"
      : problem?.kind === "weekly-agenda"
        ? "Weekly Agendas"
        : "World developments";

  return (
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
            " Then refresh progress."
          : "Check Village catch-up before continuing. Then refresh progress.",
      }}
    />
  );
}
function stamp(instant: string, timeZone: string, style: "long" | "short" | "time" = "long") {
  return new Date(instant).toLocaleString("en-US", {
    timeZone,
    ...(style === "time" ? {} : { weekday: style, month: style, day: "numeric" }),
    hour: "numeric",
    minute: "2-digit",
  });
}
function span(instant: string | undefined, zone: string, ms: number) {
  if (!instant) return "";
  const from = new Date(instant),
    end = new Date(from.getTime() + ms - 1);
  return new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", timeZone: zone }).formatRange(from, end);
}
function elapsed(steps: number, short = false) {
  const value = steps * 30;
  return (
    [
      [Math.floor(value / 1440), "day", "d"],
      [Math.floor((value % 1440) / 60), "hour", "h"],
      [value % 60, "minute", "m"],
    ]
      .filter(([n]) => n)
      .map(([n, unit, suffix]) => String(n) + (short ? suffix : " " + unit + (n === 1 ? "" : "s")))
      .join(short ? " " : ", ") || "0m"
  );
}
function recentIcon(result?: string) {
  if (result === "conversation") return "message";
  if (result === "accept" || result === "agreeCounter") return "booking";
  if (result === "invite" || result === "letter") return "mail";
  if (result === "wish" || result === "intention") return "leaf";
  if (result === "outing" || result === "stopBy") return "pin";
  return "clock";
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
  if (!row.requests && !row.blocked) return <p>No AI calls or blocked prompts.</p>;
  const stats: [string, string][] = [["AI calls", count(row.requests)]];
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
        Reduced prompts omit optional context. Blocked prompts make no AI calls. Totals include estimated inputs when
        the provider omits counts and exclude missing outputs.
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
  runtime,
  catchup,
  tools,
}: {
  navigation: DebugNavigation;
  runtime: import("react").ReactNode;
  catchup: import("react").ReactNode;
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
        Date.parse(snapshot.clock.instant ?? "") > Date.parse(readClock.instant ?? "")))
      ? snapshot.clock
      : readClock;
  const [amount, setAmount] = useState("1");
  const [unit, setUnit] = useState<keyof typeof units>("hours");
  const [busy, setBusy] = useState<"advance" | "realtime" | "simulate" | "absence" | "save" | "restore" | null>(null);
  const [error, setError] = useState("");
  const [result, setResult] = useState("");
  const [needsNewAction, setNeedsNewAction] = useState(false);
  const [history, showHistory] = useState<SimulationReport | null>(null);
  const [startId, saveId] = useState("");
  const [review, setReview] = useState<{ id: string; token: string } | null>(null);
  const [hours, setHours] = useState(168);
  const [away, setAway] = useState(false);
  const [fresh, setFresh] = useState(false);
  const [repeat, setRepeat] = useState<Run | null>(null);
  const [histories, setHistories] = useState(false);
  const [acknowledged, setAcknowledged] = useState("");
  const [pace, setPace] = useState<VillageBackgroundPace>("balanced");
  const [savingTime, setSavingTime] = useState("");
  const [pausing, setPausing] = useState(false);
  const runningId = useRef("");
  const last = history?.simulation;
  const run =
    last &&
    !last.restored &&
    (runningId.current === last.id ||
      (last.actionId === clock?.lastAdvanceActionId && (last.steps === last.step || clock?.simulationHeld)))
      ? last
      : undefined;
  const resumable =
    run && run.step < run.steps && run.pace && clock?.simulationHeld && !history?.busy && !history?.blocked;
  const pause = useRef(false);
  const storageKey = clock?.worldId ? "villages-simulation:" + clock.worldId : "";
  useEffect(() => {
    try {
      saveId(storageKey ? (sessionStorage.getItem(storageKey) ?? "") : "");
    } catch {
      saveId("");
    }
    setReview(null);
    setSavingTime("");
    setRepeat(null);
    setHistories(false);
    setAcknowledged("");
    setFresh(false);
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
  useEffect(() => {
    if (!storageKey || page === "Tools" || busy) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = () =>
      void request<SimulationReport>("/debug/return-catchup?simulation=1", { signal: controller.signal })
        .then((report) => {
          if (!controller.signal.aborted && Array.isArray(report.events)) {
            showHistory(report);
            if (report.busy) timer = setTimeout(poll, 1000);
            else if (report.simulation && report.simulation.step === report.simulation.steps)
              void request<VillageClockView>("/clock", { signal: controller.signal })
                .then((value) => {
                  if (!controller.signal.aborted) setClock(value);
                })
                .catch(() => {});
          }
        })
        .catch((cause) => {
          if (!controller.signal.aborted) setError(messageFrom(cause, "Progress unavailable."));
        });
    poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [storageKey, page, busy]);
  async function historyReport() {
    const report = await request<SimulationReport>("/debug/return-catchup?simulation=1");
    showHistory(report);
    return report;
  }
  async function refreshRun() {
    const action = pending.current;
    setError("");
    setResult("");
    if (!action?.simulation || !needsNewAction) {
      setClock(await request<VillageClockView>("/clock"));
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
      throw new Error("The run changed. Refresh progress again.");
    setClock(current);
    if (report.simulation?.actionId === action.actionId) setFresh(false);
    pending.current = null;
    setNeedsNewAction(false);
    setResult(
      current.advanceReceipt?.actionId === action.actionId
        ? "Villages saved the step."
        : "Villages refreshed the clock.",
    );
  }
  async function simulate(resume?: Run, confirmRepeat?: Run) {
    if (!clock?.worldId || busy || !snapshot?.isFounded || needsNewAction || review) return;
    const absence = !resume && !confirmRepeat && away;
    const steps = resume?.steps ?? confirmRepeat?.steps ?? (absence ? 1 : hours * 2);
    const selected = resume?.pace ?? pace;
    let id = resume?.id ?? createVillagesClientId();
    runningId.current = id;
    let startingPoint = resume?.startingPoint;
    setPausing(false);
    pause.current = false;
    setBusy(absence ? "absence" : "simulate");
    setResult("");
    setError("");
    setReview(null);
    let current = clock;
    try {
      if (confirmRepeat) {
        const operationId = createVillagesClientId();
        const plan = await request<{ id: string; token: string; repeatId: string }>("/repair/restore", {
          method: "POST",
          body: JSON.stringify({
            id: confirmRepeat.startingPoint,
            operationId,
            repeat: {
              runId: confirmRepeat.id,
              revision: clock.revision,
              pace: selected,
              residents: snapshot.villagers.length,
            },
          }),
        });
        if (!plan.repeatId || plan.id !== operationId) throw new Error("Refresh Debug before repeating the week.");
        await request("/repair/apply", { method: "POST", body: JSON.stringify({ id: plan.id, token: plan.token }) });
        const held = await request<VillageClockView>("/clock");
        setClock(held);
        const approved = (await historyReport()).simulation;
        if (
          !held.simulationHeld ||
          held.worldId !== clock.worldId ||
          held.revision !== clock.revision + 1 ||
          !approved?.repeatOf ||
          approved.id !== plan.repeatId ||
          approved.step !== 0 ||
          approved.pace !== selected ||
          approved.startingPoint !== confirmRepeat.startingPoint ||
          held.lastAdvanceActionId !== approved.actionId
        )
          throw new Error("This week changed. Refresh Debug before continuing.");
        current = held;
        resume = approved;
        id = approved.id;
        runningId.current = id;
        startingPoint = approved.startingPoint;
        setFresh(false);
      }
      for (let half = resume?.step ?? 0; half <= steps; half++) {
        let report = await historyReport();
        const deadline = Date.now() + 180_000;
        while (report.busy && !pause.current && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 1000));
          report = await historyReport();
        }
        if (pause.current) {
          setPausing(false);
          return;
        }
        if (report.blocked) {
          setResult("");
          return;
        }
        if (report.busy) {
          setResult("Still waiting for work. Refresh progress before continuing.");
          return;
        }
        const run = report.simulation;
        if (
          half &&
          (run?.id !== id ||
            run.step !== half ||
            run.steps !== steps ||
            run.pace !== selected ||
            (half < steps && !current.simulationHeld) ||
            run.actionId !== current.lastAdvanceActionId ||
            (half === resume?.step && run.used !== resume.used))
        )
          throw new Error("This simulation changed. Refresh progress before continuing.");
        if (half === steps) return;
        if (!half && !resume) {
          startingPoint = await saveStartingPoint();
          if (pause.current) return;
        }
        const action: VillageTimeAdvance = {
          worldId: clock.worldId,
          revision: current.revision,
          milliseconds: absence ? units.weeks : units.minutes * 30,
          actionId: half ? createVillagesClientId() : id,
          simulation: { id, steps, step: half + 1, pace: selected, startingPoint },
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
        setFresh(false);
      }
    } catch (cause) {
      if (pending.current) setNeedsNewAction(true);
      if (confirmRepeat && !pending.current) {
        try {
          setClock(await request<VillageClockView>("/clock"));
          await historyReport();
          setFresh(false);
        } catch {
          /* Retain the first error. */
        }
      }
      setError(messageFrom(cause, "Check Village time and Background work before resuming."));
    } finally {
      runningId.current = "";
      setPausing(false);
      setBusy(null);
    }
  }
  async function saveStartingPoint() {
    const saved = await request<{ id: string }>("/repair/checkpoints", {
      method: "POST",
      body: JSON.stringify({ title: "Simulation starting point", operationId: createVillagesClientId() }),
    });
    if (!saved.id) throw new Error("Could not verify the simulation starting point.");
    saveId(saved.id);
    setSavingTime(clock?.instant ?? "");
    try {
      sessionStorage.setItem(storageKey, saved.id);
    } catch {
      /* The snapshot remains in REPAIR. */
    }
    return saved.id;
  }
  async function checkpoint(restore: boolean) {
    if (!clock?.worldId || busy) return;
    setBusy(restore ? "restore" : "save");
    setError("");
    setResult("");
    try {
      const operationId = createVillagesClientId();
      if (!restore) {
        await saveStartingPoint();
        setResult("Saved a starting point in Village snapshots.");
      } else if (!review) {
        setReview(
          await request<{ id: string; token: string }>("/repair/restore", {
            method: "POST",
            body: JSON.stringify({ id: restoreId, operationId }),
          }),
        );
      } else {
        await request("/repair/apply", {
          method: "POST",
          body: JSON.stringify({ id: review.id, token: review.token }),
        });
        setReview(null);
        showHistory(null);
        setFresh(true);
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
  async function returnToRealTime(finishSimulation?: string) {
    if (!clock?.worldId) return;
    setBusy("realtime");
    setError("");
    setResult("");
    try {
      const next = await request<VillageSnapshot>("/clock/realtime", {
        method: "POST",
        body: JSON.stringify({ worldId: clock.worldId, revision: clock.revision, finishSimulation }),
      });
      setClock(next.clock ?? null);
      onAdvanced(next);
      pending.current = null;
      setNeedsNewAction(false);
      setFresh(true);
      setAcknowledged("");
      setResult(finishSimulation ? "The Village clock is running." : "Village time is back to real time.");
    } catch (cause) {
      setError(messageFrom(cause, "Refresh the Village clock before retrying."));
      try {
        setClock(await request<VillageClockView>("/clock"));
      } catch {
        /* Keep the failed reset visible. */
      }
    } finally {
      setBusy(null);
    }
  }
  const restoreId = (page === "Simulation" ? run?.startingPoint : undefined) || startId || last?.startingPoint;
  const timeZone = clock?.timeZone || "UTC";
  const instant = clock?.instant;
  const isRunning = busy === "simulate" || busy === "absence";
  const disabled = !!busy || !!review || !clock?.worldId || !snapshot?.isFounded;
  const through = history?.replayThrough;
  const dateLabel = (value: string) =>
    new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", timeZone: "UTC" }).format(
      new Date(value + "T12:00:00Z"),
    );
  const nextDate = through
    ? dateLabel(new Date(Date.parse(through + "T12:00:00Z") + units.days).toISOString().slice(0, 10))
    : "";
  const calendarStart = instant
    ? new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", timeZone }).format(new Date(instant))
    : "";
  const canRepeat =
    last?.steps === 336 &&
    !!last.startingPoint &&
    !!last.startedAt &&
    !last.restored &&
    last.actionId === clock?.lastAdvanceActionId &&
    history?.canRepeat;
  const missing = snapshot?.villagers.filter((p) => snapshot.arrivalHistory?.people.includes(p.characterId)) ?? [];
  const allMissing = missing.length > 0 && missing.length === snapshot?.villagers.length;
  const needHistory = allMissing && pace !== "off";
  const names =
    missing.length > 3
      ? "All " + missing.length + " villagers"
      : new Intl.ListFormat("en-US", { style: "long", type: "conjunction" })
          .format(missing.map((p) => p.name))
          .replace(/, and /, " and ");
  const locked = disabled || needsNewAction || !!history?.blocked || !!history?.busy;
  const complete =
    !repeat && !!run && !fresh && run.step === run.steps && !history?.blocked && !history?.busy && !isRunning;
  const duration = away ? 168 : hours;
  const steps = away ? 1 : hours * 2;
  const total = simulationAllowance(pace, snapshot?.villagers.length ?? 0, steps);
  const progress = run && !fresh ? run : undefined;
  const events = progress ? (history?.events.filter((e) => e.lastRun) ?? []) : [];
  const dayCount = progress?.steps === 336 ? 7 : 1;
  const awayRun = progress ? progress.steps === 1 : away;
  const pct = progress
    ? Math.max(
        1,
        Math.min(progress.step === progress.steps ? 100 : 99, Math.round((progress.step / progress.steps) * 100)),
      )
    : 0;
  const usage = (
    <span>
      <b>
        {progress?.used ?? 0} of {progress?.limit ?? total}
      </b>{" "}
      {(progress?.limit ?? total) === 1 ? "update" : "updates"} used
    </span>
  );
  const openHistory = () => show("History");
  const askRepeat = () => {
    if (!last || !canRepeat) return;
    setRepeat(last);
    setPace(last.pace ?? "balanced");
    setAway(false);
    setError("");
    setResult("");
  };
  const newRun = () => {
    setRepeat(null);
    setHistories(false);
    setAcknowledged("");
    setFresh(true);
    setAway(false);
    setError("");
    setResult("");
    show("Simulation");
  };
  const restore = () => void checkpoint(true);
  const refresh = () => void refreshRun().catch((cause) => setError(messageFrom(cause, "Unable to refresh progress.")));
  const notice = (
    <>
      {result && (
        <p className="notice" role="status">
          {result}
        </p>
      )}
      {error && (
        <div className="notice">
          <ErrorNotice action="settings" message={error} />
        </div>
      )}
      {history?.blocked && page === "Simulation" && (
        <div className="notice">
          <h3>Simulation blocked</h3>
          <Blocked report={history} />
        </div>
      )}
      {!busy && page === "Simulation" && (history?.blocked || needsNewAction || history?.busy || error || !history) && (
        <Action name="return" onClick={refresh}>
          Refresh progress
        </Action>
      )}
    </>
  );
  const startingTime = savingTime || last?.startedAt;
  const toolsPanel = (
    <>
      <header className="flowtitle">
        <h2>Starting point</h2>
        {startingTime && (
          <span className="date desk">
            <Icon name="calendar" size={20} />
            {stamp(startingTime, timeZone, "short")}
          </span>
        )}
      </header>
      <p className="detail">Villages saves a starting point before each simulation.</p>
      <div className="toolbtns">
        <Action style="outline" name="save" disabled={disabled} onClick={() => void checkpoint(false)}>
          Save starting point
        </Action>
        <Action style="outline" name="return" disabled={disabled || !restoreId} onClick={restore}>
          Restore starting point
        </Action>
      </div>
      <section className="manual">
        <h3>Village time</h3>
        <p>
          {instant ? stamp(instant, timeZone) : "Reading Village time…"}
          {clock?.simulationHeld ? " (paused)" : ""}
        </p>
        <div className="manualform">
          <input
            autoComplete="off"
            aria-label="Time amount"
            type="number"
            min="0"
            step="any"
            value={amount}
            disabled={disabled}
            onChange={(event) => setAmount(event.currentTarget.value)}
          />
          <select
            autoComplete="off"
            aria-label="Time unit"
            value={unit}
            disabled={disabled}
            onChange={(event) => setUnit(event.currentTarget.value as keyof typeof units)}
          >
            {Object.keys(units).map((name) => (
              <option key={name} value={name}>
                {Number(amount) === 1 ? name.slice(0, -1) : name}
              </option>
            ))}
          </select>
          <Action
            style="go"
            disabled={disabled || needsNewAction || !!clock?.simulationHeld}
            onClick={() => void advance()}
          >
            {busy === "advance" ? "Advancing…" : "Advance time"}
          </Action>
        </div>
        {needsNewAction && !pending.current?.simulation && (
          <Action
            onClick={() => {
              pending.current = null;
              setNeedsNewAction(false);
              setError("");
            }}
          >
            New advance
          </Action>
        )}
        {clock?.simulationHeld ? (
          <p>Finish the paused simulation before adjusting time.</p>
        ) : (
          <Action name="return" disabled={disabled || !clock?.advanceMs} onClick={() => void returnToRealTime()}>
            {busy === "realtime" ? "Returning…" : "Return to real time"}
          </Action>
        )}
      </section>
      <section className="more">
        <details>
          <ActionLine name="tools" title="Runtime logging" />
          <div className="extra">{runtime}</div>
        </details>
        <details>
          <ActionLine name="clock" title="Catch-up history" />
          <div className="extra">{catchup}</div>
        </details>
      </section>
    </>
  );
  const activityChoices = (
    <section>
      <h3>Activity</h3>
      <div role="group" aria-label="Simulation activity" className="choices activity">
        {VILLAGE_BACKGROUND_PACES.map((key) => {
          const daily = villageLifeReviews(key, snapshot?.villagers.length ?? 0);
          return (
            <Choice
              key={key}
              selected={pace === key}
              choose={() => setPace(key)}
              detail={
                key === "off" ? (
                  "Agendas Only"
                ) : (
                  <>
                    {daily} {daily === 1 ? "update" : "updates"} <span>{away ? "on return" : "per day"}</span>
                  </>
                )
              }
            >
              {VILLAGE_ACTIVITY_POLICY[key].label}
            </Choice>
          );
        })}
      </div>
    </section>
  );
  const calendarWarning = !!through && pace !== "off" && !away && !needHistory && acknowledged !== through;
  const calendarPanel = (
    <>
      <header className="flowtitle">
        <h2>You’ve played these dates</h2>
        <span className="date desk">
          <Icon name="calendar" size={20} />
          {calendarStart} – {through && dateLabel(through)}
        </span>
      </header>
      <p className="retry-note">
        The clock is back on {calendarStart}. Activity resumes on {nextDate}.
      </p>
      <div className="more">
        {canRepeat && (
          <ActionLine
            name="loop"
            title="Repeat week"
            detail="Use the saved starting point and let villagers make new choices."
            onClick={askRepeat}
            disabled={locked}
          />
        )}
        <ActionLine
          name="calendar"
          title={"Continue from " + calendarStart}
          detail={"Only Agendas run through " + (through ? dateLabel(through) : "") + "."}
          disabled={locked}
          onClick={() => setAcknowledged(through ?? "")}
        />
      </div>
    </>
  );
  const repeatPanel = repeat?.startedAt && (
    <>
      <header className="flowtitle">
        <h2>Repeat this week?</h2>
        <span className="date desk">
          <Icon name="calendar" size={20} />
          {span(repeat.startedAt, timeZone, units.weeks)}
        </span>
      </header>
      <p className="retry-note">
        Start again from{" "}
        {new Date(repeat.startedAt)
          .toLocaleString("en-US", { timeZone, month: "long", day: "numeric", hour: "numeric", minute: "2-digit" })
          .replace(/ (AM|PM)$/, "\u00a0$1")}
        . Villages backs up your progress, then replaces everything since that point.
      </p>
      {activityChoices}
      <p className="details">
        This run can use up to {simulationAllowance(pace, snapshot?.villagers.length ?? 0, 336)} new updates. Weekly
        Agendas run separately.
      </p>
      <footer>
        <Action
          name="back"
          onClick={() => {
            setRepeat(null);
            setError("");
          }}
        >
          Cancel
        </Action>
        <Action
          name="loop"
          style="go"
          disabled={locked || repeat.id !== last?.id}
          onClick={() => {
            setRepeat(null);
            void simulate(undefined, repeat);
          }}
        >
          Repeat week
        </Action>
      </footer>
    </>
  );
  const historyPanel = (
    <>
      <header className="flowtitle">
        <h2>Starting histories</h2>
      </header>
      {snapshot?.arrivalHistory ? (
        <div className="extra">
          <StartingHistoryPreparation
            people={missing.map((person) => person.name)}
            jobs={snapshot.backgroundWork}
            conflict={snapshot.arrivalHistory.conflict}
            loreReview={snapshot.arrivalHistory.loreReview}
            onChange={async () => onAdvanced(await request<VillageSnapshot>("/setup/preparation"))}
            retryMissing={async () =>
              onAdvanced(
                await request<VillageSnapshot>("/setup/preparation/retry", {
                  method: "POST",
                  body: JSON.stringify({ actionId: createVillagesClientId() }),
                }),
              )
            }
          />
        </div>
      ) : (
        <p className="details">Starting histories are ready.</p>
      )}
      <footer>
        <Action name="back" onClick={() => setHistories(false)}>
          Back to simulation
        </Action>
      </footer>
    </>
  );
  const historyHold = (
    <>
      <p className="hold">
        {names}{" "}
        {missing.length === 1
          ? "needs a starting history before they can make plans."
          : "need their starting histories before they can make plans."}
      </p>
      <footer>
        <Action onClick={() => setPace("off")}>Use Agendas Only</Action>
        <Action style="go" name="arrow" end onClick={() => setHistories(true)}>
          Review starting histories
        </Action>
      </footer>
    </>
  );
  const setup = (
    <>
      <header className="flowtitle">
        <h2>{away ? "Simulate a week away" : "New simulation"}</h2>
        <span className="date desk">
          <Icon name="calendar" size={20} />
          {span(instant, timeZone, duration * units.hours)}
        </span>
      </header>
      {away ? (
        <p className="what">Skip seven days and let Villages catch up once on your return.</p>
      ) : (
        <section>
          <h3>Duration</h3>
          <div role="group" aria-label="Duration" className="choices duration">
            {[1, 24, 168].map((n) => (
              <Choice key={n} selected={hours === n} choose={() => setHours(n)}>
                {n === 1 ? "1 hour" : n === 24 ? "1 day" : "7 days"}
              </Choice>
            ))}
          </div>
        </section>
      )}
      {activityChoices}
      {needHistory ? (
        historyHold
      ) : (
        <>
          {through && pace !== "off" && (
            <p className="hold">
              Only Agendas run through {dateLabel(through)}. Activity resumes on {nextDate}.
            </p>
          )}
          <p className="details">Weekly Agendas run separately.</p>
          <footer>
            {away ? (
              <Action name="back" onClick={() => setAway(false)}>
                Back to simulation
              </Action>
            ) : (
              <Action name="arrow" end onClick={() => setAway(true)}>
                Simulate a week away
              </Action>
            )}
            <Action
              style="go"
              name={away ? "moon" : "play"}
              disabled={locked || !history || (!!clock?.simulationHeld && last?.steps !== last?.step)}
              onClick={() => void simulate()}
            >
              {away ? "Simulate absence" : "Start simulation"}
              {total > 0 ? " (up to " + total + ")" : ""}
            </Action>
          </footer>
        </>
      )}
    </>
  );
  const replayNotice = through && progress?.pace !== "off" && progress?.startedAt && (
    <>
      <h3>
        Replaying{" "}
        {new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", timeZone })
          .formatRange(new Date(progress.startedAt), new Date(instant ?? progress.startedAt))
          .replace(/\s*–\s*/, "–")}
      </h3>
      <p>Only Agendas run on dates you’ve already played. Activity resumes at midnight on {nextDate}.</p>
    </>
  );
  const progressPanel = (
    <>
      <header className="flowtitle">
        <h2>
          {isRunning || history?.busy
            ? pausing
              ? "Pausing simulation…"
              : awayRun
                ? "Simulating a week away"
                : "Simulating " +
                  ((progress?.steps ?? steps) === 336
                    ? "7 days"
                    : (progress?.steps ?? steps) === 48
                      ? "1 day"
                      : "1 hour")
            : "Simulation paused"}
        </h2>
        <span className="pace">{VILLAGE_ACTIVITY_POLICY[progress?.pace ?? pace].label} activity</span>
      </header>
      <div className="progress">
        <div className="moment">
          <span>
            <Icon name="clock" size={21} />
            {instant && (
              <>
                <span className="desk">{stamp(instant, timeZone)}</span>
                <span className="phone">{stamp(instant, timeZone, "short")}</span>
              </>
            )}
          </span>
          <strong>{pct}%</strong>
        </div>
        <div role="progressbar" aria-label="Simulation progress" aria-valuenow={pct} className="track">
          <div style={{ width: pct + "%" }} />
        </div>
        <div className="reading">
          <span>
            <b className="desk">{elapsed(awayRun && progress ? 336 : (progress?.step ?? 0))}</b>
            <b className="phone">{elapsed(awayRun && progress ? 336 : (progress?.step ?? 0), true)}</b> elapsed
          </span>
          {usage}
        </div>
      </div>
      {isRunning || history?.busy || !resumable ? (
        <>
          <section className="feed">
            {replayNotice || (
              <>
                <h3>Recent activity</h3>
                {events.length ? (
                  <ul>
                    {events.slice(0, 3).map((e, i) => (
                      <li key={i}>
                        <span className="round">
                          <Icon name={recentIcon(e.outcome)} size={21} />
                        </span>
                        <span>
                          <b>{e.people}</b>
                          {e.people ? " — " : ""}
                          {e.result}
                        </span>
                        <time>{stamp(e.at, timeZone, "time")}</time>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p>{history?.busy ? "Waiting for Village activity…" : "No recorded decisions yet."}</p>
                )}
              </>
            )}
          </section>
          <footer>
            <Action name="arrow" end onClick={openHistory}>
              View history
            </Action>
            {busy === "simulate" && (
              <Action
                style="go"
                name="pause"
                disabled={pausing}
                onClick={() => {
                  pause.current = true;
                  setPausing(true);
                }}
              >
                Pause simulation
              </Action>
            )}
          </footer>
        </>
      ) : (
        <>
          <div className="resume">
            <div>
              {replayNotice || (
                <>
                  <h3>
                    Day {Math.min(dayCount, Math.ceil((progress?.step ?? 1) / 48))} of {dayCount}
                  </h3>
                  <p>Village time is paused.</p>
                </>
              )}
            </div>
            <Action style="go" name="play" disabled={locked} onClick={() => void simulate(run)}>
              Resume simulation
            </Action>
          </div>
          <ActionLine
            name="village"
            title="Finish and play"
            detail="Keep your progress and restart the Village clock."
            disabled={locked}
            onClick={() => void returnToRealTime(run?.actionId)}
          />
          {restoreId && (
            <ActionLine
              name="return"
              title="Restore starting point"
              detail="Undo this simulation. Previous charges remain."
              disabled={locked || !restoreId}
              onClick={restore}
            />
          )}
        </>
      )}
    </>
  );
  const period = run?.steps === 2 ? "hour" : run?.steps === 48 ? "day" : "week";
  const completed = (
    <>
      <div className="conclusion">
        <div className="check">
          <Icon name="done" size={26} />
          {history?.missingAgendas ? "Missing Agendas" : "Simulation complete"}
        </div>
        <h2>
          Your {period} in {snapshot?.village.name}
        </h2>
        {history?.missingAgendas ? (
          <p>
            Missing today’s Agendas for {history.missingAgendas}{" "}
            {history.missingAgendas === 1 ? "villager" : "villagers"}. Check Agendas before continuing.
          </p>
        ) : events.some((e) => e.result === "Used basic Agenda") ? (
          <p>Some villagers used basic routines. See History for details.</p>
        ) : null}
        <p>{span(run?.startedAt, timeZone, (run?.steps === 1 ? 336 : (run?.steps ?? 0)) * 1800000)}</p>
        <section className="summary">
          <Total
            icon="message"
            value={events.filter((e) => e.outcome === "conversation").length}
            label="Conversations"
          />
          <Total icon="booking" value={run?.meetings ?? 0} label="Meetings" />
          <Total icon="leaf" value={events.reduce((n, e) => n + (e.newWishes ?? 0), 0)} label="New Wishes" />
        </section>
        <p>{usage}</p>
        <Action style="go" name="arrow" end onClick={openHistory}>
          Explore your {period}
        </Action>
      </div>
      <footer>
        <Action name="add" onClick={newRun}>
          New simulation
        </Action>
        {canRepeat && (
          <Action name="loop" disabled={locked} onClick={askRepeat}>
            Repeat week
          </Action>
        )}
        <Action name="return" disabled={disabled || !restoreId} onClick={restore}>
          Restore starting point
        </Action>
      </footer>
    </>
  );
  return (
    <div className={ELEMENT_TAG + "-weekly-debug"} role="main">
      <DebugHeader
        back={navigation.back}
        page={page}
        busy={!!review || (!!busy && !isRunning)}
        open={(next) => {
          if (next !== page) {
            setError("");
            setResult("");
            show(next);
          }
        }}
      />
      <style>{DEBUG_FLOW_STYLES}</style>
      <section aria-label="Development time" className="wp-body" data-page={page}>
        {page === "History" ? (
          <WeeklyPlanner
            navigation={navigation}
            start={() => {
              if (isRunning || (run && run.step < run.steps)) show("Simulation");
              else newRun();
            }}
            ready={!!history && !history.busy && !history.blocked && !isRunning}
            blocked={!!history?.blocked}
          />
        ) : page === "Token usage" ? (
          <div className="wp-controls">
            {history?.tokens && <TokenReport report={history.tokens} />}
            {history?.tokens === null && <p>Token usage unavailable. Try again later.</p>}
            {!history && !error && <p>Reading token usage…</p>}
            {notice}
          </div>
        ) : (
          <>
            <div
              className={"df " + (page === "Tools" ? "tools" : complete ? "complete" : needHistory ? "missing" : "")}
            >
              {review ? (
                <>
                  <h2>Restore starting point?</h2>
                  <p className="details">
                    Replace Village progress with the saved starting point. Villages keeps the current time and paid
                    request history and saves a backup first.
                  </p>
                  <footer>
                    <Action disabled={!!busy} onClick={() => setReview(null)}>
                      Cancel
                    </Action>
                    <Action style="go" disabled={!!busy} onClick={restore}>
                      Confirm restore
                    </Action>
                  </footer>
                </>
              ) : page === "Tools" ? (
                toolsPanel
              ) : histories ? (
                historyPanel
              ) : repeat ? (
                repeatPanel
              ) : complete ? (
                completed
              ) : isRunning || progress ? (
                progressPanel
              ) : calendarWarning ? (
                calendarPanel
              ) : (
                setup
              )}
              {notice}
            </div>
            {page === "Tools" && <div className="wp-controls">{tools}</div>}
          </>
        )}
      </section>
    </div>
  );
}
