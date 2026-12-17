import type { CapabilityRuntimeHost } from "@marinara-engine/shared";
import type { RecallPriority } from "../../domain/rules/recall-priority.js";
import { memoryHash } from "../../domain/rules/memory-integrity.js";

const BUILT_IN_SPACE = "local:Xenova/all-MiniLM-L6-v2:q8:mean:normalized:v1";

/** The Engine's built-in vectors stay on device. No provider or settings are needed. */
export function createLocalRecall(resolve: () => Promise<CapabilityRuntimeHost["embeddings"] | undefined>) {
  const cache = new Map<string, number[]>();
  const document = (text: string) => text.trim().slice(0, 1300);
  return async function rankRecall<T>(
    query: string,
    build: (rank?: RecallPriority) => T,
    signal?: AbortSignal,
    bounded = AbortSignal.timeout(2500),
  ) {
    signal?.throwIfAborted();
    if (bounded.aborted) return build();
    if (!query.trim()) return build();
    const request = signal ? AbortSignal.any([signal, bounded]) : bounded;
    let stop = () => {};
    const aborted = new Promise<null>((resolve) => {
      stop = () => resolve(null);
      request.addEventListener("abort", stop, { once: true });
      if (request.aborted) stop();
    });
    try {
      const host = await Promise.race([resolve().catch(() => null), aborted]);
      signal?.throwIfAborted();
      if (host?.spaceId !== BUILT_IN_SPACE) return build();
      const candidates = new Map<string, { text: string; priority: number }>();
      const scoreKey = (text: string) => memoryHash(document(text));
      const fallback = build((text, priority) => {
        text = document(text);
        if (!text) return 0;
        const key = scoreKey(text);
        const existing = candidates.get(key);
        if (!existing || existing.priority < priority) candidates.set(key, { text, priority });
        return 0;
      });
      if (!candidates.size) return fallback;
      const pending = [...candidates]
        .filter(([key]) => !cache.has(key))
        .reverse()
        .sort(([, a], [, b]) => b.priority - a.priority)
        .slice(0, 24);
      const computed = await Promise.race([
        host.embed([document(query), ...pending.map(([, row]) => row.text)], request).catch(() => null),
        aborted,
      ]);
      signal?.throwIfAborted();
      if (!computed || computed.length !== pending.length + 1 || !computed[0]?.length) return fallback;
      const [queryVector, ...vectors] = computed;
      for (const [index, [key]] of pending.entries()) {
        if (vectors[index]?.length === queryVector.length) cache.set(key, vectors[index]);
      }
      // A ranked exchange may be too large to fit. Refine only exact witnessed excerpts
      // requested by the domain after ranking it, under the same local deadline.
      const excerpts = new Map<string, string>();
      const rank: RecallPriority = (text, _priority, refine) => {
        const key = scoreKey(text),
          vector = cache.get(key);
        if (vector?.length !== queryVector.length) {
          if (refine && excerpts.size < 8) excerpts.set(key, document(text));
          return 0;
        }
        const similarity = vector.reduce((sum, value, index) => sum + value * queryVector[index], 0);
        return Number.isFinite(similarity) && similarity >= 0.25 ? similarity : 0;
      };
      try {
        const ranked = build(rank);
        if (!excerpts.size || request.aborted) return ranked;
        const rows = [...excerpts];
        const refined = await Promise.race([
          host
            .embed(
              rows.map(([, text]) => text),
              request,
            )
            .catch(() => null),
          aborted,
        ]);
        signal?.throwIfAborted();
        if (refined?.length !== rows.length || refined.some((v) => v.length !== queryVector.length)) return ranked;
        for (const [i, [key]] of rows.entries()) cache.set(key, refined[i]);
        return build(rank);
      } finally {
        while (cache.size > 1024) cache.delete(cache.keys().next().value!);
      }
    } finally {
      request.removeEventListener("abort", stop);
    }
  };
}
