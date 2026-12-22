import type { FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import { activationScope } from "../adapters/engine/activation-scope.js";
import { publicSceneRoutes } from "../adapters/http/public-scene-routes.js";
import { withRepairWork } from "../adapters/storage/repair-gate.js";
import { asRecord } from "../domain/rules/coerce.js";
import { playerVisitAbsenceElapsed } from "../domain/rules/return-catchup-state.js";
import { startingHistoryReady } from "../domain/rules/starting-history.js";
import { isVillageFounded } from "../domain/rules/world-snapshot.js";
import { registerBackgroundRoutes } from "../features/background/routes.js";
import {
  advanceReturnCatchup,
  checkingReturnCatchup,
  prepareCurrentReturnCatchup,
} from "../features/background/return-catchup.js";
import { backgroundWorkSummaries, hasVillagePresence } from "../jobs/background-work.js";
import { peekVillageAuthority } from "../features/world/village-store.js";
import { registerFoundingRoutes } from "../features/founding/routes.js";
import { registerArtworkPreviewRoute } from "../features/media/artwork-preview.js";
import {
  registerSpriteManagerRoutes,
  registerTownMapRoutes,
  registerVenueImageRoutes,
} from "../features/media/routes.js";
import { registerPlaceRoutes } from "../features/places/routes.js";
import { repairs } from "../features/repair/repair.js";
import { requestResetCleanup } from "../features/repair/retained-storage-cleanup.js";
import { registerRepairRoutes } from "../features/repair/routes.js";
import {
  registerAgendaRoutes,
  registerRelationshipRoutes,
  registerResidentRoutes,
} from "../features/residents/routes.js";
import { registerSceneEntryRoutes, registerSceneOperationRoutes } from "../features/scenes/routes.js";
import { projectSceneResponse } from "../features/scenes/services.js";
import {
  registerConnectionRoutes,
  registerPersonaRoutes,
  registerRuntimeDiagnosticsRoutes,
  registerUsageRoutes,
  registerVillageSettingsRoutes,
} from "../features/settings/routes.js";
import { registerVenueAccessRoutes, registerVenueManagementRoutes } from "../features/venues/routes.js";
import {
  registerHistoryRoutes,
  registerSnapshotCatalogRoutes,
  registerWorldMaintenanceRoutes,
} from "../features/world/routes.js";

/** Register feature routes in their established host-collector order. */
export async function villagesRoutes(engine: FastifyInstance) {
  // Read-only Village browsing remains available; player writes cannot create a second history.
  const guard = async (method: string, path: string, body: unknown) => {
    const settingsFields =
      method === "patch" && path === "/settings" && body && typeof body === "object" && !Array.isArray(body)
        ? Object.keys(body)
        : undefined;
    if (
      method === "get" ||
      settingsFields?.length === 0 ||
      (settingsFields?.length === 1 &&
        ((settingsFields[0] === "spontaneousEvents" && asRecord(body).spontaneousEvents === false) ||
          (settingsFields[0] === "backgroundPace" && asRecord(body).backgroundPace === "off"))) ||
      path === "/background/presence" ||
      path === "/background/catchup/retry" ||
      path === "/setup/reset" ||
      path === "/clock/realtime" ||
      path === "/connections" ||
      path === "/background/catchup/agendas" ||
      (path === "/rooms/end" && !asRecord(body).retryOfAttemptId && !asRecord(body).abandonOperationId) ||
      (path === "/reconcile" && asRecord(body).forceStory !== true)
    )
      return null;
    let state = await peekVillageAuthority();
    if (path === "/setup" && isVillageFounded(state))
      return "This Village is already founded. Use World Configuration.";
    const longAbsence = playerVisitAbsenceElapsed(state, Date.now());
    const reviewingSavedHistory = path === "/background/review-starting-history";
    // A held clock cannot accrue another absence between DEBUG steps. A returning
    // tab may check presence concurrently. The clock transaction still checks the
    // world, revision, step and active batch under the same admission lock.
    const run = state.eventAttempts?.simulation;
    const step = path === "/clock/advance" && asRecord(asRecord(body).simulation);
    const continuing =
      step &&
      !longAbsence &&
      state.clock?.simulationAt !== undefined &&
      run &&
      !run.restored &&
      run.id === step.id &&
      step.step === run.step + 1;
    // Return preparation can admit a fresh model request. A saved review can only apply its existing receipt.
    if (
      !reviewingSavedHistory &&
      !continuing &&
      !hasVillagePresence() &&
      (state.returnCatchup?.capture || longAbsence)
    ) {
      await prepareCurrentReturnCatchup(randomUUID());
      state = await peekVillageAuthority();
    }
    if (state.returnCatchup?.batch && settingsFields?.length === 1 && settingsFields[0] === "backgroundPace")
      return null;
    if (
      (!state.foundingPreparation || state.foundingPreparation.status === "ready") &&
      !startingHistoryReady(state) &&
      (path === "/relationships/starting-lore" ||
        path === "/relationships/clarifications" ||
        reviewingSavedHistory ||
        (path === "/background/retry" &&
          (await backgroundWorkSummaries()).some(
            (job) =>
              job.kind === "starting-ties" &&
              job.id === asRecord(body).id &&
              job.instanceId === asRecord(body).expectedInstanceId,
          )) ||
        (path === "/setup/preparation/retry" && !asRecord(body).characterId && !asRecord(body).task))
    )
      return null;
    let alreadyAdvanced = false;
    if (path === "/clock/advance") {
      const request = asRecord(body);
      const receipt =
        state.clock?.advanceReceipts?.find((entry) => entry.actionId === request.actionId) ??
        (state.clock?.lastAdvance?.actionId === request.actionId ? state.clock.lastAdvance : undefined);
      alreadyAdvanced = !!receipt && receipt.milliseconds === request.milliseconds;
    }
    if (!alreadyAdvanced && !continuing && checkingReturnCatchup()) return "The Village is still checking your return.";
    if (
      !alreadyAdvanced &&
      state.returnCatchup?.batch &&
      !["completed", "cancelled"].includes(state.returnCatchup.batch.status)
    )
      return "Village catch-up must finish before you can make this change.";
    return null;
  };
  const surface = publicSceneRoutes(
    engine,
    projectSceneResponse,
    guard,
    [
      "post /setup",
      "post /setup/reset",
      "get /memories",
      "get /rooms/:id/history",
      "get /rooms/:id/playback",
      "get /rooms/:id/error-details",
      "get /memories/inspect",
      "get /memories/:id/evidence",
      "get /memories/inspect/:id",
      "get /artwork/:size/:id/:extension",
      "post /memories/:id/forget",
      "post /memories/:id/correct",
    ],
    ["post /setup/reset", "post /rooms/retry"],
  );
  registerRelationshipRoutes(surface);
  registerSpriteManagerRoutes(surface);
  registerSnapshotCatalogRoutes(surface);
  registerPersonaRoutes(surface);
  registerTownMapRoutes(surface);
  registerArtworkPreviewRoute(surface);
  registerResidentRoutes(surface);
  registerSceneEntryRoutes(surface);
  registerVenueAccessRoutes(surface);
  registerSceneOperationRoutes(surface);
  registerUsageRoutes(surface);
  registerRuntimeDiagnosticsRoutes(surface);
  registerVillageSettingsRoutes(surface);
  registerConnectionRoutes(surface);
  registerFoundingRoutes(surface, async (scope, replace) => {
    const next = await repairs().startOver(scope, replace);
    await requestResetCleanup();
    return next;
  });
  registerVenueImageRoutes(surface);
  registerPlaceRoutes(surface);
  registerVenueManagementRoutes(surface);
  registerWorldMaintenanceRoutes(surface, advanceReturnCatchup);
  registerBackgroundRoutes(surface, (id, world) => repairs().hasStartingPoint(id, world));
  registerHistoryRoutes(surface);
  registerAgendaRoutes(surface);
  // These routes inspect raw saved authority. Do not observe clocks or process outboxes.
  const repairSurface = Object.create(engine) as FastifyInstance;
  const owner = activationScope();
  for (const method of ["get", "post", "delete"] as const) {
    repairSurface[method] = ((path: string, handler: (request: never, reply: never) => unknown) => {
      const run = async (request: import("fastify").FastifyRequest, reply: import("fastify").FastifyReply) => {
        const blocked = await guard(method, path, request.body);
        if (blocked) return reply.code(409).send({ error: blocked });
        return withRepairWork(() => Promise.resolve(handler(request as never, reply as never)));
      };
      return engine[method](path, owner ? owner.bind(run) : run);
    }) as unknown as (typeof engine)[typeof method];
  }
  registerRepairRoutes(repairSurface);
}
