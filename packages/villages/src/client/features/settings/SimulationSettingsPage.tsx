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
  const { backgroundPace: current, villageLife: saved } = snapshot.settings;
  const [pace, setPace] = useState(current);
  const agendasOnly = pace === "off";
  // A previous play-only preference must never become permission for unattended reviews on load.
  const legacy = current !== "off" && saved?.mode !== "continuous";
  const dirty = pace !== current;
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
    }
    setPace(next);
  }
  function apply() {
    if (!applying) return;
    void saveBackgroundPace(pace, undefined, {
      mode: "continuous",
      returnLimit: saved?.returnLimit ?? DEFAULT_VILLAGE_LIFE.returnLimit,
    });
  }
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
                    {count} {count === 1 ? "request" : "requests"} <span className="sim-period">per day</span>
                  </span>
                </button>
              );
            })}
          </div>
        </div>
        {agendasOnly ? (
          <p className="sim-card" role="status">
            <strong>Agendas only.</strong> Schedules and commitments continue. Requests in progress can finish.
          </p>
        ) : (
          <>
            <p className="sim-card" role="status">
              Retries and catch-up count toward the daily total. Weekly Agendas use separate AI requests.
            </p>
            {applying && (
              <div className="sim-row sim-actions">
                <span>
                  {legacy ? (
                    <>
                      Apply to allow activity while Villages is closed.
                      {!saved &&
                        " Current maximum while playing is " +
                          VILLAGE_ACTIVITY_POLICY[current].reviews +
                          " requests per day."}
                    </>
                  ) : (
                    <>
                      Currently <b>{VILLAGE_ACTIVITY_POLICY[current].label}</b>
                    </>
                  )}
                </span>
                <button type="button" disabled={busy} onClick={apply}>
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
