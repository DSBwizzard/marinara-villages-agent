import { ErrorNotice } from "../../shared/ErrorNotice.js";
import { useEffect, useRef, useState } from "react";
import { request } from "../../shared/api.js";
import { CardFlipSprite } from "../../shared/CardFlipSprite.js";
import { ELEMENT_TAG } from "../../shared/constants.js";
import { useLetterFont } from "../../shared/letter-font-css.js";
import { AgentConnections } from "../settings/AgentConnections.js";
import { FoundingGuide, foundingMariSprite } from "./FoundingGuide.js";
import { StartingHistoryPreparation } from "../../shared/StartingHistoryPreparation.js";
import type { PreparationScreenController } from "./screen-contracts.js";

export function PreparationScreen({
  controller,
  onEnter,
  storybookDaylight,
}: {
  controller: PreparationScreenController;
  onEnter: () => void;
  storybookDaylight: boolean;
}) {
  const { snapshot } = controller;
  const preparation = snapshot?.foundingPreparation;
  const ready = !!snapshot?.isFounded && (preparation?.canPlay ?? true);
  const [farewell, setFarewell] = useState(false);
  const lineRef = useRef<HTMLParagraphElement>(null);
  useLetterFont("lora");
  useEffect(() => {
    if (ready) lineRef.current?.focus({ preventScroll: true });
  }, [ready, farewell]);

  const pose = farewell ? "playful" : "happy";
  return (
    <div
      className={`${ELEMENT_TAG}-root villages-forging-v2 villages-forging-preparing`}
      data-step="preparation"
      data-lighting={storybookDaylight ? "day" : "night"}
      data-review-scene={ready || undefined}
    >
      {ready ? (
        <>
          <div className="villages-setting-stage" aria-hidden="true">
            <CardFlipSprite
              url={foundingMariSprite(pose)}
              facing="front"
              mirrored={false}
              view="front"
              framing="full"
              enabled={snapshot.settings.spriteCardFlipEnabled !== false}
              animate
              stepKey={pose}
              transformOrigin="var(--shoe-center, 50%) bottom"
            />
          </div>
          <div className="villages-founding-chapter" data-guided data-explanation>
            <FoundingGuide
              scene
              lineRef={lineRef}
              replies={
                <>
                  {farewell ? (
                    <button type="button" data-reader-direction="back" onClick={() => setFarewell(false)}>
                      Back
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="villages-forging-primary villages-founding-next-reply"
                    data-reader-direction="next"
                    onClick={farewell ? onEnter : () => setFarewell(true)}
                  >
                    {farewell ? "Enter village" : "Next"}
                  </button>
                </>
              }
            >
              {farewell
                ? "Maybe I'll see you there!"
                : `Look at that. ${snapshot.village.name} is ready for you. Have fun! Professor’s orders.`}
            </FoundingGuide>
          </div>
        </>
      ) : (
        <PreparationProgress controller={controller} />
      )}
    </div>
  );
}

function PreparationProgress({ controller }: { controller: PreparationScreenController }) {
  const { preparationProblem, retryPreparation, snapshot } = controller;
  const preparation = snapshot.foundingPreparation;
  const [retrying, setRetrying] = useState(false);
  if (!preparation) return null;
  const { tasks, currentId, currentTask, startingHistoryReady, startingLoreReview, historyConflict } = preparation;
  const residents = snapshot.villagers.filter(
    ({ characterId }) => preparation.tasksVersion !== 1 || tasks?.[characterId],
  );
  const current = residents.find(({ characterId }) => characterId === currentId);
  const jobs = snapshot.backgroundWork;
  const history = jobs?.some((job) => job.kind === "starting-ties" && !["completed", "obsolete"].includes(job.status));
  const showHistory =
    preparation.status !== "pending" &&
    startingHistoryReady === false &&
    (history || startingLoreReview || historyConflict || preparation.status === "ready");
  const failed = !showHistory && preparation.status === "failed";
  const rooms = preparation.privateSpacesTotal ?? 0;
  const roomsReady = preparation.privateSpacesReady ?? 0;
  const total = rooms + 2 * residents.length + Number(startingHistoryReady !== undefined);
  let done = roomsReady + Number(!!startingHistoryReady);
  const problems: string[] = [];
  let unfinished = "";
  for (const { characterId, name } of residents) {
    for (const kind of ["routine", "wish"] as const) {
      const task = tasks?.[characterId]?.[kind];
      if (task?.status === "completed" || (!task && preparation.completedIds.includes(characterId))) done++;
      if (task?.status === "failed") {
        const label = `${name}’s ${kind === "wish" ? "Wish" : "Agenda"}`;
        unfinished ||= label;
        if (task.error) problems.push(`${label}. ${task.error}`);
      }
    }
  }
  const status = current
    ? currentTask === "wish"
      ? `Choosing ${current.name}’s first Wish…`
      : `Planning ${current.name}’s week…`
    : preparation.phase === "venues"
      ? "Setting up venues…"
      : roomsReady < rooms
        ? `Furnishing private spaces (${roomsReady + 1} of ${rooms})…`
        : startingHistoryReady === false && history
          ? "Reading starting history…"
          : "Getting everyone settled…";

  async function retry() {
    setRetrying(true);
    try {
      await retryPreparation();
    } finally {
      setRetrying(false);
    }
  }

  return (
    <section className="villages-setting-dialogue villages-founding-progress" aria-labelledby="founding-progress-title">
      <h1 id="founding-progress-title">
        {preparation.retryingOptionalRoutines
          ? "Updating the Agenda"
          : failed
            ? "Founding paused"
            : "Preparing your village"}
      </h1>
      {preparation.retryingOptionalRoutines ? (
        <p role="status">{current ? `Planning ${current.name}’s week…` : "Planning the week…"}</p>
      ) : showHistory ? (
        <StartingHistoryPreparation
          loreReview={startingLoreReview}
          conflict={historyConflict}
          connections={<AgentConnections />}
          jobs={jobs}
          onChange={async () => controller.setSnapshot(await request("/setup/preparation"))}
          retryMissing={() => retryPreparation()}
        />
      ) : failed ? (
        <>
          <p role="alert">
            We couldn’t finish {roomsReady < rooms ? "the private spaces" : unfinished || "preparing your village"}.
          </p>
          <p>Retry keeps finished work. Your provider may charge for both attempts.</p>
          <button type="button" className="villages-forging-primary" disabled={retrying} onClick={() => void retry()}>
            {retrying ? "Resuming…" : "Retry"}
          </button>
          <details>
            <summary>Details and connections</summary>
            <ErrorNotice action="preparation" message={[preparation.error, ...problems].filter(Boolean).join("\n")} />
            <AgentConnections />
          </details>
        </>
      ) : (
        <>
          <p role="status">{status}</p>
          <progress aria-label="Founding progress" max={total || 1} value={total ? done : undefined} />
        </>
      )}
      {preparationProblem ? (
        <ErrorNotice action="preparation" message={preparationProblem} className={`${ELEMENT_TAG}-error`} />
      ) : null}
    </section>
  );
}
