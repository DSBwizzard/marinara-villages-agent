import type { VillageSnapshot } from "../../../shared/contracts/village.js";
import { messageFrom, request } from "../../shared/api.js";
import { useVillageMutationLifetime } from "../../shared/mutation-lifetime.js";
import { useCallback } from "react";

/** Always mounted by the shell; the requests page supplies only explicit command inputs. */
export function useHousingRequestCommands(ports: {
  snapshot: VillageSnapshot | null;
  setBusy: React.Dispatch<React.SetStateAction<boolean>>;
  setSettingsError: React.Dispatch<React.SetStateAction<string>>;
  setSnapshot: React.Dispatch<React.SetStateAction<VillageSnapshot | null>>;
}) {
  const { setBusy, setSettingsError, setSnapshot } = ports;
  const lifetime = useVillageMutationLifetime(ports.snapshot?.isFounded, setBusy);
  const completeResidenceMove = useCallback(
    async (entry: { characterId: string }) => {
      const claim = lifetime.begin();
      if (!claim) return;
      setBusy(true);
      setSettingsError("");
      try {
        const next = await request<VillageSnapshot>("/residences/debug/complete-now", {
          method: "POST",
          body: JSON.stringify({ characterId: entry.characterId }),
        });
        if (lifetime.owns(claim)) setSnapshot(next);
      } catch (cause) {
        if (lifetime.owns(claim)) setSettingsError(messageFrom(cause, "The move could not be completed."));
      } finally {
        if (lifetime.finish(claim)) setBusy(false);
      }
    },
    [lifetime, setBusy, setSettingsError, setSnapshot],
  );
  const decideResidenceMove = useCallback(
    async (
      entry: { characterId: string; proposedVenueId: string; agreement?: { requestId: string; sleepZoneId: string } },
      approved: boolean | "review",
    ) => {
      const claim = lifetime.begin();
      if (!claim) return;
      setBusy(true);
      setSettingsError("");
      try {
        const next = await request<VillageSnapshot>(
          `/residences/${approved === "review" ? "proposals" : approved ? "approvals" : "denials"}`,
          {
            method: "POST",
            body: JSON.stringify({
              characterId: entry.characterId,
              expectedRequestId: entry.agreement?.requestId,
              venueId: entry.proposedVenueId,
              privateZoneId: entry.agreement?.sleepZoneId,
            }),
          },
        );
        if (lifetime.owns(claim)) setSnapshot(next);
      } catch (cause) {
        if (lifetime.owns(claim)) setSettingsError(messageFrom(cause, "The move request could not be decided."));
      } finally {
        if (lifetime.finish(claim)) setBusy(false);
      }
    },
    [lifetime, setBusy, setSettingsError, setSnapshot],
  );
  return { completeResidenceMove, decideResidenceMove };
}
