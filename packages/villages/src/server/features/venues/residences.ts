import { bindActivationService, createActivationBinding } from "../../adapters/engine/activation-scope.js";
import type { Residences } from "./residence-service.js";
const binding = createActivationBinding<Residences>("Residence commands are not configured.");
export function configureResidences(service: Residences): () => void {
  return binding.configure(bindActivationService(service));
}
export async function completeVillageResidence(...args: Parameters<Residences["completeVillageResidence"]>) {
  return binding.get().completeVillageResidence(...args);
}
