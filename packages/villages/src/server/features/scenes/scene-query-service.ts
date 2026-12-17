import { usableSceneVisit } from "../../domain/rules/scene-visit-speech.js";
import { villageNow } from "../../adapters/time/clock-gate.js";
import type { CapabilityDocumentStore } from "@marinara-engine/shared";
import { z } from "zod";
import type { SceneHistoryPage } from "../../../shared/contracts/scene-history.js";
import { describeSceneReplyValidation } from "./error-details.js";
import {
  SCENE_PLAYBACK_CURSOR_STALE,
  type ScenePlaybackWindow,
  type ScenePlaybackMoment,
} from "../../../shared/contracts/scene-playback.js";
import type { VenueScene } from "../../domain/models/scene-model.js";
import {
  publicSceneAuthority,
  publicSceneLiveReply,
  publicSceneResponse,
  sceneLineVisibility,
  sceneTravelOffers,
  sceneTurnPublished,
} from "../../domain/rules/scene-public.js";
import { sceneEpisodeId } from "../../domain/rules/episode-sources.js";
import { sceneLineCorrections } from "../../domain/rules/scene-line-repair.js";
import { operationSummary } from "../../adapters/operations/operation-context.js";
import { VILLAGES_PACKAGE_ID } from "../../adapters/engine/runtime-host.js";
import { SESSION_KIND } from "../../adapters/storage/scene-slots.js";
import {
  readSceneIndex,
  readSceneWorkIndex,
  SCENE_PUBLIC_HISTORY_POLICY,
  upgradeScenePublicHistory,
} from "../../adapters/storage/scene-history.js";
import { badRequest, conflict, notFound } from "../../domain/rules/errors.js";
import { villageWorldScope } from "../../domain/rules/village-identity.js";
import { findNpc } from "../../domain/rules/places.js";
import { unfamiliarNpcLabel } from "../../domain/rules/npc-participation.js";
import { npcEncounterIndex } from "../../domain/rules/npc-encounters.js";
import {
  readSceneTranscriptHead,
  readSceneTranscriptPositions,
} from "../../adapters/storage/scene-transcript-pages.js";
import { readSceneSubmissionHead } from "../../adapters/storage/scene-submission-pages.js";
import {
  readScenePublicHistoryHead,
  readScenePublicHistoryRange,
  projectSceneHistoryPage,
} from "../../adapters/storage/scene-public-history.js";
import { asRecord } from "../../domain/rules/coerce.js";
import { memoryHash } from "../../domain/rules/memory-integrity.js";

import type { PublishedSceneTurnReport } from "../../../shared/contracts/scene-failure-diagnostic.js";

import { withRepairWork } from "../../adapters/storage/repair-gate.js";
import { readVillageRoot } from "../../adapters/storage/village-repository.js";
import { readSceneMomentFrames, readSceneMomentRange } from "../../adapters/storage/scene-presentation-pages.js";
export interface SceneQueryPorts {
  retryTarget?: ReturnType<typeof import("./retry-service.js").createSceneRetry>["target"];
  readSession: typeof import("../../adapters/storage/scene-store.js").readSession;
  readVillageState: typeof import("../world/village-store.js").readVillageState;
  villagesDocuments(): Pick<CapabilityDocumentStore, "list" | "getById" | "create" | "update">;
}
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const historyQuery = z.object({ scope: hash, cursor: z.string().min(1).max(4096).optional() }).strict();
const playbackQuery = historyQuery
  .extend({ first: z.literal("1").optional() })
  .refine((value) => !(value.first && value.cursor));
const historyCursor = z
  .object({
    v: z.literal(1),
    scope: hash,
    sceneId: z.string().min(1).max(180),
    version: hash,
    direction: z.enum(["older", "newer"]),
    anchor: z.number().int().nonnegative().safe(),
  })
  .strict();
const HISTORY_ROWS = 40,
  HISTORY_BYTES = 128 * 1024 - 2048;
const playbackCursor = z
  .object({
    v: z.literal(1),
    scope: hash,
    sceneId: z.string().min(1).max(180),
    direction: z.enum(["older", "newer", "around"]),
    index: z.number().int().nonnegative().safe(),
    id: z.string().min(1),
    digest: hash,
  })
  .strict();
/** Inert Scene history and backlog queries with explicit originating connections. */
export function createSceneQueryService({
  retryTarget,
  readSession,
  readVillageState,
  villagesDocuments,
}: SceneQueryPorts) {
  // Polling an unchanged active Scene reuses only its public NPC captions.
  let lastNames:
    | {
        documents: ReturnType<typeof villagesDocuments>;
        owner: string;
        labels: Map<string, { role: string; name: string; from: number }>;
      }
    | undefined;
  async function readPublicOwner(id: string, requestedScope?: string, minimumPolicy = 1) {
    const documents = villagesDocuments();
    const worldRecord = await documents.getById(VILLAGES_PACKAGE_ID, "villages-village");
    const rawWorld = readVillageRoot(worldRecord);
    if (!rawWorld) throw notFound("That Village is no longer available.");
    const world = z.object({ seed: z.string().min(1), setupAt: z.string() }).parse(rawWorld),
      scope = villageWorldScope(world);
    if (requestedScope !== undefined && requestedScope !== scope)
      throw conflict("That Village changed. Reopen the Scene.");
    const row = await documents.getById(VILLAGES_PACKAGE_ID, "villages-venue-visit-" + id);
    if (
      !row ||
      row.id !== "villages-venue-visit-" + id ||
      row.packageId !== VILLAGES_PACKAGE_ID ||
      row.kind !== SESSION_KIND
    )
      throw notFound("That Scene is no longer available.");
    const scene = readSceneIndex(row.data),
      raw = asRecord(row.data),
      continuity = asRecord(raw.continuity);
    if (
      scene.id !== id ||
      scene.villageSeed !== world.seed ||
      continuity.seed !== world.seed ||
      continuity.setupAt !== world.setupAt
    )
      throw notFound("That Scene is no longer available.");
    if (scene.pendingAccessClaim) throw conflict("That Scene is still settling its entry invitation.");
    const transcript = readSceneTranscriptHead(raw.transcript, scene),
      submissions = readSceneSubmissionHead(raw.submissionHistory, scene);
    const stored = readScenePublicHistoryHead(raw.publicHistory, scene, transcript, submissions);
    const head =
      typeof raw.publicHistoryPolicy === "number" && raw.publicHistoryPolicy >= minimumPolicy
        ? stored
        : await upgradeScenePublicHistory(documents, row, transcript, submissions, stored);
    const nameOwner = JSON.stringify([
      scope,
      id,
      worldRecord?.revision,
      asRecord(rawWorld.memoryHead).id,
      row.revision,
      head.publicVersion,
    ]);
    return { documents, scope, scene, transcript, head, nameOwner, setupAt: world.setupAt };
  }
  // A visible reading action and the player's own copy of its words have different audiences.
  let lastReadings: { owner: string; words: Map<string, string> } | undefined;
  async function showReadings(
    owner: Awaited<ReturnType<typeof readPublicOwner>>,
    rawLines: VenueScene["lines"],
    lines: ScenePlaybackWindow["lines"],
  ) {
    const playerActions = new Set(rawLines.filter((line) => line.performedBy === "player").map((line) => line.id));
    if (!lines.some((line) => playerActions.has(line.id))) return lines;
    if (lastReadings?.owner !== owner.nameOwner) {
      const world = await readVillageState({ memories: true });
      if (villageWorldScope(world) !== owner.scope) throw conflict("That Village changed. Reopen the Scene.");
      const words = new Map<string, string>();
      for (const ep of world.episodes.records) {
        if (ep.sceneId !== owner.scene.id) continue;
        for (const receipt of ep.commandReceipts) {
          if (receipt.reading && receipt.targetId === "player" && receipt.witnesses.includes("player")) {
            words.set(receipt.reading.lineId, receipt.text);
          }
        }
      }
      lastReadings = { owner: owner.nameOwner, words };
    }
    const words = lastReadings.words;
    return lines.map((line) =>
      words.has(line.id) ? { ...line, content: line.content + "\n" + words.get(line.id) } : line,
    );
  }
  async function showLineCorrections(
    scene: Pick<VenueScene, "id" | "status">,
    scope: string,
    lines: ScenePlaybackWindow["lines"],
  ) {
    if (scene.status !== "closed" || !lines.length) return lines;
    const state = await readVillageState({ memories: true });
    if (villageWorldScope(state) !== scope) throw conflict("That Village changed. Reopen the Scene.");
    const corrections = sceneLineCorrections(state, scene.id);
    return lines.map((line) => {
      const correction = line.id && corrections.get(line.id);
      return correction ? { ...line, correction } : line;
    });
  }
  async function readHistoryPage(id: string, value: unknown): Promise<SceneHistoryPage> {
    const parsed = historyQuery.safeParse(value);
    if (!parsed.success) throw badRequest("Invalid Scene history query.");
    const query = parsed.data;
    const owner = await readPublicOwner(id, query.scope, SCENE_PUBLIC_HISTORY_POLICY);
    const { documents, scope, scene, transcript, head } = owner;
    let direction: "older" | "newer" = "older",
      anchor = head.count;
    if (query.cursor) {
      let cursor: z.infer<typeof historyCursor>;
      try {
        cursor = historyCursor.parse(JSON.parse(Buffer.from(query.cursor, "base64url").toString("utf8")));
      } catch {
        throw badRequest("Invalid Scene history cursor.");
      }
      if (
        cursor.scope !== scope ||
        cursor.sceneId !== id ||
        cursor.version !== head.publicVersion ||
        cursor.anchor > head.count
      )
        throw conflict("Scene history changed. Refresh it to continue.");
      ({ direction, anchor } = cursor);
    }
    let start = direction === "older" ? Math.max(0, anchor - HISTORY_ROWS) : anchor;
    let end = direction === "older" ? anchor : Math.min(head.count, anchor + HISTORY_ROWS);
    const entries = await readScenePublicHistoryRange(documents, head, transcript.count, start, end);
    const source = await readSceneTranscriptPositions(
      documents,
      transcript,
      scene,
      entries.map((entry) => entry.position),
    );
    const projected = await showLineCorrections(
      scene,
      scope,
      await showReadings(owner, source, projectSceneHistoryPage(source, entries, scene.participants)),
    );
    let first = 0,
      last = projected.length,
      bytes = 0;
    // Keep one oversized exact entry readable; remaining entries stay behind their ordinary page cursors.
    if (direction === "older") {
      for (let index = projected.length - 1; index >= 0; index--) {
        const size = Buffer.byteLength(JSON.stringify([projected[index], entries[index].visit]), "utf8") + 1;
        if (bytes + size > HISTORY_BYTES && index < projected.length - 1) {
          first = index + 1;
          break;
        }
        bytes += size;
      }
    } else {
      for (let index = 0; index < projected.length; index++) {
        const size = Buffer.byteLength(JSON.stringify([projected[index], entries[index].visit]), "utf8") + 1;
        if (bytes + size > HISTORY_BYTES && index > 0) {
          last = index;
          break;
        }
        bytes += size;
      }
    }
    start += first;
    end = start + last - first;
    const cursor = (direction: "older" | "newer", anchor: number) =>
      Buffer.from(
        JSON.stringify({ v: 1, scope, sceneId: id, version: head.publicVersion, direction, anchor }),
      ).toString("base64url");
    const visits: NonNullable<SceneHistoryPage["visits"]> = [];
    for (const entry of entries.slice(first, last)) {
      if (!entry.visit) continue;
      const previous = visits.at(-1);
      if (previous?.id === entry.visit.id) previous.lineIds.push(entry.id);
      else visits.push({ ...entry.visit, lineIds: [entry.id] });
    }
    return {
      sceneId: id,
      scope,
      version: head.publicVersion,
      lines: projected.slice(first, last),
      visits,
      ...(start > 0 ? { olderCursor: cursor("older", start) } : {}),
      ...(end < head.count ? { newerCursor: cursor("newer", end) } : {}),
    };
  }
  async function readPlaybackPage(id: string, value: unknown): Promise<ScenePlaybackWindow> {
    const parsed = playbackQuery.safeParse(value);
    if (!parsed.success) throw badRequest("Invalid Scene playback query.");
    return playbackWindow(await readPublicOwner(id, parsed.data.scope), parsed.data.cursor, parsed.data.first === "1");
  }
  async function readTurnReport(id: string, value: unknown): Promise<PublishedSceneTurnReport> {
    const query = z
      .object({ scope: hash, line: z.string().min(1).max(240) })
      .strict()
      .safeParse(value);
    if (!query.success) throw badRequest("Choose a line in the Scene transcript.");
    const owner = await readPublicOwner(id, query.data.scope);
    const scene = await readSession(id);
    if (scene.villageSeed !== owner.scene.villageSeed || scene.continuity?.setupAt !== owner.setupAt)
      throw notFound("That Scene is no longer available.");
    const visible = sceneLineVisibility(scene.submissions);
    const line = publicSceneResponse(scene.lines.filter((entry) => entry.id === query.data.line && visible(entry)))[0];
    const turn =
      line &&
      scene.submissions.findLast(
        (row) => sceneTurnPublished(row) && (line.inputOf === row.id || row.replyLineIds?.includes(line.id)),
      );
    if (!turn) throw notFound("That line has no saved Scene turn.");
    const ids = new Set(turn.replyLineIds);
    const lines = publicSceneResponse(scene.lines.filter((entry) => ids.has(entry.id) && visible(entry))).length;
    const diagnostic = describeSceneReplyValidation(turn);
    return {
      reference: memoryHash([owner.scope, id, turn.id, turn.episodeId ?? turn.replyLineIds?.[0] ?? null]).slice(0, 24),
      outcome: diagnostic?.parseStatus === "salvaged" || !!diagnostic?.rejected ? "partial" : "published",
      lines,
      diagnostic,
    };
  }
  async function projectSceneResponse(value: Record<string, unknown>) {
    let scene = value as VenueScene;
    let owner = await readPublicOwner(scene.id);
    if (owner.scene.sceneRevision !== scene.sceneRevision) {
      scene = await readSession(scene.id);
      owner = await readPublicOwner(scene.id);
      if (owner.scene.sceneRevision !== scene.sceneRevision)
        throw conflict("The Scene changed. Check the saved reply.");
    }
    const turn = scene.submissions.at(-1);
    const operation = scene.operation;
    const replacement =
      operation?.kind === "retry" &&
      operation.status === "complete" &&
      turn?.episodeId === sceneEpisodeId(scene.villageSeed, scene.id, operation.id)
        ? new Set(turn.replyLineIds)
        : undefined;
    const active = scene.status !== "closed";
    const reply = publicSceneLiveReply(scene);
    const { lines, participants, retryStart, ...playback } = await playbackWindow(
      owner,
      undefined,
      false,
      replacement,
      active,
    );
    const cast = new Set([
      ...scene.activeIds,
      ...(active ? reply.lines.map((line) => line.speakerId) : participants.map((person) => person.characterId)),
    ]);
    const people = scene.participants.filter((person) => cast.has(person.characterId));
    // Apply public names to the live display while keeping the saved transcript intact.
    const npcs = active ? people.filter(({ characterId }) => characterId.startsWith("npc:")) : [];
    const positions = new Map(npcs.length ? scene.lines.map((line, index) => [line.id, index]) : []);
    const visits = sceneTravelOffers(scene);
    const cached =
      npcs.length && lastNames?.documents === owner.documents && lastNames.owner === owner.nameOwner
        ? lastNames.labels
        : undefined;
    const world = (npcs.length && !cached) || visits.length ? await readVillageState({ memories: true }) : undefined;
    const labels = cached ?? new Map<string, { role: string; name: string; from: number }>();
    if (npcs.length && !cached && world && villageWorldScope(world) === owner.scope) {
      for (const { characterId } of npcs) {
        const npc = findNpc(world, characterId);
        if (npc) labels.set(npc.id, { role: unfamiliarNpcLabel(npc), name: npc.name, from: Infinity });
      }
      const published = new Set(
        scene.submissions.filter(sceneTurnPublished).flatMap((turn) => turn.replyLineIds ?? []),
      );
      npcEncounterIndex(world, (id, sceneId, lineId) => {
        const label = labels.get(id);
        if (!label || (sceneId === scene.id && !published.has(lineId))) return;
        const from = sceneId === scene.id ? positions.get(lineId) : 0;
        if (from !== undefined) label.from = Math.min(label.from, from);
      });
      lastNames = { documents: owner.documents, owner: owner.nameOwner, labels };
    }
    const currentLines = labels.size
      ? reply.lines.map((line) => {
          const label = labels.get(line.speakerId);
          return label
            ? { ...line, name: (positions.get(line.id) ?? -1) >= label.from ? label.name : label.role }
            : line;
        })
      : reply.lines;
    const visitTime = villageNow();
    const attendance = new Map<
      string,
      ReturnType<typeof import("../../domain/rules/scene-attendance.js").captureSceneAttendance>
    >();
    const publicName = (id: string, previous: string) => {
      const label = labels.get(id);
      return label ? (Number.isFinite(label.from) ? label.name : label.role) : previous;
    };
    const authority = publicSceneAuthority(
      scene,
      describeSceneReplyValidation,
      world && villageWorldScope(world) === owner.scope
        ? visits.filter((event) => usableSceneVisit(world, scene, event, visitTime, attendance))
        : [],
    );
    return {
      ...authority,
      movementCompanions: authority.movementCompanions.map((p) => ({ ...p, name: publicName(p.id, p.name) })),
      historyVersion: owner.head.publicVersion,
      ...(active ? { liveReplyId: reply.id } : {}),
      lines: active ? await showReadings(owner, scene.lines, currentLines) : lines,
      playback,
      participants: people.map((p) => ({ ...p, name: publicName(p.characterId, p.name) })),
      operation: operationSummary(scene.operation),
      ...(active && { retryReply: await retryTarget?.(scene) }),
      ...(retryStart ? { retryStart } : {}),
    };
  }
  async function playbackWindow(
    owner: Awaited<ReturnType<typeof readPublicOwner>>,
    encodedCursor?: string,
    fromBeginning = false,
    replacement?: ReadonlySet<string>,
    tailOnly = false,
  ): Promise<ScenePlaybackWindow & { retryStart?: Pick<ScenePlaybackMoment, "id" | "index" | "anchorCursor"> }> {
    const { documents, scope, scene, transcript, head } = owner;
    const id = scene.id;
    const presentation = head.presentation;
    let direction: "older" | "newer" | "around" = fromBeginning ? "newer" : "older",
      anchor = fromBeginning ? 0 : presentation.count;
    if (encodedCursor) {
      let cursor: z.infer<typeof playbackCursor>;
      try {
        cursor = playbackCursor.parse(JSON.parse(Buffer.from(encodedCursor, "base64url").toString("utf8")));
      } catch {
        throw badRequest("Invalid Scene playback cursor.");
      }
      if (cursor.scope !== scope || cursor.sceneId !== id)
        throw conflict("That reading position changed. Reopen the Scene.");
      if (cursor.index >= presentation.count)
        throw conflict("That reading position changed. Reopen the Scene.", SCENE_PLAYBACK_CURSOR_STALE);
      const [saved] = await readSceneMomentRange(
        documents,
        presentation,
        transcript.count,
        cursor.index,
        cursor.index + 1,
      );
      if (saved.id !== cursor.id || saved.publicDigest !== cursor.digest)
        throw conflict("That reading position changed. Reopen the Scene.", SCENE_PLAYBACK_CURSOR_STALE);
      direction = cursor.direction;
      anchor = cursor.index + (direction === "newer" ? 1 : 0);
    }
    const start = direction === "older" ? Math.max(0, anchor - (tailOnly ? 1 : HISTORY_ROWS)) : anchor;
    const end = direction === "older" ? anchor : Math.min(presentation.count, anchor + HISTORY_ROWS);
    const entries = await readSceneMomentRange(documents, presentation, transcript.count, start, end);
    const frames = await readSceneMomentFrames(documents, presentation, entries, scene);
    const positions = entries.flatMap((entry) => entry.lines);
    const lines = await readSceneTranscriptPositions(
      documents,
      transcript,
      scene,
      positions.map((entry) => entry.position),
    );
    const projected = await showLineCorrections(
      scene,
      scope,
      await showReadings(owner, lines, projectSceneHistoryPage(lines, positions, scene.participants)),
    );
    const byId = new Map(projected.map((line) => [line.id, line]));
    const cursor = (direction: "older" | "newer" | "around", index: number) => {
      const entry = entries[index - start];
      return Buffer.from(
        JSON.stringify({ v: 1, scope, sceneId: id, direction, index, id: entry.id, digest: entry.publicDigest }),
      ).toString("base64url");
    };
    const moments: ScenePlaybackMoment[] = entries.map((entry, offset) => ({
      id: entry.id,
      index: start + offset,
      paragraphStart: entry.paragraphStart,
      paragraphs: entry.paragraphs,
      lineIds: entry.lines.map((line) => line.id),
      anchorCursor: cursor("around", start + offset),
      ...frames[offset],
    }));
    const momentLines = entries.map((entry) => entry.lines.map((line) => byId.get(line.id)!));
    const participants = new Map(scene.participants.map((person) => [person.characterId, person]));
    const sizes = moments.map((moment, index) => {
      const ids = new Set([
        ...moment.start.activeIds,
        ...moment.end.activeIds,
        ...momentLines[index].flatMap((line) => [line.speakerId, ...(line.targetId ? [line.targetId] : [])]),
      ]);
      return Buffer.byteLength(
        JSON.stringify({
          moment,
          lines: momentLines[index],
          participants: [...ids].flatMap((id) => (participants.has(id) ? [participants.get(id)] : [])),
        }),
        "utf8",
      );
    });
    let first = 0,
      last = entries.length,
      bytes = 0;
    if (direction === "older") {
      for (let index = sizes.length - 1; index >= 0; index--) {
        if (bytes + sizes[index] > HISTORY_BYTES && index < sizes.length - 1) {
          first = index + 1;
          break;
        }
        bytes += sizes[index];
      }
    } else {
      for (let index = 0; index < sizes.length; index++) {
        if (bytes + sizes[index] > HISTORY_BYTES && index > 0) {
          last = index;
          break;
        }
        bytes += sizes[index];
      }
    }
    const visibleMoments = moments.slice(first, last),
      visibleLines = momentLines.slice(first, last).flat();
    // The replaced reply is at the tail, but the byte limit can trim its first readable moment.
    const retryStart =
      replacement &&
      moments.find((moment) => moment.paragraphs > 0 && moment.lineIds.some((id) => replacement.has(id)));
    const cast = new Set([
      ...visibleMoments.flatMap((moment) => [...moment.start.activeIds, ...moment.end.activeIds]),
      ...visibleLines.flatMap((line) => [line.speakerId, ...(line.targetId ? [line.targetId] : [])]),
    ]);
    const olderCursor = start + first > 0 ? cursor("older", start + first) : undefined;
    const newerCursor = last > first ? cursor("newer", start + last - 1) : undefined;
    return {
      sceneId: id,
      scope,
      version: presentation.publicVersion,
      total: presentation.count,
      totalParagraphs: presentation.paragraphs,
      moments: visibleMoments,
      lines: visibleLines,
      participants: scene.participants.filter((person) => cast.has(person.characterId)),
      ...(retryStart
        ? { retryStart: { id: retryStart.id, index: retryStart.index, anchorCursor: retryStart.anchorCursor } }
        : {}),
      ...(olderCursor ? { olderCursor } : {}),
      ...(newerCursor ? { newerCursor } : {}),
    };
  }
  async function progressBacklog() {
    const village = await readVillageState();
    const documents = villagesDocuments(),
      records = await documents.list(VILLAGES_PACKAGE_ID, SESSION_KIND);
    const backlog = [];
    for (const record of records) {
      const header = readSceneIndex(record.data);
      if (header.villageSeed !== village.seed) continue;
      const session = await readSceneWorkIndex(documents, record.data);
      const eligible = session.submissions.filter(
        (turn) => turn.at && (!village.foundedAt || Date.parse(turn.at) >= Date.parse(village.foundedAt)),
      );
      backlog.push(
        ...eligible
          .filter((turn) => turn.acceptance.status === "pending" || turn.acceptance.status === "held")
          .map((turn) => ({
            sessionId: session.id,
            submissionId: turn.id,
            at: turn.at,
            error: turn.progressError ?? "",
          })),
      );
    }
    return backlog;
  }
  return {
    progressBacklog: () => withRepairWork(progressBacklog),
    readHistoryPage: (id: string, query: unknown) => withRepairWork(() => readHistoryPage(id, query)),
    readTurnReport: (id: string, query: unknown) => withRepairWork(() => readTurnReport(id, query)),
    readPlaybackPage: (id: string, query: unknown) => withRepairWork(() => readPlaybackPage(id, query)),
    projectSceneResponse: (scene: Record<string, unknown>) => withRepairWork(() => projectSceneResponse(scene)),
  };
}
export type SceneQueryService = ReturnType<typeof createSceneQueryService>;
