import type { AgendaPurpose, VillageAgendaBlock } from "../models/world.js";

export const AGENDA_NAP_ACTIVITY = "Napping";

export function readAgendaPurpose(value: unknown): AgendaPurpose | undefined {
  return value === "ordinary" || value === "rest" || value === "work" || value === "repair" || value === "unplanned"
    ? value
    : undefined;
}

export function restingAgendaBlock(block: Pick<VillageAgendaBlock, "purpose" | "restKind"> | null): boolean {
  return block?.purpose ? block.purpose === "rest" : !!block?.restKind;
}

export function fixedRestAgendaBlock(block: VillageAgendaBlock): boolean {
  return restingAgendaBlock(block) && !(block.restKind === "nap" && flexibleAgendaBlock(block));
}

/** Only optional, uncommitted village time may be reassigned. */
export function flexibleAgendaBlock(
  block: Pick<VillageAgendaBlock, "flexible" | "essential" | "commitmentId">,
): boolean {
  return block.flexible === true && !block.essential && !block.commitmentId;
}

export const scheduledAgendaActivity = (block: VillageAgendaBlock) => block.purpose !== "unplanned";
