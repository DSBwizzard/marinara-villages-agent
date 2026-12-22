import { StartingLoreChoice } from "./StartingLoreChoice.js";
import type { StartingLoreReview, RelationshipInspectView } from "../../shared/contracts/relationships.js";
import { ErrorNotice } from "./ErrorNotice.js";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { VillageSnapshot } from "../../shared/contracts/village.js";
import { useVillageActivity } from "./activity.js";
import { request } from "./api.js";
import { HistoryClarifications } from "./HistoryClarifications.js";
import { createVillagesClientId } from "./request-id.js";
export function StartingHistoryPreparation({
  conflict,
  connections,
  loreReview,
  jobs,
  people,
  repair,
  retryWork,
  onChange,
  retryMissing,
}: {
  conflict?: boolean;
  connections?: ReactNode;
  loreReview?: StartingLoreReview;
  jobs: VillageSnapshot["backgroundWork"];
  people?: string[];
  repair?: boolean;
  retryWork?: (job: NonNullable<VillageSnapshot["backgroundWork"]>[number]) => Promise<void>;
  onChange: () => Promise<void>;
  retryMissing?: () => Promise<void>;
}) {
  const work = jobs
    ?.filter((row) => row.kind === "starting-ties" && !["completed", "obsolete"].includes(row.status))
    .sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""))[0];
  const { visible, backgroundRevision } = useVillageActivity();
  const [inspect, setInspect] = useState(false);
  const [view, setView] = useState<RelationshipInspectView | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const retryActions = useRef<Record<string, string>>({});
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    if (!inspect || !visible) return;
    const controller = new AbortController();
    void request<RelationshipInspectView>("/relationships/inspect", { signal: controller.signal })
      .then((next) => {
        if (!controller.signal.aborted) {
          setView(next);
          setError("");
        }
      })
      .catch((cause) => {
        if (!controller.signal.aborted)
          setError(cause instanceof Error ? cause.message : "Starting history could not be read.");
      });
    return () => controller.abort();
  }, [inspect, visible, backgroundRevision, work?.status, work?.attempt, refresh]);
  const active = work && ["queued", "running"].includes(work.status);
  const needsClarification = conflict || !!view?.conflicts.length;
  async function resume(citedNotesFrom?: string) {
    if (!work) return;
    const key = [work.instanceId, work.attempt, citedNotesFrom ?? "retry"].join(":");
    retryActions.current[key] ??= createVillagesClientId();
    setSaving(true);
    setError("");
    try {
      if (!citedNotesFrom && retryWork) return await retryWork(work);
      await request(citedNotesFrom ? "/background/review-starting-history" : "/background/retry", {
        method: "POST",
        body: JSON.stringify({
          id: work.id,
          expectedAttempt: work.attempt,
          expectedInstanceId: work.instanceId,
          actionId: retryActions.current[key],
          ...(citedNotesFrom ? { startingHistoryReview: { citedNotesFrom } } : {}),
        }),
      });
      delete retryActions.current[key];
      setRefresh((value) => value + 1);
      await onChange();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Starting history could not be resumed.");
    } finally {
      setSaving(false);
    }
  }
  if (!people && active && !inspect) return <p role="status">Reading starting history…</p>;
  const message = work?.error?.startsWith("[\n") ? "Villages couldn’t read the starting-history reply." : work?.error;
  return (
    <section
      className={repair ? "repair-arrival" : undefined}
      aria-label={people ? "Arrival history" : "Starting history"}
    >
      {repair ? (
        <strong>
          {work?.label ?? "Arrival history"}
          {people?.length ? " for " + people.join(", ") : ""}
        </strong>
      ) : people ? (
        <div className="villages-founding-progress-row">
          <h2>Arrival history</h2>
          <p className="villages-founding-task-state" data-status={active ? "Preparing" : undefined}>
            {active ? "Preparing" : "Needs review"}
          </p>
        </div>
      ) : null}
      {!repair && people?.length ? <p>{people.join(", ")}</p> : null}
      {repair && active ? (
        <p role="status">{work.status === "queued" ? "Waiting to start." : "Preparing history…"}</p>
      ) : null}
      {!repair && people?.length && !active && !needsClarification && !loreReview && !work?.savedHistoryDigest ? (
        <p>You can keep playing. These people can join Scenes once their history is ready.</p>
      ) : null}
      {people && message ? (
        repair ? (
          <details>
            <summary>Request details</summary>
            <ErrorNotice action="preparation" message={message} />
          </details>
        ) : (
          <ErrorNotice action="preparation" message={message} />
        )
      ) : null}
      {loreReview ? <StartingLoreChoice review={loreReview} refresh={onChange} /> : null}
      {!people && !loreReview && !active ? (
        needsClarification ? (
          <p>Two sources disagree. Review the question to continue.</p>
        ) : (
          <p role="alert">We couldn’t finish the starting history. Your provider may charge for both attempts.</p>
        )
      ) : null}
      {!loreReview && !work && retryMissing && !needsClarification ? (
        <button
          type="button"
          disabled={saving}
          onClick={async () => {
            setSaving(true);
            setError("");
            try {
              await retryMissing();
            } catch (cause) {
              setError(cause instanceof Error ? cause.message : "Starting history could not be prepared.");
            } finally {
              setSaving(false);
            }
          }}
        >
          {repair ? "Prepare history (may cost extra)" : people ? "Retry starting history" : "Retry"}
        </button>
      ) : null}
      {!loreReview && !conflict && work && ["failed", "interrupted", "paused"].includes(work.status) ? (
        <>
          {work.savedHistoryDigest ? (
            <>
              {!repair ? <p>Use the verified notes from the saved reply. This costs nothing extra.</p> : null}
              <button type="button" disabled={saving} onClick={() => void resume(work.savedHistoryDigest)}>
                {repair ? "Apply saved history for free" : "Use cited history"}
              </button>
            </>
          ) : (
            <>
              {work.status === "interrupted" ? (
                <p>Your provider may have charged for the interrupted request and may charge again.</p>
              ) : people ? (
                <p>Your provider may charge for another request.</p>
              ) : null}
              <button type="button" disabled={saving} onClick={() => void resume()}>
                {repair ? "Retry with model" : people ? "Retry starting history" : "Retry"}
              </button>
            </>
          )}
        </>
      ) : null}
      {(people && !repair) || needsClarification || inspect ? (
        <details onToggle={(event) => setInspect(event.currentTarget.open)}>
          <summary>{people && !needsClarification ? "Inspect starting history" : "Review question"}</summary>
          {view ? (
            <>
              <HistoryClarifications
                conflicts={view.conflicts}
                disabled={!!active}
                onSubmit={async (conflict, text) => {
                  setView(
                    await request<RelationshipInspectView>("/relationships/clarifications", {
                      method: "POST",
                      body: JSON.stringify({
                        sourceHash: conflict.sourceHash,
                        actorIds: conflict.actorIds,
                        question: conflict.question,
                        text,
                      }),
                    }),
                  );
                  await onChange();
                }}
              />
              {!view.conflicts.length ? (
                <p role="status">
                  {work?.status === "queued"
                    ? "Waiting to start."
                    : active
                      ? "Waiting for the model’s response."
                      : "Starting history has not completed."}
                </p>
              ) : null}
            </>
          ) : (
            <p role="status">Reading starting history…</p>
          )}
        </details>
      ) : null}
      {!people && !needsClarification && !active ? (
        <details>
          <summary>{loreReview ? "Model connections" : "Details and connections"}</summary>
          <ErrorNotice action="preparation" message={message} />
          {connections}
        </details>
      ) : null}
      {error ? <ErrorNotice action="preparation" message={error} /> : null}
    </section>
  );
}
