import type { FastifyInstance } from "fastify";
import type { VillageTimeAdvance } from "../../../shared/contracts/clock.js";
import { fail } from "../../adapters/http/route-support.js";
import { observeVillageClock } from "../../adapters/time/clock-gate.js";
import { badRequest } from "../../domain/rules/errors.js";
import { buildVillageCatalog } from "../residents/resident-cards.js";
import { readVillageAuthority } from "./village-store.js";
import { buildVillageSnapshot } from "./snapshot.js";
import { reconcileVillage } from "./village.js";
import { villageNow } from "../../adapters/time/clock-gate.js";
import { sharedCharacterMemories } from "../../domain/rules/continuity-library.js";

export function registerSnapshotCatalogRoutes(engine: FastifyInstance) {
  const app = engine;
  app.get("/", async (_request, reply) => {
    try {
      return await buildVillageSnapshot();
    } catch (error) {
      return fail(reply, error, "village snapshot");
    }
  });
  app.get("/catalog", async (_request, reply) => {
    try {
      return { characters: await buildVillageCatalog() };
    } catch (error) {
      return fail(reply, error, "character catalog");
    }
  });
}
export function registerWorldMaintenanceRoutes(engine: FastifyInstance) {
  const app = engine;
  app.get<{ Querystring: { actionId?: string } }>("/clock", async (request, reply) => {
    try {
      const view = await observeVillageClock();
      if (!view || !request.query.actionId) return view;
      const state = await readVillageAuthority();
      if (JSON.stringify([state.seed, state.setupAt]) !== view.worldId) return await observeVillageClock();
      const receipt =
        state.clock?.advanceReceipts?.find((entry) => entry.actionId === request.query.actionId) ??
        (state.clock?.lastAdvance?.actionId === request.query.actionId ? state.clock.lastAdvance : undefined);
      return receipt ? { ...view, advanceReceipt: receipt } : view;
    } catch (error) {
      return fail(reply, error, "reading Village time");
    }
  });
  // Development control: remove this route and its UI before admitting active playtesters.
  app.post<{ Body: VillageTimeAdvance }>("/clock/advance", async (request, reply) => {
    try {
      if (!request.body || typeof request.body !== "object") throw badRequest("Choose a time advance.");
      return await reconcileVillage({ advanceTime: request.body });
    } catch (error) {
      return fail(reply, error, "advancing Village time");
    }
  });
  app.post<{ Body: { forceStory?: unknown; actionId?: unknown; expectedAttempt?: unknown } }>(
    "/reconcile",
    async (request, reply) => {
      try {
        if (request.body?.forceStory === true)
          throw badRequest("Force Village Update has been removed. Refresh the Village.");
        return await reconcileVillage();
      } catch (error) {
        return fail(reply, error, "writing down what has been happening");
      }
    },
  );
}
export function registerHistoryRoutes(app: FastifyInstance) {
  app.get<{ Params: { characterId: string } }>("/memories/shared/:characterId", async (request, reply) => {
    try {
      const state = await readVillageAuthority({ memories: true });
      return {
        entries: sharedCharacterMemories(
          state,
          request.params.characterId,
          villageNow(state.clock?.advanceMs ?? 0).toISOString(),
        ),
      };
    } catch (error) {
      return fail(reply, error, "reading shared Memories");
    }
  });
}
