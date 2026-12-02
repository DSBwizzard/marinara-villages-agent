import { agendaChangeSources, recordAgendaChanges } from "../../domain/rules/agenda-changes.js";
import { villageNow } from "../time/clock-gate.js";
import type { CapabilityDocumentStore } from "@marinara-engine/shared";
import { AsyncLocalStorage } from "node:async_hooks";
import { coerceVillageState, defaultVillageState } from "../../domain/decoding/village-codec.js";
import type { VillageMemoryWrite, VillageRepository } from "../../domain/models/world-repository.js";
import type { VillageState } from "../../domain/models/world.js";
import { asRecord } from "../../domain/rules/coerce.js";
import { memoryObject, memoryRequire } from "../../domain/rules/memory-integrity.js";
import { VillagesRequestError } from "../../domain/rules/errors.js";
import { VILLAGES_PACKAGE_ID } from "../engine/runtime-host.js";
import { assertVenueOwnership } from "../operations/operation-context.js";
import { MAX_WRITE_ATTEMPTS } from "./document-store.js";
import {
  assertMemoryWorld,
  createMemoryPayloadStore,
  emptyMemoryPayload,
  readMemoryHead,
  type MemoryHead,
} from "./memory-payload-store.js";
import { withRepairWork } from "./repair-gate.js";
import { validateBackgroundJobRecord } from "./background-responses.js";
import type { Job } from "../../domain/models/background-model.js";
import { readSceneRetryRecord } from "./scene-retry-record.js";
type CapabilityDocumentRecord = NonNullable<Awaited<ReturnType<CapabilityDocumentStore["getById"]>>>;
const VILLAGE_DOC_ID = "villages-village";
const historyFields = ["continuity", "episodes", "worldPlaces", "mailbox"] as const;
export function readVillageRoot(record: CapabilityDocumentRecord | null) {
  if (!record) return null;
  memoryRequire(
    record.id === VILLAGE_DOC_ID &&
      record.packageId === VILLAGES_PACKAGE_ID &&
      record.kind === "village" &&
      Number.isSafeInteger(record.revision) &&
      record.revision > 0,
    "invalid Village document identity",
  );
  const raw = record.data;
  memoryObject(raw);
  if (raw.version !== 20 || Object.hasOwn(raw, "projects"))
    throw new VillagesRequestError(
      500,
      "Unsupported Village format. Start a fresh Village.",
      "VILLAGE_FORMAT_UNSUPPORTED",
    );
  memoryRequire(!historyFields.some((key) => Object.hasOwn(raw, key)), "history cannot be stored in the Village root");
  readMemoryHead(raw.memoryHead);
  if (raw.sceneRetry !== undefined) {
    memoryRequire(typeof raw.seed === "string" && typeof raw.setupAt === "string", "invalid Scene Retry world");
    readSceneRetryRecord(raw as { seed: string; setupAt: string });
  }
  return raw;
}
function blockHistory(state: VillageState) {
  for (const key of historyFields)
    Object.defineProperty(state, key, {
      configurable: true,
      enumerable: false,
      get() {
        throw new Error("Memories were not loaded for this operation.");
      },
      set() {
        throw new Error("Memories were not loaded for this operation.");
      },
    });
}
function encodeRoot(state: VillageState, memoryHead: MemoryHead | null) {
  return {
    ...Object.fromEntries(
      Object.keys(state)
        .filter((key) => !historyFields.includes(key as never))
        .map((key) => [key, state[key as keyof VillageState]]),
    ),
    memoryHead,
  };
}
/** Ordinary world reads never materialize history; memory consumers opt in. */
export function createVillageRepository(
  documents: () => CapabilityDocumentStore,
  warn: (message: string) => void = () => {},
): VillageRepository & Required<Pick<VillageRepository, "withAuthorityLock">> {
  const payloadStores = new WeakMap<CapabilityDocumentStore, ReturnType<typeof createMemoryPayloadStore>>();
  function memoryStore(store: CapabilityDocumentStore) {
    let payloads = payloadStores.get(store);
    if (!payloads) payloadStores.set(store, (payloads = createMemoryPayloadStore(store)));
    return payloads;
  }
  const ownership = new AsyncLocalStorage<{ active: boolean }>();
  let tail: Promise<void> = Promise.resolve();
  async function withAuthorityLock<T>(work: () => Promise<T>): Promise<T> {
    if (ownership.getStore()?.active) return work();
    const previous = tail;
    let release!: () => void;
    tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    const token = { active: true };
    try {
      return await ownership.run(token, work);
    } finally {
      token.active = false;
      release();
    }
  }
  async function load(store: CapabilityDocumentStore, options?: VillageMemoryWrite) {
    const payloads = memoryStore(store);
    const include = options?.memories;
    for (let attempt = 0; attempt < MAX_WRITE_ATTEMPTS; attempt++) {
      const record = await store.getById(VILLAGES_PACKAGE_ID, VILLAGE_DOC_ID),
        raw = readVillageRoot(record);
      if (!raw) return { record, head: null, state: defaultVillageState(), loaded: true };
      const head = readMemoryHead(raw.memoryHead);
      let state = coerceVillageState({ ...raw, ...emptyMemoryPayload() }, { holdDamagedDeparture: true });
      if (head) assertMemoryWorld(head, state);
      const loaded = !head || include === true || (typeof include === "function" && include(state));
      if (loaded && head) {
        const payload = await payloads.read(head, state);
        if (!payload) {
          const fresh = await store.getById(VILLAGES_PACKAGE_ID, VILLAGE_DOC_ID);
          const current = readVillageRoot(fresh);
          if (current && readMemoryHead(current.memoryHead)?.id !== head.id) continue;
          throw new Error("The committed Memories payload is missing.");
        }
        state = coerceVillageState({ ...raw, ...payload }, { holdDamagedDeparture: true });
      } else if (!loaded) blockHistory(state);
      return { record, head, state, loaded };
    }
    throw new Error("Memories kept changing while being read. Please try again.");
  }
  return {
    withAuthorityLock,
    async readAuthority(options) {
      return withRepairWork(async () => (await load(documents(), options)).state);
    },
    async mutateAuthority(update, options) {
      return withRepairWork(() =>
        withAuthorityLock(async () => {
          const store = documents(),
            payloads = memoryStore(store);
          for (let attempt = 0; attempt < MAX_WRITE_ATTEMPTS; attempt++) {
            const { record, head, state, loaded } = await load(store, options);
            const identity = JSON.stringify([state.seed, state.setupAt]);
            const beforeAgenda = agendaChangeSources(state);
            const previousZone = state.timeZone;
            const previousOffset = state.clock?.advanceMs;
            const changed = await update(state);
            assertVenueOwnership();
            if (changed === false) return;
            memoryRequire(state.version === 20, "invalid Village mutation format");
            memoryRequire(
              loaded || identity === JSON.stringify([state.seed, state.setupAt]),
              "world reset requires Memories",
            );
            if (
              !options?.restoreCheckpoint &&
              identity === JSON.stringify([state.seed, state.setupAt]) &&
              previousZone === state.timeZone &&
              previousOffset === state.clock?.advanceMs
            )
              recordAgendaChanges(state, beforeAgenda, villageNow(state.clock?.advanceMs ?? 0));
            const nextHead = loaded ? await payloads.prepare(state, head, record?.revision ?? 0) : head;
            const stamp = new Date().toISOString();
            const data: ReturnType<typeof encodeRoot> & { sceneRetry?: unknown; returnCatchup?: unknown } = encodeRoot(
              state,
              nextHead,
            );
            if (identity === JSON.stringify([state.seed, state.setupAt])) {
              if (state.returnCatchup?.captureDamaged || state.returnCatchup?.deferredCaptureDamaged) {
                const saved = asRecord(asRecord(record?.data).returnCatchup);
                const { captureDamaged, deferredCaptureDamaged, ...tracking } = state.returnCatchup;
                data.returnCatchup = {
                  ...tracking,
                  ...(captureDamaged ? { capture: saved.capture } : {}),
                  ...(deferredCaptureDamaged
                    ? { deferredCapture: saved.deferredCapture, deferredReturnAt: saved.deferredReturnAt }
                    : {}),
                };
              }
              const previous = readSceneRetryRecord({
                seed: state.seed,
                setupAt: state.setupAt,
                sceneRetry: (record?.data as { sceneRetry?: unknown } | undefined)?.sceneRetry,
              });
              const capture = options?.captureSceneRetry?.();
              if (capture) {
                const { replaces, ...next } = capture;
                memoryRequire(
                  loaded && nextHead && (!replaces || previous?.episodeId === replaces),
                  "Scene Retry owner changed",
                );
                data.sceneRetry = { ...next, before: replaces ? previous!.before : head, after: nextHead };
                readSceneRetryRecord({ ...state, sceneRetry: data.sceneRetry });
              } else if (capture === undefined && previous) data.sceneRetry = previous;
            }
            for (const source of options?.sourceJobs ?? []) {
              const row = await store.getById(VILLAGES_PACKAGE_ID, source.slot);
              memoryRequire(
                row?.id === source.slot &&
                  row.packageId === VILLAGES_PACKAGE_ID &&
                  row.kind === "background-work" &&
                  Number.isSafeInteger(row.revision) &&
                  row.revision > 0,
                "source job is missing or changed",
              );
              validateBackgroundJobRecord(row);
              const job = row.data as Job;
              memoryRequire(
                job.seed === state.seed &&
                  job.id === source.id &&
                  job.instanceId === source.instanceId &&
                  job.attempt === source.attempt &&
                  typeof source.owner === "string" &&
                  source.owner.length > 0 &&
                  job.owner === source.owner &&
                  ["queued", "running"].includes(job.status) &&
                  !job.replacement,
                "source job changed before publication",
              );
            }
            let committed = false;
            try {
              if (record)
                committed = !!(await store.update({
                  id: VILLAGE_DOC_ID,
                  packageId: VILLAGES_PACKAGE_ID,
                  expectedRevision: record.revision,
                  name: state.name || "Village record",
                  description: "Current Village authority and committed history reference",
                  data,
                  updatedAt: stamp,
                }));
              else {
                await store.create({
                  id: VILLAGE_DOC_ID,
                  packageId: VILLAGES_PACKAGE_ID,
                  kind: "village",
                  name: state.name || "Village record",
                  description: "Current Village authority and committed history reference",
                  data,
                  createdAt: stamp,
                  updatedAt: stamp,
                });
                committed = true;
              }
            } catch (error) {
              // Ambiguous publication retains its intent. Recovery replays saved
              // operation receipts, never provider requests.
              if (record || !(await store.getById(VILLAGES_PACKAGE_ID, VILLAGE_DOC_ID))) throw error;
            }
            try {
              await payloads.cleanup(async () => {
                const current = await store.getById(VILLAGES_PACKAGE_ID, VILLAGE_DOC_ID),
                  raw = readVillageRoot(current);
                return { revision: current?.revision ?? 0, head: raw ? readMemoryHead(raw.memoryHead) : null };
              });
            } catch {
              warn("Memory payload housekeeping remains pending; committed progress is retained.");
            }
            if (!committed) continue;
            payloads.published(nextHead);
            return;
          }
          throw new Error("The village kept changing while it was being saved. Please try again.");
        }),
      );
    },
  };
}
