// Villages — the one error type the routes know how to turn into a response.
//
// Anything else that escapes a handler is a genuine bug and should surface as a
// 500 with the message intact, so this type only exists to carry an intentional
// status code from a service to the route layer.

export class VillagesRequestError extends Error {
  readonly statusCode: number;
  readonly code?: string;

  constructor(statusCode: number, message: string, code?: string) {
    super(message);
    this.name = "VillagesRequestError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

/** Preserve the upstream status while the package route still reports a gateway failure. */
export class EngineRefusal extends VillagesRequestError {
  constructor(
    readonly engineStatus: number,
    message: string,
    code?: string,
  ) {
    super(502, message, code);
  }
}

export function badRequest(message: string, code?: string): VillagesRequestError {
  return new VillagesRequestError(400, message, code);
}

export function repairFieldError(key: string, message: string, status = 400): VillagesRequestError {
  return new VillagesRequestError(status, message, `repair-field:${key}`);
}

export function conflict(message: string, code?: string): VillagesRequestError {
  return new VillagesRequestError(409, message, code);
}

export function notFound(message: string): VillagesRequestError {
  return new VillagesRequestError(404, message);
}

/**
 * The connection answered, and what it would have said was nothing usable.
 *
 * A 502 rather than a 500 because the fault is upstream of the village: the
 * villager exists, the card exists, the request was well formed, and a model
 * that is down or that returns an empty completion is the reason this failed.
 * Only one caller uses it — a greeting, which is the one turn the village
 * cannot paper over without inventing a line of a character's speech.
 */
export function badGateway(message: string): VillagesRequestError {
  return new VillagesRequestError(502, message);
}

export function statusCodeOf(error: unknown): number {
  const statusCode = (error as { statusCode?: unknown } | null)?.statusCode;
  return typeof statusCode === "number" && statusCode >= 400 && statusCode < 600 ? statusCode : 500;
}

/** Bound diagnostic errors and remove credentials before storage or display. */
export function safeFailureMessage(error: unknown): string {
  return (error instanceof Error ? error.message : "The Scene request failed.")
    .replace(/(Bearer\s+)[A-Za-z0-9._~+\/-]+/giu, "$1[redacted]")
    .replace(/([?&](?:api[_-]?key|access[_-]?token|token|key)=)[^&\s]+/giu, "$1[redacted]")
    .replace(
      /(["']?(?:api[_-]?key|authorization|access[_-]?token|secret)["']?\s*[:=]\s*["']?)[^\s"',;&}]+/giu,
      "$1[redacted]",
    )
    .slice(0, 800);
}
