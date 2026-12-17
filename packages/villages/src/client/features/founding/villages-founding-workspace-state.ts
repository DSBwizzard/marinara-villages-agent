import type { VillageVenue } from "../../../shared/contracts/village.js";
import type { FoundingSetting } from "../../../shared/contracts/founding.js";
import { foundingHomeMembers, foundingSleepZones } from "./founding-homes.js";
import type { InactiveFoundingZones } from "./founding-template.js";

export type FoundingWorkspaceState = {
  venueBrief?: string;
  addVenueBrief?: string;
  venueBriefs?: Record<string, string>;
  venueReview?: {
    baseline: string;
    venues: VillageVenue[];
    sourceKey?: string;
    replaceAll?: boolean;
    artworkDiagnostic?: import("../../../shared/contracts/support-diagnostic.js").SupportDiagnostic;
  };
  lore?: import("../../../shared/contracts/lore.js").LoreUse[];
  mapLore?: import("../../../shared/contracts/lore.js").LoreUse[];
  settingBrief?: string;
  settingBeat?: "welcome" | "world-overview" | "world" | "lorebooks" | "village-overview" | "village";
  settingIntroPending?: true | "connections";
  settingWorldBrief?: string;
  settingDraft?: Partial<FoundingSetting>;
  settingEditorOpen?: boolean;
  mobileMenu?: "people" | "maps" | "venues" | "review";
  settingProblem?: string;
  unusedHomes?: VillageVenue[];
  suggestionRequest?: {
    id: string;
    sourceKey: string;
    quickStart: boolean;
    plan?: boolean;
    separateHomes?: boolean;
    sourceVenues?: string;
    venueId?: string;
    addVenue?: true;
    sourceInputs?: string;
    fullVenue?: boolean;
    draftEntranceImage?: boolean;
    draftSetting?: boolean;
    settingReplacement?: FoundingSetting;
    failure?: string;
    failureCode?: string;
  };

  view: "map" | "details";
  paused: boolean;
  sections: Record<string, "venue" | "zones">;
  zones: Record<string, string>;
  inactive: Record<string, InactiveFoundingZones>;
};
export const emptyFoundingWorkspace = (): FoundingWorkspaceState => ({
  view: "map",
  paused: false,
  sections: {},
  zones: {},
  inactive: {},
});
export type FoundingIssue = {
  venueId: string;
  zoneId?: string;
  field:
    | "placement"
    | "name"
    | "form"
    | "description"
    | "layout"
    | "assignment"
    | "zone-name"
    | "zone-purpose"
    | "zone-appearance"
    | "controller"
    | "sleep";
  message: string;
};
/** The existing founding requirements, collected rather than stopping at the first field. */
export function foundingVenueIssues(venues: readonly VillageVenue[], existing = false): FoundingIssue[] {
  return venues.flatMap((venue) => {
    const issues: FoundingIssue[] = [];
    const add = (field: FoundingIssue["field"], message: string, zoneId?: string) =>
      issues.push({ venueId: venue.id, field, message, ...(zoneId ? { zoneId } : {}) });
    if (!existing && (venue.presentation.x === null || venue.presentation.y === null))
      add("placement", "Place this Venue on the map.");
    if (!venue.name.trim()) add("name", "Add a Venue name.");
    if (!venue.form?.trim()) add("form", "Describe what this place looks like.");
    if (!venue.description.trim()) add("description", "Describe the Exterior.", "exterior");
    if (!existing && !venue.spaces?.length && !venue.privateSpaces?.length)
      add("layout", "Add at least one Zone besides Entrance.");
    else if (!existing && venue.layoutVersion === 1 && !venue.layout) add("layout", "Choose the Venue’s Zones.");
    if (
      (venue.residentIds ?? []).some((id) =>
        venues.some((row) => row.id !== venue.id && row.residentIds?.includes(id)),
      ) ||
      (venue.occupancy.playerHome && venues.some((row) => row.id !== venue.id && row.occupancy.playerHome))
    )
      add("assignment", "Assign this resident to only one home.");
    for (const zone of [...(venue.spaces ?? []), ...(venue.privateSpaces ?? [])]) {
      const privateZone = venue.privateSpaces?.some((row) => row.id === zone.id);
      if (!existing || zone.access || privateZone) {
        if (!zone.name?.trim()) add("zone-name", "Give the Zone a name.", zone.id);
        if (!zone.purpose?.trim()) add("zone-purpose", "Describe what the Zone is used for.", zone.id);
      }
      if ((!existing || !privateZone) && !zone.description.trim())
        add("zone-appearance", "Describe the Zone appearance.", zone.id);
      if (privateZone && !zone.access && !zone.ownerId && !zone.controllerIds?.length)
        add("controller", "Choose a controller for this Zone.", zone.id);
    }
    if (!existing && venue.destinations)
      for (const actor of foundingHomeMembers(venue)) {
        const sleep = venue.destinations?.[actor]?.sleep;
        if (!foundingSleepZones(venue, actor).some((zone) => zone.id === sleep))
          add("sleep", `Choose an accessible sleeping Zone in ${venue.name || "this Venue"}.`, sleep);
      }
    return issues;
  });
}
