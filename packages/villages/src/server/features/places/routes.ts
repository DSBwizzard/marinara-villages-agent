import type { VillageRoutes } from "../../adapters/http/routes.js";
import { fail, readPlaceId } from "../../adapters/http/route-support.js";
import { buildVillageSnapshot } from "../world/snapshot.js";
import { listPlaces, readPlace, generatePlace, admitPlace } from "./services.js";

export function registerPlaceRoutes(app: VillageRoutes) {
  app.post<{ Params: { id: string }; Body: unknown }>("/places/:id/admit", async (request, reply) => {
    try {
      await admitPlace(readPlaceId(request.params.id), request.body);
      return await buildVillageSnapshot();
    } catch (error) {
      return fail(reply, error, "adding a Venue");
    }
  });
  app.get<{ Querystring: Record<string, unknown> }>("/places", async (request, reply) => {
    try {
      return await listPlaces(request.query);
    } catch (error) {
      return fail(reply, error, "reading Places");
    }
  });
  app.post<{ Body: unknown }>("/places/explore", async (request, reply) => {
    try {
      return await generatePlace(request.body);
    } catch (error) {
      return fail(reply, error, "exploring");
    }
  });
  app.get<{ Params: { id: string } }>("/places/:id", async (request, reply) => {
    try {
      return await readPlace(readPlaceId(request.params.id));
    } catch (error) {
      return fail(reply, error, "reading a Place");
    }
  });
}
