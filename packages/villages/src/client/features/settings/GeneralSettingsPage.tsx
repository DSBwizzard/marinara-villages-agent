import { ErrorNotice } from "../../shared/ErrorNotice.js";
import { ELEMENT_TAG } from "../../shared/constants.js";
import { AgentConnectionsControls } from "./AgentConnections.js";
import type { GeneralSettingsPagePorts } from "./page-contracts.js";
import { VillageWritingSettings } from "./WritingSettings.js";

export function renderGeneralSettingsPage(ports: GeneralSettingsPagePorts) {
  const {
    category,
    writing,
    connections,
    busy,
    resetArmed,
    saveSendOnEnter,
    saveSpontaneousEvents,
    saveBackgroundPace,
    setResetArmed,
    settingsError,
    snapshot,
    startOver,
  } = ports;
  return (
    <section className={`${ELEMENT_TAG}-panel ${ELEMENT_TAG}-menu-content`} role="main">
      {category === "general" ? (
        <>
          <details className="villages-scene-guide">
            <summary>How Scenes work</summary>
            <p>
              In Say, put speech in double quotes. Words outside the quotes guide the GM privately. Use Do for visible
              actions. You can combine both before you send.
            </p>
            <p>
              Choose Whisper on a portrait. Only that person shares your Say and Do. Stop whispering before doing
              something others should see.
            </p>
            <p>
              Use portrait actions to arrange a time, move together, ask for access or change a relationship. Write your
              own words in Say. Talk alone won’t change those records. Exclusivity is a promise. Either person can break
              it.
            </p>
            <p>
              People shows what you’ve learned. REPAIR gives you administrative access to private records and
              corrections. Open Recover work there if a task needs attention.
            </p>
            <p>
              Sending a turn, generating images and requesting new background work can cost money through your
              connections.
            </p>
          </details>
          <AgentConnectionsControls connections={connections} disabled={busy} />
          {snapshot?.isFounded ? <VillageWritingSettings writing={writing} /> : null}

          {snapshot ? (
            <div className={`${ELEMENT_TAG}-field`}>
              <label
                className={`${ELEMENT_TAG}-row ${ELEMENT_TAG}-send-toggle`}
                htmlFor={`${ELEMENT_TAG}-send-on-enter`}
              >
                <input
                  autoComplete="off"
                  id={`${ELEMENT_TAG}-send-on-enter`}
                  type="checkbox"
                  checked={snapshot.settings.sendOnEnter === true}
                  disabled={busy}
                  onChange={(event) => void saveSendOnEnter(event.target.checked)}
                />
                <span>Send on Enter</span>
              </label>
              <label className={`${ELEMENT_TAG}-row ${ELEMENT_TAG}-send-toggle`}>
                <input
                  autoComplete="off"
                  type="checkbox"
                  checked={snapshot.settings.spontaneousEvents === true}
                  disabled={busy}
                  aria-describedby={`${ELEMENT_TAG}-spontaneous-events-cost`}
                  onChange={(event) => void saveSpontaneousEvents(event.target.checked)}
                />
                <span>Spontaneous events</span>
              </label>
              <p id={`${ELEMENT_TAG}-spontaneous-events-cost`} className={`${ELEMENT_TAG}-empty`}>
                An arrival can use one GM call. Trespassing can prompt a separate response even with arrivals off.
              </p>
            </div>
          ) : null}

          {snapshot ? (
            <div className={`${ELEMENT_TAG}-field`}>
              <label className={`${ELEMENT_TAG}-label`} htmlFor={`${ELEMENT_TAG}-consequence`}>
                Consequence
              </label>
              <select
                id={`${ELEMENT_TAG}-consequence`}
                value={snapshot.settings.narrativeConsequence ?? "gentle"}
                disabled={busy}
                onChange={(event) =>
                  void saveBackgroundPace(
                    snapshot.settings.backgroundPace,
                    event.target.value as import("../../../shared/contracts/village.js").VillageNarrativeConsequence,
                  )
                }
              >
                <option value="gentle">Gentle</option>
                <option value="moderate">Moderate</option>
                <option value="dramatic">Dramatic</option>
              </select>
            </div>
          ) : null}
        </>
      ) : (
        <>
          <div className={`${ELEMENT_TAG}-field`}>
            <span className={`${ELEMENT_TAG}-label`}>Start over</span>
            <p className={`${ELEMENT_TAG}-empty`}>
              Remove this Village, visits, checkpoints, keepsake art and local error details. You keep your connections
              and library. Recovery records and external backups can remain. You cannot undo this.
            </p>
            <div className={`${ELEMENT_TAG}-row`}>
              {resetArmed ? (
                <>
                  <button
                    type="button"
                    className={`${ELEMENT_TAG}-button ${ELEMENT_TAG}-danger`}
                    disabled={busy || writing.busy || connections.saving}
                    onClick={() => void startOver()}
                  >
                    Confirm start over
                  </button>
                  <button
                    type="button"
                    className={`${ELEMENT_TAG}-button`}
                    disabled={busy}
                    onClick={() => setResetArmed(false)}
                  >
                    Cancel
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className={`${ELEMENT_TAG}-button`}
                  disabled={busy || writing.busy || connections.saving || !snapshot}
                  onClick={() => setResetArmed(true)}
                >
                  Start over
                </button>
              )}
            </div>
          </div>
        </>
      )}
      {settingsError ? (
        <ErrorNotice action="settings" message={settingsError} className={`${ELEMENT_TAG}-error`} />
      ) : null}
    </section>
  );
}
