import { useState } from "react";
import type { RelationshipView, StartingLoreReview } from "../../shared/contracts/relationships.js";
import { request } from "./api.js";
import { ErrorNotice } from "./ErrorNotice.js";

export function StartingLoreChoice({ review, refresh }: { review: StartingLoreReview; refresh?: () => Promise<void> }) {
  const [latest, setLatest] = useState<{ from: string; to: StartingLoreReview }>();
  const shown = latest?.from === review.hash ? latest.to : review;
  const [busy, setBusy] = useState(false);
  const [submitted, setSubmitted] = useState("");
  const [error, setError] = useState("");
  async function choose(choice: "all" | "limited" | "batch") {
    setBusy(true);
    setError("");
    try {
      await request("/relationships/starting-lore", {
        method: "POST",
        body: JSON.stringify({ hash: shown.hash, choice }),
      });
      setSubmitted(shown.hash);
    } catch (cause) {
      const current = await request<RelationshipView>("/relationships").catch(() => null);
      if (current?.starting.loreReview) setLatest({ from: review.hash, to: current.starting.loreReview });
      setError(cause instanceof Error ? cause.message : "Starting lore could not be prepared.");
    } finally {
      setBusy(false);
      await refresh?.().catch((cause: unknown) =>
        setError(cause instanceof Error ? cause.message : "Refresh starting history."),
      );
    }
  }
  if (submitted === shown.hash) return <p role="status">Preparing starting history…</p>;
  return (
    <section aria-label="Starting lore">
      <h3>Starting lore</h3>
      <p>
        {shown.count} eligible entries need about {shown.total.toLocaleString()} lore tokens. {shown.fits} fit within
        the 3,200-token allowance. Your provider may charge for the reading.
      </p>
      <button type="button" disabled={busy} onClick={() => void choose("all")}>
        Use all {shown.count} entries this time
      </button>
      <button type="button" disabled={busy} onClick={() => void choose("limited")}>
        Use {shown.fits} entries ({shown.fitTokens.toLocaleString()} tokens)
      </button>
      {error && shown.batchTokens ? (
        <button type="button" disabled={busy} onClick={() => void choose("batch")}>
          Read a smaller batch first ({shown.batchTokens.toLocaleString()} lore tokens)
        </button>
      ) : null}
      {error && shown.batchTokens ? (
        <p>This adds one model request. Starting history resumes when the remaining lore fits.</p>
      ) : null}
      {error ? <ErrorNotice action="preparation" message={error} /> : null}
    </section>
  );
}
