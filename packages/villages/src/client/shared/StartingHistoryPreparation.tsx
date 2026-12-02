import { StartingLoreChoice } from "./StartingLoreChoice.js";
import type { StartingLoreReview, RelationshipInspectView } from "../../shared/contracts/relationships.js";
import { ErrorNotice } from "./ErrorNotice.js";
import { useEffect, useRef, useState } from "react";
import type { VillageSnapshot } from "../../shared/contracts/village.js";
import { useVillageActivity } from "./activity.js";
import { request } from "./api.js";
import { HistoryClarifications } from "./HistoryClarifications.js";
import { createVillagesClientId } from "./request-id.js";
export function StartingHistoryPreparation({
  ready,
  loreReview,
  jobs,
  people,
  onChange,
  retryMissing,
}: {
  ready: boolean;
  loreReview?: StartingLoreReview;
  jobs: VillageSnapshot["backgroundWork"];
  people?: string[];
  onChange: () => Promise<void>;
  retryMissing?: () => Promise<void>;
}) {
  const work = jobs
    ?.filter((row) => row.kind === "starting-ties" && !["completed", "obsolete"].includes(row.status))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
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
  const missing = !work || ["completed", "obsolete"].includes(work.status);
  async function resume(citedNotesFrom?: string) {
    if (!work) return;
    const key = [work.instanceId, work.attempt, citedNotesFrom ?? "retry"].join(":");
    retryActions.current[key] ??= createVillagesClientId();
    setSaving(true);
    setError("");
    try {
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
  return (
    <section aria-label={people ? "Arrival history" : "Starting history"}>
      <div className="villages-founding-progress-row">
        <h2>{people ? "Arrival history" : "Starting history"}</h2>
        <p className="villages-founding-task-state" data-status={ready ? "Ready" : active ? "Preparing" : undefined}>
          {ready ? "Ready" : active ? "Preparing" : "Needs review"}
        </p>
      </div>
      {people?.length ? <p>{people.join(", ")}</p> : null}
      {!ready && work?.error ? (
        <ErrorNotice
          action="preparation"
          message={work.error.startsWith("[\n") ? "Villages couldn’t read the starting-history reply." : work.error}
        />
      ) : null}
      {!ready && loreReview ? <StartingLoreChoice review={loreReview} refresh={onChange} /> : null}
      {!ready && !loreReview && missing && retryMissing && !view?.conflicts.length ? (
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
          Retry starting history
        </button>
      ) : null}
      {!ready && work && ["failed", "interrupted", "paused"].includes(work.status) ? (
        <>
          {work.savedHistoryDigest ? (
            <>
              <p>Use the saved reply and leave out uncited information. This uses no model tokens.</p>
              <button type="button" disabled={saving} onClick={() => void resume(work.savedHistoryDigest)}>
                Use cited history
              </button>
            </>
          ) : null}
          <button type="button" disabled={saving} onClick={() => void resume()}>
            {work.savedHistoryDigest ? "Retry with model" : "Retry starting history"}
          </button>
        </>
      ) : null}
      {!ready ? (
        <details onToggle={(event) => setInspect(event.currentTarget.open)}>
          <summary>Inspect starting history</summary>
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
              {!view.conflicts.length && !ready ? (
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
      {error && !ready ? <ErrorNotice action="preparation" message={error} /> : null}
    </section>
  );
}
