import { bindActivationService, createActivationBinding } from "../adapters/engine/activation-scope.js";
import type { VenueCoordinatorService } from "./venue-coordinator-service.js";
import type { VenueOperation } from "../domain/models/operation-model.js";
export type { VenueOperation } from "../adapters/operations/operation-context.js";
export {
  venueRefusal,
  operationSummary,
  outsideVenueOperation,
  venueSavedCheckpoint,
  venueOperationSignal,
  venueOperationId,
  venueRequestMetrics,
  assertVenueOwnership,
  venueOperationSnapshot,
  venueDebugContext,
} from "../adapters/operations/operation-context.js";
const coordinatorBinding = createActivationBinding<VenueCoordinatorService>(
  "Villages Scene coordinator is not configured.",
);
export function configureVenueCoordinator(service: VenueCoordinatorService): () => void {
  return coordinatorBinding.configure(bindActivationService(service));
}
export function hasVenueOperation(id: string): boolean {
  return coordinatorBinding.get().hasVenueOperation(id);
}
export async function venueCheckpoint<T>(stage: string, work: () => Promise<T>): Promise<T> {
  return coordinatorBinding.get().venueCheckpoint<T>(stage, work);
}
export async function coordinatedCompletion<T>(
  fingerprint: string,
  work: (signal?: AbortSignal) => Promise<T>,
  beforeDispatch?: () => Promise<void>,
  freshReply?: true,
): Promise<T> {
  return coordinatorBinding.get().coordinatedCompletion<T>(fingerprint, work, beforeDispatch, freshReply);
}
export async function rejectVenueCompletion(
  ...args: Parameters<VenueCoordinatorService["rejectVenueCompletion"]>
): Promise<void> {
  return coordinatorBinding.get().rejectVenueCompletion(...args);
}
export async function coordinateVenue<T>(
  sessionId: string,
  id: string,
  kind: string,
  input: Record<string, unknown>,
  expected: number | undefined,
  retryOfAttemptId: string | undefined,
  work: () => Promise<T>,
  options: Parameters<VenueCoordinatorService["coordinateVenue"]>[7] = {},
): Promise<T> {
  return coordinatorBinding
    .get()
    .coordinateVenue<T>(sessionId, id, kind, input, expected, retryOfAttemptId, work, options);
}
export async function returnSceneDraft(...args: Parameters<VenueCoordinatorService["returnSceneDraft"]>) {
  return coordinatorBinding.get().returnSceneDraft(...args);
}
export async function cancelVenueOperation(...args: Parameters<VenueCoordinatorService["cancelVenueOperation"]>) {
  return coordinatorBinding.get().cancelVenueOperation(...args);
}
export async function readVenueOperation(id: string, operationId?: string) {
  return coordinatorBinding.get().readVenueOperation(id, operationId);
}
export async function recoverVenueOperations(
  recover: (id: string, operation: VenueOperation) => Promise<unknown>,
  sceneIds?: readonly string[],
) {
  return coordinatorBinding.get().recoverVenueOperations(recover, sceneIds);
}
export async function stopVenueCoordinator() {
  return coordinatorBinding.get().stopVenueCoordinator();
}
