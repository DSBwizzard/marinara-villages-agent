import type { ReactNode } from "react";
import { VillageActivity } from "../shared/activity.js";
import type { useVillageController } from "./useVillageController.js";
import { ReturnCatchup } from "../features/background/ReturnCatchup.js";
import { LoreActivity } from "../shared/LoreActivity.js";
import { useMenuDaylight } from "../shared/useVillageLighting.js";
type FrameProps = { controller: ReturnType<typeof useVillageController>; children: ReactNode };
export function VillagesFrame({ controller, children }: FrameProps) {
  const daylight = useMenuDaylight(controller.snapshot);
  return (
    <VillageActivity
      value={{
        visible: controller.visible,
        worldScope: controller.snapshot?.worldScope,
        backgroundRevision: JSON.stringify(
          controller.snapshot?.backgroundWork?.map(({ id, status, attempt, updatedAt }) => [
            id,
            status,
            attempt,
            updatedAt,
          ]) ?? [],
        ),
      }}
    >
      <div className="villages-frame" style={{ position: "relative", height: "100%" }}>
        <ReturnCatchup
          key={controller.snapshot?.worldScope ?? ""}
          enabled={controller.visible && !!controller.snapshot?.isFounded && controller.screen !== "preparing"}
          returnCheck={controller.returnCheck}
          pendingOnSnapshot={controller.snapshot?.todayAgendasPending === true}
          onSettled={controller.loadSnapshot}
          mobile={controller.mobile}
          daylight={daylight}
          compactMap={
            controller.mobile &&
            controller.screen === "home" &&
            (!!controller.room || controller.sceneRestoration.status === "ready") &&
            controller.exploreSheet?.tab !== "places" &&
            !controller.mailboxOpen
          }
          venue={controller.screen === "venue" && !controller.mailboxOpen}
          destination={JSON.stringify([
            controller.screen,
            controller.menuPage,
            controller.mailboxOpen,
            controller.sceneRestoration.status,
            controller.exploreSheet?.tab,
            controller.venueId,
            controller.venueSection,
          ])}
        >
          <LoreActivity
            key={controller.snapshot?.worldScope ?? ""}
            enabled={controller.snapshot?.settings.lorebookChipsEnabled !== false}
            daylight={daylight}
          >
            <VillageContent key={controller.snapshot?.worldScope ?? ""}>{children}</VillageContent>
          </LoreActivity>
        </ReturnCatchup>
      </div>
    </VillageActivity>
  );
}

function VillageContent({ children }: { children: ReactNode }) {
  return (
    <div style={{ height: "100%", minHeight: 0, display: "flex", flexDirection: "column" }}>
      <div style={{ flex: 1, minHeight: 0, overflow: "auto" }}>{children}</div>
    </div>
  );
}
