import { randomUUID } from "node:crypto";
import {
  prepareCurrentReturnCatchup,
  advanceReturnCatchup,
  checkpointContinuousLife,
} from "../features/background/return-catchup.js";
import { recoverFoundingPreparation } from "../features/founding/preparation.js";
import {
  bindActivationService,
  createActivationScope,
  type ActivationScope,
} from "../adapters/engine/activation-scope.js";
import { villagesLogger } from "../adapters/engine/runtime-host.js";
import { readRuntimeDebug } from "../adapters/observability/runtime-debug.js";
import { recoverVenueSceneWork } from "../features/scenes/venue-session.js";
import { startProgressRecovery } from "../features/scenes/progress.js";
import { startRetainedStorageCleanup } from "../features/repair/retained-storage-cleanup.js";
import { readVillageAuthority, readVillageState } from "../features/world/village-store.js";
import { startBackgroundWork } from "../jobs/background-work.js";
import { createSnapshotScheduler } from "../jobs/snapshot-scheduler.js";
import { repairs } from "../features/repair/repair.js";
import { startTownMapGeneration } from "../jobs/town-map-generation.js";
import { stopVenueCoordinator } from "../jobs/venue-coordinator.js";
import { startVillageRefreshScheduler } from "../jobs/village-refresh-scheduler.js";
import { villagesRoutes } from "./routes.js";
import { configureVillagesRuntime } from "./runtime.js";
import type { CapabilityRuntimeHost } from "@marinara-engine/shared";
import { registerVillageRoutes, type RouteHost, type VillagePlugin } from "../adapters/http/routes.js";

import type { EngineMedia } from "../adapters/engine/zone-picture-reference.js";

export type ActivationContext = {
  app?: { db?: unknown };
  api: RouteHost & { runtime: CapabilityRuntimeHost; media?: EngineMedia };
};

type Cleanup = () => void | Promise<void>;
/** Assembly ports keep lifecycle tests independent of Engine and providers. */
export interface ApplicationServices {
  configureRuntime(runtime: CapabilityRuntimeHost): Cleanup;
  startTownMapGeneration(): Cleanup;
  readRuntimeDebug(): Promise<unknown>;
  warnRuntimeDebug(error: unknown): void;
  recoverVenueSceneWork(): Promise<unknown>;
  recoverFoundingPreparation?(): Promise<void>;
  stopVenueCoordinator: Cleanup;
  routes: VillagePlugin;
  startBackgroundWork(): Cleanup;
  startRefreshScheduler(): Cleanup;
  startProgressRecovery(): Cleanup;
  startStorageCleanup?(): Cleanup;
  startSnapshotScheduler?(): Cleanup;
  startPrivateSpacePreparation(): Promise<Cleanup>;
  readVillageState(): Promise<unknown>;
  assertSocialContract?(): Promise<unknown>;
}
const applicationServices: ApplicationServices = {
  configureRuntime: configureVillagesRuntime,
  startTownMapGeneration,
  readRuntimeDebug,
  warnRuntimeDebug(error) {
    villagesLogger().warn("[villages] runtime logging settings could not be read: %s", String(error));
  },
  recoverVenueSceneWork,
  recoverFoundingPreparation,
  stopVenueCoordinator,
  routes: villagesRoutes,
  startBackgroundWork,
  startRefreshScheduler: () =>
    startVillageRefreshScheduler({
      continuousCheckpoint: checkpointContinuousLife,
      async continuousWake(now, state) {
        const tracking = state.returnCatchup;
        if (tracking?.capture && now.getTime() - Date.parse(tracking.capture.at) >= 3_600_000)
          await prepareCurrentReturnCatchup(randomUUID());
        await advanceReturnCatchup();
      },
    }),
  startProgressRecovery,
  startStorageCleanup: startRetainedStorageCleanup,
  startSnapshotScheduler: () =>
    createSnapshotScheduler(
      () => repairs().runScheduledCheckpoint(),
      (error) => villagesLogger().warn("[villages] scheduled snapshot failed: %s", String(error)),
    ).start(),
  async startPrivateSpacePreparation() {
    const { startPrivateSpacePreparation } = await import("../jobs/private-space-preparation.js");
    return startPrivateSpacePreparation();
  },
  readVillageState,
  assertSocialContract: readVillageAuthority,
};
/** An activation owns its registrations and job cleanup in their existing order. */
export async function startVillagesApplication(
  context: ActivationContext,
  services: ApplicationServices = applicationServices,
) {
  if (services !== applicationServices) return assembleApplication(context, services);
  const scope = createActivationScope();
  const navigationIdentity = context.app?.db;
  return scope.run(() =>
    assembleApplication(
      context,
      {
        ...services,
        configureRuntime: (runtime) =>
          configureVillagesRuntime(
            runtime,
            navigationIdentity && typeof navigationIdentity === "object" ? navigationIdentity : undefined,
            context.api.media,
          ),
        routes: scope.bind(services.routes),
      },
      scope,
    ),
  );
}

async function assembleApplication({ api }: ActivationContext, services: ApplicationServices, scope?: ActivationScope) {
  const cleanups: Cleanup[] = [];
  let stopping: Promise<void> | undefined;
  const unwind = () => {
    // Memoize before calling any disposer, including a synchronous one.
    stopping ??= Promise.resolve().then(async () => {
      const failures: unknown[] = [];
      try {
        while (cleanups.length) {
          const cleanup = cleanups.pop()!;
          try {
            await cleanup();
          } catch (error) {
            failures.push(error);
          }
        }
      } finally {
        scope?.dispose();
      }
      if (failures.length) throw new AggregateError(failures, "Villages cleanup failed");
    });
    return stopping;
  };
  try {
    cleanups.push(services.configureRuntime(api.runtime));
    await services.assertSocialContract?.();
    cleanups.push(services.startTownMapGeneration());
    await services.readRuntimeDebug().catch(services.warnRuntimeDebug);
    cleanups.push(services.stopVenueCoordinator);
    await services.recoverFoundingPreparation?.();
    await services.recoverVenueSceneWork();
    cleanups.push(await registerVillageRoutes(api, services.routes));
    // Started only once the routes are up, so a package that failed to activate
    // never leaves a timer behind pointing at a village nobody can reach.
    if (services.startStorageCleanup) cleanups.push(services.startStorageCleanup());
    if (services.startSnapshotScheduler) cleanups.push(services.startSnapshotScheduler());
    cleanups.push(services.startBackgroundWork());
    cleanups.push(services.startRefreshScheduler());
    cleanups.push(services.startProgressRecovery());
    cleanups.push(await services.startPrivateSpacePreparation());
  } catch (error) {
    // Never leave a half-wired package holding a runtime slot.
    try {
      await unwind();
    } catch (cleanupError) {
      throw new AggregateError(
        [error, ...(cleanupError instanceof AggregateError ? cleanupError.errors : [cleanupError])],
        "Villages activation and cleanup failed",
        { cause: error },
      );
    }
    throw error;
  }
  const application = {
    stop: unwind,
    async selfCheck() {
      await services.readVillageState();
    },
  };
  if (!scope) return application;
  return bindActivationService(application);
}
