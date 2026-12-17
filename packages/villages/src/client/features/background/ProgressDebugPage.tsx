import { ErrorNotice } from "../../shared/ErrorNotice.js";
import { ELEMENT_TAG } from "../../shared/constants.js";
import type { ProgressDebugPagePorts } from "./page-contracts.js";

export function renderProgressDebugPage(ports: ProgressDebugPagePorts) {
  const { error, progressDebug, loadProgressDebug } = ports;
  return (
    <div className={`${ELEMENT_TAG}-panel`}>
      <h2>DEBUG: Progress</h2>
      <button type="button" className={`${ELEMENT_TAG}-button`} onClick={() => void loadProgressDebug()}>
        Refresh diagnostics
      </button>
      {progressDebug?.backlog.length ? (
        <section>
          <h3>Unprocessed saved turns</h3>
          {progressDebug.backlog.map((turn) => (
            <p key={`${turn.sessionId}:${turn.submissionId}`}>
              {turn.at} · {turn.sessionId}/{turn.submissionId} {turn.error ? `· ${turn.error}` : "· awaiting replay"}
            </p>
          ))}
        </section>
      ) : progressDebug ? (
        <p>No saved turns await replay.</p>
      ) : error ? null : (
        <p>Loading diagnostics…</p>
      )}
      {error ? <ErrorNotice action="work" message={error} className={`${ELEMENT_TAG}-error`} /> : null}
    </div>
  );
}
