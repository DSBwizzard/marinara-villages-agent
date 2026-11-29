import { bindActivationService, createActivationBinding } from "../../adapters/engine/activation-scope.js";
import type { SceneCommands } from "./command-service.js";

export type {
  VenueLine,
  VenueParticipant,
  SceneAttendance,
  VenueSubmission,
  VenueRecordEvent,
  VenueScene,
  VenueSession,
  ActiveVenue,
  GreetingTrace,
  VenueReplyLine,
} from "../../domain/models/scene-model.js";

export { venueCardProfile } from "../../domain/rules/venue-writing.js";
const binding = createActivationBinding<SceneCommands>("Scene commands are not configured.");
export function configureSceneCommands(service: SceneCommands): () => void {
  return binding.configure(bindActivationService(service));
}
export async function moveVenueZone(...args: Parameters<SceneCommands["moveVenueZone"]>) {
  return binding.get().moveVenueZone(...args);
}
export async function reactToTrespass(...args: Parameters<SceneCommands["reactToTrespass"]>) {
  return binding.get().reactToTrespass(...args);
}
export function enterVenue(...args: Parameters<SceneCommands["enterVenue"]>) {
  return binding.get().enterVenue(...args);
}
export function travelVenue(...args: Parameters<SceneCommands["travelVenue"]>) {
  return binding.get().travelVenue(...args);
}
export async function greetVenue(...args: Parameters<SceneCommands["greetVenue"]>) {
  return binding.get().greetVenue(...args);
}
export async function continueVenueWithoutGreeting(...args: Parameters<SceneCommands["continueVenueWithoutGreeting"]>) {
  return binding.get().continueVenueWithoutGreeting(...args);
}
export async function sendVenueTurn(...args: Parameters<SceneCommands["sendVenueTurn"]>) {
  return binding.get().sendVenueTurn(...args);
}
export async function dismissFailedTurn(...args: Parameters<SceneCommands["dismissFailedTurn"]>) {
  return binding.get().dismissFailedTurn(...args);
}
export async function leaveVenueSession(...args: Parameters<SceneCommands["leaveVenueSession"]>) {
  return binding.get().leaveVenueSession(...args);
}
export async function endVenueSession(...args: Parameters<SceneCommands["endVenueSession"]>) {
  return binding.get().endVenueSession(...args);
}
export async function endVenueSessionWithReceipts(...args: Parameters<SceneCommands["endVenueSessionWithReceipts"]>) {
  return binding.get().endVenueSessionWithReceipts(...args);
}
export async function closeVenueSession(...args: Parameters<SceneCommands["closeVenueSession"]>) {
  return binding.get().closeVenueSession(...args);
}
export async function closeVenueSessionWithReceipts(
  ...args: Parameters<SceneCommands["closeVenueSessionWithReceipts"]>
) {
  return binding.get().closeVenueSessionWithReceipts(...args);
}
export async function discardVenueVisitDebug(...args: Parameters<SceneCommands["discardVenueVisitDebug"]>) {
  return binding.get().discardVenueVisitDebug(...args);
}
export async function recoverVenueSceneWork(...args: Parameters<SceneCommands["recoverVenueSceneWork"]>) {
  return binding.get().recoverVenueSceneWork(...args);
}
export async function settleReturnScene() {
  return binding.get().settleReturnScene();
}
export async function settleScene(...args: Parameters<SceneCommands["settleScene"]>) {
  return binding.get().settleScene(...args);
}
export function retryReply(...args: Parameters<SceneCommands["retryReply"]>) {
  return binding.get().retryReply(...args);
}
