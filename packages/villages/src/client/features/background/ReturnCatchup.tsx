import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { AgendaCatchupView, ReturnCatchupView } from "../../../shared/contracts/village.js";
import { AgendaWaiting, CatchupMapStatus } from "../../shared/agenda-access.js";
import { messageFrom, request } from "../../shared/api.js";
import { STORYBOOK_DAY, STORYBOOK_NIGHT } from "../../shared/storybook-colors.js";
import { ELEMENT_TAG } from "../../shared/constants.js";
import { ErrorNotice } from "../../shared/ErrorNotice.js";
import { createVillagesClientId } from "../../shared/request-id.js";
import { requestNotice, supportReason, type SupportNotice } from "../../shared/support-report.js";

// Count basic schedules during catch-up without leaving a permanent warning on the Map.
const basicOnly = (view: AgendaCatchupView | null | undefined) =>
  !!view?.basic?.length && !view.failure && !view.working && view.completed + view.basic.length === view.total;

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
    ${STORYBOOK_NIGHT}
    color:var(--foreground); font:15px/1.4 var(--menu-font); pointer-events:none;
  }
  .villages-catchup-overlay[data-daylight] { ${STORYBOOK_DAY} }
  .villages-catchup-overlay:is([data-venue],[data-phone-settings]) { align-items:flex-end; }
  .villages-catchup-overlay[data-mobile-venue] .villages-catchup-details {
    position:absolute; inset-block-start:var(--catchup-details-top,3rem); inset-inline-end:0;
    max-height:min(var(--zone-panel-height,24rem),calc(100% - var(--catchup-details-top,3rem)));

  }
  .villages-catchup-overlay button {
    min-height:44px; padding:.35rem .75rem; border:1px solid var(--menu-field-border); border-radius:.55rem;
    background:var(--secondary); color:inherit; font:inherit; cursor:pointer;
  }
  .villages-catchup-overlay button:focus-visible { outline:2px solid var(--menu-focus,#f7e2b9); outline-offset:2px; }
  .villages-catchup-overlay button:disabled { opacity:.65; cursor:default; }
  .villages-catchup-overlay .villages-catchup-chip {
    pointer-events:auto; flex:none; max-width:100%; display:flex; align-items:center; gap:.55em;
    text-align:left; font-weight:600; border-radius:2rem; background:var(--popover); box-shadow:0 .2rem .65rem #0003;
  }
  .villages-catchup-chip > span { font-size:.75em; color:var(--muted-foreground); }
  .villages-catchup-overlay[data-zone-list] { inset-block-end:4px; }
  .villages-catchup-overlay[data-zone-list] .villages-catchup-details {
    gap:3px; padding:5px 10px; line-height:1.3;
  }
  .villages-catchup-overlay[data-zone-list] .villages-catchup-tasks li { gap:3px; }
  .villages-catchup-overlay[data-zone-list] .villages-catchup-details h2 { padding-inline-end:8em; }
  .villages-catchup-overlay[data-zone-list] .villages-catchup-tasks small:has(+ progress) {
    position:absolute; inset-block-start:7px; inset-inline-end:10px;
  }
  .villages-catchup-overlay[data-zone-list] .villages-catchup-chip {
    position:absolute; inset-block-start:var(--zone-chip); inset-inline-end:0;
  }
  .villages-catchup-overlay:is([data-zone-pager],[data-phone-settings]) .villages-catchup-chip {
    width:44px; height:44px; justify-content:center; padding:0; font-size:0;
  }
  .villages-catchup-overlay:is([data-zone-pager],[data-phone-settings]) .villages-catchup-chip::before {
    content:""; width:18px; height:18px; border-radius:50%; border:2px solid;
    background:linear-gradient(currentColor,currentColor) center 3px / 2px 7px no-repeat,
      linear-gradient(currentColor,currentColor) 9px 8px / 5px 2px no-repeat;
  }
  .villages-catchup-details {
    pointer-events:auto; box-sizing:border-box; display:grid; align-content:start; gap:.75rem;
    width:min(22rem,100%); min-height:0; max-height:min(24rem,100%); overflow:auto; overscroll-behavior:contain;
    padding:.85rem; border:1px solid var(--menu-field-border); border-radius:.7rem; background:var(--popover);
    box-shadow:0 .6rem 1.6rem #0006; overflow-wrap:anywhere;
  }
  .villages-catchup-tasks { display:grid; gap:.6rem; list-style:none; margin:0; padding:0; }
  .villages-catchup-tasks li { display:grid; gap:.3rem; }
  .villages-catchup-details p,.villages-catchup-details h2 { margin:0; }
  .villages-catchup-details h2 { font:600 1.08em/1.35 var(--menu-font); }
  .villages-catchup-details [role=alert] { color:var(--destructive); }
  .villages-catchup-details [role=alert] + button { margin-top:.3rem; }
  .villages-catchup-details small { color:var(--muted-foreground); }
  .villages-catchup-details progress { width:100%; height:.5rem; accent-color:var(--primary); }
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
  const venueBody = venueProfile?.querySelector<HTMLElement>(`.${ELEMENT_TAG}-venue-profile-body`);
  const artwork = venueProfile?.querySelector<HTMLElement>(`.${ELEMENT_TAG}-venue-photo`);
  const stage = desk?.querySelector<HTMLElement>(`.${ELEMENT_TAG}-desk-stage`);
  const footers = mobile
    ? [
        ...(desk?.querySelectorAll<HTMLElement>(
          "." + ELEMENT_TAG + "-desk-header, ." + ELEMENT_TAG + "-explore-nav[data-compact]",
        ) ?? []),
      ]
    : [];
  const phoneSettings = mobile && desk?.dataset.desk === "settings";
  overlay.toggleAttribute("data-phone-settings", phoneSettings);
  const selectors = desk
    ? `.villages-mailbox-dialog > header, .villages-letter-list-head, .${ELEMENT_TAG}-sectioned-menu > header, .${ELEMENT_TAG}-locations-phone-header`
    : `.repair-chrome, .repair-area-tabs, .repair-mobile-area, .${ELEMENT_TAG}-home-bar, .${ELEMENT_TAG}-map-tools, .${ELEMENT_TAG}-map-scene-return, .${ELEMENT_TAG}-chat-head`;
  const headers = [
    ...(desk ?? frame).querySelectorAll<HTMLElement>(
      selectors +
        (phoneSettings ? ", ." + ELEMENT_TAG + "-workspace-sidebar" : "") +
        ", [data-scene-restoration-error]",
    ),
  ];
  const place = () => {
    const bounds = frame.getBoundingClientRect();
    const stageLeft = stage?.getBoundingClientRect().left ?? bounds.left;
    const innerLeft = Math.max(0, stageLeft - bounds.left);
    const footer = footers.find((node) => node.checkVisibility());
    const bottom = footer ? footer.getBoundingClientRect().top : bounds.bottom;
    overlay.style.insetBlockEnd = Math.max(4, bounds.bottom - bottom + 4) + "px";
    const chromeBottom = Math.max(
      0,
      ...headers.flatMap((node) => (node?.checkVisibility() ? [node.getBoundingClientRect().bottom - bounds.top] : [])),
    );
    const top =
      venue && mobile && venueNavigation?.checkVisibility()
        ? Math.max(0, venueNavigation.getBoundingClientRect().top - bounds.top - 4)
        : chromeBottom;
    overlay.style.insetBlockStart = `calc(${top}px + .5rem)`;
    overlay.style.insetInlineStart = `calc(${innerLeft}px + .75rem)`;
    const zoneList = mobile && venueBody?.querySelector<HTMLElement>(`.${ELEMENT_TAG}-venue-zone-list:not([inert])`);
    const pager = zoneList && zoneList.querySelector<HTMLElement>(".villages-zone-pages");
    overlay.toggleAttribute("data-zone-list", !!zoneList);
    overlay.toggleAttribute("data-zone-pager", !!pager);
    if (venue && mobile) {
      const anchor = overlay.getBoundingClientRect().top;
      const contentBottom = (venueBody ?? venueSections ?? venueHeader)?.getBoundingClientRect().bottom ?? anchor;
      const artTop = artwork?.getBoundingClientRect().top ?? anchor;
      // The Zones toolbar already has actions at both ends. Float beside the pager or below the list.
      if (zoneList) {
        const chipTop = pager ? pager.getBoundingClientRect().top : contentBottom + 4;
        overlay.style.setProperty("--zone-chip", Math.max(0, chipTop - anchor) + "px");
        const roomBelow = bottom - chipTop - 52;
        const panelTop = roomBelow >= 64 ? chipTop + 48 : chipTop - 156;
        overlay.style.setProperty("--catchup-details-top", Math.max(50, panelTop - anchor) + "px");
        overlay.style.setProperty("--zone-panel-height", roomBelow >= 64 ? "24rem" : "150px");
        return;
      }
      overlay.style.removeProperty("--zone-panel-height");
      const panelTop = Math.min(Math.max(artTop, contentBottom) + 8, bottom - 168);
      overlay.style.setProperty("--catchup-details-top", Math.max(50, panelTop - anchor) + "px");
    }
  };
  place();
  const observer = new ResizeObserver(place);
  for (const node of [
    frame,
    stage,
    ...footers,
    venueProfile,
    venueNavigation,
    venueHeader,
    venueSections,
    venueBody,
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
  daylight,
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
  daylight: boolean;
  children: ReactNode;
}) {
  const [batch, setBatch] = useState<ReturnCatchupView | null>(null);
  const [agenda, setAgenda] = useState<AgendaCatchupView | null>();
  const [settlingScene, setSettlingScene] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [readProblem, setReadProblem] = useState<SupportNotice>();
  const [startProblem, setStartProblem] = useState<SupportNotice>();
  const [starting, setStarting] = useState(false);
  const [agendaRetry, setAgendaRetry] = useState<{ instance: string; problem?: SupportNotice }>();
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
        const preparing = !!plans && !basicOnly(plans);
        if ((previous.current.blocked && !blocked) || (previous.current.preparing && !preparing)) await onSettled();
        if (stopped) return;
        previous.current = { blocked, preparing };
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
            : agenda && !basicOnly(agenda)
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

  const failure = agenda?.failure;
  const retryAgenda = async (weekChoice?: "routine" | "renew") => {
    if (!failure || starting) return;
    const { id, expectedAttempt, expectedInstanceId: instance } = failure;
    setStarting(true);
    setAgendaRetry({ instance });
    try {
      await request("/background/retry", {
        method: "POST",
        body: JSON.stringify({
          id,
          expectedAttempt,
          expectedInstanceId: instance,
          actionId: createVillagesClientId(),
          weekChoice,
        }),
      });
    } catch (cause) {
      setAgendaRetry({
        instance,
        problem: requestNotice(cause, "agenda", messageFrom(cause, "Couldn’t prepare the Agenda.")),
      });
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
          data-daylight={daylight || undefined}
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
                          {basicOnly(agenda)
                            ? "Agendas"
                            : agenda?.failure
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
                        {agenda?.basic?.map((name, index) => (
                          <p key={index}>{name} follows a basic routine.</p>
                        ))}
                        {batch && waiting && !agenda?.working && !agenda?.failure ? (
                          <p>Waiting for Village catch-up to finish</p>
                        ) : null}
                        {failure ? (
                          <>
                            <ErrorNotice action="agenda" message={failure.message} diagnostic={failure.diagnostic} />
                            {!batch && !checking && !settlingScene && !checkProblem && failure.name ? (
                              <>
                                {failure.currentWeek ? (
                                  <>
                                    <p>{failure.name} can keep their regular routine this week at no cost.</p>
                                    <button
                                      type="button"
                                      disabled={starting}
                                      onClick={() => void retryAgenda("routine")}
                                    >
                                      Use regular routine
                                    </button>
                                  </>
                                ) : null}
                                <p>Trying again may use model credits.</p>
                                <button
                                  type="button"
                                  disabled={starting}
                                  onClick={() => void retryAgenda(failure.currentWeek ? "renew" : undefined)}
                                >
                                  {starting ? "Preparing…" : "Retry " + failure.name + "’s Agenda"}
                                </button>
                                {agendaRetry?.instance === failure.expectedInstanceId && agendaRetry.problem ? (
                                  <ErrorNotice action="agenda" message={agendaRetry.problem} />
                                ) : null}
                              </>
                            ) : null}
                          </>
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
