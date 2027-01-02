import { useState } from "react";
import type { VillageBackgroundPace, VillageSnapshot } from "../../../shared/contracts/village.js";
import {
  DEFAULT_VILLAGE_LIFE,
  VILLAGE_ACTIVITY_POLICY,
  villageLifeReviews,
} from "../../../shared/helpers/activity-policy.js";
import { ELEMENT_TAG } from "../../shared/constants.js";
import { ErrorNotice } from "../../shared/ErrorNotice.js";
import type { GeneralSettingsPagePorts } from "./page-contracts.js";
import { SIMULATION_STYLES } from "./simulation-styles.js";

type Props = Pick<GeneralSettingsPagePorts, "busy" | "settingsError" | "saveBackgroundPace"> & {
  snapshot: VillageSnapshot;
};

export function SimulationSettingsPage({ snapshot, busy, saveBackgroundPace, settingsError }: Props) {
  const { backgroundPace: current, villageLife: saved } = snapshot.settings;
  const [pending, setPending] = useState<VillageBackgroundPace>();
  const pace = pending ?? current;
  async function choose(next: VillageBackgroundPace) {
    // Only a click can enable continuous activity on a legacy play-only save.
    if (busy || pending || (next === current && (next === "off" || saved?.mode === "continuous"))) return;
    setPending(next);
    try {
      await saveBackgroundPace(
        next,
        undefined,
        next === "off"
          ? undefined
          : {
              mode: "continuous",
              returnLimit: saved?.returnLimit ?? DEFAULT_VILLAGE_LIFE.returnLimit,
            },
      );
    } finally {
      setPending(undefined);
    }
  }
  return (
    <section className={`${ELEMENT_TAG}-panel ${ELEMENT_TAG}-menu-content`} role="main">
      <style>{SIMULATION_STYLES}</style>
      <div className={`${ELEMENT_TAG}-simulation-settings`}>
        <p className="sim-intro">
          Choose a pace to allow paid updates while Marinara runs. Each update can use one call and one paid retry.{" "}
          {saved?.returnLimit === 0 ? "Offline catch-up is disabled." : "Catch-up shares the daily limit."} Off keeps
          Agendas running. Agenda requests can still cost money.
          {current !== "off" && saved?.mode !== "continuous" && (
            <>
              {" "}
              Your current pace allows{" "}
              {saved
                ? villageLifeReviews(current, snapshot.villagers.length)
                : VILLAGE_ACTIVITY_POLICY[current]?.reviews}{" "}
              updates per day while playing. Choose a pace below to enable continuous activity.
            </>
          )}
        </p>
        <div className="sim-group" role="group" aria-labelledby={ELEMENT_TAG + "-activity"}>
          <h2 id={ELEMENT_TAG + "-activity"}>Activity</h2>
          <div className="sim-choices">
            {snapshot.settings.backgroundPaces.map((key) => {
              const count = villageLifeReviews(key, snapshot.villagers.length);
              return (
                <button
                  key={key}
                  type="button"
                  aria-pressed={key === pace}
                  disabled={busy}
                  onClick={() => void choose(key)}
                >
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
                    {key === "off" ? (
                      "Agendas Only"
                    ) : (
                      <>
                        {count} {count === 1 ? "update" : "updates"} <span className="sim-period">per day</span>
                      </>
                    )}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
        {settingsError && <ErrorNotice action="settings" message={settingsError} className={ELEMENT_TAG + "-error"} />}
      </div>
    </section>
  );
}
