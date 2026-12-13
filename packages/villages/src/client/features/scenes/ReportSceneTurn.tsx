import { useState } from "react";
import type { PublishedSceneTurnReport } from "../../../shared/contracts/scene-failure-diagnostic.js";
import { request } from "../../shared/api.js";
import { ELEMENT_TAG } from "../../shared/constants.js";
import { CopyErrorReport } from "../../shared/ErrorNotice.js";
import { anonymousSceneErrorReport } from "./scene-error-report.js";

export function ReportSceneTurn({ sceneId, scope, lineId }: { sceneId: string; scope: string; lineId: string }) {
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<PublishedSceneTurnReport>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  async function toggle() {
    setOpen(!open);
    if (open || result || busy) return;
    setBusy(true);
    setError(false);
    try {
      const query = new URLSearchParams({ scope, line: lineId });
      setResult(await request<PublishedSceneTurnReport>(`/rooms/${encodeURIComponent(sceneId)}/turn-report?${query}`));
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={ELEMENT_TAG + "-scene-turn-report"}>
      <button
        type="button"
        className={ELEMENT_TAG + "-chat-vn-button"}
        aria-expanded={open}
        onClick={() => void toggle()}
      >
        Report this turn
      </button>
      {open && (
        <div role="group" aria-label="Scene turn report">
          {busy && <span role="status">Loading report…</span>}
          {error && <p role="alert">Couldn’t load this turn’s report.</p>}
          {result && (
            <CopyErrorReport
              label="Copy turn report"
              report={anonymousSceneErrorReport([
                {
                  id: "reported-turn",
                  title: "Publish Scene reply",
                  message: "",
                  reportedTurn: result,
                  diagnostic: result.diagnostic,
                },
              ])}
            />
          )}
        </div>
      )}
    </div>
  );
}
