import { ArrivalHistory } from "../shared/StartingHistoryPreparation.js";
import { useVillageActivity } from "../shared/activity.js";
import { ErrorNotice } from "../shared/ErrorNotice.js";
import { useConfirmation } from "../shared/confirmation.js";
import { useCallback, useState } from "react";
import { renderProgressDebugPage } from "../features/background/ProgressDebugPage.js";
import { ReturnCatchupDebug } from "../features/background/ReturnCatchupDebug.js";
import { AvatarFace } from "../features/residents/ResidentPanels.js";
import { RepairPage } from "../features/repair/RepairPage.js";
import { renderGeneralSettingsPage } from "../features/settings/GeneralSettingsPage.js";
import type { LocalDraftStatus, ReportLocalDraftStatus } from "../features/settings/local-draft-status.js";
import { VillagesRuntimeDebug } from "../features/settings/RuntimeDebug.js";
import { SimulationSettingsPage } from "../features/settings/SimulationSettingsPage.js";
import { VillageTimeControl } from "../features/settings/TimeControl.js";
import { renderVillageSettingsPage } from "../features/settings/VillageSettingsPage.js";
import { ELEMENT_TAG } from "../shared/constants.js";
import type { MenuPage } from "../shared/types.js";
import { WorkspaceShell } from "../shared/WorkspaceShell.js";
import { StorybookHeading } from "../shared/StorybookHeading.js";
import type { MenuScreenController } from "./menu-contracts.js";
import { MENU_PAGE_TITLES } from "./navigation.js";

export function MenuScreen({ controller, onExitMenu }: { controller: MenuScreenController; onExitMenu(): void }) {
  const { viewing } = useVillageActivity();
  const confirmVillages = useConfirmation(controller.menuPage);
  const {
    connections,
    busy,
    debugDiscardEnabled,
    error,
    loreTokenBudgetDraft,
    lorebookDraft,
    lorebooks,
    lorebooksError,
    menuPage,
    menuSection,
    mobile,
    openMenu: rawOpenMenu,
    preparationProblem,
    progressDebug,
    resetArmed,
    retryPreparation,
    room,
    scenerySettings,
    spriteVisualSettings,
    saveSendOnEnter,
    saveSpontaneousEvents,
    saveSettings,
    saveBackgroundPace,
    sceneryStyle,
    sceneryStyleProfileId,
    screen,
    setLoreTokenBudgetDraft,
    setLorebookDraft,
    loadProgressDebug,
    setResetArmed,
    setSceneryStyle,
    setSceneryStyleProfileId,
    setSnapshot,
    settingsError,
    snapshot,
    startOver,
  } = controller;
  const [localDrafts, setLocalDrafts] = useState<
    Partial<Record<Parameters<ReportLocalDraftStatus>[0], NonNullable<LocalDraftStatus>>>
  >({});
  const reportLocalDraftStatus = useCallback<ReportLocalDraftStatus>((key, status) => {
    setLocalDrafts((current) => {
      if (!status && !current[key]) return current;
      if (status && current[key]?.dirty === status.dirty && current[key]?.busy === status.busy) return current;
      const next = { ...current };
      if (status) next[key] = status;
      else delete next[key];
      return next;
    });
  }, []);
  const pendingDrafts = Object.values(localDrafts);
  const navigationBusy = pendingDrafts.some((entry) => entry.busy);
  const canLeave = async () =>
    !navigationBusy &&
    (!pendingDrafts.some((entry) => entry.dirty) || (await confirmVillages("Leave with unsaved changes?")));

  if (screen === "menu" && menuPage === "repair") {
    return (
      <RepairPage
        controller={controller.repairController}
        arrivalHistory={snapshot?.arrivalHistory ? <ArrivalHistory snapshot={snapshot} onChange={setSnapshot} /> : null}
        preparation={snapshot?.foundingPreparation}
        preparationProblem={preparationProblem}
        onRetryPreparation={retryPreparation}
        jobs={snapshot?.backgroundWork}
        onRetryWork={controller.retryWork}
        artwork={{
          drawPlaceImage: controller.drawPlaceImage,
          keepPlaceImage: controller.keepPlaceImage,
          dropPlaceImage: controller.dropPlaceImage,
          placeBusyId: controller.placeBusyId,
          problem:
            controller.placeProblem?.id === controller.repairController.selected?.artwork?.locationId
              ? controller.placeProblem?.text
              : undefined,
        }}
        onCharacterTools={(id) => controller.openPerson({ actorId: id, section: "tools", returnTo: "menu" })}
        onBack={onExitMenu}
        inScene={!!room && room.status !== "closed"}
      />
    );
  }

  if (screen === "menu") {
    const selected = menuPage === "index" ? "general" : menuPage;
    // Private event details and simulation controls must leave the desk with Debug.
    if (selected === "progress" && viewing === false) return null;
    if (selected === "progress" && snapshot)
      return (
        <VillageTimeControl
          snapshot={snapshot}
          onAdvanced={setSnapshot}
          navigation={{
            back: () => rawOpenMenu("general"),
            portrait: (id, name) => <AvatarFace portrait={controller.portraits[id]} name={name} className="wp-face" />,
            repair: (person, relationships, memoryId) => {
              rawOpenMenu("repair");
              if (person)
                void controller.repairController.choosePerson(
                  person,
                  relationships ? "relationships" : "memories",
                  memoryId ? JSON.stringify(["memory", memoryId]) : undefined,
                );
              else void controller.repairController.chooseTopic("world", "", "circumstances");
            },
          }}
          runtime={<VillagesRuntimeDebug />}
          catchup={<ReturnCatchupDebug snapshot={snapshot} />}
          tools={
            <>
              {debugDiscardEnabled ? renderProgressDebugPage({ error, progressDebug, loadProgressDebug }) : null}
              {settingsError ? (
                <ErrorNotice action="settings" message={settingsError} className={ELEMENT_TAG + "-error"} />
              ) : null}
            </>
          }
        />
      );
    const sections: { page: MenuPage; label: string }[] = [
      { page: "general", label: "General Preferences" },
      { page: "simulation", label: "Simulation" },
      { page: "village", label: "World Configuration" },
      { page: "visual", label: "Visual Settings" },
      { page: "advanced", label: "Advanced" },
      { page: "repair", label: "REPAIR" },
      { page: "progress", label: "Debug" },
    ];
    const chooseSection = async (page: MenuPage) => {
      if (page === selected) return true;
      if (!(await canLeave())) return false;
      rawOpenMenu(page);
      return true;
    };
    const sidebar = (
      <>
        <StorybookHeading as="h2">Settings</StorybookHeading>
        <nav className={ELEMENT_TAG + "-workspace-sections"} aria-label="Settings sections">
          {sections.map(({ page, label }) => (
            <button
              key={page}
              type="button"
              disabled={navigationBusy || (!snapshot && !["general", "advanced", "repair"].includes(page))}
              aria-current={selected === page ? "page" : undefined}
              onClick={() => chooseSection(page)}
            >
              {label}
            </button>
          ))}
        </nav>
        <label className={ELEMENT_TAG + "-workspace-section-picker"}>
          <span className={ELEMENT_TAG + "-sr-only"}>Section</span>
          <select
            value={selected}
            disabled={navigationBusy}
            onChange={(event) => {
              const picker = event.currentTarget;
              const next = picker.value as MenuPage;
              picker.value = selected;
              void chooseSection(next);
            }}
          >
            {sections.map(({ page, label }) => (
              <option key={page} value={page} disabled={!snapshot && !["general", "advanced", "repair"].includes(page)}>
                {label}
              </option>
            ))}
          </select>
        </label>
      </>
    );
    return (
      <WorkspaceShell sidebar={sidebar} beforeLeave={canLeave} disabled={navigationBusy}>
        <div
          className={`${ELEMENT_TAG}-root ${ELEMENT_TAG}-sectioned-menu`}
          data-section={menuSection}
          data-page={selected}
          data-mobile={mobile}
        >
          <header className={`${ELEMENT_TAG}-header`}>
            <div>
              <h1 className={`${ELEMENT_TAG}-title`}>{MENU_PAGE_TITLES[menuPage]}</h1>
            </div>
            {error ? <ErrorNotice action="open" message={error} className={`${ELEMENT_TAG}-error`} /> : null}
          </header>

          {!snapshot && !["index", "general", "advanced"].includes(menuPage) ? (
            <section className={`${ELEMENT_TAG}-panel ${ELEMENT_TAG}-menu-content`} role="main">
              {error
                ? "The village could not be loaded. Return to the village and try again."
                : "Loading village menu…"}
            </section>
          ) : menuPage === "simulation" && snapshot ? (
            <SimulationSettingsPage
              snapshot={snapshot}
              busy={busy}
              settingsError={settingsError}
              saveBackgroundPace={saveBackgroundPace}
            />
          ) : ["index", "general", "advanced"].includes(menuPage) ? (
            renderGeneralSettingsPage({
              connections,
              category: menuPage === "advanced" ? "advanced" : "general",
              writing: controller.writing,
              busy: busy || navigationBusy,
              resetArmed,
              saveSendOnEnter,
              saveSpontaneousEvents,
              saveBackgroundPace,
              setResetArmed,
              settingsError,
              snapshot,
              startOver,
            })
          ) : ["village", "visual"].includes(menuPage) ? (
            renderVillageSettingsPage({
              category: menuPage === "visual" ? "visual" : "world",
              reportLocalDraftStatus,
              setSnapshot,
              busy: busy || navigationBusy,
              loreTokenBudgetDraft,
              lorebookDraft,
              lorebooks,
              lorebooksError,
              mobile,
              scenerySettings,
              spriteVisualSettings,
              saveSettings,
              sceneryStyle,
              sceneryStyleProfileId,
              setLoreTokenBudgetDraft,
              setLorebookDraft,
              setSceneryStyle,
              setSceneryStyleProfileId,
              settingsError,
              snapshot,
            })
          ) : null}
        </div>
      </WorkspaceShell>
    );
  }
  return null;
}
