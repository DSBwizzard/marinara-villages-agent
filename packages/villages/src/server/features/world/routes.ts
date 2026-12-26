import type { VillageRoutes } from "../../adapters/http/routes.js";
import type { VillageClockRevision, VillageTimeAdvance } from "../../../shared/contracts/clock.js";
import { fail } from "../../adapters/http/route-support.js";
import { observeVillageClock } from "../../adapters/time/clock-gate.js";
import { badRequest } from "../../domain/rules/errors.js";
import { buildVillageCatalog } from "../residents/resident-cards.js";
import { readVillageAuthority } from "./village-store.js";
import { buildVillageSnapshot } from "./snapshot.js";
import {
  buildVillageMemories,
  correctMemory,
  forgetMemory,
  readVillageMemoryEvidence,
  reconcileVillage,
} from "./village.js";

export function registerSnapshotCatalogRoutes(engine: VillageRoutes) {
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
export function registerWorldMaintenanceRoutes(engine: VillageRoutes, advanceReturnCatchup: () => Promise<void>) {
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
  app.post<{ Body: VillageTimeAdvance; Querystring: { simulate?: string } }>(
    "/clock/advance",
    async (request, reply) => {
      try {
        if (!request.body || typeof request.body !== "object") throw badRequest("Choose a time advance.");
        if ((request.query?.simulate === "1") !== (request.body.simulation !== undefined))
          throw badRequest("Refresh Debug and choose a simulation.");
        const snapshot = await reconcileVillage({ advanceTime: request.body });
        // Start a simulated absence even when the hidden return panel stops polling.
        if (request.body.simulation?.steps === 1 && snapshot.clock?.lastAdvanceActionId === request.body.actionId)
          await advanceReturnCatchup();
        return snapshot;
      } catch (error) {
        return fail(reply, error, "advancing Village time");
      }
    },
  );
  app.post<{ Body: VillageClockRevision }>("/clock/realtime", async (request, reply) => {
    try {
      if (!request.body || typeof request.body !== "object") throw badRequest("Refresh the Village clock first.");
      return await reconcileVillage({ realTime: request.body });
    } catch (error) {
      return fail(reply, error, "returning the Village clock to real time");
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
type MemoryQuery = { characterId?: string; query?: string; limit?: string; afterId?: string; revision?: string };
function memoryQuery(query: MemoryQuery) {
  return {
    characterId: query.characterId,
    query: query.query,
    ...(query.limit ? { limit: Number(query.limit) } : {}),
    ...(query.afterId ? { cursor: { revision: Number(query.revision), afterId: query.afterId } } : {}),
  };
}
export function registerHistoryRoutes(app: VillageRoutes) {
  app.get<{ Querystring: MemoryQuery }>("/memories", async (request, reply) => {
    try {
      return await buildVillageMemories(memoryQuery(request.query));
    } catch (error) {
      return fail(reply, error, "reading Memories");
    }
  });
  app.get<{ Querystring: MemoryQuery }>("/memories/inspect", async (request, reply) => {
    try {
      return await buildVillageMemories({ ...memoryQuery(request.query), inspection: true });
    } catch (error) {
      return fail(reply, error, "inspecting Memories");
    }
  });
  app.get<{ Params: { id: string } }>("/memories/:id/evidence", async (request, reply) => {
    try {
      return await readVillageMemoryEvidence(request.params.id);
    } catch (error) {
      return fail(reply, error, "reading memory evidence");
    }
  });
  app.get<{ Params: { id: string }; Querystring: { characterId?: string } }>(
    "/memories/inspect/:id",
    async (request, reply) => {
      try {
        return await readVillageMemoryEvidence(request.params.id, true, request.query.characterId);
      } catch (error) {
        return fail(reply, error, "inspecting memory evidence");
      }
    },
  );
  app.post<{ Params: { id: string }; Body: import("../../../shared/contracts/village.js").MemoryForgetRequest }>(
    "/memories/:id/forget",
    async (request, reply) => {
      try {
        await forgetMemory(request.params.id, request.body);
        return { forgotten: true };
      } catch (error) {
        return fail(reply, error, "forgetting memory");
      }
    },
  );
  app.post<{ Params: { id: string }; Body: import("../../../shared/contracts/village.js").MemoryCorrectRequest }>(
    "/memories/:id/correct",
    async (request, reply) => {
      try {
        await correctMemory(request.params.id, request.body);
        return { corrected: true };
      } catch (error) {
        return fail(reply, error, "correcting memory");
      }
    },
  );
}
