import type { VillageSnapshot } from "../../../shared/contracts/village.js";

/** Inputs consumed by renderHousingRequestsPage; assembled by the shell. */
export type HousingRequestsPagePorts = {
  readonly housingVenueId?: string;
  readonly setHousingVenueId?: (id: string) => void;
  readonly openPlace?: (place: import("../../../shared/contracts/village.js").VillageVenue) => void;
  readonly busy: boolean;
  readonly completeResidenceMove: (entry: { characterId: string }) => Promise<void>;
  readonly decideResidenceMove: ReturnType<
    typeof import("./request-commands.js").useHousingRequestCommands
  >["decideResidenceMove"];
  readonly nameOfCharacter: (characterId: string | null) => string;
  readonly settingsError: string;
  readonly snapshot: VillageSnapshot;
};
