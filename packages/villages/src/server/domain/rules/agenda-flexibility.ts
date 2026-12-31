import type { AgendaPurpose, VillageAgendaBlock } from "../models/world.js";

export const AGENDA_NAP_ACTIVITY = "Napping";
const LEGACY_NAP_ACTIVITY = "Sleeping (nap)";

export function normalizeAgendaNap(activity: string): string {
  return activity === LEGACY_NAP_ACTIVITY ? AGENDA_NAP_ACTIVITY : activity;
}

export function readAgendaPurpose(value: unknown): AgendaPurpose | undefined {
  return value === "ordinary" || value === "rest" || value === "work" || value === "repair" || value === "unplanned"
    ? value
    : undefined;
}

export function restingAgendaBlock(
  block: Pick<VillageAgendaBlock, "activity" | "purpose" | "restKind"> | null,
): boolean {
  if (!block) return false;
  if (block.purpose) return block.purpose === "rest";
  if (block.restKind) return true;
  // Pre-purpose saves used these exact built-in labels. A custom title supplies no authority.
  return (
    block.activity === "Sleeping" ||
    block.activity === "Sleep" ||
    normalizeAgendaNap(block.activity) === AGENDA_NAP_ACTIVITY
  );
}

export function fixedRestAgendaBlock(block: VillageAgendaBlock): boolean {
  return (
    restingAgendaBlock(block) &&
    !(
      (block.restKind === "nap" ||
        (!block.restKind && !block.purpose && normalizeAgendaNap(block.activity) === AGENDA_NAP_ACTIVITY)) &&
      flexibleAgendaBlock(block)
    )
  );
}

/** Only optional, uncommitted village time may be reassigned. */
export function flexibleAgendaBlock(
  block: Pick<VillageAgendaBlock, "flexible" | "essential" | "commitmentId">,
): boolean {
  return block.flexible === true && !block.essential && !block.commitmentId;
}

export const scheduledAgendaActivity = (block: VillageAgendaBlock) =>
  block.purpose !== "unplanned" &&
  !(
    !block.purpose &&
    !block.venueId &&
    flexibleAgendaBlock(block) &&
    block.activity === "Taking care of their own affairs"
  );
