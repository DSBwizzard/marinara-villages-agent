import type { SimulationRepeat } from "../../../shared/contracts/clock.js";
import { isVillageBackgroundPace, simulationAllowance } from "../../../shared/helpers/activity-policy.js";
import { foundingActivityReady } from "../../domain/rules/founding-tasks.js";
import { allResidentHistoriesPending } from "../../domain/rules/starting-history.js";
import { activityDate } from "../../domain/rules/event-attempts.js";
import { placeRegistry } from "../../domain/rules/places.js";
import { cardCharacters, findCardCharacter } from "../../domain/rules/visitors.js";
import { continuityActor } from "../../domain/rules/continuity-actors.js";
import { currentVillageCircumstances } from "../../domain/rules/prompt-preset.js";
import type { CapabilityDocumentStore } from "@marinara-engine/shared";
import { retainBackgroundJob } from "../../adapters/storage/background-responses.js";
import { createHash, randomUUID } from "node:crypto";
import type {
  RepairChange,
  RepairCheckpoint,
  RepairIndex,
  RepairRecord,
  RepairRequest,
  RepairReview,
  RepairField,
} from "../../../shared/contracts/repair.js";
import { REPAIR_NO_CHANGES } from "../../../shared/contracts/repair.js";
import {
  repairDigest,
  repairDocumentDigest,
  type RepairDocument,
  type RepairGate,
  type RepairTransaction,
} from "../../adapters/storage/repair-gate.js";
import { villageNow } from "../../adapters/time/clock-gate.js";
import {
  createMemoryPayloadStore,
  readMemoryHead,
  emptyMemoryPayload,
} from "../../adapters/storage/memory-payload-store.js";
import { MEMORY_PAGE_KIND } from "../../adapters/storage/memory-pages.js";
import {
  readSceneWorkIndex,
  readSceneTranscriptIndex,
  readSceneHistoryRoot,
  validateSceneHistory,
  readActiveSceneOwner,
} from "../../adapters/storage/scene-history.js";
import { createRepairTransactionCodec } from "../../adapters/storage/repair-transaction-codec.js";
import { coerceVillageState, decodeReturnCatchup } from "../../domain/decoding/village-codec.js";
import { readVillageRoot } from "../../adapters/storage/village-repository.js";
import { asRecord } from "../../domain/rules/coerce.js";
import { returnCaptureRevision } from "../../domain/rules/return-capture-revision.js";
import type { ReturnCatchupBatch } from "../../domain/models/world.js";
import type { VillageRepository } from "../../domain/models/world-repository.js";
import type { VillageState } from "../../domain/models/world.js";
import { badRequest, conflict, notFound, VillagesRequestError } from "../../domain/rules/errors.js";
import { memoryHash } from "../../domain/rules/memory-integrity.js";
import { continuityHolderKey } from "../../domain/rules/continuity.js";
import {
  publicSceneReply,
  repairableSceneLines,
  repairSceneLine,
  sceneLineCorrections,
} from "../../domain/rules/scene-line-repair.js";
import { backgroundRecoveryState } from "../../domain/rules/work-recovery.js";
import { validateBackgroundJobRecord } from "../../adapters/storage/background-responses.js";
import { readDeliveredLetter } from "../../domain/rules/mail-delivery.js";
import {
  applyWorldRepair,
  restoreContinuityProtection,
  retainAdministrativeCircumstance,
  repairId,
  repairPlaceDirectory,
  repairParts,
  worldRepairRecords,
} from "../../domain/rules/repair-records.js";
import { pendingProgressTurns } from "../../domain/rules/scene-record.js";
import { requireAgendaDay } from "../../domain/rules/repair-agenda.js";
import {
  snapshotScheduleSchema,
  snapshotScheduleRecord,
  dueSnapshotOccurrence,
  type SnapshotSchedule,
} from "../../domain/rules/snapshot-schedule.js";
import { normalizeVillageMutation } from "../../domain/rules/world-mutation.js";
import {
  createRepairStorage,
  REPAIR_GAME_KINDS,
  type CheckpointData,
  type HistoryData,
  type HistoryHeader,
} from "./repair-storage.js";

import { villageWorldScope } from "../../domain/rules/village-identity.js";
import { PRIVATE_DIAGNOSTICS_ID } from "../../adapters/observability/private-diagnostics.js";
import { readSceneResponseReceipt, sceneResponseReceiptId } from "../../adapters/storage/scene-response-receipts.js";
import { readSceneTerminal } from "../scenes/scene-terminal.js";
import {
  backgroundCompletionId,
  readBackgroundCompletion,
  worldBackgroundCompletions,
} from "../../adapters/storage/background-completions.js";
import { backgroundSlotId } from "../../domain/rules/background-revision.js";
import type { Job } from "../../domain/models/background-model.js";
const PKG = "villages",
  PLAN = "repair-plan",
  HISTORY = "repair-history",
  CHECKPOINT = "repair-checkpoint";
// Unapplied administrative previews are a bounded cache, not player history or recovery work.
const MAX_PENDING_REVIEWS = 10;
const GAME_KINDS = REPAIR_GAME_KINDS;
type Doc = NonNullable<Awaited<ReturnType<CapabilityDocumentStore["getById"]>>>;
const copy = (row: Doc): RepairDocument => ({
  id: row.id,
  kind: row.kind,
  name: row.name,
  description: row.description,
  data: structuredClone(row.data),
});
type PlanData = {
  seed: string;
  setupAt: string;
  request: RepairRequest;
  requestHash: string;
  review: RepairReview;
  transaction: RepairTransaction;
  history: HistoryData;
};
function advanceRestoredRevisions(prior: VillageState, current: VillageState) {
  // Fence even a draft that started before the first note at this Venue.
  prior.placeProjectEpoch = Math.max(prior.placeProjectEpoch ?? 0, current.placeProjectEpoch ?? 0) + 1;
  prior.placeProjects ??= [];
  if (placeRegistry(prior) && placeRegistry(current)) {
    prior.worldPlaces.revision = Math.max(prior.worldPlaces.revision, current.worldPlaces.revision) + 1;
    for (const place of Object.values(prior.worldPlaces.places))
      place.revision = Math.max(place.revision, current.worldPlaces.places[place.id]?.revision ?? 0) + 1;
    for (const npc of Object.values(prior.worldPlaces.npcs))
      npc.revision = Math.max(npc.revision, current.worldPlaces.npcs[npc.id]?.revision ?? 0) + 1;
    for (const operation of Object.values(prior.worldPlaces.operations)) {
      operation.attempt = Math.max(operation.attempt, current.worldPlaces.operations[operation.id]?.attempt ?? 0) + 1;
      if (operation.status === "started") {
        operation.status = "failed";
        operation.error = "The world was restored. Retry explicitly.";
      }
    }
  }
  if (prior.narrative) {
    prior.narrative.revision = Math.max(prior.narrative.revision, current.narrative?.revision ?? 0) + 1;
    prior.narrative.weatherRevision =
      Math.max(prior.narrative.weatherRevision, current.narrative?.weatherRevision ?? 0) + 1;
    if (prior.narrative.weather) prior.narrative.weather.revision = prior.narrative.weatherRevision;
    for (const key of ["situations", "conditions"] as const)
      for (const row of prior.narrative[key])
        row.revision =
          Math.max(row.revision, current.narrative?.[key].find((item) => item.id === row.id)?.revision ?? 0) + 1;
  }
  prior.backgroundPace = current.backgroundPace;
  prior.villageLife = current.villageLife;
  prior.eventAttempts = structuredClone(current.eventAttempts);
  prior.automaticZonePictures = current.automaticZonePictures;
  if (current.spontaneousEvents) prior.spontaneousEvents = true;
  else delete prior.spontaneousEvents;
  prior.zonePictureBudget = structuredClone(current.zonePictureBudget);
  prior.zonePictureEpoch = Math.max(prior.zonePictureEpoch ?? 0, current.zonePictureEpoch ?? 0) + 1;
  for (const map of prior.maps)
    map.revision = Math.max(map.revision, current.maps.find((m) => m.id === map.id)?.revision ?? 0) + 1;
  for (const person of cardCharacters(prior)) {
    const live = findCardCharacter(current, person.characterId);
    person.cardSnapshot.revision = Math.max(person.cardSnapshot.revision, live?.cardSnapshot.revision ?? 0) + 1;
    if ("visitsRevision" in person) person.visitsRevision = randomUUID();
  }
  for (const venue of prior.venues) {
    const currentVenue = current.venues.find((v) => v.id === venue.id);
    for (const zone of venue.zones ?? []) {
      const currentZone = currentVenue?.zones?.find((z) => z.id === zone.id);
      zone.pictureRevision = Math.max(zone.pictureRevision ?? 0, currentZone?.pictureRevision ?? 0) + 1;
      if (zone.picture) {
        zone.picture.claim = undefined;
        zone.picture.lastAutomaticAt = currentZone?.picture?.lastAutomaticAt;
      }
    }
    if (venue.access)
      venue.access.revision =
        Math.max(venue.access.revision, current.venues.find((v) => v.id === venue.id)?.access?.revision ?? 0) + 1;
  }
}
function assertSettledMail(state: VillageState) {
  if (Object.values(state.mailbox.messages).some((message) => message.status === "pending"))
    throw conflict("Resolve pending correspondence before changing the Village.");
}
function recordChanges(before: RepairRecord[], after: RepairRecord[], selectedId: string) {
  const display = (field: RepairField | undefined) => {
    if (!field) return "";
    if (typeof field.value === "boolean") return field.value ? "Yes" : "No";
    if (field.type === "days") return String(field.value).split(",").join(", ");
    if (field.type === "choice")
      return (
        field.options?.find((option) => option.value === field.value)?.label ??
        (field.value ? "Unavailable choice" : "None")
      );
    return String(field.value);
  };
  const changes: RepairChange[] = [],
    affected: string[] = [],
    prior = new Map(before.filter((r) => !r.template || r.id === selectedId).map((r) => [r.id, r]));
  for (const row of after) {
    if (row.template && row.id !== selectedId) continue;
    const rowStart = changes.length;
    const old = prior.get(row.id);
    prior.delete(row.id);
    if (old?.token === row.token) continue;
    affected.push(row.title);
    if (row.agendaDay && old) {
      const before = old.source.filter((entry) => !row.source.includes(entry));
      const after = row.source.filter((entry) => !old.source.includes(entry));
      if (before.length || after.length)
        changes.push({ label: "Schedule", before: before.join("\n"), after: after.join("\n") });
      continue;
    }
    for (const field of row.fields) {
      // Per-person wording below is the authoritative memory comparison.
      if (row.topic === "memories" && field.key === "text" && row.people?.some((p) => p.text !== undefined)) continue;
      const previous = old?.fields.find((f) => f.key === field.key);
      if (String(previous?.value ?? "") !== String(field.value))
        changes.push({
          label: row.id === selectedId ? field.label : `${row.title}, ${field.label}`,
          before: display(previous),
          after: display(field),
        });
    }
    for (const person of row.people ?? []) {
      const previous = old?.people?.find((p) => p.id === person.id);
      if (previous && person.id !== row.account?.personId) {
        for (const [key, label] of [
          ["memoryClass", "Type"],
          ["current", "Current"],
          ["status", "Status"],
          ["subjects", "About"],
        ] as const) {
          const render = (value: (typeof person)[typeof key]) =>
            typeof value === "boolean"
              ? value
                ? "Yes"
                : "No"
              : Array.isArray(value)
                ? value.join(", ")
                : key === "memoryClass"
                  ? (row.fields
                      .find((field) => field.key === "class")
                      ?.options?.find((option) => option.value === value)?.label ?? String(value ?? ""))
                  : String(value ?? "");
          if (JSON.stringify(previous[key]) !== JSON.stringify(person[key]))
            changes.push({
              label: `${person.name}, ${label}`,
              before: render(previous[key]),
              after: render(person[key]),
            });
        }
      }
      if (person.text !== undefined && (previous?.text !== person.text || previous.forgotten !== person.forgotten))
        changes.push({
          label: `${person.name}, memory`,
          before: previous?.forgotten ? "Forgotten" : (previous?.text ?? ""),
          after: person.forgotten ? "Forgotten" : person.text,
        });
    }
    const alreadyShown = (before: string, after: string) =>
      changes.slice(rowStart).some((change) => change.before === before && change.after === after);
    if (old && old.summary !== row.summary && !alreadyShown(old.summary, row.summary))
      changes.push({ label: `${row.title}, status`, before: old.summary, after: row.summary });
    if (
      old &&
      old.source.join("\n") !== row.source.join("\n") &&
      !alreadyShown(old.source.join("\n"), row.source.join("\n"))
    )
      changes.push({ label: `${row.title}, context`, before: old.source.join("\n"), after: row.source.join("\n") });
  }
  for (const removed of prior.values()) {
    affected.push(removed.title);
    if (removed.topic === "memories" && removed.people?.some((person) => person.text !== undefined)) {
      for (const person of removed.people)
        if (person.text !== undefined && !person.forgotten)
          changes.push({ label: `${person.name}, memory`, before: person.text, after: "Forgotten" });
    } else changes.push({ label: removed.title, before: removed.summary, after: "Removed from current records" });
  }
  return { changes, affected };
}
export type RepairPorts = {
  gate: RepairGate;
  repository: VillageRepository;
  replaySaved(sceneId: string): Promise<unknown>;
};
export function createRepairService(ports: RepairPorts) {
  const { gate, repository } = ports,
    documents = gate.documents;
  const storage = createRepairStorage(documents, gate.raw),
    codec = createRepairTransactionCodec(gate.raw);
  const read = () => repository.readAuthority({ memories: true });
  const store = async (id: string, kind: string, data: unknown) => {
    const stamp = new Date().toISOString();
    await documents.create({
      id,
      packageId: PKG,
      kind,
      name: "REPAIR",
      description: "Private world recovery",
      data,
      createdAt: stamp,
      updatedAt: stamp,
    });
  };
  const docId = (kind: string, id: string) => `villages-${kind}-${createHash("sha256").update(id).digest("hex")}`;
  const validateId = (id: string) => {
    if (typeof id !== "string" || !/^[a-zA-Z0-9-]{1,100}$/.test(id))
      throw badRequest("Choose a saved repair or checkpoint.");
  };
  const scheduleId = (state: VillageState) => docId("repair-schedule", repairDigest([state.seed, state.setupAt]));
  async function readSchedule(state: VillageState): Promise<SnapshotSchedule | undefined> {
    const row = await documents.getById(PKG, scheduleId(state));
    if (!row) return;
    const value = snapshotScheduleSchema.parse(row.data);
    if (value.seed !== state.seed || value.setupAt !== state.setupAt)
      throw conflict("Snapshot schedule belongs to another Village.");
    return value;
  }
  async function saveSchedule(state: VillageState, value: SnapshotSchedule) {
    const id = scheduleId(state),
      row = await documents.getById(PKG, id),
      stamp = new Date().toISOString();
    if (row) {
      if (
        !(await documents.update({
          id,
          packageId: PKG,
          expectedRevision: row.revision,
          name: row.name,
          description: row.description,
          data: value,
          updatedAt: stamp,
        }))
      )
        throw conflict("Snapshot schedule changed. Reopen it.");
    } else await store(id, "repair-schedule", value);
  }
  async function ownedReview(row: Doc, state: VillageState): Promise<boolean> {
    try {
      const saved = row.data as PlanData;
      if (saved?.seed !== state.seed || saved.setupAt !== state.setupAt) return false;
      await codec.inspect(saved.transaction);
      return (
        saved?.seed === state.seed &&
        saved.setupAt === state.setupAt &&
        typeof saved.review?.id === "string" &&
        typeof saved.review.token === "string" &&
        /^[a-zA-Z0-9-]{1,100}$/.test(saved.review.token) &&
        docId(PLAN, saved.review.id) === row.id &&
        saved.review.id === saved.request?.operationId &&
        saved.review.id === saved.history?.id &&
        ["repair", "undo", "restore"].includes(saved.review.kind) &&
        typeof saved.requestHash === "string" &&
        saved.requestHash === repairDigest(saved.request) &&
        typeof saved.history?.at === "string"
      );
    } catch {
      return false;
    }
  }
  async function readPlan(row: Doc): Promise<PlanData> {
    const saved = row.data as PlanData;
    const transaction = await codec.decode(saved?.transaction);
    await storage.validateSceneView(
      transaction.writes.map((write) => ({ id: (write.after ?? write.before)!.id, after: write.after })),
    );
    for (const side of ["before", "after"] as const)
      storage.validateScenePointers(
        transaction.writes.flatMap((write) => (write[side] ? [write[side]!] : [])),
        saved,
      );
    const history = await storage.decodeHistory(saved?.history, transaction.writes);
    if (!storage.owns(history, saved) || history.id !== saved.review.id)
      throw conflict("This review belongs to another Village.");
    return { ...saved, transaction, history };
  }
  async function savePlan(plan: PlanData): Promise<RepairReview> {
    await storage.validateSceneView(
      plan.transaction.writes.map((write) => ({ id: (write.after ?? write.before)!.id, after: write.after })),
    );
    for (const side of ["before", "after"] as const)
      storage.validateScenePointers(
        plan.transaction.writes.flatMap((write) => (write[side] ? [write[side]!] : [])),
        plan,
      );
    return gate.alone(async () => {
      const state = await repository.readAuthority();
      if (state.seed !== plan.seed || state.setupAt !== plan.setupAt) throw conflict("The Village changed.");
      if (await documents.getById(PKG, docId(HISTORY, plan.review.id)))
        throw conflict("This repair was already applied. Open Repair history.");
      const id = docId(PLAN, plan.review.id),
        prior = await documents.getById(PKG, id);
      if (prior) {
        if (!(await ownedReview(prior, state))) throw conflict("This review is invalid. Saved recovery is retained.");
        const saved = prior.data as PlanData;
        if (saved.requestHash !== plan.requestHash || saved.review.kind !== plan.review.kind)
          throw conflict("This repair ID already has another edit.");
        return saved.review;
      }
      const candidates: Doc[] = [];
      for (const row of await documents.list(PKG, PLAN)) if (await ownedReview(row, state)) candidates.push(row);
      candidates.sort(
        (a, b) =>
          (b.data as PlanData).history.at.localeCompare((a.data as PlanData).history.at) || b.id.localeCompare(a.id),
      );
      // Evict before insertion. A failed deletion cannot grow the cache; original facts and client drafts remain.
      for (const row of candidates.slice(MAX_PENDING_REVIEWS - 1))
        if (!(await documents.remove(PKG, row.id, row.revision))) throw conflict("Repair reviews changed. Try again.");
      await store(id, PLAN, {
        ...plan,
        transaction: await codec.encode(plan.transaction),
        history: await storage.encodeHistory(plan.history),
      });
      return plan.review;
    });
  }
  async function allRecords(includeMemories = true, includeArchives = true, personId?: string) {
    const state = await repository.readAuthority({ memories: true }),
      result = worldRepairRecords(
        state,
        includeMemories,
        personId,
        villageNow(state.clock?.advanceMs ?? 0).toISOString(),
      );
    result.push(snapshotScheduleRecord(await readSchedule(state)));
    if (
      personId &&
      personId !== "player" &&
      !findCardCharacter(state, personId) &&
      !placeRegistry(state)?.npcs[personId]
    )
      throw notFound("Choose a person from People.");
    if (includeArchives) {
      const sceneIds = new Set<string>();
      const openSceneIds = new Set<string>();
      const episodesByScene = new Map<string, typeof state.episodes.records>();
      for (const episode of state.episodes.records) {
        if (!episode.sceneId) continue;
        const episodes = episodesByScene.get(episode.sceneId) ?? [];
        episodes.push(episode);
        episodesByScene.set(episode.sceneId, episodes);
      }
      for (const row of await documents.list(PKG, "venue-visit")) {
        const scene = await readSceneWorkIndex(documents, row.data);
        sceneIds.add(scene.id);
        const unfinished = pendingProgressTurns(scene, state.foundedAt);
        if (unfinished.length)
          result.push({
            id: repairId("saved-scene", scene.id),
            topic: "progress",
            title: scene.placeName + ", saved work",
            summary:
              unfinished.length === 1
                ? "1 exchange has saved effects to apply"
                : `${unfinished.length} exchanges have saved effects to apply`,
            fields: [],
            source: ["Retained response; no replacement request."],
            actions: [{ id: "replay", label: "Replay saved work" }],
            related: [],
            revision: scene.sceneRevision,
          });
        if (scene.status !== "closed") {
          openSceneIds.add(scene.id);
          const turn = scene.submissions.at(-1);
          if (
            scene.status === "active" &&
            !unfinished.length &&
            (!scene.operation || scene.operation.status === "complete") &&
            turn?.mode === "chat" &&
            turn.acceptance.status === "applied" &&
            !turn.plan &&
            !turn.sceneAction &&
            !turn.accessRequest &&
            !turn.moveWithZoneId &&
            !turn.rememberFor
          ) {
            const episode = episodesByScene.get(scene.id)?.find((row) => row.id === turn.episodeId);
            const lines = episode && publicSceneReply(state, episode);
            if (episode && lines) {
              const corrections = sceneLineCorrections(state, scene.id, [episode]);
              result.push({
                id: repairId("scene-line", episode.id + ":reply"),
                topic: "world",
                title: scene.placeName + ", latest reply",
                summary: "Correct what witnesses remember. Keep the original playback and saved outcomes.",
                fields: [
                  {
                    key: "text",
                    label: "What actually happened",
                    type: "text",
                    value: corrections.get(lines.at(-1)!.id) ?? "",
                    multiline: true,
                  },
                ],
                source: lines.map((line) => line.content),
                actions: [{ id: "correct", label: "Correct reply" }],
                related: [],
                revision: scene.sceneRevision,
              });
            }
          }
          continue;
        }
        const annotation = await documents.getById(PKG, docId("repair-annotation", scene.id));
        if (!annotation && repairableSceneLines(state, scene.id, episodesByScene.get(scene.id) ?? []).length) continue;
        result.push({
          id: repairId("scene", scene.id),
          topic: "world",
          title: `${scene.placeName}, ${new Date(scene.startedAt).toLocaleDateString("en-US")}`,
          summary: "Scene correction",
          fields: [
            {
              key: "text",
              label: "Historical correction",
              type: "text",
              value: (annotation?.data as { text?: string })?.text ?? "",
            },
          ],
          source: (await readSceneTranscriptIndex(documents, row.data)).lines.slice(-6).map((l) => l.content),
          actions: [{ id: "correct", label: "Modify" }],
          related: [],
        });
      }
      for (const [sceneId, episodes] of episodesByScene) {
        if (openSceneIds.has(sceneId)) continue;
        for (const { episode, line, correction } of repairableSceneLines(state, sceneId, episodes)) {
          const place = episode.placeName ?? "Scene";
          result.push({
            id: repairId("scene-line", episode.id + ":" + line.id),
            topic: "world",
            title: line.name ? place + ", " + line.name : place,
            summary: line.content,
            fields: [{ key: "text", label: "Historical correction", type: "text", value: correction, multiline: true }],
            source: [line.content],
            actions: [{ id: "correct", label: "Modify" }],
            related: [],
          });
        }
      }
      for (const row of await documents.list(PKG, "repair-annotation")) {
        const annotation = row.data as {
          seed?: string;
          sceneId?: string;
          text?: string;
          placeName?: string;
          startedAt?: string;
        };
        if (
          annotation.seed !== state.seed ||
          !annotation.sceneId ||
          sceneIds.has(annotation.sceneId) ||
          typeof annotation.text !== "string"
        )
          continue;
        result.push({
          id: repairId("scene", annotation.sceneId),
          topic: "world",
          title: `${annotation.placeName || "Scene"}, ${annotation.startedAt ? new Date(annotation.startedAt).toLocaleDateString("en-US") : "date unavailable"}`,
          summary: "Scene correction",
          fields: [{ key: "text", label: "Historical correction", type: "text", value: annotation.text }],
          source: [],
          actions: [{ id: "correct", label: "Modify" }],
          related: [],
        });
      }
    }
    return {
      state,
      records: result.map((record) => ({
        ...record,
        token: repairDigest([
          state.seed,
          state.setupAt,
          personId ?? "",
          record,
          ["player", ...cardCharacters(state).map((p) => p.characterId), ...Object.keys(state.worldPlaces.npcs)]
            .filter(
              (id) =>
                repairParts(record.id).includes(id) ||
                record.people?.some((p) => p.id === id) ||
                record.subjects?.includes(id) ||
                record.fields.some(
                  (f) => f.key.endsWith(":" + id) || f.value === id || f.options?.some((option) => option.value === id),
                ),
            )
            .map((id) => continuityActor(state, id)),
        ]),
      })),
    };
  }
  async function sceneOpen() {
    const pointer = await documents.getById(PKG, "villages-active-venue");
    return !!(pointer?.data as { sessionId?: string })?.sessionId;
  }
  async function index(historyOffset = 0, checkpointOffset = 0): Promise<RepairIndex> {
    const state = await repository.readAuthority({ memories: true });
    const histories = (await documents.list(PKG, HISTORY))
      .map((r) => r.data as HistoryHeader)
      .filter((r) => r.format === 1 && r.seed === state.seed && r.setupAt === state.setupAt)
      .sort((a, b) => b.order - a.order);
    const checkpoints = (await documents.list(PKG, CHECKPOINT))
      .map((r) => storage.checkpointRow(r).value)
      .filter((r): r is CheckpointData => !("deleted" in r) && r.seed === state.seed && r.setupAt === state.setupAt)
      .sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id));
    return {
      seed: state.seed,
      identity: repairDigest([state.seed, state.setupAt]),
      villageName: state.name,
      people: [
        { id: "player", name: "Your Persona" },
        ...cardCharacters(state).map((p) => ({
          id: p.characterId,
          name: p.cardSnapshot.name,
          ...("agenda" in p && p.agenda ? { hasAgenda: true } : {}),
          ...("visitsEnabled" in p ? { visitor: true as const } : {}),
        })),
        ...Object.values(placeRegistry(state)?.npcs ?? {}).map((npc) => ({
          id: npc.id,
          name: npc.label || npc.name,
          npc: true as const,
        })),
      ],
      records: [],
      historyOffset,
      historyTotal: histories.length,
      checkpointOffset,
      checkpointTotal: checkpoints.length,
      sceneOpen: await sceneOpen(),
      history: histories
        .slice(historyOffset, historyOffset + 50)
        .map(({ id, title, at, changes, affected, undone, canUndo, command }) => ({
          id,
          title,
          at,
          changes,
          affected,
          undone,
          canUndo,
          action:
            command.action === "correct"
              ? "Updated"
              : command.action === "forget"
                ? "Forgot memory"
                : command.action === "remember"
                  ? "Restored memory"
                  : command.action === "teach"
                    ? "Added person"
                    : command.action === "add-activity"
                      ? "Added activity"
                      : "Repaired",
          recordId: command.recordId,
          personId: command.personId,
        })),
      checkpoints: checkpoints.slice(checkpointOffset, checkpointOffset + 50).map(storage.summary),
    };
  }
  async function list(
    topic: string,
    query = "",
    offset = 0,
    personId?: string,
    section = "memories",
    browsePlaces = false,
    memoryState = "",
  ) {
    if (topic === "places" && browsePlaces) {
      const state = await read();
      return {
        records: [],
        total: 0,
        next: null,
        directory: repairPlaceDirectory(state, villageNow(state.clock?.advanceMs ?? 0).toISOString()),
      };
    }
    if (topic === "people" && !personId) return { records: [], total: 0, next: null };
    const words = query.toLocaleLowerCase().split(/\s+/u).filter(Boolean);
    const searchAll = topic === "all";
    if (searchAll && !words.length) return { records: [], total: 0, next: null };
    const memoryList =
      topic === "memories" || (topic === "people" && ["memories", "relationships", "wishes"].includes(section));
    const worldKinds: Partial<Record<string, string[]>> = {
      setting: ["world"],
      circumstances: ["new-situation", "narrative-situation", "narrative-claim"],
      conditions: ["new-condition", "narrative-condition"],
      weather: ["narrative-weather"],
      scenes: ["scene", "scene-line"],
      snapshots: ["snapshot-schedule"],
    };
    const worldKindsInSection =
      topic === "world" && Object.hasOwn(worldKinds, section) ? worldKinds[section] : undefined;
    const { state, records } = await allRecords(
      memoryList || searchAll,
      searchAll || topic === "progress" || (topic === "world" && (!worldKindsInSection || section === "scenes")),
      personId,
    );
    const npc = personId && placeRegistry(state)?.npcs[personId];
    const personName =
      personId === "player"
        ? "Your Persona"
        : (findCardCharacter(state, personId ?? "")?.cardSnapshot.name ?? (npc ? npc.label || npc.name : undefined));
    const creation = memoryList
      ? records.find(
          (r) =>
            r.creating &&
            repairParts(r.id)[0] === (section === "wishes" ? "new-wish" : "new-memory") &&
            (!personId || r.people?.some((p) => p.id === personId)),
        )
      : undefined;
    const selected = records.filter(
      (r) =>
        !r.creating &&
        (!worldKindsInSection || worldKindsInSection.includes(repairParts(r.id)[0])) &&
        !(topic === "world" && repairParts(r.id)[0] === "new-condition" && repairParts(r.id)[1]) &&
        (!personId ||
          !memoryList ||
          !["remembered", "forgotten"].includes(memoryState) ||
          (memoryState === "forgotten") === !!r.people?.find((person) => person.id === personId)?.forgotten) &&
        (searchAll ||
          (topic === "people"
            ? section === "home"
              ? ["home", "home-proposal", "work", "work-proposal"].includes(repairParts(r.id)[0]) &&
                repairParts(r.id)[1] === personId
              : memoryList
                ? (section === "relationships" && repairParts(r.id)[0] === "relationship") ||
                  (r.topic === "memories" &&
                    (section === "memories" ||
                      (section === "wishes"
                        ? !npc &&
                          r.fields.some(
                            (field) => field.key === "class" && ["desire", "commitment"].includes(String(field.value)),
                          )
                        : r.fields.some((field) => field.key === "class" && field.value === "perspective"))))
                : r.topic === "people" &&
                  repairParts(r.id)[1] === personId &&
                  (section === "agenda"
                    ? Boolean(r.agendaDay) || repairParts(r.id)[0] === "routine"
                    : ["person", "npc", "visitor", "letter-font"].includes(repairParts(r.id)[0]))
            : r.topic === topic)) &&
        words.every((w) =>
          `${r.title} ${r.summary} ${r.source.join(" ")} ${r.fields.map((field) => [field.label, field.value, ...(field.options?.map((option) => option.label) ?? [])].join(" ")).join(" ")} ${r.actions.map((action) => action.label).join(" ")} ${r.people?.map((p) => p.name + " " + p.text).join(" ") ?? ""}`
            .toLocaleLowerCase()
            .includes(w),
        ),
    );
    if (topic === "people" && section === "home")
      selected.sort((a, b) => Number(repairParts(a.id)[0] !== "home") - Number(repairParts(b.id)[0] !== "home"));
    return {
      records: selected.slice(offset, offset + 50).map((r) =>
        personName && memoryList && section !== "relationships"
          ? {
              ...r,
              summary: `${r.people?.some((p) => p.id === personId && p.forgotten) ? "Forgotten by" : r.people?.some((p) => p.id === personId) ? "Remembered by" : "About"} ${personName}, ${r.summary}`,
            }
          : r,
      ),
      total: selected.length,
      next: offset + 50 < selected.length ? offset + 50 : null,
      ...(creation ? { creation } : {}),
    };
  }
  async function inspect(id: string, personId?: string) {
    const kind = repairParts(id)[0];
    const { records } = await allRecords(
        ["memory", "new-memory", "new-wish", "npc", "place"].includes(kind),
        ["scene", "scene-line", "saved-scene"].includes(kind),
        personId,
      ),
      record = records.find((r) => r.id === id);
    if (!record) throw notFound("That record is unavailable.");
    return record;
  }
  async function checkpoint(
    title: string,
    id: string = randomUUID(),
    mode: CheckpointData["mode"] = "automatic",
    capturedAt?: string,
  ): Promise<RepairCheckpoint> {
    const state = await repository.readAuthority();
    const rows: RepairDocument[] = [];
    const root = await documents.getById(PKG, "villages-village");
    if (!root) throw badRequest("Found a Village first.");
    rows.push(copy(root));
    // The copied root owns its immutable Memory head and all transitive pages.
    for (const kind of GAME_KINDS) for (const row of await documents.list(PKG, kind)) rows.push(copy(row));
    const active = await readActiveSceneOwner(documents);
    for (const scene of [active.scene, active.playbackScene])
      if (
        scene &&
        ((scene.data as { villageSeed?: string }).villageSeed !== state.seed ||
          repairDocumentDigest(rows.find((row) => row.id === scene.id) ?? null) !== repairDocumentDigest(copy(scene)))
      )
        throw conflict("The active Scene source ownership is missing from this checkpoint.");
    return storage.checkpoint(state, rows, id, title, randomUUID(), mode, capturedAt);
  }
  async function retireWorldJob(row: Doc, at: string) {
    const job = row.data as import("../../domain/models/background-model.js").Job;
    if (job.kind !== "world-development") throw conflict("This held source is not a world review.");
    await retainBackgroundJob(documents, job);
    await documents.update({
      id: row.id,
      packageId: PKG,
      expectedRevision: row.revision,
      data: {
        ...job,
        status: "obsolete",
        error: "Environmental source retired by an explicit saved-state correction; paid evidence is retained.",
      },
      name: row.name,
      description: row.description,
      updatedAt: at,
    });
  }
  async function applyRecord(record: RepairRecord, request: RepairRequest) {
    if (
      ["new-zone", "zone-connections", "archive-zone"].includes(repairParts(record.id)[0]) &&
      (await readActiveSceneOwner(documents)).scene
    )
      throw conflict("Conclude the active Scene before changing its Location layout.");
    if (record.id === '["snapshot-schedule"]') {
      const state = await repository.readAuthority(),
        at = new Date().toISOString();
      if (Object.keys(request.values).some((key) => !record.fields.some((field) => field.key === key)))
        throw badRequest("This schedule contains an unknown field.");
      const editable = Object.fromEntries(
        record.fields.map((field) => [field.key, request.values[field.key] ?? field.value]),
      );
      const value = snapshotScheduleSchema.safeParse({
        ...editable,
        seed: state.seed,
        setupAt: state.setupAt,
        generation: request.operationId,
        enabledAt: at,
      });
      if (!value.success) throw badRequest("Choose a valid snapshot schedule, time and time zone.");
      await saveSchedule(state, value.data);
      return;
    }
    const [kind, id] = repairParts(record.id),
      now = villageNow((await repository.readAuthority()).clock?.advanceMs),
      at = now.toISOString();
    if (kind === "scene-line") {
      const { text } = request.values;
      if (request.action !== "correct" || typeof text !== "string")
        throw badRequest("Enter a short historical correction.");
      await repository.mutateAuthority((state) => repairSceneLine(state, id, text, request.operationId, at), {
        memories: true,
      });
    } else if (kind === "scene") {
      if (
        request.action !== "correct" ||
        typeof request.values.text !== "string" ||
        !request.values.text.trim() ||
        request.values.text.length > 2000
      )
        throw badRequest("Enter a short historical correction.");
      const key = docId("repair-annotation", id),
        old = await documents.getById(PKG, key),
        source = await documents.getById(PKG, `villages-venue-visit-${id}`),
        context = (source?.data ?? old?.data ?? {}) as { placeName?: string; startedAt?: string },
        data = {
          seed: (await repository.readAuthority()).seed,
          sceneId: id,
          text: request.values.text.trim(),
          at,
          placeName: context.placeName ?? "",
          startedAt: context.startedAt ?? "",
        };
      if (old)
        await documents.update({
          id: key,
          packageId: PKG,
          expectedRevision: old.revision,
          name: old.name,
          description: old.description,
          data,
          updatedAt: at,
        });
      else await store(key, "repair-annotation", data);
    } else if (kind === "saved-scene") await ports.replaySaved(id);
    else if (kind === "narrative-claim") {
      const claim = (await repository.readAuthority()).narrative?.claims?.find((row) => row.id === id);
      if (claim?.sceneId) {
        const source = (await documents.list(PKG, "venue-visit")).find(
          (row) => (row.data as { id?: string }).id === claim.sceneId,
        );
        const scene = source && (await readSceneWorkIndex(documents, source.data));
        if (
          !scene ||
          scene.operation?.status === "running" ||
          scene.submissions.some((turn) => turn.id === claim.submissionId)
        )
          throw conflict(
            "Recover the saved Scene outcome before rejecting this source. Uncommitted settled requests can be rejected here.",
          );
        await repository.mutateAuthority((state) => applyWorldRepair(state, record, request, at));
        return;
      }
      const job = (await documents.list(PKG, "background-work")).find(
        (row) => (row.data as { id?: string }).id === claim?.attemptId,
      );
      if (!claim || !job || !["failed", "interrupted", "obsolete"].includes((job.data as { status: string }).status))
        throw conflict("Wait for the environmental request to settle before rejecting it.");
      await retireWorldJob(job, at);
      await repository.mutateAuthority((state) => applyWorldRepair(state, record, request, at));
    } else
      await repository.mutateAuthority((state) => applyWorldRepair(state, record, request, at), {
        memories:
          [
            "memory",
            "new-memory",
            "new-wish",
            "relationship",
            "new-grant",
            "access-extra",
            "access-place",
            "hours-mode",
            "hours-period",
            "venue-ban",
            "grant",
            "entry-refusal",
            "room",
            "new-room",
            "new-zone",
            "zone-connections",
            "zone-artwork",
            "archive-zone",
            "new-situation",
            "new-condition",
            "npc",
            "place",
            "access",
            "permission",
            "management",
            "zone-details",
            "appointment",
            "home",
            "home-proposal",
            "routine",
            "work",
            "visitor",
            "work-proposal",
            "social-plan",
          ].includes(kind) || kind.startsWith("narrative-"),
      });
  }
  function validateRequest(input: RepairRequest) {
    if (
      !input ||
      typeof input.operationId !== "string" ||
      !/^[a-zA-Z0-9-]{1,100}$/.test(input.operationId) ||
      typeof input.recordId !== "string" ||
      typeof input.expectedRecord !== "string" ||
      !input.expectedRecord ||
      !input.values ||
      Array.isArray(input.values) ||
      !Array.isArray(input.knowers) ||
      (input.personId !== undefined && typeof input.personId !== "string")
    )
      throw badRequest("Reopen the record before repairing it.");
  }
  async function guardRecord(record: RepairRecord, personId?: string) {
    const current = await inspect(record.id, personId);
    // Source/audience/actions are dependencies too, not only editable text.
    return repairDigest(current);
  }
  async function prepare(request: RepairRequest): Promise<RepairReview> {
    validateRequest(request);
    const hash = repairDigest(request),
      planId = docId(PLAN, request.operationId),
      prior = await documents.getById(PKG, planId);
    if (prior) {
      const world = await repository.readAuthority();
      if (!(await ownedReview(prior, world))) throw conflict("This review is unavailable. Saved recovery is retained.");
      const saved = prior.data as PlanData;
      if (saved.seed !== world.seed || saved.setupAt !== world.setupAt) throw conflict("The Village changed.");
      if (saved.requestHash !== hash) throw conflict("This repair ID already has another edit.");
      return saved.review;
    }
    if (await documents.getById(PKG, docId(HISTORY, request.operationId)))
      throw conflict("This repair was already applied. Open Repair history.");
    const simulation = await gate.simulate(async () => {
      const includeMemories = ["memory", "new-memory", "new-wish", "npc", "place", "saved-scene"].includes(
        repairParts(request.recordId)[0],
      );
      const includeArchives = ["scene", "scene-line", "saved-scene"].includes(repairParts(request.recordId)[0]);
      const { state, records } = await allRecords(includeMemories, includeArchives, request.personId),
        record = records.find((r) => r.id === request.recordId);
      if (!record) throw notFound("That record is unavailable.");
      if (!record.actions.some((action) => action.id === request.action))
        throw badRequest("Choose an available repair action.");
      if (record.token !== request.expectedRecord)
        throw conflict(
          "This record changed after you opened it. Reopen it to review the current value; your draft is kept.",
        );
      const [kind, id] = repairParts(record.id),
        consequential = [
          "npc",
          "place",
          "room",
          "scene-line",
          "access",
          "permission",
          "home",
          "venue",
          "management",
          "zone-details",
          "work",
          "appointment",
          "narrative-claim",
          "narrative-condition",
          "narrative-weather",
          "narrative-situation",
        ].includes(kind);
      const before = ["memory", "room"].includes(kind)
        ? structuredClone(state.continuity.records.find((row) => row.id === id)!)
        : undefined;
      if (consequential) await checkpoint(`Before ${record.title}`, request.operationId);
      await applyRecord(record, request);
      const after = await allRecords(includeMemories, includeArchives, request.personId);
      const owner = record.fields.find((field) => field.key === "ownerId");
      if (
        kind === "memory" &&
        owner &&
        request.action === "correct" &&
        request.values.ownerId !== undefined &&
        request.values.ownerId !== owner.value
      ) {
        const roots = new Set(
          after.state.continuity.versions
            .filter(
              (version) =>
                version.operationId === request.operationId + "-replacement" ||
                version.operationId.startsWith(request.operationId + "-facet-"),
            )
            .map((version) => version.rootId),
        );
        after.records.push(
          ...worldRepairRecords(
            after.state,
            true,
            String(request.values.ownerId),
            villageNow(after.state.clock?.advanceMs).toISOString(),
          )
            .filter(
              (row) =>
                repairParts(row.id)[0] === "memory" &&
                roots.has(repairParts(row.id)[1]!) &&
                !after.records.some((existing) => existing.id === row.id),
            )
            .map((row) => ({ ...row, token: repairDigest(row) })),
        );
      }
      const memoryGuard = before
        ? memoryHash(after.state.continuity.records.find((r) => r.id === before.id))
        : undefined;
      return {
        record,
        before,
        memoryGuard,
        seed: state.seed,
        setupAt: state.setupAt,
        consequential,
        beforeRecords: records,
        afterRecords: after.records,
        after: after.records.find((r) => r.id === record.id) ?? null,
      };
    });
    const { record, before, seed, consequential } = simulation.value,
      [kind] = repairParts(record.id);
    const diff = recordChanges(simulation.value.beforeRecords, simulation.value.afterRecords, record.id),
      changedFields = diff.changes,
      affectedRecords = diff.affected;
    if (request.action !== "correct" && kind !== "memory" && kind !== "agenda")
      changedFields.push({
        label: "Action",
        before: record.summary,
        after: record.actions.find((a) => a.id === request.action)?.label ?? request.action,
      });
    if (!changedFields.length)
      throw new VillagesRequestError(400, "There are no changes to review.", REPAIR_NO_CHANGES);
    const memory = ["memory", "new-memory", "new-wish"].includes(kind)
      ? {
          creating: !!record.creating,
          people: [
            ...new Set([
              ...request.knowers,
              ...(request.action === "correct" && typeof request.values.ownerId === "string"
                ? [request.values.ownerId]
                : []),
            ]),
          ].map(
            (k) =>
              [...(record.people ?? []), ...(record.recipients ?? [])].find((p) => p.id === k)?.name ??
              record.fields.find((field) => field.key === "ownerId")?.options?.find((option) => option.value === k)
                ?.label ??
              k,
          ),
        }
      : undefined;
    const affected = [...new Set([record.title, ...affectedRecords])];
    if (record.people)
      affected.push(
        ...request.knowers.map(
          (k) => [...(record.people ?? []), ...(record.recipients ?? [])].find((p) => p.id === k)?.name ?? k,
        ),
      );
    if (kind === "memory")
      affected.push("Remembered knowledge only; physical state and completion records stay separate.");
    if (kind === "room") affected.push("Future Scene room context.");
    if (kind === "access") affected.push("Future entry and management checks.");
    if (kind === "agenda" && record.agenda?.today) affected.push("Today's availability follows the revised schedule.");
    if (kind === "visitor" && request.values.visitsEnabled === false)
      affected.push("The current visit ends. Visit preferences and lodging are cleared.");
    if (kind === "scene") affected.push("Historical annotation; mechanical outcomes are retained.");
    if (kind === "scene-line")
      affected.push("Future recall uses the correction. Playback preserves the original line.");
    if (kind === "saved-scene")
      affected.push("Retained Scene effects change. A previously requested conclusion may finish after recovery.");
    if (await sceneOpen()) affected.push("The unfinished Scene keeps its captured context and draft.");
    const rootWrite = simulation.transaction.writes.find((w) => (w.after ?? w.before)?.kind === "village");
    const sameMemoryHead =
      !rootWrite ||
      repairDigest((rootWrite.before?.data as { memoryHead?: unknown })?.memoryHead) ===
        repairDigest((rootWrite.after?.data as { memoryHead?: unknown })?.memoryHead);
    const documentUndo =
      !["memory", "saved-scene"].includes(kind) && (sameMemoryHead || ["npc", "place"].includes(kind));
    const review: RepairReview = {
      kind: "repair",
      id: request.operationId,
      token: randomUUID(),
      title: record.title,
      changes: changedFields,
      affected,
      related: record.related,
      checkpoint: consequential,
      undoAvailable: !!before || documentUndo,
      ...(memory ? { memory } : {}),
    };
    const inverse = documentUndo
      ? { ...request, operationId: "", values: Object.fromEntries(record.fields.map((f) => [f.key, f.value])) }
      : undefined;
    const history: HistoryData = {
      id: request.operationId,
      title: record.title,
      at: new Date().toISOString(),
      changes: changedFields,
      affected,
      undone: false,
      canUndo: review.undoAvailable,
      seed,
      setupAt: simulation.value.setupAt,
      request,
      record,
      inverse,
      guard: simulation.value.after ? repairDigest(simulation.value.after) : "",
      ...(before ? { memoryBefore: before, memoryGuard: simulation.value.memoryGuard } : {}),
      ...(inverse && !before
        ? {
            undoWrites: simulation.transaction.writes.filter(
              (w) =>
                ["village", ...GAME_KINDS].includes((w.before ?? w.after)!.kind) ||
                (kind === "narrative-claim" &&
                  ["background-work", "background-history"].includes((w.before ?? w.after)!.kind)),
            ),
          }
        : {}),
    };
    return savePlan({
      seed,
      setupAt: simulation.value.setupAt,
      request,
      requestHash: hash,
      review,
      transaction: simulation.transaction,
      history,
    } satisfies PlanData);
  }
  async function apply(id: string, token: string) {
    validateId(id);
    validateId(token);
    const historyId = docId(HISTORY, id);
    if (await documents.getById(PKG, historyId)) return { applied: true };
    const row = await documents.getById(PKG, docId(PLAN, id));
    if (!row) {
      if (await documents.getById(PKG, historyId)) return { applied: true };
      throw notFound("Review this repair again. Your draft is kept.");
    }
    const plan = await readPlan(row);
    if (plan.review?.token !== token)
      throw conflict("This review changed. Review the repair again; your draft is kept.");
    const [kind, , date] = repairParts(plan.request.recordId);
    if (kind === "routine" && plan.review.kind === "repair")
      throw conflict("Routine repairs moved to Agenda. Choose a date and review a new repair.");
    const world = await repository.readAuthority();
    if (world.seed !== plan.seed || world.setupAt !== plan.setupAt) throw conflict("The Village changed.");
    const publication = await gate.simulate(async () => {
      const fresh = await documents.getById(PKG, row.id);
      if (!fresh || repairDocumentDigest(copy(fresh)) !== repairDocumentDigest(copy(row)))
        throw conflict("This review changed. Review it again; your draft is kept.");
      const automaticIds = plan.transaction.writes.flatMap((write) =>
        write.after?.kind === CHECKPOINT && (write.after.data as CheckpointData).mode === "automatic"
          ? [(write.after.data as CheckpointData).id]
          : [],
      );
      await storage.saveHistory(plan.history, automaticIds);
      if (!(await documents.remove(PKG, fresh.id, fresh.revision))) throw conflict("Repair review changed.");
    }, plan.transaction);
    await gate.commit(id, publication.transaction, async () => {
      if (kind === "agenda") {
        const current = await repository.readAuthority();
        requireAgendaDay(
          current,
          date!,
          villageNow(current.clock?.advanceMs ?? 0).toISOString(),
          plan.history.record?.agenda?.today ?? false,
        );
      }
      if (kind === "room" && plan.review.kind === "repair") await inspect(plan.request.recordId, plan.request.personId);
    });
    return { applied: true };
  }
  async function cancelReview(id: string, token: string) {
    validateId(id);
    validateId(token);
    return gate.alone(async () => {
      if (await documents.getById(PKG, docId(HISTORY, id))) return { cancelled: false, applied: true };
      const row = await documents.getById(PKG, docId(PLAN, id));
      if (!row) return { cancelled: true };
      if ((row.data as PlanData | null)?.review?.token !== token) return { cancelled: false };
      const state = await repository.readAuthority();
      if (!(await ownedReview(row, state))) throw conflict("This review is invalid. Saved recovery is retained.");
      if (!(await documents.remove(PKG, row.id, row.revision))) throw conflict("Repair review changed. Try again.");
      return { cancelled: true };
    });
  }
  async function undo(id: string, operationId: string): Promise<RepairReview> {
    validateId(id);
    validateId(operationId);
    const row = await documents.getById(PKG, docId(HISTORY, id));
    if (!row) throw notFound("That repair is unavailable.");
    const header = row.data as HistoryHeader;
    if (header.undone || !header.canUndo)
      throw conflict("This repair cannot be undone. Use its checkpoint when available.");
    const saved = await storage.readHistory(row);
    const state = await read();
    if (state.seed !== saved.seed || state.setupAt !== saved.setupAt) throw conflict("The Village changed.");
    const [kind, , date] = repairParts(saved.request.recordId);
    if (kind === "agenda")
      requireAgendaDay(
        state,
        date!,
        villageNow(state.clock?.advanceMs ?? 0).toISOString(),
        saved.record?.agenda?.today ?? false,
      );
    const record =
      saved.memoryBefore || saved.undoWrites
        ? saved.record!
        : await inspect(saved.request.recordId, saved.request.personId);
    if (!saved.memoryBefore && !saved.undoWrites && (await guardRecord(record, saved.request.personId)) !== saved.guard)
      throw conflict("The record changed after this repair. Review a new correction instead.");
    const request = { ...(saved.inverse ?? saved.request), operationId };
    const result = await gate.simulate(async () => {
      const before = await allRecords(
        !!saved.memoryBefore,
        repairParts(record.id)[0] === "scene",
        saved.request.personId,
      );
      if (before.state.seed !== saved.seed || before.state.setupAt !== saved.setupAt)
        throw conflict("The Village changed.");
      const fresh = await documents.getById(PKG, row.id);
      if (!fresh || repairDocumentDigest(copy(fresh)) !== repairDocumentDigest(copy(row)))
        throw conflict("This repair changed. Reopen its history.");
      if (saved.memoryBefore) {
        if (
          memoryHash(before.state.continuity.records.find((r) => r.id === saved.memoryBefore!.id)) !== saved.memoryGuard
        )
          throw conflict("This memory changed after the repair. Review a new correction instead.");
      } else if (!saved.undoWrites && (await guardRecord(record, saved.request.personId)) !== saved.guard)
        throw conflict("The record changed after this repair. Review a new correction instead.");
      if (saved.memoryBefore)
        await repository.mutateAuthority(
          (current) =>
            restoreContinuityProtection(
              current,
              saved.memoryBefore!,
              Object.values(saved.memoryBefore!.heads)
                .filter(
                  (head) =>
                    Object.hasOwn(saved.record?.target?.heads ?? {}, continuityHolderKey(head.holder)) &&
                    (head.holder.kind === "room" || saved.request.knowers.includes(head.holder.id)),
                )
                .map((head) => head.holder),
              saved.memoryGuard!,
              operationId,
              villageNow(current.clock?.advanceMs ?? 0).toISOString(),
            ),
          { memories: true },
        );
      else if (saved.undoWrites) {
        for (const write of saved.undoWrites) {
          const target = write.after ?? write.before!;
          const current = await documents.getById(PKG, target.id);
          if (repairDocumentDigest(current ? copy(current) : null) !== repairDocumentDigest(write.after))
            throw conflict("A record affected by this repair changed later. Use a new correction instead.");
        }
        for (const write of saved.undoWrites) {
          const target = write.after ?? write.before!,
            current = await documents.getById(PKG, target.id);
          if (write.before?.kind === "village") {
            const priorWorld = write.before.data as Record<string, unknown>;
            const priorHead = readMemoryHead(priorWorld.memoryHead);
            const priorPayload = priorHead
              ? await createMemoryPayloadStore(documents).read(priorHead, priorWorld as unknown as VillageState)
              : emptyMemoryPayload();
            if (!priorPayload) throw conflict("The repair's Place history is unavailable.");
            await repository.mutateAuthority(
              (currentState) => {
                const prior = coerceVillageState({
                  ...priorWorld,
                  continuity: currentState.continuity,
                  episodes: currentState.episodes,
                  mailbox: currentState.mailbox,
                  worldPlaces: ["npc", "place"].includes(repairParts(saved.request.recordId)[0])
                    ? priorPayload.worldPlaces
                    : currentState.worldPlaces,
                });
                prior.clock = currentState.clock;
                advanceRestoredRevisions(prior, currentState);
                normalizeVillageMutation(currentState, () => {
                  Object.assign(currentState, prior);
                });
              },
              { memories: true },
            );
          } else if (!write.before) {
            if (current) await documents.remove(PKG, current.id, current.revision);
          } else {
            const value = structuredClone(write.before),
              stamp = new Date().toISOString();
            if (current)
              await documents.update({
                ...value,
                packageId: PKG,
                expectedRevision: current.revision,
                updatedAt: stamp,
              });
            else await documents.create({ ...value, packageId: PKG, createdAt: stamp, updatedAt: stamp });
          }
        }
      } else await applyRecord(record, request);
      const current = await documents.getById(PKG, row.id);
      if (!current) throw conflict("Repair history changed.");
      const { undoId: _undoId, ...consumed } = header;
      await documents.update({
        id: row.id,
        packageId: PKG,
        expectedRevision: current.revision,
        name: row.name,
        description: row.description,
        data: { ...consumed, undone: true, canUndo: false },
        updatedAt: new Date().toISOString(),
      });
      const after = await allRecords(
        !!saved.memoryBefore,
        repairParts(record.id)[0] === "scene",
        saved.request.personId,
      );
      return recordChanges(before.records, after.records, record.id);
    });
    const review: RepairReview = {
      kind: "undo",
      id: operationId,
      token: randomUUID(),
      title: `Undo ${saved.title}`,
      changes: result.value.changes,
      affected: saved.record?.agenda?.today
        ? [...result.value.affected, "Today's availability follows the revised schedule."]
        : result.value.affected,
      ...(saved.memoryBefore && repairParts(saved.request.recordId)[0] === "memory"
        ? {
            memory: {
              creating: false,
              people: saved.request.knowers.map(
                (k) => saved.record?.people?.find((p) => p.id === k)?.name ?? "Former resident",
              ),
            },
          }
        : {}),
      related: [],
      checkpoint: false,
      undoAvailable: false,
    };
    return savePlan({
      seed: state.seed,
      setupAt: state.setupAt,
      request,
      requestHash: repairDigest(request),
      review,
      transaction: result.transaction,
      history: {
        ...saved,
        id: operationId,
        title: review.title,
        at: new Date().toISOString(),
        changes: review.changes,
        undone: false,
        canUndo: false,
        undoOf: id,
      },
    } satisfies PlanData);
  }
  async function createCheckpoint(title: string, id: string = randomUUID()) {
    validateId(id);
    if (typeof title !== "string") throw badRequest("Enter a checkpoint name.");
    const prior = await storage.readCheckpoint(id);
    if (prior) {
      const saved = prior.value,
        state = await repository.readAuthority();
      if ("deleted" in saved) throw conflict("That checkpoint was deleted. Save a new checkpoint.");
      if (
        saved.seed !== state.seed ||
        saved.setupAt !== state.setupAt ||
        saved.mode !== "manual" ||
        saved.title !== (title.trim().slice(0, 120) || "Manual checkpoint")
      )
        throw conflict("This checkpoint ID already has another save.");
      return storage.summary(saved);
    }
    const result = await gate.simulate(() =>
      checkpoint(title.trim().slice(0, 120) || "Manual checkpoint", id, "manual"),
    );
    await gate.commit(id, result.transaction);
    return result.value;
  }
  // Validate the retiring world while the same exclusive journal owns every
  // deletion. An interrupted publication will finish before the next activation.
  async function startOver<T>(scope: string, replace: (seed: string) => Promise<T>) {
    return gate.commitDepartureRecovery(randomUUID(), async () => {
      const state = await read();
      if (villageWorldScope(state) !== scope) throw conflict("This Village changed. Reload before starting over.");
      if (await sceneOpen()) throw conflict("Finish the active Scene before starting over.");
      if (state.returnCatchup?.batch && !["completed", "cancelled"].includes(state.returnCatchup.batch.status))
        throw conflict("Finish Village catch-up before starting over.");
      assertSettledMail(state);
      const sources: Doc[] = [];
      for (const kind of [...GAME_KINDS, "background-work", "background-history"])
        sources.push(...(await documents.list(PKG, kind)));
      const owned = storage.worldSources(sources, state, false);
      const retired: Doc[] = [];

      const acknowledged = new Set(worldBackgroundCompletions(state).map(backgroundCompletionId));
      for (const row of owned) {
        if (row.kind === "venue-visit") {
          const scene = await readSceneWorkIndex(documents, row.data);
          if (
            scene.status !== "closed" ||
            scene.abandonedOperations?.some((op) =>
              Object.values(op.attempts).some((attempt) => attempt.status === "dispatching"),
            ) ||
            (scene.operation && scene.operation.status !== "complete") ||
            (scene.submissions && pendingProgressTurns(scene, state.foundedAt).length)
          )
            throw conflict("Resolve unfinished Scene work before starting over.");
        } else if (row.kind === "scene-terminal") {
          const id = row.id.slice("villages-scene-terminal-".length);
          if (readSceneTerminal(row.data, id).villageSeed !== state.seed)
            throw conflict("This Scene belongs to another Village.");
        } else if (row.kind === "background-work" || row.kind === "background-history") {
          const job = row.data as Job;
          const proof = backgroundCompletionId({
            format: 1,
            seed: job.seed,
            slotId: backgroundSlotId(job),
            jobId: job.id,
          });
          const receipt = await documents.getById(PKG, proof);
          if (receipt) readBackgroundCompletion(receipt);
          const recovery = backgroundRecoveryState(job);
          const untouched =
            job.status === "paused" &&
            !job.requests &&
            !job.steps.length &&
            !job.attemptHistory?.length &&
            !job.hasResult &&
            !job.partialResult &&
            job.result === undefined;
          if (
            job.replacement ||
            backgroundRecoveryState({ ...job, status: "obsolete" }) === "uncertain" ||
            (recovery === "pending" && !untouched) ||
            (recovery === "recoverable" && job.status !== "completed" && !receipt && !acknowledged.has(proof))
          )
            throw conflict("Resolve pending or uncertain background work before starting over.");
          retired.push(row);
        } else if (row.kind === "repair-annotation") retired.push(row);
      }
      for (const row of await documents.list(PKG, "generation-response")) {
        const data = asRecord(row.data);
        if (data.purpose !== "scene" || data.villageSeed !== state.seed) continue;
        const receipt = readSceneResponseReceipt(row.data);
        // Restoring or deleting a checkpoint can remove both visit and terminal.
        // The validated receipt is scoped to the retiring Village independently.
        if (
          row.id !== sceneResponseReceiptId(receipt.signature) ||
          receipt.villageSeed !== state.seed ||
          receipt.pending.length
        )
          throw conflict("Resolve pending Scene responses before starting over.");
        retired.push(row);
      }
      for (const kind of [PLAN, HISTORY, CHECKPOINT]) {
        for (const row of await documents.list(PKG, kind)) {
          const data = asRecord(row.data);
          if (data.seed === state.seed && data.setupAt === state.setupAt) retired.push(row);
        }
      }
      await storage.retireReferences(retired);
      const log = await documents.getById(PKG, PRIVATE_DIAGNOSTICS_ID);
      if (log?.kind === "private-diagnostics") retired.push(log);
      for (const row of retired)
        if (!(await documents.remove(PKG, row.id, row.revision))) throw conflict("Saved work changed. Try again.");
      return replace(state.seed);
    });
  }
  async function recoverDeparture(target: { seed: string; setupAt: string; batchId: string }) {
    return gate.commitDepartureRecovery(randomUUID(), async () => {
      const state = await read();
      const tracking = state.returnCatchup;
      const batch = tracking?.batch;
      const recoverFirst = !tracking?.capture;
      const recoverSecond = !!tracking?.deferredCaptureDamaged;
      if (
        state.seed !== target.seed ||
        state.setupAt !== target.setupAt ||
        !batch ||
        batch.id !== target.batchId ||
        (!recoverFirst && !recoverSecond) ||
        ["completed", "cancelled"].includes(batch.status)
      )
        return "settled";
      const header = (value: ReturnCatchupBatch) =>
        memoryHash([
          value.id,
          value.from,
          value.until,
          value.budgetDate,
          value.dailyReviewLimit,
          value.retryIncluded,
          value.opportunityLimit,
          value.opportunities,
          value.records?.map(({ opportunityId, status, outcome }) => [
            opportunityId,
            ["rejected", "settled"].includes(status) ? status : "unfinished",
            outcome,
          ]),
        ]);
      const needed = header(batch);
      const expected = new Set<string>();
      for (const row of await documents.list(PKG, "background-work")) {
        if (row.kind !== "background-work") continue;
        validateBackgroundJobRecord(row);
        const job = asRecord(row.data),
          input = asRecord(job.input),
          resident = asRecord(input.catchup);
        if (job.seed !== state.seed || !String(job.subjectId).startsWith("return:" + batch.id + ":")) continue;
        const opportunity = String(job.subjectId).slice(("return:" + batch.id + ":").length);
        if (
          !batch.records?.some(
            (record) => record.opportunityId === opportunity && !["rejected", "settled"].includes(record.status),
          )
        )
          continue;
        const revision = resident.captureRevision ?? input.captureRevision;
        if (typeof revision !== "string") throw conflict("The saved request’s departure evidence is incomplete.");
        expected.add(revision);
      }
      const saved = (await documents.list(PKG, CHECKPOINT))
        .map((row) => storage.checkpointRow(row).value)
        .filter((value): value is CheckpointData => !("deleted" in value) && storage.owns(value, state))
        .sort((a, b) => b.at.localeCompare(a.at));
      for (const checkpoint of saved) {
        const source = (await storage.restoreCheckpoint(checkpoint)).find((row) => row.id === "villages-village");
        if (!source) continue;
        const data = asRecord(source.data);
        if (data.seed !== state.seed || data.setupAt !== state.setupAt) continue;
        const earlier = decodeReturnCatchup(data.returnCatchup, true, state);
        const capture = earlier?.capture;
        if (
          !earlier?.batch ||
          header(earlier.batch) !== needed ||
          (recoverFirst &&
            (!capture ||
              capture.at !== batch.from ||
              [...expected].some((revision) => revision !== returnCaptureRevision(capture)))) ||
          (recoverSecond && !earlier.deferredCapture)
        )
          continue;
        const root = await documents.getById(PKG, "villages-village");
        const raw = readVillageRoot(root);
        if (!raw || !root || raw.seed !== state.seed || raw.setupAt !== state.setupAt)
          throw conflict("The Village changed during departure recovery.");
        const current = decodeReturnCatchup(raw.returnCatchup, true, state);
        if (
          !current?.batch ||
          recoverFirst !== !current.capture ||
          recoverSecond !== !!current.deferredCaptureDamaged ||
          current.batch.status !== batch.status ||
          header(current.batch) !== needed
        )
          throw conflict("Catch-up changed during departure recovery.");
        const savedTracking = asRecord(raw.returnCatchup);
        if (
          recoverSecond &&
          (!earlier.deferredCapture ||
            savedTracking.deferredCaptureRevision !== returnCaptureRevision(earlier.deferredCapture) ||
            savedTracking.deferredReturnAt !== earlier.deferredReturnAt)
        )
          continue;
        // Older saves used a failed batch status for missing evidence alone.
        const legacyDepartureFailure =
          recoverFirst && batch.status === "failed" && batch.reason === "The saved departure is unavailable.";
        const repaired = {
          ...savedTracking,
          ...(legacyDepartureFailure
            ? { batch: { ...batch, status: earlier.batch.status, reason: earlier.batch.reason } }
            : {}),
          ...(recoverFirst ? { capture } : {}),
          ...(recoverSecond ? { deferredCapture: earlier.deferredCapture } : {}),
        };
        decodeReturnCatchup(repaired, false, state);
        if (
          !(await documents.update({
            id: root.id,
            packageId: PKG,
            expectedRevision: root.revision,
            name: root.name,
            description: root.description,
            data: { ...raw, returnCatchup: repaired },
            updatedAt: new Date().toISOString(),
          }))
        )
          throw conflict("Catch-up changed during departure recovery.");
        return "recovered";
      }
      return "unmatched";
    });
  }
  async function restore(id: string, operationId: string, repeat?: SimulationRepeat): Promise<RepairReview> {
    if (
      repeat !== undefined &&
      (!repeat ||
        !isVillageBackgroundPace(repeat.pace) ||
        typeof repeat.runId !== "string" ||
        !Number.isSafeInteger(repeat.revision))
    )
      throw badRequest("Review the simulation again.");
    validateId(id);
    validateId(operationId);
    if (await sceneOpen())
      throw conflict("Conclude the unfinished Scene before restoring a whole-world checkpoint. Its draft is kept.");
    const heldCheckpoint = await storage.readCheckpoint(id);
    if (!heldCheckpoint) throw notFound("That checkpoint is unavailable.");
    const { row: saved, value: checkpointData } = heldCheckpoint,
      state = await read();
    if ("deleted" in checkpointData) throw notFound("That checkpoint is no longer available.");
    if (state.returnCatchup?.batch && !["completed", "cancelled"].includes(state.returnCatchup.batch.status))
      throw conflict("Finish or safely close Village catch-up before restoring a checkpoint.");
    if (checkpointData.seed !== state.seed || checkpointData.setupAt !== state.setupAt)
      throw conflict("This checkpoint belongs to another Village.");
    const simulation = await gate.simulate(async () => {
      const fresh = await documents.getById(PKG, saved.id);
      if (!fresh || repairDocumentDigest(copy(fresh)) !== repairDocumentDigest(copy(saved)))
        throw conflict("This checkpoint changed. Reload its list.");
      const checkpointDocuments = await storage.restoreCheckpoint(checkpointData);
      const state = await read();
      if (state.returnCatchup?.batch && !["completed", "cancelled"].includes(state.returnCatchup.batch.status))
        throw conflict("Finish or safely close Village catch-up before restoring a checkpoint.");
      if (state.seed !== checkpointData.seed || state.setupAt !== checkpointData.setupAt)
        throw conflict("This checkpoint belongs to another Village.");
      if (await sceneOpen())
        throw conflict("Conclude the unfinished Scene before restoring a checkpoint. Its draft is kept.");
      assertSettledMail(state);
      const targetRoot = checkpointDocuments.find((row) => row.kind === "village");
      if (!targetRoot) throw conflict("The checkpoint has no Village authority.");
      const targetData = targetRoot.data as Record<string, unknown>,
        targetHead = readMemoryHead(targetData.memoryHead);
      const targetPayload = targetHead
        ? await createMemoryPayloadStore(documents).read(targetHead, targetData as unknown as VillageState)
        : emptyMemoryPayload();
      if (!targetPayload) throw conflict("The checkpoint continuity payload is unavailable.");
      const target = coerceVillageState({ ...targetData, ...targetPayload });
      assertSettledMail(target);
      const previous = state.eventAttempts?.simulation;
      const clock = state.clock;
      if (repeat) {
        // The original step 1 receipt must immediately follow the checkpoint. Never accept a client date.
        const first = clock?.advanceReceipts?.[target.clock?.advanceReceipts?.length ?? 0];
        if (
          !clock ||
          !previous ||
          previous.restored ||
          previous.steps !== 336 ||
          !previous.startedAt ||
          previous.id !== repeat.runId ||
          previous.startingPoint !== id ||
          clock.revision !== repeat.revision ||
          clock.lastAdvance?.actionId !== previous.actionId ||
          previous.step === 0 ||
          checkpointData.mode !== "manual" ||
          target.clock?.simulationAt !== undefined ||
          first?.actionId !== (previous.repeatOf ?? previous.id) ||
          first.milliseconds !== 1800000 ||
          !foundingActivityReady(target) ||
          target.timeZone !== state.timeZone ||
          target.villagers.length !== repeat.residents ||
          checkpointDocuments.some((row) => row.kind === "venue-active" && !!asRecord(row.data).sessionId)
        )
          throw conflict("This week or its starting point changed. Refresh Debug.");
        if (repeat.pace !== "off" && allResidentHistoriesPending(target))
          throw conflict("Starting histories were incomplete at this starting point. Choose Off or start a new week.");
      }
      for (const row of await documents.list(PKG, "background-work")) {
        validateBackgroundJobRecord(row);
        if (["pending", "recoverable", "uncertain"].includes(backgroundRecoveryState(row.data)))
          throw conflict("Resolve pending background work before restoring this checkpoint.");
        const job = row.data as { status: string };
        if ((row.data as { kind?: string }).kind === "world-development" && job.status === "failed")
          await retireWorldJob(row, new Date().toISOString());
      }
      const checkpointPointer = checkpointDocuments.find((r) => r.kind === "venue-active");
      const checkpointSceneId = (checkpointPointer?.data as { sessionId?: string })?.sessionId;
      await validateSceneHistory(
        documents,
        checkpointDocuments.filter((row) => row.kind === "venue-visit").map((row) => row.data),
      );
      let current: Doc[] = [];
      for (const kind of GAME_KINDS) current.push(...(await documents.list(PKG, kind)));
      current = storage.worldSources(current, state, false);
      for (const savedScene of [...current, ...checkpointDocuments].filter((r) => r.kind === "venue-visit")) {
        const scene = await readSceneWorkIndex(documents, savedScene.data);
        const belongsToCheckpoint = checkpointDocuments.includes(savedScene);
        if (
          (scene.status !== "closed" &&
            !(belongsToCheckpoint && scene.id === checkpointSceneId && scene.status === "active")) ||
          (scene.operation && scene.operation.status !== "complete") ||
          (scene.submissions && pendingProgressTurns(scene, state.foundedAt).length > 0)
        )
          throw conflict(
            "A saved Scene has unresolved work. Recover or explicitly resolve it before restoring this checkpoint.",
          );
      }
      await checkpoint("Before checkpoint restoration", operationId);
      const currentRoot = await documents.getById(PKG, "villages-village");
      const preserved = currentRoot!.data as Record<string, unknown>;
      const wanted = new Map(checkpointDocuments.map((row) => [row.id, structuredClone(row)]));
      // A restored source gets a new storage revision. Rebuild its compact evidence on
      // retirement instead of comparing that new revision with a pre-restore receipt.
      const restoredScenes = new Set(
        [...wanted.values()].filter((row) => row.kind === "venue-visit").map((row) => (row.data as { id: string }).id),
      );
      for (const [key, row] of wanted) {
        if (row.kind === "scene-terminal" && restoredScenes.has((row.data as { sceneId: string }).sceneId))
          wanted.delete(key);
      }
      const root = wanted.get("villages-village")!;
      const data = root.data as Record<string, unknown>;
      for (const key of [
        "clock",
        "returnCatchup",
        "planningUsage",
        "lastPlanningDate",
        "processedActionIds",
        "backgroundReceipts",
        "backgroundPace",
        "villageLife",
        "narrativeConsequence",
        "selectedLorebookIds",
        "loreTokenBudget",
      ])
        if (key in preserved)
          data[key] =
            key === "returnCatchup" && preserved[key] !== undefined
              ? structuredClone({ ...(preserved[key] as object), capture: undefined })
              : structuredClone(preserved[key]);
      if (!("returnCatchup" in preserved)) delete data.returnCatchup;
      // A restored world cannot use an absence capture from the world it replaced.
      if (data.returnCatchup && typeof data.returnCatchup === "object")
        for (const key of ["capture", "deferredCapture", "deferredCaptureRevision", "deferredReturnAt"] as const)
          delete (data.returnCatchup as Record<string, unknown>)[key];
      for (const row of current) if (!wanted.has(row.id)) await documents.remove(PKG, row.id, row.revision);
      const savedHead = readMemoryHead(data.memoryHead);
      const payload = savedHead
        ? await createMemoryPayloadStore(documents).read(savedHead, data as unknown as VillageState)
        : emptyMemoryPayload();
      if (!payload) throw conflict("The checkpoint’s Memories payload is unavailable.");
      const restored = coerceVillageState({ ...data, ...payload });
      if (!repeat && restored.residentPlans.selectedDate < state.residentPlans.selectedDate)
        restored.residentPlans.selectedDate = state.residentPlans.selectedDate;
      // Spending and retry identities survive a restore. Decisions describe only the restored world.
      const savedDecisions = restored.eventAttempts?.decisions;
      advanceRestoredRevisions(restored, state);
      if (restored.eventAttempts) {
        if (repeat && previous?.startedAt && clock) {
          const start = Date.parse(previous.startedAt);
          const through = activityDate(state, new Date(Date.parse(clock.trustedAt)));
          const repeatId = randomUUID();
          // Hold before step one. Only the confirming browser can request actual simulation steps.
          // The ordinary clock and delivered/charged work keep all prior receipts.
          restored.clock = {
            ...structuredClone(clock),
            revision: clock.revision + 1,
            simulationAt: start,
            advanceMs: Math.max(0, start - Date.now()),
            replayUntilDate: clock.replayUntilDate > through ? clock.replayUntilDate : through,
          };
          restored.eventAttempts.simulation = {
            id: repeatId,
            retryIncluded: true,
            repeatOf: previous.repeatOf ?? previous.id,
            actionId: previous.actionId,
            step: 0,
            steps: 336,
            startingPoint: id,
            startedAt: previous.startedAt,
            advancedAt: Date.now(),
            pace: repeat.pace,
            limit: simulationAllowance(repeat.pace, restored.villagers.length, 336),
            used: 0,
            meetings: 0,
          };
          restored.processedActionIds = target.processedActionIds;
          restored.planningUsage = target.planningUsage;
          restored.lastPlanningDate = target.lastPlanningDate;
        } else if (restored.eventAttempts.simulation) {
          // A restored world cannot resume the discarded run. Keep its usage and identity.
          restored.eventAttempts.simulation.restored = true;
          if (restored.clock?.simulationAt !== undefined) {
            restored.clock.advanceMs = Math.max(0, restored.clock.simulationAt - Date.now());
            delete restored.clock.simulationAt;
            restored.clock.revision++;
          }
        }
        if (savedDecisions) restored.eventAttempts.decisions = savedDecisions;
        else delete restored.eventAttempts.decisions;
      }
      if (restored.narrative) restored.narrative.claims = [];
      for (const venue of restored.venues) {
        const live = state.venues.find((v) => v.id === venue.id);
        if (venue.access && live?.access)
          for (const [id, receipt] of Object.entries(live.access.receipts))
            if (!venue.access.receipts[id])
              venue.access.receipts[id] = {
                fingerprint: receipt.fingerprint,
                revision: venue.access.revision,
                outcome: "rejected",
              };
      }
      const currentRoots = new Map(state.continuity.records.map((record) => [record.id, record]));
      restored.continuity = {
        ...restored.continuity,
        revision: Math.max(restored.continuity.revision, state.continuity.revision) + 1,
        records: restored.continuity.records.map((record) => ({
          ...record,
          revision: Math.max(record.revision, currentRoots.get(record.id)?.revision ?? 0) + 1,
          heads: Object.fromEntries(
            Object.entries(record.heads).map(([key, head]) => [
              key,
              {
                ...head,
                revision: Math.max(head.revision, currentRoots.get(record.id)?.heads[key]?.revision ?? 0) + 1,
              },
            ]),
          ),
        })),
      };
      const restoredAt = (
        restored.clock?.simulationAt !== undefined
          ? new Date(restored.clock.simulationAt)
          : villageNow(restored.clock?.advanceMs ?? 0)
      ).toISOString();
      for (const situation of restored.narrative?.situations ?? [])
        retainAdministrativeCircumstance(restored, situation.id, operationId, restoredAt);
      restored.dismissedNoticeIds = [...new Set([...restored.dismissedNoticeIds, ...state.dismissedNoticeIds])];
      for (const letter of Object.values(restored.mailbox.messages))
        if (letter.status === "delivered" && letter.to.id === "player" && !letter.readAt) {
          try {
            readDeliveredLetter({ ...restored }, letter.id, restoredAt);
          } catch (error) {
            throw conflict(
              "The checkpoint's unread mail needs recovery: " +
                (error instanceof Error ? error.message : String(error)),
            );
          }
        }
      // Publish a new immutable history payload; never rewind a head or reuse old revisions.
      await repository.mutateAuthority(
        (value) => {
          Object.assign(value, restored);
        },
        { memories: true, restoreCheckpoint: true, captureSceneRetry: () => null },
      );
      for (const value of wanted.values()) {
        if (value.id === "villages-village" || value.kind === "memory-payload" || value.kind === MEMORY_PAGE_KIND)
          continue;
        const old = await documents.getById(PKG, value.id),
          stamp = new Date().toISOString();
        if (value.kind === "venue-visit") {
          readSceneHistoryRoot(value.data);
          const scene = value.data as {
              id: string;
              sceneRevision: number;
              generationReceipts?: import("../../domain/models/scene-model.js").VenueScene["generationReceipts"];
            },
            live = old?.data as typeof scene | undefined;
          scene.sceneRevision = Math.max(scene.sceneRevision, live?.sceneRevision ?? 0) + 1;
          const terminal = current.find(
            (row) => row.kind === "scene-terminal" && (row.data as { sceneId?: string }).sceneId === scene.id,
          );
          const receipts =
            (terminal?.data as { generationReceipts?: typeof scene.generationReceipts } | undefined)
              ?.generationReceipts ?? [];
          scene.generationReceipts ??= [];
          for (const receipt of receipts)
            if (!scene.generationReceipts.some((saved) => saved.attemptId === receipt.attemptId))
              scene.generationReceipts.push(structuredClone(receipt));
        }
        if (old) await documents.update({ ...value, packageId: PKG, expectedRevision: old.revision, updatedAt: stamp });
        else await documents.create({ ...value, packageId: PKG, createdAt: stamp, updatedAt: stamp });
      }
      return { before: state, after: restored };
    });
    const summarize = (world: VillageState) => [
      { label: "Village", value: world.name },
      { label: "Setting", value: world.setting },
      { label: "Current circumstances", value: currentVillageCircumstances(world).join("\n") },
      { label: "Standing rules", value: world.worldRules },
      { label: "Residents", value: world.villagers.map((p) => p.cardSnapshot.name).join(", ") },
      { label: "Memories", value: String(world.continuity.records.length) },
      { label: "Locations", value: world.venues.map((v) => v.name).join(", ") },
    ];
    const before = summarize(simulation.value.before),
      after = summarize(simulation.value.after);
    const review: RepairReview = {
      kind: "restore",
      id: operationId,
      token: randomUUID(),
      ...(repeat ? { repeatId: simulation.value.after.eventAttempts?.simulation?.id } : {}),
      title: repeat ? "Repeat simulation week" : `Restore ${checkpointData.title}`,
      changes: [
        { label: "Whole Village", before: "Current progress", after: `Checkpoint from ${checkpointData.at}` },
        ...before.map((field, i) => ({ label: field.label, before: field.value, after: after[i].value })),
      ],
      affected: [
        "Memories, people, places, relationships, progress and saved Scenes return to this checkpoint.",
        repeat
          ? "The clock returns to the simulation start. Previous charges and purchased responses remain."
          : "Current time, spending records and purchased responses are retained.",
        "A new checkpoint preserves the current Village.",
      ],
      related: [],
      checkpoint: true,
      undoAvailable: false,
    };
    const request: RepairRequest = {
      operationId,
      recordId: repairId("checkpoint", id),
      action: "restore",
      values: repeat ? { repeat: repairDigest(repeat) } : {},
      knowers: [],
      expectedRecord: repairDigest(checkpointData),
    };
    const history: HistoryData = {
      id: operationId,
      title: review.title,
      at: new Date().toISOString(),
      changes: review.changes,
      affected: review.affected,
      undone: false,
      canUndo: false,
      seed: state.seed,
      setupAt: state.setupAt,
      request,
      guard: "",
    };
    return savePlan({
      seed: state.seed,
      setupAt: state.setupAt,
      request,
      requestHash: repairDigest(request),
      review,
      transaction: simulation.transaction,
      history,
    } satisfies PlanData);
  }
  async function deleteCheckpoint(id: string, token: string) {
    validateId(id);
    validateId(token);
    const saved = await storage.readCheckpoint(id),
      state = await repository.readAuthority();
    if (saved && (!storage.owns(saved.value, state) || saved.value.mode === "automatic"))
      throw conflict("Choose a manual or scheduled snapshot from this Village.");
    // One revision-checked ownership release needs no world transaction or new epoch.
    return storage.deleteCheckpoint(id, token);
  }
  async function runScheduledCheckpoint(now = new Date()) {
    const state = await repository.readAuthority(),
      schedule = await readSchedule(state);
    const occurrence = schedule && dueSnapshotOccurrence(schedule, now);
    if (!schedule || !occurrence) return;
    const id = "scheduled-" + repairDigest([state.seed, state.setupAt, schedule.generation, occurrence]).slice(0, 48);
    const result = await gate.simulate(async () => {
      const current = await repository.readAuthority(),
        latest = await readSchedule(current);
      if (!latest || latest.generation !== schedule.generation || dueSnapshotOccurrence(latest, now) !== occurrence)
        throw conflict("The snapshot schedule changed.");
      const existing = await storage.readCheckpoint(id);
      if (!existing) await checkpoint("Scheduled snapshot", id, "scheduled", now.toISOString());
      const saved = await storage.readCheckpoint(id);
      if (!saved || "deleted" in saved.value || !storage.owns(saved.value, current) || saved.value.mode !== "scheduled")
        throw conflict("The scheduled snapshot is unavailable.");
      await storage.restoreCheckpoint(saved.value);
      await saveSchedule(current, { ...latest, lastOccurrence: occurrence });
      const scheduled = (await documents.list(PKG, CHECKPOINT))
        .map((row) => storage.checkpointRow(row).value)
        .filter(
          (row): row is CheckpointData => !("deleted" in row) && storage.owns(row, current) && row.mode === "scheduled",
        )
        .sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id));
      for (const expired of scheduled.slice(Number(latest.retain)))
        await storage.deleteCheckpoint(expired.id, expired.token);
    });
    await gate.commit(id, result.transaction);
  }
  // Admission spans immutable artifact preparation and publication; cleanup cannot enter their gap.
  const owned =
    <A extends unknown[], R>(fn: (...args: A) => Promise<R>) =>
    (...args: A) =>
      gate.work(() => fn(...args));
  return {
    index: owned(index),
    list: owned(list),
    inspect: owned(inspect),
    prepare: owned(prepare),
    apply: owned(apply),
    cancelReview: owned(cancelReview),
    undo: owned(undo),
    createCheckpoint: owned(createCheckpoint),
    hasStartingPoint: owned(async (id: string, state: Pick<VillageState, "seed" | "setupAt">) => {
      validateId(id);
      const saved = await storage.readCheckpoint(id);
      return (
        !!saved &&
        !("deleted" in saved.value) &&
        saved.value.mode === "manual" &&
        saved.value.seed === state.seed &&
        saved.value.setupAt === state.setupAt
      );
    }),
    restore: owned(restore),
    startOver,
    recoverDeparture,
    deleteCheckpoint: owned(deleteCheckpoint),
    runScheduledCheckpoint: owned(runScheduledCheckpoint),
  };
}
export type RepairService = ReturnType<typeof createRepairService>;
