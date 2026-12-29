import type { VillageRoutes } from "../../adapters/http/routes.js";
import { fail, readPlaceId, readVenueId } from "../../adapters/http/route-support.js";
import { mutateVillageState } from "../world/village-store.js";
import { savePlaceProject } from "../../domain/rules/place-project.js";
import { villageNow } from "../../adapters/time/clock-gate.js";
import { retryPrivateSpaces } from "../../jobs/private-space-preparation.js";
import { buildVillageSnapshot } from "../world/snapshot.js";
import {
  changeVenueAccess,
  deleteVillageVenue,
  previewVillageVenueDeletion,
  updateVillageVenue,
  renameVillageZone,
  updateVenueZoneLayout,
} from "./services.js";

export function registerVenueAccessRoutes(engine: VillageRoutes) {
  const app = engine;
  app.put<{ Params: { venueId: string }; Body: unknown }>("/venues/:venueId/project", async (request, reply) => {
    try {
      const id = readVenueId(request.params.venueId);
      let saved: ReturnType<typeof savePlaceProject> | undefined;
      await mutateVillageState((state) => {
        saved = savePlaceProject(state, id, request.body, villageNow(state.clock?.advanceMs ?? 0).toISOString());
      });
      return saved;
    } catch (error) {
      return fail(reply, error, "saving your project");
    }
  });
  app.put<{ Params: { venueId: string }; Body: unknown }>("/venues/:venueId/layout", async (request, reply) => {
    try {
      return await updateVenueZoneLayout(readPlaceId(request.params.venueId), request.body);
    } catch (error) {
      return fail(reply, error, "editing the Zone layout");
    }
  });
  app.post<{ Body?: { touchesRetryToken?: string } }>("/private-spaces/retry", async (request, reply) => {
    try {
      const token = request.body?.touchesRetryToken;
      await retryPrivateSpaces(typeof token === "string" && token ? token : undefined);
      return await buildVillageSnapshot();
    } catch (error) {
      return fail(reply, error, "preparing private spaces");
    }
  });
  app.post<{ Params: { venueId: string }; Body: unknown }>("/venues/:venueId/access", async (request, reply) => {
    try {
      return await changeVenueAccess(readPlaceId(request.params.venueId), request.body);
    } catch (error) {
      return fail(reply, error, "changing access");
    }
  });
  app.put<{ Params: { venueId: string; zoneId: string }; Body: unknown }>(
    "/venues/:venueId/zones/:zoneId/name",
    async (request, reply) => {
      try {
        return await renameVillageZone(
          readPlaceId(request.params.venueId),
          readPlaceId(request.params.zoneId),
          request.body,
        );
      } catch (error) {
        return fail(reply, error, "editing a zone");
      }
    },
  );
}
export function registerVenueManagementRoutes(engine: VillageRoutes) {
  const app = engine;

  app.put<{ Params: { venueId: string }; Body: unknown }>("/locations/venue/:venueId", async (request, reply) => {
    try {
      return await updateVillageVenue(readVenueId(request.params.venueId), request.body);
    } catch (error) {
      return fail(reply, error, "updating a place");
    }
  });
  app.get<{ Params: { venueId: string } }>("/locations/venue/:venueId/dependencies", async (request, reply) => {
    try {
      return await previewVillageVenueDeletion(readVenueId(request.params.venueId));
    } catch (error) {
      return fail(reply, error, "checking place dependencies");
    }
  });
  app.delete<{ Params: { venueId: string }; Body: { confirmed?: unknown } }>(
    "/locations/venue/:venueId",
    async (request, reply) => {
      try {
        return await deleteVillageVenue(readVenueId(request.params.venueId), request.body?.confirmed === true);
      } catch (error) {
        return fail(reply, error, "deleting a place");
      }
    },
  );
}
