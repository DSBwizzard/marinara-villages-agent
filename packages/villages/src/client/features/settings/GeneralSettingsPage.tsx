import { ErrorNotice } from "../../shared/ErrorNotice.js";
import { useState } from "react";
import type { VillageBackgroundPace, VillageLife } from "../../../shared/contracts/village.js";
import {
  DEFAULT_VILLAGE_LIFE,
  villageLifeReviews,
  VILLAGE_ACTIVITY_POLICY,
} from "../../../shared/helpers/activity-policy.js";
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
          <details>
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
              corrections. Check Progress there if a task needs attention.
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
              <LifeControls
                key={JSON.stringify([snapshot.settings.villageLife, snapshot.settings.backgroundPace])}
                {...ports}
              />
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

function LifeControls({ snapshot, busy, saveBackgroundPace }: GeneralSettingsPagePorts) {
  const [life, edit] = useState<VillageLife>(snapshot?.settings.villageLife ?? DEFAULT_VILLAGE_LIFE);
  const [pace, setPace] = useState<VillageBackgroundPace>(snapshot?.settings.backgroundPace ?? "off");
  if (!snapshot) return null;
  const saved = snapshot.settings.villageLife;
  const active = snapshot.settings.backgroundPace !== "off";
  const valid =
    Number.isInteger(life.requestLimit) &&
    life.requestLimit >= 1 &&
    life.requestLimit <= 100 &&
    Number.isInteger(life.returnLimit) &&
    life.returnLimit >= 0 &&
    life.returnLimit <= 20;
  const changePace = (next: VillageBackgroundPace) => {
    if (next === "off" && active) {
      void saveBackgroundPace("off");
      return;
    }
    setPace(next);
  };
  return (
    <>
      <label className={ELEMENT_TAG + "-label"} htmlFor={ELEMENT_TAG + "-life-mode"}>
        Village Life
      </label>
      <select
        id={ELEMENT_TAG + "-life-mode"}
        disabled={busy}
        value={pace === "off" ? "off" : life.mode}
        onChange={(event) => {
          const next = event.target.value;
          if (next === "off") {
            changePace("off");
            return;
          }
          edit({ ...life, mode: next as VillageLife["mode"] });
          if (pace === "off") setPace("balanced");
        }}
      >
        <option value="off">Off</option>
        <option value="visible">While playing</option>
        <option value="return">While playing + Catch-up</option>
        <option value="continuous">Continuous</option>
      </select>
      <label className={ELEMENT_TAG + "-label"} htmlFor={ELEMENT_TAG + "-background-pace"}>
        Pace
      </label>
      <select
        id={ELEMENT_TAG + "-background-pace"}
        value={pace}
        disabled={busy}
        onChange={(event) => changePace(event.target.value as VillageBackgroundPace)}
      >
        {snapshot.settings.backgroundPaces.map((p) => (
          <option key={p} value={p}>
            {VILLAGE_ACTIVITY_POLICY[p].label}
          </option>
        ))}
      </select>
      <p role="status" className={ELEMENT_TAG + "-empty"}>
        {!active
          ? "Off. Schedules and commitments continue."
          : saved
            ? "Active " +
              (saved.mode === "continuous"
                ? "even with Villages closed"
                : saved.mode === "return"
                  ? "during play and catch-up"
                  : "during play") +
              ". Reserved " +
              (snapshot.settings.lifeRequests ?? 0) +
              " of " +
              saved.requestLimit +
              " requests in the past 24 real hours."
            : "This Village uses its original Pace limits until you apply Village Life."}
      </p>
      {pace !== "off" && (
        <>
          <label className={ELEMENT_TAG + "-label"}>
            Requests per 24 real hours
            <input
              autoComplete="off"
              type="number"
              min={1}
              max={100}
              disabled={busy}
              value={life.requestLimit || ""}
              onChange={(event) => edit({ ...life, requestLimit: Number(event.target.value) })}
            />
          </label>
          {life.mode !== "visible" && (
            <label className={ELEMENT_TAG + "-label"}>
              Requests per catch-up
              <input
                autoComplete="off"
                type="number"
                min={0}
                max={20}
                disabled={busy}
                value={life.returnLimit}
                onChange={(event) => edit({ ...life, returnLimit: Number(event.target.value) })}
              />
            </label>
          )}
          <p className={ELEMENT_TAG + "-empty"}>
            {life.mode === "continuous"
              ? "Continuous can spend while Marinara runs, even when you close Villages. "
              : "Villages starts reviews while you have it open. "}
            {life.mode !== "visible" && "After an hour away, catch-up considers the latest seven days. "}These limits
            include retries for automatic resident and world reviews. Up to{" "}
            {villageLifeReviews(pace, snapshot.villagers.length)} reviews each Village day with{" "}
            {snapshot.villagers.length} residents.
          </p>
          <button
            className={ELEMENT_TAG + "-button"}
            type="button"
            disabled={busy || !valid}
            onClick={() => void saveBackgroundPace(pace, undefined, life)}
          >
            Apply Village Life
          </button>
        </>
      )}
      <p className={ELEMENT_TAG + "-empty"}>
        Off stops new reviews immediately. Admitted work can finish. Weekly Agendas, pictures and spontaneous events
        have separate controls.
      </p>
    </>
  );
}
