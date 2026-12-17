import { defaultVillageConnectionSettings } from "../packages/villages/src/server/domain/rules/connection-rules.js";
import { SESSION_KIND, SESSION_PREFIX } from "../packages/villages/src/server/adapters/storage/scene-slots.js";
import { villageFixtureDocuments } from "./helpers/village-storage.fixture.js";
// Villages — proof for the three connections the village spends model calls on.
//
// The village sends work to three different places, and the whole feature is
// the order it decides between them in:
//
//   1. what the player picked for this agent's village;
//   2. what the agent itself was set up with;
//   3. nothing, which leaves the Engine to use its own default.
//
// Every step of that is allowed to be empty, and the LAST step is the one worth
// pinning hardest: a package that invented an id here would break an agent that
// has never been configured, and it would break it silently, because the Engine
// reads a missing connection as "use the default one".
//
// Two more things in here are not about ordering at all and are the reason the
// feature is shaped the way it is:
//
//   * The choices live in a document of their own, so "Reset the village and
//     start over" cannot take them with it. That is asserted by watching the
//     document's revision across a reset rather than by reading the reply, so a
//     reset that rewrote the document with the same values would still fail.
//   * Pictures read a DIFFERENT agent field from talk. An agent that talks with
//     a hosted model and draws with a local Stable Diffusion endpoint is the
//     ordinary case, and collapsing the two fields is the bug this catches.
//
// Finally the choice is followed all the way to the model host, because the
// resolver being right is worth nothing if a call site still reads the agent
// config directly.
import type { CapabilityDocumentStore, CapabilityResolvedLanguageModel } from "@marinara-engine/shared";
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  activationScope,
  createActivationScope,
} from "../packages/villages/src/server/adapters/engine/activation-scope.js";
import { createVenueOperationContext } from "../packages/villages/src/server/adapters/operations/operation-context-service.js";
import { configureVenueOperationContext } from "../packages/villages/src/server/adapters/operations/operation-context.js";
import { createDocumentMutator } from "../packages/villages/src/server/adapters/storage/document-store.js";
import type { BackgroundCompletion } from "../packages/villages/src/server/domain/models/background-completion-model.js";
import type { UsagePurpose } from "../packages/villages/src/server/domain/models/usage-model.js";
import { createModelCompletions } from "../packages/villages/src/server/features/generation/completion-service.js";
import {
  completeWithRoom,
  configureModelCompletions,
} from "../packages/villages/src/server/features/generation/model-requests.js";
import { createConnectionSettings } from "../packages/villages/src/server/features/settings/connection-service.js";
import {
  configureConnectionSettings,
  readVillageConnectionSettings,
  saveVillageConnectionSettings,
  villagesConnectionIdFor,
  villagesImageConnectionChoice,
} from "../packages/villages/src/server/features/settings/connections.js";

function ownedDeferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { resolve, promise };
}

async function checkOwnedConnections() {
  function fixture(label: string, heldStage?: string) {
    const scope = createActivationScope();
    const entered = ownedDeferred(),
      gate = ownedDeferred();
    const events: string[] = [],
      tokens: number[] = [];
    const records = new Map<string, any>();
    let readFailure: Error | undefined,
      saveFailure: Error | undefined,
      providerFailure: Error | undefined,
      conflicts = 0;
    const background = new AsyncLocalStorage<BackgroundCompletion>();
    const purpose = new AsyncLocalStorage<UsagePurpose>();
    const operationController = new AbortController();
    const logger = { debug() {}, info() {}, warn() {}, error() {}, debugOverride() {} };
    function owned(event: string) {
      assert.equal(activationScope(), scope, `${label} ${event} retains its activation`);
      if (!scope.active) throw new Error(`${label} connections unavailable`);
      events.push(event);
    }
    async function pause(stage: string) {
      if (heldStage === stage) {
        entered.resolve();
        await gate.promise;
      }
    }
    const documents = {
      async getById(packageId: string, id: string) {
        owned("read");
        assert.equal(packageId, "villages");
        await pause("read");
        if (readFailure) throw readFailure;
        return structuredClone(records.get(id) ?? null);
      },
      async list() {
        return [];
      },
      async create(input: any) {
        owned("create");
        await pause("save");
        if (saveFailure) throw saveFailure;
        const row = { ...structuredClone(input), revision: 1 };
        records.set(input.id, row);
        return structuredClone(row);
      },
      async update(input: any) {
        owned("update");
        await pause("save");
        if (saveFailure) throw saveFailure;
        const current = records.get(input.id);
        if (conflicts-- > 0) {
          records.set(input.id, {
            ...current,
            revision: current.revision + 1,
            data: { ...current.data, imageConnectionId: "winning-image" },
          });
          return null;
        }
        if (!current || current.revision !== input.expectedRevision) return null;
        const row = { ...current, ...structuredClone(input), revision: current.revision + 1 };
        records.set(input.id, row);
        return structuredClone(row);
      },
      async remove() {
        return false;
      },
    } as CapabilityDocumentStore;
    const model: CapabilityResolvedLanguageModel = {
      connectionId: "same",
      model: "same",
      name: "same",
      maxContext: 8192,
      maxOutputTokens: 4096,
      fitContext(messages, options) {
        return {
          messages,
          maxTokens: options?.maxTokens,
          estimatedTokensBefore: 0,
          estimatedTokensAfter: 0,
          trimmed: false,
        };
      },
      async chatComplete(messages, options) {
        owned("provider");
        assert.equal(this, model);
        assert.equal(messages, sentMessages);
        assert.equal(purpose.getStore(), "checks");
        assert.equal(options?.temperature, undefined);
        assert.equal(options?.signal, operationController.signal);
        tokens.push(options!.maxTokens!);
        await pause("provider");
        if (providerFailure) throw providerFailure;
        return { content: tokens.length === 1 ? " " : label, finishReason: "stop" };
      },
    };
    const completion = createModelCompletions({
      async readRuntimeDebug() {
        owned("debug-read");
        await pause("debug");
        return { verbose: false, effective: false, engineEnabled: false, showUsageMeter: true };
      },
      runtimeDebug() {
        owned("debug");
      },
      backgroundCalls: {
        getStore() {
          owned("background-read");
          return background.getStore();
        },
      },
      async coordinatedCompletion(_fingerprint, work) {
        owned("coordinator");
        await pause("coordinator");
        // Deliberately invoke a retained callback in a different real context.
        return otherScope ? otherScope.run(() => work(operationController.signal)) : work(operationController.signal);
      },
      withUsagePurpose(value, work) {
        owned("purpose");
        return purpose.run(value, work);
      },
      inferredPurpose() {
        owned("inferred");
        return "checks";
      },
      villagesLogger() {
        owned("logger");
        return logger;
      },
      bindCallback: (callback) => scope.bind(callback),
    });
    const settings = createConnectionSettings({
      VILLAGES_PACKAGE_ID: "villages",
      villagesDocuments() {
        owned("documents");
        return documents;
      },
      mutateDocument: createDocumentMutator(() => {
        owned("mutator");
        return documents;
      }),
      async villageEngineJson<T>() {
        owned("list");
        await pause("list");
        return [] as unknown as T;
      },
      async villagesAgentConnectionId() {
        owned("agent-talk");
        await pause("agent");
        return label + "-talk";
      },
      async villagesAgentImageConnectionId() {
        owned("agent-image");
        await pause("agent");
        return label + "-image";
      },
    });
    assert.deepEqual(events, [], "constructing both factories is inert");
    const releases = scope.run(() => [
      configureVenueOperationContext(createVenueOperationContext(() => logger)),
      configureModelCompletions(completion),
      configureConnectionSettings(settings),
    ]);
    return {
      scope,
      entered,
      gate,
      events,
      tokens,
      records,
      model,
      settings,
      completion,
      background,
      operationController,
      failRead(error?: Error) {
        readFailure = error;
      },
      failSave(error?: Error) {
        saveFailure = error;
      },
      failProvider(error?: Error) {
        providerFailure = error;
      },
      conflict() {
        conflicts = 1;
      },
      releaseBindings() {
        releases[1]();
        releases[2]();
      },
      release() {
        [...releases].reverse().forEach((release) => release());
      },
    };
  }
  const sentMessages = [{ role: "user" as const, content: "Synthetic request" }];
  let otherScope: ReturnType<typeof createActivationScope> | undefined;
  for (const stage of ["read", "agent", "save", "debug", "coordinator", "provider", "background"]) {
    const a = fixture("A", stage),
      b = fixture("B");
    otherScope = b.scope;

    const attempts: number[] = [];
    try {
      let pending: Promise<unknown>;
      if (stage === "read" || stage === "agent") {
        a.records.set(CONNECTIONS_DOC_ID, {
          revision: 1,
          data: { systemConnectionId: "", narrationConnectionId: "", imageConnectionId: "" },
        });
        a.scope.run(() => (pending = villagesConnectionIdFor("system")));
      } else if (stage === "save") {
        a.records.set(CONNECTIONS_DOC_ID, {
          revision: 1,
          data: { systemConnectionId: "old", narrationConnectionId: "saved", imageConnectionId: "old-image" },
        });
        a.scope.run(() => a.conflict());
        a.scope.run(() => (pending = saveVillageConnectionSettings({ systemConnectionId: "changed" })));
      } else {
        const call = () =>
          completeWithRoom(a.model, sentMessages, 100, {
            temperature: null,
            onAttempt(_completion, _elapsed, amount) {
              assert.equal(activationScope(), a.scope);
              attempts.push(amount);
            },
          });
        if (stage === "background") {
          const handler: BackgroundCompletion = async (model, messages, amount, options) => {
            assert.equal(model, a.model);
            assert.equal(messages, sentMessages);
            assert.equal(amount, 100);
            assert.equal(options.temperature, null);
            assert.equal(activationScope(), a.scope);
            a.entered.resolve();
            await a.gate.promise;
            assert.equal(activationScope(), a.scope);
            return { content: "background A", finishReason: "stop" };
          };
          a.scope.run(() => (pending = a.background.run(handler, call)));
        } else a.scope.run(() => (pending = call()));
      }
      await a.entered.promise;

      await b.scope.run(async () =>
        assert.equal(
          await villagesConnectionIdFor("system"),
          "B-talk",
          "B can make independent requests while A waits",
        ),
      );
      b.scope.run(() => a.releaseBindings());
      a.gate.resolve();
      const result = await pending;
      if (stage === "read" || stage === "agent") assert.equal(result, "A-talk");
      else if (stage === "save") {
        assert.deepEqual(result, {
          systemConnectionId: "changed",
          narrationConnectionId: "saved",
          imageConnectionId: "winning-image",
        });
        assert.equal(a.events.filter((x) => x === "update").length, 2, "result comes from the winning CAS attempt");
      } else if (stage === "background") {
        assert.equal((result as { content: string }).content, "background A");
        assert.deepEqual(a.tokens, []);
        assert.deepEqual(attempts, []);
      } else {
        assert.equal(
          (result as { content: string }).content,
          " ",
          "an empty response is retained without an automatic paid retry",
        );
        assert.deepEqual(a.tokens, [100]);
        assert.deepEqual(attempts, [100]);
      }
      assert.equal(b.records.size, 0, "A saves cannot write B's settings");
      assert.deepEqual(b.tokens, [], "A completions cannot invoke B's provider");
      await b.scope.run(async () =>
        assert.equal(await villagesConnectionIdFor("system"), "B-talk", "old cleanup cannot remove B"),
      );
    } finally {
      a.gate.resolve();

      a.release();
      b.release();
      a.scope.dispose();
      b.scope.dispose();
    }
  }
  const a = fixture("A"),
    b = fixture("B");
  otherScope = b.scope;

  try {
    const exactFailure = new Error("exact read failure");
    a.scope.run(() => a.failRead(exactFailure));
    await a.scope.run(() => assert.rejects(readVillageConnectionSettings(), (error) => error === exactFailure));
    await a.scope.run(async () =>
      assert.equal(await villagesConnectionIdFor("system"), "A-talk", "selection retains its documented read fallback"),
    );
    a.scope.run(() => a.failRead());
    const saveError = new Error("exact settings save failure");
    a.scope.run(() => a.failSave(saveError));
    await a.scope.run(() =>
      assert.rejects(saveVillageConnectionSettings({ systemConnectionId: "failed" }), (error) => error === saveError),
    );
    assert.equal(a.records.size, 0, "a failed save has no committed result");
    a.scope.run(() => a.failSave());
    await a.scope.run(async () =>
      assert.deepEqual(await villagesImageConnectionChoice(), { enabled: false, connectionId: null }),
    );
    assert.equal(a.events.includes("agent-image"), false, "disabled images do not read the agent default");
    a.records.set(CONNECTIONS_DOC_ID, { revision: 1, data: { imageConnectionId: "" } });
    await a.scope.run(async () =>
      assert.deepEqual(await villagesImageConnectionChoice(), { enabled: true, connectionId: "A-image" }),
    );
    const providerError = new Error("exact provider failure");
    a.scope.run(() => a.failProvider(providerError));
    await a.scope.run(() =>
      assert.rejects(
        completeWithRoom(a.model, sentMessages, 100, { temperature: null }),
        (error) => error === providerError,
      ),
    );
    assert.deepEqual(a.tokens, [100], "provider exceptions do not trigger blank retries");
    const cancelled = new AbortController();
    const abortError = new Error("explicit cancelled request");
    a.scope.run(() => cancelled.abort(abortError));
    await a.scope.run(() =>
      assert.rejects(
        completeWithRoom(a.model, sentMessages, 100, { temperature: null, signal: cancelled.signal }),
        (error) => error === abortError,
      ),
    );
    assert.deepEqual(a.tokens, [100], "a request already aborted starts no provider call");

    a.scope.dispose();
    await b.scope.run(() =>
      assert.rejects(
        a.scope.run(() => readVillageConnectionSettings()),
        /not configured/,
      ),
    );
    await b.scope.run(() =>
      assert.rejects(
        a.scope.run(() => completeWithRoom(a.model, sentMessages, 100, { temperature: null })),
        /not configured/,
      ),
    );
    await b.scope.run(async () => assert.equal(await villagesConnectionIdFor("system"), "B-talk"));
    assert.deepEqual(b.tokens, []);
  } finally {
    a.release();
    b.release();
    a.scope.dispose();
    b.scope.dispose();
  }
}

/**
 * The id the choices are stored under.
 *
 * Written out rather than imported. It is a compatibility surface: renaming it
 * would orphan every player's choice, so the test should fail on a rename rather
 * than follow one.
 */
const CONNECTIONS_DOC_ID = "villages-connections";

async function main() {
  if (!process.env.VILLAGES_TEST_PACKAGED) await checkOwnedConnections();
  const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
  const Fastify = (await import("fastify")).default;
  const moduleUrl = (relativePath: string) => pathToFileURL(join(repoRoot, relativePath)).href;

  const { activate } = await import(
    moduleUrl(
      process.env.VILLAGES_TEST_PACKAGED
        ? "packages/villages/server.mjs"
        : "packages/villages/src/server/entry/index.ts",
    )
  );
  const { validateVillageSetupConnections, villagesConnectionIdFor, villagesImageConnectionChoice } = await import(
    moduleUrl("packages/villages/src/server/features/settings/connections.ts")
  );

  // ── Document store double ──────────────────────────────────────────────────
  // Same semantics as the Engine's own store and as the chat regression's: a
  // second insert under one id is a primary-key failure, and `update` returns
  // null when the revision moved underneath it.
  const documentsByKey = new Map<string, any>();
  const createdIds: string[] = [];
  let documentsThrow = false;
  const keyOf = (packageId: string, id: string) => `${packageId}::${id}`;
  const documents = {
    async list(packageId: string, kind: string) {
      return [...documentsByKey.values()].filter((row) => row.packageId === packageId && row.kind === kind);
    },
    async getById(packageId: string, id: string) {
      if (documentsThrow) throw new Error("The package document store is unreachable.");
      return documentsByKey.get(keyOf(packageId, id)) ?? null;
    },
    async create(input: any) {
      const stored = keyOf(input.packageId, input.id);
      if (documentsByKey.has(stored)) throw new Error("UNIQUE constraint failed: capability_documents.id");
      const row = { ...input, revision: 1 };
      documentsByKey.set(stored, row);
      createdIds.push(input.id);
      return row;
    },
    async update(input: any) {
      if (documentsThrow) throw new Error("The package document store is unreachable.");
      const stored = keyOf(input.packageId, input.id);
      const current = documentsByKey.get(stored);
      if (!current || current.revision !== input.expectedRevision) return null;
      const next = { ...current, ...input, revision: current.revision + 1 };
      documentsByKey.set(stored, next);
      return next;
    },
    async remove(packageId: string, id: string, expectedRevision: number) {
      const stored = keyOf(packageId, id);
      const current = documentsByKey.get(stored);
      if (!current || current.revision !== expectedRevision) return false;
      documentsByKey.delete(stored);
      return true;
    },
  };

  // ── Card and model doubles ─────────────────────────────────────────────────
  // A card arrives as a JSON *text* column, not an object. Serializing here
  // keeps the double honest about the shape a package actually receives.
  const library = [
    {
      id: "character-hana",
      comment: "Hana",
      data: JSON.stringify({
        name: "Hana",
        description: "{{char}} keeps bees.",
        personality: "Blunt.",
        first_mes: "Mind the bees.",
        tags: ["apiarist"],
      }),
    },
  ];

  /**
   * Every call a villager's conversation asked for, in order.
   *
   * Kept as a list rather than as "the last one" because one thing the player
   * does can be answered by more than one kind of call, and the order they land
   * in is not something a test should depend on.
   */
  const languageModels = {
    async resolveForRequest(request: any) {
      return {
        name: "Fixture connection",
        connectionId: request.connectionId ?? "engine-default",
        model: "fixture-model",
        maxContext: 8192,
        maxOutputTokens: 4096,
        fitContext(messages: any[], options: any) {
          return { messages, maxTokens: options?.maxTokens };
        },
        async chatComplete() {
          return { content: "Rain by evening, I wager.", finishReason: "stop" };
        },
      };
    },
  };

  /** What the Engine would report as this agent's own setup. Rewritten per assertion. */
  let agentConfig: { connectionId: string | null; settings?: Record<string, unknown> } | null = null;

  const resources = {
    async listCharacters(characterIds?: string[]) {
      if (!characterIds) return library.map((card) => ({ ...card }));
      return library.filter((card) => characterIds.includes(card.id)).map((card) => ({ ...card }));
    },
    async listPersonas() {
      return [];
    },
  };

  const logger = { debugOverride() {}, error() {}, info() {}, warn() {}, debug() {} };

  let applicationOwner: ReturnType<typeof activationScope>;
  const app = Fastify();
  const registrations: Array<{ prefix: string }> = [];
  let decisionRequests = 0;
  const context = {
    app: { db: { select: () => ({ from: () => ({ where: async () => [] }) }) } },
    api: {
      runtime: {
        logger,
        decisions: {
          evaluate: async () => {
            decisionRequests++;
            return null;
          },
        },
        persistence: {
          documents: villageFixtureDocuments(documents),
          async listChats() {
            return [];
          },
        },
        resources,
        languageModels,
        // `parseJsonish` only, like the live host.
        json: Object.freeze({ parseJsonish: (raw: string) => JSON.parse(raw) }),
        async getAgentConfig() {
          return agentConfig;
        },
        isDebugAgentsEnabled() {
          return false;
        },
      },
      async registerPrivilegedRoutes(routes: any, options: { prefix: string }) {
        applicationOwner = activationScope();
        registrations.push(options);
        await app.register(routes, { prefix: options.prefix });
        await app.ready();
        return () => {};
      },
      // Activation registers one prompt-context contributor, and the host hands
      // back the way to take it off again. What that block SAYS belongs to the
      // scene suite; here the double only has to carry the member, because an api
      // missing a call the package makes is a host that cannot start it at all.
      registerPromptContext() {
        return () => {};
      },
    },
  } as any;

  const get = (url: string) => app.inject({ method: "GET", url });
  const post = (url: string, payload?: any) => app.inject({ method: "POST", url, payload });
  const put = (url: string, payload?: any) => app.inject({ method: "PUT", url, payload });

  const deactivate = await activate(context);
  assert.equal((await get("/api/villages/interpretation-settings")).statusCode, 404);
  assert.equal((await get("/api/villages/interpretation-diagnostics/old-scene")).statusCode, 404);
  assert.equal(decisionRequests, 0, "Activation never probes the retired capability");
  if (process.env.VILLAGES_TEST_PACKAGED) {
    assert.ok(![...documentsByKey.values()].some((row) => row.kind === "chat"));
    await deactivate();
    await app.close();
    console.log(
      "Villages compiled package: synthetic public capability, storage, no model probe, no chat, protected routes ok",
    );
    return;
  }

  assert.deepEqual(registrations, [{ prefix: "/api/villages" }], "the package mounts one route prefix and no more");

  assert(applicationOwner);
  await applicationOwner.run(async () => {
    // ── The order the three steps are tried in ─────────────────────────────────
    // Driven through the resolver directly rather than through a route, because
    // two of the three purposes have no route yet: only narration is wired to a
    // caller, and the point here is the arithmetic, not the surface.
    assert.deepEqual(
      defaultVillageConnectionSettings(),
      { systemConnectionId: "", narrationConnectionId: "", imageConnectionId: "__villages_image_disabled__" },
      "a new village keeps image generation off until the player explicitly enables it",
    );

    agentConfig = null;
    assert.equal(
      await villagesConnectionIdFor("system"),
      null,
      "an agent that has never been configured asks for the Engine's own default rather than inventing an id",
    );
    assert.equal(await villagesConnectionIdFor("narration"), null);
    assert.equal(await villagesConnectionIdFor("image"), null);
    assert.deepEqual(
      await villagesImageConnectionChoice(),
      { enabled: false, connectionId: null },
      "the disabled image choice does not fall through to an agent or Engine image default",
    );

    agentConfig = { connectionId: "agent-talk", settings: { imageConnectionId: "agent-pictures" } };
    assert.equal(await villagesConnectionIdFor("system"), "agent-talk", "step two is the agent's own connection");
    assert.equal(await villagesConnectionIdFor("narration"), "agent-talk");
    assert.equal(await villagesConnectionIdFor("image"), null, "new villages keep image generation disabled");
    assert.deepEqual(
      await villagesImageConnectionChoice(),
      { enabled: false, connectionId: null },
      "the image choice remains disabled even when the agent has an image default",
    );

    // The empty string is the "Engine default" option, not a choice of a
    // connection whose id happens to be blank — so it must fall THROUGH the
    // second step rather than being handed to the Engine as a real id.
    agentConfig = { connectionId: "agent-talk", settings: { imageConnectionId: "" } };
    assert.equal(await villagesConnectionIdFor("image"), null, "a blank agent image field is not a connection id");

    // ── The choices live in a document of their own ────────────────────────────
    agentConfig = { connectionId: "agent-talk", settings: { imageConnectionId: "agent-pictures" } };

    const fresh = (await get("/api/villages/connections")).json();
    assert.deepEqual(
      fresh,
      { systemConnectionId: "", narrationConnectionId: "", imageConnectionId: "__villages_image_disabled__" },
      "the panel is told that a new village starts with image generation disabled",
    );

    const saved = await put("/api/villages/connections", {
      systemConnectionId: "connection-big",
      narrationConnectionId: "connection-small",
      imageConnectionId: "connection-brush",
    });
    assert.equal(saved.statusCode, 200);
    assert.deepEqual(saved.json(), {
      systemConnectionId: "connection-big",
      narrationConnectionId: "connection-small",
      imageConnectionId: "connection-brush",
    });
    assert.ok(
      createdIds.includes(CONNECTIONS_DOC_ID),
      `the choices are kept in the "${CONNECTIONS_DOC_ID}" document, not in the village record`,
    );

    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify([
          { id: "connection-big", provider: "openai" },
          { id: "connection-voice", provider: "audio" },
        ]),
        {
          headers: { "content-type": "application/json" },
        },
      );
    try {
      await validateVillageSetupConnections({
        systemConnectionId: "connection-big",
        narrationConnectionId: "connection-big",
        imageConnectionId: "__villages_image_disabled__",
      });
      await assert.rejects(
        validateVillageSetupConnections({
          systemConnectionId: "connection-big",
          narrationConnectionId: "connection-voice",
          imageConnectionId: "__villages_image_disabled__",
        }),
        /Choose a valid language connection/,
      );
    } finally {
      globalThis.fetch = originalFetch;
    }

    // And now step one beats step two, for all three purposes.
    assert.equal(await villagesConnectionIdFor("system"), "connection-big");
    assert.equal(await villagesConnectionIdFor("narration"), "connection-small");
    assert.equal(await villagesConnectionIdFor("image"), "connection-brush");
    assert.deepEqual(
      await villagesImageConnectionChoice(),
      { enabled: true, connectionId: "connection-brush" },
      "an explicit image connection enables image generation",
    );

    // A patch touches only what it carries. A picker that saves one box must not
    // quietly clear the other two.
    const patched = await put("/api/villages/connections", { narrationConnectionId: "connection-tinier" });
    assert.deepEqual(
      patched.json(),
      {
        systemConnectionId: "connection-big",
        narrationConnectionId: "connection-tinier",
        imageConnectionId: "connection-brush",
      },
      "leaving a field out of the patch is not the same as clearing it",
    );

    // ── Starting the village over leaves the choices alone ─────────────────────
    // Asserted on the document's revision rather than on the reply. A reset that
    // rewrote this document with identical values would still read back correctly
    // and would still be wrong, because it would have thrown away the revision a
    // concurrent save was written against.
    const versionBefore = documentsByKey.get(`villages::${CONNECTIONS_DOC_ID}`).revision;
    assert.equal((await post("/api/villages/setup/reset")).statusCode, 409);
    const resetRequest = { worldScope: (await get("/api/villages/")).json().worldScope };
    const resetReply = await post("/api/villages/setup/reset", resetRequest);
    assert.equal(resetReply.statusCode, 200, resetReply.body);
    assert.equal((await post("/api/villages/setup/reset", { worldScope: "stale" })).statusCode, 409);

    const villageKey = keyOf("villages", "villages-village");
    const village = documentsByKey.get(villageKey);
    documentsByKey.set(villageKey, { ...village, data: { ...village.data, projects: [{ id: "legacy-work" }] } });
    const archivedScene = await documents.create({
      packageId: "villages",
      id: SESSION_PREFIX + "legacy-scene",
      kind: SESSION_KIND,
      data: { status: "closed" },
    });
    const legacyDocuments = structuredClone(documentsByKey);
    const unsupported = await post("/api/villages/setup/reset", resetRequest);
    assert.equal(unsupported.statusCode, 500);
    assert.match(unsupported.body, /Unsupported Village format/);
    assert.deepEqual(documentsByKey, legacyDocuments);
    documentsByKey.set(villageKey, village);
    documentsByKey.delete(keyOf("villages", archivedScene.id));

    const versionAfter = documentsByKey.get(`villages::${CONNECTIONS_DOC_ID}`).revision;
    assert.equal(versionAfter, versionBefore, "starting the village over does not touch the connection document");
    assert.deepEqual(
      (await get("/api/villages/connections")).json(),
      {
        systemConnectionId: "connection-big",
        narrationConnectionId: "connection-tinier",
        imageConnectionId: "connection-brush",
      },
      "so the player does not have to enter their model choices a second time",
    );

    // ── What the route will and will not store ────────────────────────────────
    // Note the asymmetry: an id that names a connection the agent does not have is
    // ACCEPTED. Whether a connection exists is the Engine's question, asked when
    // the connection is used, and the panel draws an id it cannot find as
    // "Missing" — refusing it here would only make a stale choice un-clearable.
    assert.equal(
      (await put("/api/villages/connections", { systemConnectionId: "connection-that-never-existed" })).statusCode,
      200,
      "the route stores what the panel sends and leaves existence to the Engine",
    );

    assert.equal(
      (await put("/api/villages/connections", { systemConnectionId: "x".repeat(200) })).statusCode,
      400,
      "but a pasted blob is not a connection id",
    );
    assert.equal(
      (await get("/api/villages/connections")).json().systemConnectionId,
      "connection-that-never-existed",
      "a refused save leaves what was already stored exactly as it was",
    );

    // A non-string is coerced rather than rejected, the same way every other
    // patch in this package treats its input: the panel only ever sends strings,
    // and the store's job is to never hold anything else.
    assert.equal(
      (await put("/api/villages/connections", { narrationConnectionId: 42 })).json().narrationConnectionId,
      "",
      "a number is read as 'no choice' rather than as an id",
    );

    assert.equal(
      (await put("/api/villages/connections", { systemConnectionId: "" })).json().systemConnectionId,
      "",
      "clearing a picker back to the Engine default is a save like any other",
    );
    assert.equal(await villagesConnectionIdFor("system"), "agent-talk", "and it falls straight back to the agent");

    // ── A store that hiccuped costs a model choice, not a conversation ────────
    await put("/api/villages/connections", { narrationConnectionId: "connection-small" });
    documentsThrow = true;
    assert.equal(
      await villagesConnectionIdFor("narration"),
      "agent-talk",
      "an unreadable settings document falls through to the agent instead of failing the villager's reply",
    );
    assert.equal(
      (await get("/api/villages/connections")).statusCode,
      500,
      "the panel, unlike a villager, is told that the store is unreachable",
    );
    documentsThrow = false;

    // A cleared narration choice falls back to the agent connection. Venue reply calls use this resolver.
    await put("/api/villages/connections", { narrationConnectionId: "" });
    assert.equal(await villagesConnectionIdFor("narration"), "agent-talk");

    // ── The agent default is only ever read through the resolver ──────────────
    // `villagesAgentConnectionId` is the second step of the chain. A service that
    // called it directly would skip the player's choice entirely, silently, for
    // that one call — which is exactly the bug this rewiring was for. So the
    // accessor is pinned to its two legitimate readers: its own definition, and
    // the resolver that makes up the chain.
    const servicesRoot = join(repoRoot, "packages/villages/src/server");
    for (const relativePath of [
      "features/scenes/writing-service.ts",
      "features/founding/village-bootstrap.ts",
      "features/founding/village-bootstrap-service.ts",
      "features/residents/wishes/service.ts",
      "features/world/village.ts",
      "features/world/village-service.ts",
      "features/residents/resident-agenda-service.ts",
      "features/venues/residence-service.ts",
    ]) {
      const source = await readFile(join(servicesRoot, relativePath), "utf8");
      assert.equal(
        source.includes("villagesAgentConnectionId("),
        false,
        `${relativePath} must ask which connection to use through villagesConnectionIdFor, not for the agent default`,
      );
    }

    // The village still has a document of its own, and it is not the connection
    // document wearing its name — which is the plainest way to say that the two
    // never merged into one record.
    assert.ok(
      [...documentsByKey.keys()].some(
        (stored) => stored.startsWith("villages::") && stored !== `villages::${CONNECTIONS_DOC_ID}`,
      ),
      "the village record is still its own document",
    );

    // The package must not have grown a private Engine import to do any of this.
    // Which connections exist is the Engine's own list and the panel reads it from
    // `/api/connections`; reaching into the connection store would be a second,
    // silently diverging copy of it.
    const boundary = JSON.parse(await readFile(join(repoRoot, "packages/villages/engine-boundary.json"), "utf8"));
    assert.deepEqual(boundary.privateEngineImports, [], "the connection pickers add no private Engine import");

    process.stdout.write("Villages connections regression: order, document, reset, route, call site ok\n");
  });
}

await main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
