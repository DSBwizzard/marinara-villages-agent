import type { VillageState } from "../../domain/models/world.js";
import { conflict } from "../../domain/rules/errors.js";
import { villageWorldScope } from "../../domain/rules/village-identity.js";
import { settleVisitorTrip, visitorTripNeedsSettlement } from "../../domain/rules/visitors.js";
import type { mutateVillageState } from "./village-store.js";

function returnOwnsArrival(state: VillageState, at: Date): boolean {
  const { batch, capture, deferredCapture, deferredReturnAt, deferredCaptureDamaged } = state.returnCatchup ?? {};
  const pending = batch && !["completed", "cancelled"].includes(batch.status);
  const departure = pending ? !deferredReturnAt && deferredCapture?.at : batch?.from !== capture?.at && capture?.at;
  return !!deferredCaptureDamaged || (!!departure && at.getTime() - Date.parse(departure) >= 60 * 60_000);
}

export function settleTripsForAttendance(state: VillageState, at: Date, mutate: typeof mutateVillageState) {
  if (returnOwnsArrival(state, at) || !visitorTripNeedsSettlement(state, at)) return state;
  const scope = villageWorldScope(state);
  return mutate(
    (current) => {
      if (villageWorldScope(current) !== scope || current.clock?.revision !== state.clock?.revision)
        throw conflict("The Village clock changed. Refresh the Village.", "CLOCK_CHANGED");
      if (!returnOwnsArrival(current, at)) settleVisitorTrip(current, at);
    },
    { memories: true },
  );
}
