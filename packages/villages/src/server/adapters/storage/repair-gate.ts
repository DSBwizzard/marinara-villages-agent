import { AsyncLocalStorage } from "node:async_hooks";
import type { CapabilityDocumentStore } from "@marinara-engine/shared";
type CapabilityDocumentRecord = NonNullable<Awaited<ReturnType<CapabilityDocumentStore["getById"]>>>;
import { createActivationBinding } from "../engine/activation-scope.js";
import { conflict, VillagesRequestError } from "../../domain/rules/errors.js";
import { createRepairTransactionCodec, type ReplayWrite } from "./repair-transaction-codec.js";
import { BACKGROUND_COMPLETION_KIND, retainReplacedBackgroundReceipts } from "./background-completions.js";
import {
  repairClock,
  repairDigest,
  repairDocumentDigest,
  type RepairDocument,
  type RepairWrite,
  type RepairRead,
  type RepairTransaction,
} from "./repair-document.js";
export { repairDigest, repairDocumentDigest } from "./repair-document.js";
export type { RepairDocument, RepairWrite, RepairRead, RepairTransaction } from "./repair-document.js";

const PACKAGE = "villages";
const CONTROL = "villages-repair-control";
const simulations = new WeakMap<CapabilityDocumentStore, () => boolean>();
export const isRepairSimulation = (documents: CapabilityDocumentStore) => simulations.get(documents)?.() ?? false;
type PageInventory = { active: boolean; pages?: Promise<Map<string, CapabilityDocumentRecord | null>> };
type Context = {
  epoch: number;
  owners?: { active: boolean }[];
  administrative?: boolean;
  transaction?: Map<string, RepairWrite>;
  revisions?: Map<string, number>;
  inventory?: PageInventory;
};
type Control = { version: 3; epoch: number; pending?: { id: string; writes: string } };
/** Shared only by activations using the same canonical Engine backend. */
export type RepairAdmission = {
  epoch: number;
  active: number;
  exclusive: object | null;
  idle: Set<() => void>;
  maintenance: { done: Promise<void>; finish(): void } | null;
};
export const createRepairAdmission = (): RepairAdmission => ({
  epoch: 0,
  active: 0,
  exclusive: null,
  idle: new Set(),
  maintenance: null,
});
const clean = (row: CapabilityDocumentRecord | null): RepairDocument | null =>
  row ? { id: row.id, kind: row.kind, name: row.name, description: row.description, data: row.data } : null;

/** One activation owns admission, read isolation and durable multi-document replay.
 * Provider work never runs inside a transaction. Old admitted work cannot write after restore.
 */
export function createRepairGate(backing: CapabilityDocumentStore, admission = createRepairAdmission()) {
  let allocatedBytes = 0;
  const allocationKinds = new Set([
    BACKGROUND_COMPLETION_KIND,
    "generation-response",
    "memory-payload",
    "memory-page",
    "repair-snapshot",
    "repair-undo",
    "operation-evidence",
    "sprite-file",
  ]);
  const raw: CapabilityDocumentStore = new Proxy(backing, {
    get(target, key) {
      const value = Reflect.get(target, key);
      if (key === "update")
        return async (input: Parameters<CapabilityDocumentStore["update"]>[0]) => {
          if (input.packageId === PACKAGE && input.id === "villages-village" && Object.hasOwn(input, "data")) {
            const before = await target.getById(PACKAGE, input.id);
            if (before && before.revision === input.expectedRevision)
              await retainReplacedBackgroundReceipts(raw, before, input.data);
          }
          return target.update(input);
        };
      if (key === "remove")
        return async (...args: Parameters<CapabilityDocumentStore["remove"]>) => {
          const [packageId, id, expectedRevision] = args;
          if (packageId === PACKAGE && id === "villages-village") {
            const before = await target.getById(packageId, id);
            if (before && before.revision === expectedRevision) await retainReplacedBackgroundReceipts(raw, before);
          }
          return target.remove(...args);
        };
      if (key !== "create") return typeof value === "function" ? value.bind(target) : value;
      return (input: Parameters<CapabilityDocumentStore["create"]>[0]) => {
        // An estimate may overcount a failed create, but never understates attempted allocation.
        if (allocationKinds.has(input.kind)) {
          allocatedBytes += Buffer.byteLength(JSON.stringify(input.data));
          if (input.kind === "sprite-file" && Number.isSafeInteger((input.data as any)?.bytes))
            allocatedBytes += Math.max(0, (input.data as any).bytes);
        }
        return target.create(input);
      };
    },
  });
  const codec = createRepairTransactionCodec(raw);
  const context = new AsyncLocalStorage<Context>();
  const activation = {};
  let ready: Promise<void> | undefined;
  let readyEpoch: number | undefined;
  let controlRevision = 0;
  let alive = true;
  const listeners = new Set<() => void>();
  const isIdle = () => admission.active === 0 && admission.exclusive === null;
  function notifyIdle() {
    if (!isIdle()) return;
    for (const listener of admission.idle) {
      try {
        listener();
      } catch {
        /* Housekeeping cannot change the saved operation's outcome. */
      }
    }
  }
  const requireAlive = () => {
    if (!alive) throw conflict("This Village runtime is no longer active.");
  };
  async function physicalGet(packageId: string, id: string): Promise<CapabilityDocumentRecord | null> {
    const owner = context.getStore(),
      inventory = owner?.inventory;
    for (;;) {
      if (
        !owner?.administrative ||
        !inventory?.active ||
        admission.exclusive !== activation ||
        packageId !== PACKAGE ||
        !id.startsWith("villages-memory-page-")
      )
        return raw.getById(packageId, id);
      // Engine point lookups scan its table; one private inventory avoids repeated administrative scans.
      const loading = (inventory.pages ??= raw.list(PACKAGE, "memory-page").then((rows) => {
        const pages = new Map<string, CapabilityDocumentRecord | null>();
        for (const row of rows) {
          if (row.packageId !== PACKAGE || row.kind !== "memory-page" || pages.has(row.id))
            throw conflict("The saved history page inventory is invalid.");
          pages.set(row.id, row);
        }
        return pages;
      }));
      let pages: Map<string, CapabilityDocumentRecord | null>;
      try {
        pages = await loading;
      } catch (error) {
        if (inventory.pages === loading) inventory.pages = undefined;
        throw error;
      }
      if (inventory.pages !== loading) continue;
      if (!pages.has(id)) {
        // Kind membership cannot prove absence: a conflicting record may use another kind.
        const row = await raw.getById(packageId, id);
        if (inventory.pages !== loading) continue;
        pages.set(id, row);
      }
      return structuredClone(pages.get(id)!);
    }
  }
  function invalidatePage(packageId: string, id: string) {
    if (packageId === PACKAGE && id.startsWith("villages-memory-page-")) {
      const inventory = context.getStore()?.inventory;
      if (inventory) inventory.pages = undefined;
    }
  }
  function beginMaintenance() {
    let finish!: () => void;
    const done = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const hold = { done, finish };
    admission.maintenance = hold;
    return hold;
  }

  async function saveControl(input: {
    version: 3;
    epoch: number;
    pending?: { id: string; writes: RepairWrite[] };
  }): Promise<Control> {
    requireAlive();
    const now = new Date().toISOString();
    const old = await raw.getById(PACKAGE, CONTROL);
    if (old && old.revision !== controlRevision) throw conflict("Repair ownership changed. Reopen REPAIR.");
    const data: Control = {
      version: 3,
      epoch: input.epoch,
      ...(input.pending
        ? { pending: { id: input.pending.id, writes: await codec.encodeWrites(input.pending.writes) } }
        : {}),
    };
    const fields = {
      id: CONTROL,
      packageId: PACKAGE,
      name: "Repair recovery",
      description: "Durable local recovery",
      data,
      updatedAt: now,
    };
    requireAlive();
    if (old) {
      const saved = await raw.update({ ...fields, expectedRevision: old.revision });
      if (!saved) throw conflict("Repair recovery changed. Try again.");
      controlRevision = saved.revision;
    } else {
      const saved = await raw.create({ ...fields, kind: "repair-control", createdAt: now });
      controlRevision = saved.revision;
    }
    return data;
  }
  async function replay(pending: { id: string; writes: ReplayWrite[] }) {
    const prepared: { write: ReplayWrite; current: CapabilityDocumentRecord | null }[] = [];
    for (const write of pending.writes) {
      requireAlive();
      const id = write.id;
      const current = await physicalGet(PACKAGE, id);
      requireAlive();
      const digest = repairDocumentDigest(clean(current));
      if (digest !== repairDocumentDigest(write.after) && digest !== write.beforeDigest)
        throw conflict("Repair recovery found a changed record. Saved recovery has been retained.");
      prepared.push({ write, current });
    }
    for (const { write, current } of prepared) {
      requireAlive();
      const id = write.id;
      if (repairDocumentDigest(clean(current)) === repairDocumentDigest(write.after)) continue;
      if (!write.after) {
        if (current && !(await raw.remove(PACKAGE, id, current.revision))) throw conflict("Repair deletion changed.");
      } else {
        let data = write.after.data;
        if (
          id === "villages-village" &&
          current &&
          (data as Record<string, unknown>).seed === (current.data as Record<string, unknown>).seed &&
          (data as Record<string, unknown>).setupAt === (current.data as Record<string, unknown>).setupAt
        )
          data = { ...(data as object), clock: repairClock(current.data, data) };
        const fields = { ...write.after, data, packageId: PACKAGE, updatedAt: new Date().toISOString() };
        if (current) {
          if (!(await raw.update({ ...fields, expectedRevision: current.revision })))
            throw conflict("Repair record changed.");
        } else await raw.create({ ...fields, createdAt: fields.updatedAt });
      }
    }
    await saveControl({ version: 3, epoch: admission.epoch });
  }
  async function ensureReady() {
    while (admission.maintenance && !(context.getStore()?.administrative && admission.exclusive === activation))
      await admission.maintenance.done;
    if (readyEpoch !== undefined && readyEpoch !== admission.epoch) {
      ready = undefined;
      readyEpoch = undefined;
    }
    if (!ready) {
      requireAlive();
      ready = (async () => {
        for (;;) {
          while (admission.maintenance && !(context.getStore()?.administrative && admission.exclusive === activation))
            await admission.maintenance.done;
          requireAlive();
          if (admission.exclusive && !(context.getStore()?.administrative && admission.exclusive === activation))
            throw conflict("REPAIR is saving. Try again after it finishes.", "STORAGE_SETTLING");
          const observedEpoch = admission.epoch,
            row = await raw.getById(PACKAGE, CONTROL);
          requireAlive();
          if (observedEpoch !== admission.epoch || admission.maintenance) continue;
          if (admission.exclusive && !(context.getStore()?.administrative && admission.exclusive === activation))
            throw conflict("REPAIR is saving. Try again after it finishes.", "STORAGE_SETTLING");
          const saved = row?.data as Control | undefined;
          if (row && (saved?.version !== 3 || !Number.isSafeInteger(saved.epoch) || saved.epoch < 0))
            throw conflict("The repair recovery record is invalid.");
          if (!row || !Object.hasOwn(saved!, "pending")) {
            // Reading settled recovery metadata needs no exclusion from ordinary gameplay.
            controlRevision = row?.revision ?? 0;
            admission.epoch = Math.max(admission.epoch, saved?.epoch ?? 0);
            readyEpoch = admission.epoch;
            return;
          }
          const pending = saved!.pending;
          if (
            !pending ||
            typeof pending !== "object" ||
            Array.isArray(pending) ||
            Object.getPrototypeOf(pending) !== Object.prototype ||
            typeof pending.id !== "string" ||
            !pending.id.trim() ||
            !Object.hasOwn(pending, "writes")
          )
            throw conflict("The repair recovery record is invalid.");
          const owned = context.getStore()?.owners?.filter((owner) => owner.active).length ?? 0;
          if (admission.exclusive || admission.active > owned)
            throw conflict("Earlier Village work is still settling. Try again after it finishes.", "STORAGE_SETTLING");
          admission.exclusive = activation;
          const recovering = beginMaintenance();
          const inventory: PageInventory = { active: true };
          try {
            const fresh = await raw.getById(PACKAGE, CONTROL);
            if (fresh?.revision !== row.revision) continue;
            controlRevision = row.revision;
            admission.epoch = Math.max(admission.epoch, saved!.epoch);
            await context.run({ epoch: admission.epoch, administrative: true, inventory }, async () =>
              replay({ id: pending.id, writes: await codec.decodeWrites(pending.writes) }),
            );
            readyEpoch = admission.epoch;
            return;
          } finally {
            inventory.active = false;
            inventory.pages = undefined;
            if (admission.exclusive === activation) admission.exclusive = null;
            if (admission.maintenance === recovering) admission.maintenance = null;
            recovering.finish();
            notifyIdle();
          }
        }
      })().catch((error) => {
        ready = undefined;
        throw error;
      });
    }
    await ready;
  }
  async function work<T>(fn: () => Promise<T>): Promise<T> {
    requireAlive();
    await ensureReady();
    while (
      readyEpoch !== admission.epoch ||
      (admission.maintenance && !(context.getStore()?.administrative && admission.exclusive === activation))
    ) {
      if (admission.maintenance) await admission.maintenance.done;
      await ensureReady();
    }
    requireAlive();
    const inherited = context.getStore();
    if (inherited) {
      if (inherited.epoch !== admission.epoch)
        throw conflict("The world was restored. This older action cannot change it.");
      if (inherited.administrative && admission.exclusive === activation) return fn();
    }
    if (admission.exclusive) throw conflict("REPAIR is saving. Try again after it finishes.");
    const owner = { active: true };
    admission.active++;
    try {
      return await context.run({ epoch: admission.epoch, owners: [...(inherited?.owners ?? []), owner] }, fn);
    } finally {
      owner.active = false;
      admission.active--;
      notifyIdle();
    }
  }
  function assertWrite() {
    const owner = context.getStore();
    if (owner?.epoch !== undefined && owner.epoch !== admission.epoch)
      throw conflict("An older action cannot change the restored world.");
    if (admission.exclusive && !(owner?.administrative && admission.exclusive === activation))
      throw conflict("REPAIR is saving. Try again.");
  }
  let readSet: Map<string, RepairRead> | undefined;
  let listSet: Map<string, string> | undefined;
  async function get(packageId: string, id: string): Promise<CapabilityDocumentRecord | null> {
    await ensureReady();
    if (admission.exclusive && !(context.getStore()?.administrative && admission.exclusive === activation))
      throw conflict("REPAIR is saving. Try again.");
    const staged = context.getStore()?.transaction?.get(id);
    if (staged)
      return staged.after
        ? {
            ...structuredClone(staged.after),
            packageId,
            revision: context.getStore()?.revisions?.get(id) ?? 1,
            createdAt: "",
            updatedAt: "",
          }
        : null;
    const row = await physicalGet(packageId, id);
    if (context.getStore()?.transaction) {
      const digest = repairDocumentDigest(clean(row)),
        prior = readSet?.get(id);
      if (prior && prior.digest !== digest) throw conflict("A reviewed record changed during preparation.");
      readSet?.set(id, { id, digest });
    }
    return row;
  }
  const documents: CapabilityDocumentStore = {
    getById: get,
    async list(packageId, kind) {
      await ensureReady();
      if (admission.exclusive && !(context.getStore()?.administrative && admission.exclusive === activation))
        throw conflict("REPAIR is saving. Try again.");
      const rows = await raw.list(packageId, kind);
      const staged = context.getStore()?.transaction;
      if (!staged) return rows;
      const digest = repairDigest(rows.map(clean).sort((a, b) => a!.id.localeCompare(b!.id))),
        prior = listSet?.get(kind);
      if (prior && prior !== digest) throw conflict("Related records changed during preparation.");
      listSet?.set(kind, digest);
      const result = new Map(rows.map((row) => [row.id, row]));
      for (const [id, write] of staged) {
        if (write.after?.kind === kind)
          result.set(id, {
            ...structuredClone(write.after),
            packageId,
            revision: context.getStore()?.revisions?.get(id) ?? 1,
            createdAt: "",
            updatedAt: "",
          });
        else if (write.before?.kind === kind) result.delete(id);
      }
      return [...result.values()];
    },
    async create(input) {
      await ensureReady();
      assertWrite();
      const staged = context.getStore()?.transaction;
      if (!staged) {
        try {
          return await raw.create(input);
        } finally {
          invalidatePage(input.packageId, input.id);
        }
      }
      const old = await get(input.packageId, input.id);
      if (old) throw conflict("That record already exists.");
      staged.set(input.id, {
        before: staged.get(input.id)?.before ?? null,
        after: structuredClone(clean({ ...input, revision: 1 })),
      });
      context.getStore()?.revisions?.set(input.id, 1);
      return { ...input, revision: 1 };
    },
    async update(input) {
      await ensureReady();
      assertWrite();
      const staged = context.getStore()?.transaction;
      if (!staged) {
        try {
          return await raw.update(input);
        } finally {
          invalidatePage(input.packageId, input.id);
        }
      }
      const old = await get(input.packageId, input.id);
      if (!old || old.revision !== input.expectedRevision) return null;
      const after = { ...old, ...input, revision: old.revision + 1 };
      staged.set(input.id, {
        before: staged.has(input.id) ? staged.get(input.id)!.before : clean(old),
        after: structuredClone(clean(after)),
      });
      context.getStore()?.revisions?.set(input.id, after.revision);
      return after;
    },
    async remove(packageId, id, revision) {
      await ensureReady();
      assertWrite();
      const staged = context.getStore()?.transaction;
      if (!staged) {
        try {
          return await raw.remove(packageId, id, revision);
        } finally {
          invalidatePage(packageId, id);
        }
      }
      const old = await get(packageId, id);
      if (!old || old.revision !== revision) return false;
      staged.set(id, { before: staged.has(id) ? staged.get(id)!.before : clean(old), after: null });
      context.getStore()?.revisions?.delete(id);
      return true;
    },
  };
  async function alone<T>(
    fn: () => Promise<T>,
    mode: "repair" | "cleanup" | "scene-retry" | "departure-recovery" = "repair",
  ) {
    await ensureReady();
    while (
      readyEpoch !== admission.epoch ||
      (admission.maintenance && !(context.getStore()?.administrative && admission.exclusive === activation))
    ) {
      if (admission.maintenance) await admission.maintenance.done;
      await ensureReady();
    }
    const inherited = context.getStore();
    if (inherited && inherited.epoch !== admission.epoch)
      throw conflict("The world was restored. This older action cannot change it.");
    const owned = context.getStore()?.owners?.filter((owner) => owner.active).length ?? 0;
    requireAlive();
    if (admission.exclusive || admission.active > owned) {
      if (mode === "scene-retry")
        throw new VillagesRequestError(
          409,
          "Other Village work is saving. Choose Recover saved retry in the Scene menu to finish without a new GM request.",
          "SCENE_RETRY_BUSY",
        );
      if (mode === "departure-recovery") throw conflict("Earlier Village work is still settling.", "STORAGE_SETTLING");
      throw conflict("Other Village work is active. Let it finish, then try REPAIR again.");
    }
    admission.exclusive = activation;
    const maintenance = mode === "cleanup" || mode === "departure-recovery" ? beginMaintenance() : null;
    const inventory: PageInventory = { active: true };
    try {
      return await context.run({ epoch: admission.epoch, administrative: true, inventory }, fn);
    } finally {
      inventory.active = false;
      inventory.pages = undefined;
      if (admission.exclusive === activation) admission.exclusive = null;
      if (maintenance) {
        if (admission.maintenance === maintenance) admission.maintenance = null;
        maintenance.finish();
      }
      notifyIdle();
    }
  }
  async function guards(transaction: RepairTransaction) {
    for (const expected of transaction.reads)
      if (repairDocumentDigest(clean(await physicalGet(PACKAGE, expected.id))) !== expected.digest)
        throw conflict("A reviewed record changed. Review the repair again; your draft is kept.");
    for (const expected of transaction.lists) {
      const current = await raw.list(PACKAGE, expected.kind);
      if (repairDigest(current.map(clean).sort((a, b) => a!.id.localeCompare(b!.id))) !== expected.digest)
        throw conflict("Related records changed. Review the repair again.");
    }
  }
  async function simulate<T>(
    fn: () => Promise<T>,
    reviewed?: RepairTransaction,
  ): Promise<{ value: T; transaction: RepairTransaction }> {
    return alone(() => stage(fn, reviewed));
  }
  async function stage<T>(fn: () => Promise<T>, reviewed?: RepairTransaction) {
    if (reviewed) await guards(reviewed);
    const staged = new Map<string, RepairWrite>();
    readSet = new Map(reviewed?.reads.map((row) => [row.id, row]));
    listSet = new Map(reviewed?.lists.map((row) => [row.kind, row.digest]));
    try {
      const revisions = new Map<string, number>();
      const value = await context.run(
        {
          epoch: admission.epoch,
          administrative: true,
          transaction: staged,
          revisions,
          inventory: context.getStore()?.inventory,
        },
        async () => {
          for (const write of reviewed?.writes ?? []) {
            const id = (write.after ?? write.before)!.id,
              current = await get(PACKAGE, id);
            if (repairDocumentDigest(clean(current)) !== repairDocumentDigest(write.before))
              throw conflict("A reviewed record changed. Review the repair again.");
            const after = write.after ? structuredClone(write.after) : null;
            if (after?.id === "villages-village" && current)
              after.data = { ...(after.data as object), clock: repairClock(current.data, after.data) };
            staged.set(id, { before: clean(current), after });
            if (after) revisions.set(id, (current?.revision ?? 0) + 1);
          }
          return fn();
        },
      );
      return {
        value,
        transaction: {
          reads: [...readSet.values()],
          lists: [...listSet].map(([kind, digest]) => ({ kind, digest })),
          writes: [...staged.values()].filter((w) => repairDocumentDigest(w.before) !== repairDocumentDigest(w.after)),
        },
      };
    } finally {
      readSet = undefined;
      listSet = undefined;
    }
  }
  async function publish(id: string, transaction: RepairTransaction) {
    const writes = transaction.writes;
    // Reject a stale clock before writing a recovery journal. Ordinary observation is harmless.
    const root = writes.find((write) => write.after?.id === "villages-village");
    if (root?.after && root.before) {
      const live = await physicalGet(PACKAGE, "villages-village");
      if (live) repairClock(live.data, root.after.data);
    }
    admission.epoch++;
    try {
      const saved = await saveControl({ version: 3, epoch: admission.epoch, pending: { id, writes } });
      await replay({ id, writes: await codec.decodeWrites(saved.pending!.writes) });
    } catch (error) {
      ready = undefined;
      throw error;
    }
  }
  async function commit(id: string, transaction: RepairTransaction, validate?: () => Promise<void>) {
    return alone(async () => {
      await guards(transaction);
      await validate?.();
      await publish(id, transaction);
    });
  }
  async function commitDepartureRecovery<T>(id: string, plan: () => Promise<T>): Promise<T> {
    return alone(async () => {
      const { value, transaction } = await stage(plan);
      requireAlive();
      if (transaction.writes.length) await publish(id, transaction);
      return value;
    }, "departure-recovery");
  }
  async function commitSceneRetry(id: string, plan: () => Promise<void>, signal?: AbortSignal) {
    for (const wait of [0, 30, 70, 150, 300]) {
      if (wait) {
        signal?.throwIfAborted();
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => {
            signal?.removeEventListener("abort", abort);
            resolve();
          }, wait);
          const abort = () => {
            clearTimeout(timer);
            reject(new DOMException("The operation was aborted.", "AbortError"));
          };
          signal?.addEventListener("abort", abort, { once: true });
        });
      }
      try {
        return await alone(async () => {
          const { transaction } = await stage(plan);
          signal?.throwIfAborted();
          await publish(id, transaction);
        }, "scene-retry");
      } catch (error) {
        if (!(error instanceof VillagesRequestError) || error.code !== "SCENE_RETRY_BUSY" || wait === 300) throw error;
      }
    }
  }
  const guardedDocuments = new Proxy(documents, {
    get(target, key) {
      const value = Reflect.get(target, key);
      return typeof value === "function"
        ? (...args: unknown[]) => work(() => Promise.resolve(Reflect.apply(value, target, args)))
        : value;
    },
  });
  const assertGeneration = () => {
    if (context.getStore()?.administrative) throw conflict("Repair operations cannot request model work.");
  };
  simulations.set(guardedDocuments, () => !!context.getStore()?.transaction);
  return {
    documents: guardedDocuments,
    work,
    simulate,
    commit,
    commitSceneRetry,
    commitDepartureRecovery,
    outside: <T>(work: () => T) => context.exit(work),
    alone,
    raw,
    assertGeneration,
    allocatedBytes: () => allocatedBytes,
    isIdle,
    whenIdle(listener: () => void) {
      requireAlive();
      const detached = () => context.exit(listener);
      listeners.add(detached);
      admission.idle.add(detached);
      return () => {
        listeners.delete(detached);
        admission.idle.delete(detached);
      };
    },
    dispose: () => {
      alive = false;
      for (const listener of listeners) admission.idle.delete(listener);
      listeners.clear();
    },
  };
}
export type RepairGate = ReturnType<typeof createRepairGate>;
const binding = createActivationBinding<RepairGate>("Repair storage is unavailable.");
export const configureRepairGate = binding.configure;
export const repairGate = () => binding.get();
export const withRepairWork = <T>(fn: () => Promise<T>): Promise<T> => binding.maybe()?.work(fn) ?? fn();
export function outsideRepairWork<T>(fn: () => T): T {
  const gate = binding.maybe();
  return gate ? gate.outside(fn) : fn();
}
export const assertRepairGeneration = () => binding.maybe()?.assertGeneration();
