import { useEffect, useState } from "react";
import type { SharedMemory } from "../../../shared/contracts/village.js";
import { useVillageActivity } from "../../shared/activity.js";
import { ErrorNotice } from "../../shared/ErrorNotice.js";
import { messageFrom, VILLAGE_ACCESS_DENIED } from "../../shared/api.js";
import { ELEMENT_TAG } from "../../shared/constants.js";

export function VillagerMemoriesPanel({
  characterId,
  request,
}: {
  characterId: string;
  request<T>(path: string, options?: RequestInit): Promise<T>;
}) {
  const { visible, backgroundRevision } = useVillageActivity();
  const [entries, setEntries] = useState<SharedMemory[] | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    const deny = () => {
      controller.abort();
      setEntries(null);
      setError("Could not read shared Memories.");
    };
    window.addEventListener(VILLAGE_ACCESS_DENIED, deny);
    void request<{ entries: SharedMemory[] }>(`/memories/shared/${encodeURIComponent(characterId)}`, {
      signal: controller.signal,
    })
      .then(({ entries }) => {
        if (!controller.signal.aborted) {
          setEntries(entries);
          setError("");
        }
      })
      .catch((cause) => {
        if (!controller.signal.aborted) setError(messageFrom(cause, "Could not read shared Memories."));
      });
    return () => {
      controller.abort();
      window.removeEventListener(VILLAGE_ACCESS_DENIED, deny);
    };
  }, [characterId, request, attempt, visible, backgroundRevision]);

  if (error)
    return (
      <section className={`${ELEMENT_TAG}-dossier-sheet`}>
        <ErrorNotice action="person" message={error} outcome="readFailed" />
        <button
          type="button"
          onClick={() => {
            setError("");
            setAttempt(attempt + 1);
          }}
        >
          Try again
        </button>
      </section>
    );
  if (!entries) return <p role="status">Reading Memories…</p>;
  if (!entries.length) return <p>No shared Memories yet.</p>;
  return (
    <div aria-label="Shared Memories">
      {entries.map(({ id, lines }) => (
        <article key={id} className={`${ELEMENT_TAG}-dossier-memory`}>
          {lines.map((line) => (
            <p key={line.id}>
              <q>{line.text}</q>
            </p>
          ))}
        </article>
      ))}
    </div>
  );
}
