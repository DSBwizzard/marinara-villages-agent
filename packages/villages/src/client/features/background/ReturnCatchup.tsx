import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { AgendaCatchupView, ReturnCatchupView } from "../../../shared/contracts/village.js";
import { AgendaWaiting, CatchupMapStatus } from "../../shared/agenda-access.js";
import { messageFrom, request } from "../../shared/api.js";
import { ELEMENT_TAG } from "../../shared/constants.js";
import { ErrorNotice } from "../../shared/ErrorNotice.js";
import { createVillagesClientId } from "../../shared/request-id.js";
import { requestNotice, supportReason, type SupportNotice } from "../../shared/support-report.js";

const reviewActivities = {
  world: "Checking for Village changes",
  residents: "Reviewing resident activity",
  relationships: "Updating relationships",
  followup: "Following up on a Scene",
} as const;

const styles = `
  .villages-catchup-overlay {
    position:absolute; z-index:25; inset:.75rem;
    display:flex; flex-direction:column; align-items:flex-start; gap:.4rem;
    color:#f7e2b9; font:14px/1.4 system-ui,sans-serif; pointer-events:none;
  }
  .villages-catchup-overlay[data-venue] { align-items:flex-end; }
  .villages-catchup-overlay[data-mobile-venue] .villages-catchup-details {
    position:absolute; inset-block-start:var(--catchup-details-top,3rem); inset-inline-end:0;
    max-height:min(var(--catchup-details-height,24rem),calc(100% - var(--catchup-details-top,3rem)));

  }
  .villages-catchup-overlay button {
    min-height:44px; padding:.35rem .75rem; border:1px solid #b48b9c; border-radius:.55rem;
    background:#44344a; color:inherit; font:inherit; cursor:pointer;
  }
  .villages-catchup-overlay button:focus-visible { outline:2px solid #f7e2b9; outline-offset:2px; }
  .villages-catchup-overlay button:disabled { opacity:.65; cursor:default; }
  .villages-catchup-overlay .villages-catchup-chip {
    pointer-events:auto; flex:none; max-width:100%; display:flex; align-items:center; gap:.55em;
    text-align:left; font-weight:600; border-radius:2rem; background:#35283f; box-shadow:0 .2rem .75rem #0005;
  }
  .villages-catchup-chip > span { font-size:.75em; color:#d6c7af; }
  .villages-catchup-details {
    pointer-events:auto; box-sizing:border-box; display:grid; align-content:start; gap:.75rem;
    width:min(22rem,100%); min-height:0; max-height:min(24rem,100%); overflow:auto; overscroll-behavior:contain;
    padding:.85rem; border:1px solid #b48b9c; border-radius:.7rem; background:#35283f;
    box-shadow:0 .6rem 1.6rem #0006; overflow-wrap:anywhere;
  }
  .villages-catchup-tasks { display:grid; gap:.6rem; list-style:none; margin:0; padding:0; }
  .villages-catchup-tasks li { display:grid; gap:.3rem; }
  .villages-catchup-details p,.villages-catchup-details h2 { margin:0; }
  .villages-catchup-details h2 { font:700 1em/1.4 system-ui,sans-serif; }
  .villages-catchup-details [role=alert] { color:#ffcecb; }
  .villages-catchup-details [role=alert] + button { margin-top:.3rem; }
  .villages-catchup-details small { color:#ded0bc; }
  .villages-catchup-details progress { width:100%; height:.5rem; accent-color:#b9c595; }
  .villages-catchup-details > button { justify-self:start; }
`;

function positionOverlay(overlay: HTMLDivElement, venue: boolean, mobile: boolean) {
  const frame = overlay.parentElement!;
  const desk = frame.querySelector<HTMLElement>(`.${ELEMENT_TAG}-desk-workspace:not([data-desk="none"])`);
  const venueProfile = venue
    ? [...frame.querySelectorAll<HTMLElement>(`.${ELEMENT_TAG}-venue-profile`)].find((profile) =>
        profile.checkVisibility(),
      )
    : null;
  const venueNavigation = venueProfile?.querySelector<HTMLElement>(`.${ELEMENT_TAG}-venue-navigation`);
  const venueSections = venueProfile?.querySelector<HTMLElement>(`.${ELEMENT_TAG}-venue-sections`);
  const venueHeader = venueProfile?.querySelector<HTMLElement>(`.${ELEMENT_TAG}-workspace-venue-header`);
  const artwork = venueProfile?.querySelector<HTMLElement>(`.${ELEMENT_TAG}-venue-photo`);
  const stage = desk?.querySelector<HTMLElement>(`.${ELEMENT_TAG}-desk-stage`);
  const deskHeader = desk?.querySelector<HTMLElement>(`.${ELEMENT_TAG}-desk-header`);
  const selectors = desk
    ? `.villages-mailbox-dialog > header, .villages-letter-list-head, .${ELEMENT_TAG}-sectioned-menu > header, .${ELEMENT_TAG}-locations-phone-header`
    : `.repair-chrome, .repair-area-tabs, .repair-mobile-area, .${ELEMENT_TAG}-home-bar, .${ELEMENT_TAG}-map-tools, .${ELEMENT_TAG}-map-scene-return, .${ELEMENT_TAG}-chat-head`;
  const headers = [...(desk ?? frame).querySelectorAll<HTMLElement>(selectors)];
  const place = () => {
    const bounds = frame.getBoundingClientRect();
    const stageLeft = stage?.getBoundingClientRect().left ?? bounds.left;
    const desktopDesk = stageLeft > bounds.left;
    const innerLeft = Math.max(0, stageLeft - bounds.left);
    const chrome = desktopDesk ? headers : [deskHeader, ...headers];
    const chromeBottom = Math.max(
      0,
      ...chrome.flatMap((node) => (node?.checkVisibility() ? [node.getBoundingClientRect().bottom - bounds.top] : [])),
    );
    const top =
      venue && mobile && venueNavigation?.checkVisibility()
        ? Math.max(0, venueNavigation.getBoundingClientRect().top - bounds.top - 4)
        : chromeBottom;
    overlay.style.insetBlockStart = `calc(${top}px + .5rem)`;
    if (venue && mobile) {
      const artworkBox =
        artwork?.checkVisibility() && venueProfile?.querySelector(`.${ELEMENT_TAG}-workspace-about`)
          ? artwork.getBoundingClientRect()
          : null;
      const anchor = overlay.getBoundingClientRect().top;
      const contentTop = artworkBox?.top ?? (venueSections ?? venueHeader)?.getBoundingClientRect().bottom ?? anchor;
      overlay.style.setProperty("--catchup-details-top", Math.max(50, contentTop - anchor + 4) + "px");
      if (artworkBox) overlay.style.setProperty("--catchup-details-height", Math.max(0, artworkBox.height - 8) + "px");
      else overlay.style.removeProperty("--catchup-details-height");
    }
    overlay.style.insetInlineStart = `calc(${innerLeft}px + .75rem)`;
  };
  place();
  const observer = new ResizeObserver(place);
  for (const node of [
    frame,
    stage,
    deskHeader,
    venueProfile,
    venueNavigation,
    venueHeader,
    venueSections,
    artwork,
    ...headers,
  ]) {
    if (node) observer.observe(node);
  }
  return () => observer.disconnect();
}

export function ReturnCatchup({
  enabled,
  returnCheck,
  pendingOnSnapshot,
  onSettled,
  destination,
  compactMap,
  venue,
  mobile,
  children,
}: {
  enabled: boolean;
  returnCheck: { returning: boolean; returnProblem?: SupportNotice };
  pendingOnSnapshot: boolean;
  onSettled: () => Promise<void>;
  destination: string;
  compactMap: boolean;
  venue: boolean;
  mobile: boolean;
  children: ReactNode;
}) {
  const [batch, setBatch] = useState<ReturnCatchupView | null>(null);
  const [agenda, setAgenda] = useState<AgendaCatchupView | null>();
  const [settlingScene, setSettlingScene] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [readProblem, setReadProblem] = useState<SupportNotice>();
  const [startProblem, setStartProblem] = useState<SupportNotice>();
  const [starting, setStarting] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [retryProblem, setRetryProblem] = useState<{ batchId: string; message: string }>();
  const previous = useRef({ blocked: false, preparing: false });
  const overlay = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const detailsId = useId();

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
        previous.current = { blocked, preparing: !!plans };
        setBatch(active ? next : null);
        setAgenda(plans ?? null);
        setSettlingScene(!!settling);
        setReadProblem(undefined);
        if (!plans?.admissionPending) setStartProblem(undefined);
      } catch (cause) {
        if (!stopped)
          setReadProblem(requestNotice(cause, "catchup", messageFrom(cause, "Couldn’t check Village catch-up.")));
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

  const { returnProblem, returning } = returnCheck;
  const outage = [returnProblem, readProblem].find((problem) => problem?.httpStatus === 503);
  const checkProblem = returnProblem ?? readProblem;
  const waiting = agenda === undefined ? pendingOnSnapshot : !!agenda?.expired;
  const checking = returning || agenda === undefined;
  const canStart =
    !!agenda?.expired &&
    !!agenda.admissionPending &&
    !agenda.failure &&
    !checking &&
    !settlingScene &&
    !batch &&
    !checkProblem &&
    !startProblem;
  const blocked = !!checkProblem || !!startProblem || batch?.status === "failed" || !!agenda?.failure;
  const label = outage
    ? "Village unavailable"
    : canStart
      ? "Agendas need attention"
      : !batch && !checkProblem && (startProblem || agenda?.failure)
        ? "Agendas need attention"
        : blocked
          ? "Catch-up blocked"
          : checking || settlingScene || batch
            ? "Catching up…"
            : agenda
              ? waiting && !agenda.working
                ? "Agendas need attention"
                : "Preparing Agendas"
              : undefined;
  const visible = enabled && !!label;

  useLayoutEffect(() => {
    if (visible && !compactMap && overlay.current) return positionOverlay(overlay.current, venue, mobile);
  }, [visible, destination, compactMap, venue, mobile]);

  useEffect(() => {
    if (!visible) setExpanded(false);
  }, [visible]);

  useEffect(() => {
    if (!expanded) return;
    const outside = (event: PointerEvent) => {
      if (overlay.current && !event.composedPath().includes(overlay.current)) setExpanded(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [expanded]);

  const startAgendas = async () => {
    if (!canStart || starting) return;
    setStarting(true);
    try {
      const result = await request<{ agenda: AgendaCatchupView | null }>("/background/catchup/agendas", {
        method: "POST",
      });
      setAgenda(result.agenda);
      if (result.agenda?.admissionPending)
        setStartProblem({ action: "agenda", message: "Villages couldn’t start today’s Agendas." });
    } catch (cause) {
      const problem = requestNotice(cause, "agenda", messageFrom(cause, "Villages couldn’t start today’s Agendas."));
      setStartProblem(problem);
      if (problem.httpStatus === 503) setReadProblem(problem);
    } finally {
      setStarting(false);
    }
  };

  const retryTarget = batch?.savedApplication ?? batch?.retryPreparation ?? batch?.retryGeneration;

  const retryCatchup = async () => {
    if (!batch || !retryTarget || retrying) return;
    const batchId = batch.id;
    setRetrying(true);
    setRetryProblem(undefined);
    try {
      const result = await request<{ batch: ReturnCatchupView }>("/background/catchup/retry", {
        method: "POST",
        body: JSON.stringify({ batchId, ...retryTarget, actionId: createVillagesClientId() }),
      });
      setBatch((current) => (current?.id === batchId ? result.batch : current));
    } catch (cause) {
      setRetryProblem({ batchId, message: messageFrom(cause, "Couldn’t retry catch-up.") });
    } finally {
      setRetrying(false);
    }
  };

  const reviewMessage =
    batch?.issue === "authority"
      ? (batch.failureMessage ?? "Villages couldn’t recover the saved departure.")
      : batch?.issue === "review"
        ? "The saved catch-up evidence needs review."
        : batch?.issue === "preparation"
          ? "Couldn’t start catch-up."
          : (batch?.failureMessage ?? supportReason(batch?.diagnostic) ?? "Couldn’t finish an activity request.");
  const unavailable = outage && { ...outage, message: "The Village service is temporarily unavailable." };
  const playBlocked = enabled && (checking || settlingScene || !!batch || !!checkProblem);

  return (
    <AgendaWaiting value={playBlocked}>
      <CatchupMapStatus value={compactMap && visible ? { label, open: () => setExpanded(true) } : null}>
        {children}
      </CatchupMapStatus>
      {visible && !compactMap ? (
        <div
          className="villages-catchup-overlay"
          data-venue={venue || undefined}
          data-mobile-venue={(venue && mobile) || undefined}
          ref={overlay}
          onKeyDown={(event) => {
            if (!expanded || event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            setExpanded(false);
            trigger.current?.focus({ preventScroll: true });
          }}
        >
          <style>{styles}</style>
          <button
            type="button"
            className="villages-catchup-chip"
            ref={trigger}
            aria-expanded={expanded}
            aria-controls={expanded ? detailsId : undefined}
            onClick={() => setExpanded((value) => !value)}
          >
            {label}
            <span aria-hidden="true">{expanded ? "▴" : "▾"}</span>
          </button>
          {expanded ? (
            <section id={detailsId} className="villages-catchup-details" aria-label={label}>
              <h2>While you were away</h2>
              {unavailable ? (
                <ErrorNotice action="catchup" message={unavailable} />
              ) : checkProblem ? (
                <ErrorNotice action="catchup" message={checkProblem} />
              ) : (
                <>
                  <ul className="villages-catchup-tasks" aria-label="Catch-up tasks">
                    {settlingScene || (checking && !batch && !agenda) ? (
                      <li>{settlingScene ? "Settling your saved Scene" : "Checking the Village"}</li>
                    ) : null}
                    {batch ? (
                      <li>
                        {batch.total > 0 ? (
                          <>
                            <small>
                              {batch.completed} of {batch.total} complete
                            </small>
                            <progress aria-label="Catch-up progress" value={batch.completed} max={batch.total} />
                          </>
                        ) : null}
                        {batch.status === "failed" ? (
                          <>
                            <ErrorNotice
                              action="catchup"
                              diagnostic={batch.diagnostic}
                              outcome={batch.savedWork ? "held" : undefined}
                              message={retryProblem?.batchId === batch.id ? retryProblem.message : reviewMessage}
                            />
                            {retryTarget ? (
                              <>
                                <p>
                                  {batch.savedApplication
                                    ? "Villages already has this reply. Applying it uses no model credits."
                                    : batch.retryPreparation
                                      ? "This activity can use a model request once preparation succeeds."
                                      : "Retry uses a new model request."}
                                </p>
                                <button type="button" disabled={retrying} onClick={() => void retryCatchup()}>
                                  {retrying
                                    ? batch.savedApplication
                                      ? "Applying…"
                                      : "Retrying…"
                                    : batch.savedApplication
                                      ? "Use saved reply"
                                      : batch.retryPreparation
                                        ? "Resume catch-up"
                                        : "Retry catch-up"}
                                </button>
                              </>
                            ) : null}
                          </>
                        ) : batch.issue === "authority" ? (
                          <p role="status">Looking for a matching checkpoint…</p>
                        ) : batch.activity ? (
                          <p>{reviewActivities[batch.activity]}</p>
                        ) : (
                          <p>Checking what changed in the Village</p>
                        )}
                      </li>
                    ) : null}
                    {agenda || waiting ? (
                      <li>
                        <strong>
                          {agenda?.failure
                            ? "Agendas couldn’t be prepared"
                            : canStart || startProblem || (waiting && !agenda?.working && !batch)
                              ? "Today’s Agendas need preparation"
                              : waiting
                                ? "Preparing today’s Agendas"
                                : "Preparing next week’s Agendas"}
                        </strong>
                        {agenda ? (
                          <small>
                            {agenda.completed} of {agenda.total} ready
                          </small>
                        ) : null}
                        {batch && waiting && !agenda?.working && !agenda?.failure ? (
                          <p>Waiting for Village catch-up to finish</p>
                        ) : null}
                        {agenda?.failure ? (
                          <ErrorNotice
                            action="agenda"
                            message={agenda.failure.message}
                            diagnostic={agenda.failure.diagnostic}
                          />
                        ) : null}
                      </li>
                    ) : null}
                  </ul>
                  {startProblem ? <ErrorNotice action="agenda" message={startProblem} /> : null}
                  {canStart ? (
                    <button type="button" disabled={starting} onClick={() => void startAgendas()}>
                      {starting ? "Starting Agendas…" : "Prepare today’s Agendas"}
                    </button>
                  ) : null}
                </>
              )}
            </section>
          ) : null}
        </div>
      ) : null}
    </AgendaWaiting>
  );
}
