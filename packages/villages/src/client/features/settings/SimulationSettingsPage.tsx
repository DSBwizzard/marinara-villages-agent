import { useEffect, useLayoutEffect, useState } from "react";
import type { VillageBackgroundPace, VillageSnapshot } from "../../../shared/contracts/village.js";
import {
  DEFAULT_VILLAGE_LIFE,
  VILLAGE_ACTIVITY_POLICY,
  villageLifeReviews,
} from "../../../shared/helpers/activity-policy.js";
import { ELEMENT_TAG } from "../../shared/constants.js";
import { ErrorNotice } from "../../shared/ErrorNotice.js";
import type { ReportLocalDraftStatus } from "./local-draft-status.js";
import type { GeneralSettingsPagePorts } from "./page-contracts.js";
import { SIMULATION_STYLES } from "./simulation-styles.js";

type Props = Pick<GeneralSettingsPagePorts, "busy" | "settingsError" | "saveBackgroundPace"> & {
  snapshot: VillageSnapshot;
  reportLocalDraftStatus: ReportLocalDraftStatus;
};

export function SimulationSettingsPage({
  snapshot,
  busy,
  saveBackgroundPace,
  settingsError,
  reportLocalDraftStatus,
}: Props) {
  const { backgroundPace: current, villageLife: saved, lifeRequests = 0 } = snapshot.settings;
  const limit = saved?.requestLimit ?? DEFAULT_VILLAGE_LIFE.requestLimit;
  const [pace, setPace] = useState(current);
  const [requests, setRequests] = useState(String(limit));
  const maximum = Number(requests);
  const valid = Number.isSafeInteger(maximum) && maximum >= 1 && maximum <= 100;
  const agendasOnly = pace === "off";
  // A previous play-only preference must never become permission for unattended reviews on load.
  const legacy = current !== "off" && saved?.mode !== "continuous";
  const dirty = pace !== current || maximum !== limit;
  const applying = !agendasOnly && (dirty || legacy);
  useLayoutEffect(() => {
    reportLocalDraftStatus("simulation", { dirty, busy });
  }, [reportLocalDraftStatus, dirty, busy]);
  useEffect(() => () => reportLocalDraftStatus("simulation", null), [reportLocalDraftStatus]);

  function choose(next: VillageBackgroundPace) {
    if (next === "off") {
      if (current !== "off") {
        void saveBackgroundPace("off");
        return;
      }
      setRequests(String(limit));
    }
    setPace(next);
  }
  function apply() {
    if (!applying || !valid) return;
    void saveBackgroundPace(pace, undefined, {
      mode: "continuous",
      requestLimit: maximum,
      returnLimit: saved?.returnLimit ?? DEFAULT_VILLAGE_LIFE.returnLimit,
    });
  }
  const shownLimit = valid ? maximum : limit;
  return (
    <section className={`${ELEMENT_TAG}-panel ${ELEMENT_TAG}-menu-content`} role="main">
      <style>{SIMULATION_STYLES}</style>
      <div className={`${ELEMENT_TAG}-simulation-settings`}>
        <p className="sim-intro">
          {agendasOnly ? (
            "Villages generates weekly Agendas with AI while Marinara runs."
          ) : saved?.returnLimit === 0 ? (
            "Villagers make plans and meet while Marinara runs. This Village has automatic catch-up disabled."
          ) : (
            <>
              <span>
                Villagers make plans, meet and pursue Wishes while Marinara runs. After time offline, Villages catches
                up automatically.
              </span>
              <span>
                Villagers make plans and meet while Marinara runs. Villages catches up when Marinara restarts.
              </span>
            </>
          )}
        </p>
        <div className="sim-group" role="group" aria-labelledby={ELEMENT_TAG + "-activity"}>
          <h2 id={ELEMENT_TAG + "-activity"}>Activity</h2>
          <div className="sim-choices">
            {snapshot.settings.backgroundPaces.map((key) => {
              const count = villageLifeReviews(key, snapshot.villagers.length);
              return (
                <button key={key} type="button" aria-pressed={key === pace} disabled={busy} onClick={() => choose(key)}>
                  <strong>
                    {key === pace && (
                      <svg
                        viewBox="0 0 24 24"
                        aria-hidden="true"
                        width="18"
                        height="18"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <path d="m4 12 5 5L20 6" />
                      </svg>
                    )}
                    {VILLAGE_ACTIVITY_POLICY[key].label}
                  </strong>
                  <span>
                    {count} {count === 1 ? "review" : "reviews"} <span className="sim-period">per day</span>
                  </span>
                </button>
              );
            })}
          </div>
        </div>
        {agendasOnly ? (
          <p className="sim-card" role="status">
            <strong>No new reviews.</strong> Schedules and commitments continue. Requests in progress can finish.
          </p>
        ) : (
          <>
            <div className="sim-group sim-row">
              <label htmlFor={ELEMENT_TAG + "-simulation-limit"}>
                <strong>Spending limit</strong>
                <span>AI requests per 24 real hours</span>
              </label>
              <input
                type="number"
                id={ELEMENT_TAG + "-simulation-limit"}
                value={requests}
                autoComplete="off"
                disabled={busy}
                min={1}
                max={100}
                required
                aria-invalid={!valid}
                onChange={(e) => setRequests(e.target.value)}
              />
            </div>
            {!valid && <p role="alert">Enter a whole number from 1 to 100.</p>}
            <div className="sim-card" role="status">
              <div className="sim-row">
                <strong>{applying ? "After you apply" : "Last 24 hours"}</strong>
                <span>
                  <b>
                    {lifeRequests} of {shownLimit}
                  </b>{" "}
                  requests used
                </span>
              </div>
              <div className="sim-meter" aria-hidden="true">
                <div style={{ width: Math.min(100, (lifeRequests / shownLimit) * 100) + "%" }} />
              </div>
            </div>
            {applying && (
              <div className="sim-row sim-actions">
                <span>
                  {legacy ? (
                    "Apply to allow reviews while Villages is closed."
                  ) : (
                    <>
                      Currently <b>{VILLAGE_ACTIVITY_POLICY[current].label}</b>
                    </>
                  )}
                </span>
                <button type="button" disabled={busy || !valid} onClick={apply}>
                  Apply changes
                </button>
              </div>
            )}
          </>
        )}
        {settingsError && <ErrorNotice action="settings" message={settingsError} className={ELEMENT_TAG + "-error"} />}
      </div>
    </section>
  );
}
