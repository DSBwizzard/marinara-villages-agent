import { ErrorNotice } from "../../shared/ErrorNotice.js";
import { requestNotice, supportReason, type SupportNotice } from "../../shared/support-report.js";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { AgendaCatchupView, ReturnCatchupView } from "../../../shared/contracts/village.js";
import { messageFrom, request } from "../../shared/api.js";
import { AgendaWaiting } from "../../shared/agenda-access.js";
import { ELEMENT_TAG } from "../../shared/constants.js";
import { createVillagesClientId } from "../../shared/request-id.js";
import { ModalDialog } from "../../shared/ModalDialog.js";

function TaskRow({
  title,
  state,
  count,
  children,
}: {
  title: string;
  state: "complete" | "running" | "waiting" | "paused";
  count?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <li className="villages-catchup-task" data-state={state}>
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        width="24"
        height="24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {state === "complete" ? (
          <path d="m4 12 5 5L20 6" />
        ) : state === "running" ? (
          <>
            <path d="M21 4v5h-5M3 20v-5h5" />
            <path d="M20.7 9A9 9 0 0 0 5 6m-1.7 9A9 9 0 0 0 19 18" />
          </>
        ) : state === "paused" ? (
          <path d="M9 5v14M15 5v14" />
        ) : (
          <circle cx="12" cy="12" r="8" />
        )}
      </svg>
      <div className="villages-catchup-task-body">
        <div className="villages-catchup-task-heading">
          <strong>{title}</strong>
          <span className="villages-catchup-sr">
            {state === "complete" ? "Complete" : state === "waiting" ? "Waiting" : ""}
          </span>
          {count}
        </div>
        {children}
      </div>
    </li>
  );
}

const reviewActivities = {
  world: "Checking for Village changes",
  residents: "Reviewing resident activity",
  relationships: "Updating relationships",
  followup: "Following up on a Scene",
} as const;

export function ReturnCatchup({
  enabled,
  returnCheck,
  pendingOnSnapshot,
  onSettled,
  menu,
  venue,
  repair,
  recovery,
  openConnections,
  openRepair,
  endScene,
  sceneBusy,
  sceneError,
  children,
}: {
  enabled: boolean;
  returnCheck: { returning: boolean; returnProblem?: SupportNotice; retryReturn(): void };
  pendingOnSnapshot: boolean;
  onSettled: () => Promise<void>;
  menu: boolean;
  venue: boolean;
  repair: boolean;
  recovery: boolean;
  openConnections(): void;
  openRepair(): void;
  endScene?(): Promise<void>;
  sceneBusy: boolean;
  sceneError: boolean;
  children: ReactNode;
}) {
  const [batch, setBatch] = useState<ReturnCatchupView | null>(null);
  const [agenda, setAgenda] = useState<AgendaCatchupView | null>();
  const [settlingScene, setSettlingScene] = useState(false);
  const [agendasFinished, setAgendasFinished] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const activity = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const detailsId = useId();
  const agendaRetry = useRef<{ key: string; actionId: string } | undefined>(undefined);
  const [error, setError] = useState<SupportNotice>();
  const [busy, setBusy] = useState(false);
  const retryId = useRef("");
  const [endRequested, setEndRequested] = useState(false);
  const previous = useRef({ blocked: false, preparing: false, agendaExpired: false });
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const {
          batch: next,
          agenda: plans,
          settlingScene: settling,
        } = await request<{
          batch: ReturnCatchupView | null;
          agenda?: AgendaCatchupView | null;
          settlingScene?: boolean;
        }>("/background/catchup");
        if (stopped) return;
        const active = !!next && !["completed", "cancelled"].includes(next.status);
        const blocked = active || !!plans?.expired;
        if ((previous.current.blocked && !blocked) || (previous.current.preparing && !plans)) await onSettled();
        if (stopped) return;
        const justPreparedAgendas = previous.current.agendaExpired && !plans?.expired;
        previous.current = { blocked, preparing: !!plans, agendaExpired: !!plans?.expired };
        setBatch((current) =>
          active || (blocked && next?.status === "completed" && current?.id === next.id) ? next : null,
        );
        setAgenda(plans ?? null);
        setSettlingScene(!!settling);
        setAgendasFinished((current) => active && (current || justPreparedAgendas));
        setError(undefined);
      } catch (cause) {
        if (!stopped)
          setError(requestNotice(cause, "catchup", messageFrom(cause, "Could not check Village catch-up.")));
      } finally {
        if (!stopped) timer = setTimeout(() => void poll(), 3000);
      }
    };
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [enabled, onSettled]);
  useEffect(() => {
    if (!expanded || repair || agenda?.expired) return;
    // Let menu and venue controls finish their click before the panel frees layout space.
    const outsideEvent = menu || venue ? "click" : "pointerdown";
    const outside = (event: Event) => {
      if (activity.current && !event.composedPath().includes(activity.current)) setExpanded(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setExpanded(false);
      trigger.current?.focus();
    };
    document.addEventListener(outsideEvent, outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener(outsideEvent, outside);
      document.removeEventListener("keydown", escape);
    };
  }, [expanded, menu, venue, repair, agenda?.expired]);
  const retryBatch = async () => {
    if (!batch) return;
    setBusy(true);
    setError(undefined);
    try {
      retryId.current ||= createVillagesClientId();
      const { batch: next } = await request<{ batch: ReturnCatchupView | null }>("/background/catchup/retry", {
        method: "POST",
        body: JSON.stringify({ batchId: batch.id, actionId: retryId.current }),
      });
      retryId.current = "";
      setBatch(next && !["completed", "cancelled"].includes(next.status) ? next : null);
      if (!next || ["completed", "cancelled"].includes(next.status)) await onSettled();
    } catch (cause) {
      setError(requestNotice(cause, "catchup", messageFrom(cause, "Could not update Village catch-up.")));
    } finally {
      setBusy(false);
    }
  };
  const recoverDeparture = async () => {
    if (!batch) return;
    setBusy(true);
    setError(undefined);
    try {
      await request("/repair/catchup/departure", {
        method: "POST",
        body: JSON.stringify({ batchId: batch.id, operationId: createVillagesClientId() }),
      });
    } catch (cause) {
      setError(requestNotice(cause, "catchup", messageFrom(cause, "Couldn’t recover the saved departure.")));
    } finally {
      setBusy(false);
    }
  };
  const retryAgenda = async () => {
    const { failure } = agenda ?? {};
    if (!failure) {
      setBusy(true);
      setError(undefined);
      try {
        const result = await request<{ agenda: AgendaCatchupView }>("/background/catchup/agendas", { method: "POST" });
        setAgenda(result.agenda);
      } catch (cause) {
        setError(requestNotice(cause, "agenda", messageFrom(cause, "Couldn’t start today’s Agendas.")));
      } finally {
        setBusy(false);
      }
      return;
    }
    const key = `${failure.expectedInstanceId}:${failure.expectedAttempt}`;
    if (agendaRetry.current?.key !== key) agendaRetry.current = { key, actionId: createVillagesClientId() };
    setBusy(true);
    setError(undefined);
    try {
      await request("/background/retry", {
        method: "POST",
        body: JSON.stringify({ ...failure, actionId: agendaRetry.current.actionId }),
      });
      agendaRetry.current = undefined;
      setAgenda((current) => (current ? { ...current, failure: undefined } : null));
    } catch (cause) {
      setError(requestNotice(cause, "agenda", messageFrom(cause, "Could not retry Agenda preparation.")));
    } finally {
      setBusy(false);
    }
  };
  const waiting = enabled && (agenda === undefined ? pendingOnSnapshot : !!agenda?.expired);
  const checking = returnCheck.returning || agenda === undefined;
  const activeBatch = batch && !["completed", "cancelled"].includes(batch.status);
  const modal = enabled && !recovery && (checking || !!activeBatch || waiting);
  const reviewPaused = batch?.status === "failed" || batch?.issue === "pace";
  const agendaWaiting = activeBatch && !agenda?.working && !agenda?.failure && !agenda?.automaticRetryReason;
  const agendaPaused = !!agenda?.failure || (!!agenda?.admissionPending && !agendaWaiting);
  const reviewMessage =
    batch?.issue === "authority"
      ? "The saved departure needs recovery."
      : batch?.issue === "review"
        ? "The saved catch-up evidence needs review."
        : batch?.issue === "pace"
          ? "Turn on Background Pace in General Preferences to resume catch-up."
          : batch?.issue === "preparation"
            ? "Couldn’t start catch-up."
            : batch?.issue === "generation"
              ? (batch.failureMessage ?? supportReason(batch.diagnostic) ?? "Couldn’t finish an activity request.")
              : undefined;
  const plans = agenda?.personalizationHeld ? (
    <>
      <strong>Couldn’t personalize an Agenda</strong>
      <small>The current schedule is still active.</small>
      <button type="button" onClick={openRepair}>
        Open Repair
      </button>
    </>
  ) : agenda?.personalizing ? (
    <>
      <strong>{agenda.automaticRetryReason ? "Retrying Agenda personalization" : "Personalizing Agendas"}</strong>
      {agenda.automaticRetryReason ? <small>{agenda.automaticRetryReason}</small> : null}
    </>
  ) : agenda ? (
    <>
      <strong>
        {agenda.failure
          ? agenda.failure.name
            ? `${agenda.failure.name}’s Agenda couldn’t be prepared`
            : "Agendas couldn’t be prepared"
          : agenda.admissionPending
            ? "Today’s Agendas need preparation"
            : agenda.expired
              ? "Preparing today’s Agendas"
              : "Preparing next week’s Agendas"}
      </strong>
      <small>{`${agenda.completed} of ${agenda.total} ready`}</small>
      {agenda.failure ? (
        <ErrorNotice action="agenda" message={agenda.failure.message} diagnostic={agenda.failure.diagnostic} />
      ) : null}
      {error ? <ErrorNotice action="catchup" message={error} /> : null}
      {agenda.failure || agenda.admissionPending ? (
        <button type="button" disabled={busy} onClick={() => void retryAgenda()}>
          {agenda.failure?.name ? "Retry" : "Retry Agendas"}
        </button>
      ) : null}
    </>
  ) : null;
  return (
    <AgendaWaiting value={waiting}>
      {children}
      <div ref={host}>
        <style>{`
        dialog.villages-catchup-card[data-headerless="true"] {
          width:min(48rem,calc(100% - 2rem)); max-height:calc(100dvh - 1.5rem);
          padding:clamp(1rem,2.45vw,2.25rem); gap:clamp(.75rem,1.75vw,1.6rem);
          border-color:#b6818d; border-radius:clamp(.85rem,1.85vw,1.75rem);
          color:#f7e2b9; background:linear-gradient(145deg,#322635,#2d2130);
          box-shadow:0 1rem 4rem #170d1a80; font-family:Georgia,'Times New Roman',serif;
          font-size:clamp(1rem,1.92vw,1.75rem); line-height:1.25; overflow-wrap:anywhere;
        }
        .villages-catchup-card h2 {
          margin:0; text-align:center; font:700 clamp(1.8rem,4vw,3.6rem)/1.05 Georgia,'Times New Roman',serif;
        }
        .villages-catchup-tasks {
          display:grid; gap:clamp(.55rem,1.4vw,1.25rem); padding:clamp(.75rem,1.65vw,1.6rem) 0;
          border-block:1px solid #a5ab79; margin:0; list-style:none;
        }
        .villages-catchup-task {
          display:grid; grid-template-columns:clamp(1.15rem,3.2vw,2.5rem) minmax(0,1fr);
          gap:clamp(.55rem,1.65vw,1.5rem); align-items:start; padding:clamp(.65rem,1.3vw,1rem) clamp(.6rem,1.9vw,1.55rem);
          border:1px solid transparent; border-radius:clamp(.55rem,.95vw,.95rem); background:#402f41;
        }
        .villages-catchup-task:is([data-state="running"],[data-state="paused"]) {
          background:linear-gradient(145deg,#593e50,#58404d); border-color:#9d7381;
        }
        .villages-catchup-task[data-state="waiting"] { background:#3b2d3e; }
        .villages-catchup-task > svg { width:100%; height:auto; margin-top:.08em; }
        .villages-catchup-task-body { display:grid; min-width:0; gap:.38em; }
        .villages-catchup-task-heading { display:flex; align-items:baseline; justify-content:space-between; gap:.3em .65em; flex-wrap:wrap; }
        .villages-catchup-task[data-state="complete"] strong { font-weight:400; }
        .villages-catchup-task-heading small { font-size:.78em; white-space:nowrap; }
        .villages-catchup-task p, .villages-catchup-card > p { margin:0; }
        .villages-catchup-task .villages-catchup-reason { font-size:.92em; }
        .villages-catchup-card .villages-catchup-reason:has(>button) { display:grid; gap:.3em; }
        .villages-catchup-card .villages-catchup-reason > button {
          justify-self:start; max-width:100%; min-height:44px; padding:.35em .7em;
          border:1px solid #a87886; border-radius:.6rem; background:#453141; color:inherit; font:inherit;
        }
        .villages-catchup-card progress {
          appearance:none; border:0; border-radius:1rem; width:100%; height:clamp(.46rem,1.28vw,1.12rem);
          background:#8a6676; overflow:hidden;
        }
        .villages-catchup-card progress::-webkit-progress-bar { background:#8a6676; border-radius:1rem; }
        .villages-catchup-card progress::-webkit-progress-value { background:#a5b584; border-radius:1rem; }
        .villages-catchup-card progress::-moz-progress-bar { background:#a5b584; border-radius:1rem; }
        .villages-catchup-card .villages-catchup-actions { display:flex; flex-wrap:wrap; justify-content:center; gap:clamp(.55rem,1.6vw,1.5rem); }
        .villages-catchup-card .villages-catchup-button {
          min-height:44px; padding:.42em .8em; border:1px solid #c88e9a; border-radius:clamp(.6rem,1.1vw,1rem);
          background:#453141; color:inherit; font:inherit; cursor:pointer;
        }
        .villages-catchup-actions .villages-catchup-button { flex:1 1 7rem; max-width:14rem; }
        .villages-catchup-card .villages-catchup-button[data-repair] { background:#747b5f; border-color:#a9b18b; font-weight:700; color:#fff7e3; }
        .villages-catchup-card .villages-catchup-button:hover:not(:disabled) { filter:brightness(1.15); }
        .villages-catchup-card .villages-catchup-button:focus-visible { outline:2px solid #f7e2b9; outline-offset:2px; }
        .villages-catchup-card .villages-catchup-button:disabled { opacity:.65; cursor:default; }
        .villages-catchup-task .villages-catchup-button { justify-self:start; margin-top:.2em; font-size:.86em; }
        .villages-catchup-sr { position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%); white-space:nowrap; }
        @media (max-width:480px) {
          dialog.villages-catchup-card[data-headerless="true"] { width:calc(100% - 1.25rem); }
          .villages-catchup-task-heading { gap:.15em .5em; }
        }
        .villages-agenda-activity { position:absolute; z-index:25; top:7.25rem; left:.875rem; color:#f0dfbc; font:14px/1.4 system-ui,sans-serif; }
        .villages-agenda-activity:is([data-menu],[data-venue]) { top:.875rem; }
        .villages-frame:has(.villages-agenda-activity[data-menu]) .${ELEMENT_TAG}-desk-workspace[data-desk]:not([data-desk="none"]) {
          padding-top:4.75rem;
        }
        .villages-frame:has(.villages-agenda-activity[data-menu][data-failed] .villages-agenda-details) .${ELEMENT_TAG}-desk-workspace[data-desk]:not([data-desk="none"]) {
          padding-top:10rem;
        }
        .villages-frame:has(.villages-agenda-activity[data-venue]:not([data-menu])) .${ELEMENT_TAG}-desk-stage {
          padding-top:4.75rem;
        }
        .villages-frame:has(.villages-agenda-activity[data-venue]:not([data-menu])[data-failed] .villages-agenda-details) .${ELEMENT_TAG}-desk-stage {
          padding-top:10rem;
        }
        .villages-agenda-activity .villages-agenda-chip { display:grid; place-items:center; width:44px; height:44px; padding:0; border:1px solid #a39b8480; border-radius:.65rem; background:#393047; color:inherit; box-shadow:0 .25rem .75rem #0004; cursor:pointer; }
        .villages-agenda-chip[aria-expanded=true] { border-color:#b6aa95; }
        .villages-agenda-glyph { position:relative; width:24px; height:24px; }
        .villages-agenda-glyph svg { width:22px; height:22px; display:block; }
        .villages-agenda-spinner { position:absolute; right:-1px; bottom:-1px; box-sizing:border-box; width:12px; height:12px; border-radius:50%; border:2px solid #d0c1b350; border-top-color:#d9e6a8; border-right-color:#d9e6a8; background:#393047; box-shadow:0 0 0 2px #393047; animation:villages-agenda-spin .95s linear infinite; }
        @keyframes villages-agenda-spin { to { transform:rotate(360deg); } }
        @media(prefers-reduced-motion:reduce) { .villages-agenda-spinner { animation:none; } }
        .villages-agenda-details { position:absolute; left:0; top:calc(100% + .5rem); box-sizing:border-box; width:max-content; max-width:min(22rem,calc(100vw - 2rem)); display:grid; gap:.3rem; padding:.65rem .85rem; background:#393047; border:1px solid #a39b8480; border-radius:.65rem; box-shadow:0 .75rem 2rem #0005; }
        .villages-agenda-activity:is([data-menu],[data-venue]) .villages-agenda-details {
          left:calc(100% + .5rem);
          top:0;
          max-width:min(22rem,calc(100vw - 5rem));
          max-height:8.5rem;
          overflow:auto;
        }
        .villages-agenda-details small { color:#d0c1b3; }
        .villages-agenda-details p { margin:0; }
        .villages-catchup-read-error { position:absolute; z-index:25; top:7.25rem; left:.875rem; margin:0; padding:.5rem; max-width:calc(100vw - 2rem); color:#f0dfbc; background:#393047; border-radius:.5rem; }
      `}</style>
        {enabled && error && !agenda && !modal ? (
          <ErrorNotice action="catchup" message={error} className="villages-catchup-read-error" />
        ) : null}
        {enabled && agenda && !modal && !repair && !activeBatch && !waiting ? (
          <div
            className="villages-agenda-activity"
            data-menu={menu || undefined}
            data-venue={venue || undefined}
            data-failed={!!(agenda.failure || agenda.personalizationHeld) || undefined}
            ref={activity}
          >
            <button
              type="button"
              className="villages-agenda-chip"
              ref={trigger}
              aria-expanded={expanded}
              aria-controls={expanded ? detailsId : undefined}
              aria-label={
                agenda.failure || agenda.personalizationHeld
                  ? "Agenda preparation needs attention"
                  : "Preparing Agendas"
              }
              title={
                agenda.failure || agenda.personalizationHeld
                  ? "Agenda preparation needs attention"
                  : "Preparing Agendas"
              }
              onClick={() => setExpanded((value) => !value)}
            >
              <span className="villages-agenda-glyph" aria-hidden="true">
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <rect x="2" y="5" width="20" height="17" rx="3" />
                  <path d="M2 10h20M7 2v5m10-5v5" />
                </svg>
                {agenda.failure || agenda.personalizationHeld ? null : <span className="villages-agenda-spinner" />}
              </span>
            </button>
            {expanded ? (
              <section id={detailsId} className="villages-agenda-details" aria-label="Agenda preparation">
                {plans}
              </section>
            ) : null}
          </div>
        ) : null}
        {modal ? (
          <ModalDialog
            title="Catching up..."
            scope={host.current?.parentElement ?? undefined}
            onClose={() => void 0}
            dismissible={false}
            showCloseButton={false}
            headerless
            compact
            className="villages-catchup-card"
          >
            <h2>Catching up...</h2>
            <ul className="villages-catchup-tasks" aria-label="Catch-up tasks">
              {settlingScene || returnCheck.returnProblem || (checking && !batch && !waiting) ? (
                <TaskRow
                  title={settlingScene ? "Settling your saved Scene" : "Checking the Village"}
                  state={returnCheck.returnProblem ? "paused" : "running"}
                >
                  {returnCheck.returnProblem ? (
                    <>
                      <ErrorNotice
                        action="catchup"
                        message={returnCheck.returnProblem}
                        className="villages-catchup-reason"
                      />
                      <button className="villages-catchup-button" type="button" onClick={returnCheck.retryReturn}>
                        Retry return
                      </button>
                      {endScene ? (
                        <button
                          className="villages-catchup-button"
                          type="button"
                          disabled={sceneBusy}
                          onClick={() => {
                            setEndRequested(true);
                            void endScene();
                          }}
                        >
                          End Scene
                        </button>
                      ) : null}
                      {endRequested && endScene && sceneError && !sceneBusy ? (
                        <p role="alert">The Scene could not end. Its saved work is still available.</p>
                      ) : null}
                    </>
                  ) : null}
                </TaskRow>
              ) : null}
              {batch ? (
                <TaskRow
                  title={activeBatch ? "Reviewing the absence" : "Absence review complete"}
                  state={!activeBatch ? "complete" : reviewPaused ? "paused" : "running"}
                  count={
                    activeBatch && batch.total > 0 ? (
                      <small>
                        {batch.completed} of {batch.total} complete
                      </small>
                    ) : undefined
                  }
                >
                  {activeBatch ? (
                    <>
                      {batch.total > 0 ? (
                        <progress aria-label="Absence review" value={batch.completed} max={batch.total} />
                      ) : null}
                      {batch.activity ? (
                        <p className="villages-catchup-reason">{reviewActivities[batch.activity]}</p>
                      ) : null}
                      {batch.automaticRetryReason ? (
                        <div role="status">
                          <strong>Retrying automatically</strong>
                          <p className="villages-catchup-reason">{batch.automaticRetryReason}</p>
                        </div>
                      ) : null}
                      {reviewMessage ? (
                        <div>
                          <strong>Catch-up paused</strong>
                          {batch.issue === "pace" ? (
                            <p className="villages-catchup-reason">{reviewMessage}</p>
                          ) : (
                            <ErrorNotice
                              action="catchup"
                              diagnostic={batch.diagnostic}
                              outcome={batch.savedWork ? "held" : undefined}
                              message={reviewMessage}
                              className="villages-catchup-reason"
                            />
                          )}
                        </div>
                      ) : null}
                      {batch.issue === "generation" ? (
                        <p className="villages-catchup-reason">
                          Retry may make an additional model request and incur a cost.
                        </p>
                      ) : null}
                      {batch.issue === "authority" ? (
                        <button
                          className="villages-catchup-button"
                          type="button"
                          disabled={busy}
                          onClick={() => void recoverDeparture()}
                        >
                          Recover departure
                        </button>
                      ) : null}
                      {batch.issue === "generation" || batch.issue === "preparation" ? (
                        <button
                          className="villages-catchup-button"
                          type="button"
                          disabled={busy}
                          onClick={() => void retryBatch()}
                        >
                          {busy ? "Retrying…" : "Retry"}
                        </button>
                      ) : null}
                    </>
                  ) : null}
                </TaskRow>
              ) : null}
              {waiting ? (
                <TaskRow
                  title="Preparing today’s Agendas"
                  state={
                    agenda?.automaticRetryReason
                      ? "running"
                      : agendaPaused
                        ? "paused"
                        : agendaWaiting
                          ? "waiting"
                          : "running"
                  }
                  count={
                    agenda ? (
                      <small>
                        {agenda.completed} of {agenda.total} ready
                      </small>
                    ) : undefined
                  }
                >
                  {agenda && agenda.total > 0 ? (
                    <progress aria-label="Today’s Agendas" value={agenda.completed} max={agenda.total} />
                  ) : null}
                  {agenda?.automaticRetryReason ? (
                    <div role="status">
                      <strong>
                        {agenda.failure ? "Another Agenda is retrying automatically" : "Retrying automatically"}
                      </strong>
                      <p className="villages-catchup-reason">{agenda.automaticRetryReason}</p>
                    </div>
                  ) : null}
                  {agendaWaiting ? <p className="villages-catchup-reason">Waiting for the absence review</p> : null}
                  {agendaPaused ? (
                    <>
                      <strong>
                        {agenda?.failure?.name
                          ? `${agenda.failure.name}’s Agenda couldn’t be prepared`
                          : agenda?.failure
                            ? "Agendas couldn’t be prepared"
                            : "Today’s Agendas need preparation"}
                      </strong>
                      {agenda?.failure ? (
                        <ErrorNotice
                          action="agenda"
                          message={agenda.failure.message}
                          diagnostic={agenda.failure.diagnostic}
                          className="villages-catchup-reason"
                        />
                      ) : null}
                      <button
                        className="villages-catchup-button"
                        type="button"
                        disabled={busy}
                        onClick={() => void retryAgenda()}
                      >
                        {agenda?.failure?.name ? "Retry" : "Retry Agendas"}
                      </button>
                    </>
                  ) : null}
                </TaskRow>
              ) : agendasFinished ? (
                <TaskRow title="Today’s Agendas are ready" state="complete" />
              ) : null}
            </ul>
            {error ? <ErrorNotice action="catchup" message={error} className="villages-catchup-reason" /> : null}
            <div className="villages-catchup-actions">
              <button className="villages-catchup-button" type="button" onClick={openConnections}>
                Settings
              </button>
              <button className="villages-catchup-button" type="button" data-repair onClick={openRepair}>
                REPAIR
              </button>
            </div>
          </ModalDialog>
        ) : null}
      </div>
    </AgendaWaiting>
  );
}
