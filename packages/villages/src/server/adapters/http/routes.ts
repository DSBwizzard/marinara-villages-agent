import type { FastifyReply } from "fastify";

type Schema = { Body?: unknown; Params?: unknown; Querystring?: unknown };
export type VillageRequest<T extends Schema = Schema> = {
  method: string;
  params: T["Params"];
  query: T["Querystring"];
  body: T["Body"];
};

export interface VillageReply {
  code(status: number): VillageReply;
  header(name: string, value: string): VillageReply;
  send(data: unknown): unknown;
  signal?: AbortSignal;
  raw?: FastifyReply["raw"];
}

export type VillageRouteHandler<T extends Schema = Schema> = (
  request: VillageRequest<T>,
  reply: VillageReply,
) => unknown;
interface Register {
  <T extends Schema = Schema>(path: string, handler: VillageRouteHandler<T>): void;
  <T extends Schema = Schema>(path: string, options: { bodyLimit: number }, handler: VillageRouteHandler<T>): void;
}
export type VillageRoutes = Record<"get" | "post" | "put" | "patch" | "delete", Register>;
export type VillagePlugin = (routes: VillageRoutes) => Promise<void>;

type WebRoute = {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  bodyLimit?: number;
  handler(
    request: Request,
    context: { params: Record<string, string>; query: Record<string, string | string[]>; body: unknown },
  ): Promise<unknown>;
};
export type RouteHost = {
  runtime: { capabilityApi?: { major: number; minor: number } };
  registerRoutes?(routes: readonly WebRoute[], options: { prefix: string }): Promise<() => void | Promise<void>>;
  registerPrivilegedRoutes?(plugin: VillagePlugin, options: { prefix: string }): Promise<() => void | Promise<void>>;
};

// API 1.868 supplies the parsed request and accepts ordinary JSON return values.
export async function registerVillageRoutes(api: RouteHost, plugin: VillagePlugin) {
  const options = { prefix: "/api/villages" };
  const version = api.runtime.capabilityApi;
  if (typeof api.registerRoutes !== "function" || version?.major !== 1 || version.minor < 868) {
    if (!api.registerPrivilegedRoutes) throw new Error("Engine did not provide compatible Villages routes.");
    return api.registerPrivilegedRoutes(plugin, options);
  }
  const routes: WebRoute[] = [];
  const add =
    (method: WebRoute["method"]): Register =>
    (path: string, definition: { bodyLimit: number } | VillageRouteHandler, handler?: VillageRouteHandler) => {
      const run = typeof definition === "function" ? definition : handler!;
      routes.push({
        method,
        path,
        ...(typeof definition === "function" ? {} : { bodyLimit: definition.bodyLimit }),
        async handler(request, context) {
          // Web routes also receive raw streams. Never treat an unparsed upload as a bodyless command.
          if (request.body && context.body === undefined) {
            await request.body.cancel().catch(() => {});
            return Response.json({ error: "Unsupported Media Type" }, { status: 415 });
          }
          let status = 200;
          let headers: Headers | undefined;
          const reply: VillageReply = {
            signal: request.signal,
            header(name, value) {
              (headers ??= new Headers()).set(name, value);
              return reply;
            },
            code(value) {
              status = value;
              return reply;
            },
            send(value) {
              return Response.json(value, { status, headers });
            },
          };
          const result = await run({ ...context, method: request.method }, reply);
          if (result instanceof Response || (status === 200 && !headers)) return result;
          return Response.json(result, { status, headers });
        },
      });
    };
  await plugin({ get: add("GET"), post: add("POST"), put: add("PUT"), patch: add("PATCH"), delete: add("DELETE") });
  return api.registerRoutes(routes, options);
}

export async function withDisconnect<T>(reply: VillageReply, save: (signal: AbortSignal) => Promise<T>) {
  if (reply.signal) return save(reply.signal);
  const controller = new AbortController();
  const raw = reply.raw!;
  const abort = () => {
    if (!raw.writableEnded) controller.abort();
  };
  raw.on("close", abort);
  try {
    return await save(controller.signal);
  } finally {
    raw.off("close", abort);
  }
}
