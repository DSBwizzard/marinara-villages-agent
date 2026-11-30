import { VillagesRequestError } from "../rules/errors.js";

export const VILLAGE_FORMAT = 21;

export function assertVillageFormat(value: unknown) {
  if ((value as { version?: unknown } | null | undefined)?.version !== VILLAGE_FORMAT)
    throw new VillagesRequestError(
      500,
      "Unsupported Village format. Start a fresh Village.",
      "VILLAGE_FORMAT_UNSUPPORTED",
    );
}
