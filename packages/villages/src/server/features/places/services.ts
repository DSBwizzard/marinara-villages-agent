import { playSources, relationshipPlayView } from "../../domain/rules/authored-relationships.js";
import { admitLocation } from "../../domain/rules/place-admission.js";
import { randomUUID } from "node:crypto";
import { initializeRoomContinuity } from "../../domain/rules/native-continuity.js";
import type { CapabilityLanguageModelCompletion } from "@marinara-engine/shared";
import { z } from "zod";
import { readVillageState, mutateVillageState } from "../world/village-store.js";
import { villagesLanguageModels } from "../../adapters/models/language-models.js";
import { readVillageLore } from "../../adapters/engine/lorebooks.js";
import { villageLoreContext, inspectedLoreUse } from "../../domain/rules/lore-context.js";
import type { LoreInspection } from "../../../shared/contracts/lore.js";
import { recordLoreUse } from "../../adapters/observability/runtime-debug.js";
import { villageNow } from "../../adapters/time/clock-gate.js";
import { villagesConnectionIdFor } from "../settings/connections.js";
import { completeWithRoom, reopenSavedResponse } from "../generation/model-requests.js";
import { mutateDocument } from "../../adapters/storage/document-store.js";
import { extractModelJsonObject } from "../../domain/rules/json-reply.js";
import { villageCurrentSetting } from "../../domain/rules/prompt-preset.js";
import { badRequest, conflict, notFound, safeFailureMessage } from "../../domain/rules/errors.js";
import {
  establishPlace,
  PLACE_GENERATION_INSTRUCTION,
  placeDraftSchema,
  projectPlace,
} from "../../domain/rules/place-discovery.js";
import { findNamedLocation, locationSummary, placeSummary } from "../../domain/rules/places.js";
import { worldCharacterReferences } from "../../domain/rules/npc-cast.js";

import type { PlaceDirectory } from "../../../shared/contracts/places.js";
import type { PlaceOperation } from "../../domain/models/places.js";
import { assertMapRevision, villageMap } from "../../domain/rules/village-maps.js";
import { sceneQueries } from "../scenes/services.js";
import { villageWorldScope } from "../../domain/rules/village-identity.js";

export async function listPlaces(query: Record<string, unknown>): Promise<PlaceDirectory> {
  const input = z
    .object({
      query: z.string().trim().max(200).default(""),
      mapId: z.string().max(200).default(""),
      kind: z.enum(["all", "venues", "other"]).default("all"),
      cursor: z.coerce.number().int().nonnegative().default(0),
      limit: z.coerce.number().int().min(1).max(100).default(50),
    })
    .safeParse(query);
  if (!input.success) throw badRequest("Invalid Locations page.");
  const { mapId, kind, cursor, limit } = input.data;
  const state = await readVillageState({ memories: true });
  const search = input.data.query.toLocaleLowerCase();
  // shortcut: directory search scans private records; add a storage index if measured library size needs it.
  const rows = [
    ...state.venues.map((venue) => ({
      ...locationSummary(venue),
      revision: 0,
      report: false,
      visited: true,
      venue: true,
    })),
    ...Object.values(state.worldPlaces.places)
      .filter((place) => !place.disabled && place.knownBy.includes("player"))
      .map(placeSummary),
  ].filter(
    (place) => (!mapId || place.mapId === mapId) && (!search || place.name.toLocaleLowerCase().includes(search)),
  );
  const venues = rows.filter((place) => place.venue).length;
  const filtered = rows
    .filter((place) => kind === "all" || (kind === "venues" ? place.venue : !place.venue))
    .sort(
      (a, b) =>
        (kind === "all" && a.venue !== b.venue ? Number(b.venue) - Number(a.venue) : 0) ||
        a.name.localeCompare(b.name, "en", { sensitivity: "base" }) ||
        a.id.localeCompare(b.id, "en"),
    );
  const start = filtered.length ? Math.min(cursor, Math.floor((filtered.length - 1) / limit) * limit) : 0;
  return {
    items: filtered.slice(start, start + limit),
    nextCursor: start + limit < filtered.length ? String(start + limit) : null,
    previousCursor: start > 0 ? String(Math.max(0, start - limit)) : null,
    offset: start,
    total: filtered.length,
    counts: { all: rows.length, venues, other: rows.length - venues },
  };
}

export async function readPlace(id: string) {
  const state = await readVillageState({ memories: true });
  const venue = state.venues.find((row) => row.id === id);
  if (venue) return { promoted: true, id };
  const place = state.worldPlaces.places[id];
  if (!place || place.disabled || !place.knownBy.includes("player")) throw notFound("That Place is not known.");
  return { ...placeSummary(place), prepared: place.prepared === true, location: projectPlace(state, place) };
}

export async function admitPlace(id: string, value: unknown) {
  return sceneQueries().withSceneNavigation(async () => {
    const input = z
      .object({
        worldScope: z.string().min(1).max(100),
        requestId: z.string().min(1).max(100),
        expectedRevision: z.number().int().positive(),
        expectedMapRevision: z.number().int().nonnegative(),
        mapId: z.string().min(1).max(200),
        x: z.number().min(0.03).max(0.97),
        y: z.number().min(0.03).max(0.97),
      })
      .strict()
      .safeParse(value);
    if (!input.success) throw badRequest("Choose a map position.");
    const row = input.data;
    const active = await sceneQueries().activeVenueSession();
    if (active && active.status !== "closed") throw conflict("Conclude the Scene before adding a Venue.");
    await mutateVillageState(
      (state) => {
        const place = state.worldPlaces.places[id],
          key = `place-admission:${row.requestId}`,
          fingerprint = JSON.stringify([id, row]);
        if (row.worldScope !== villageWorldScope(state)) throw conflict("The Village changed. Refresh Places.");
        if (state.worldPlaces.receipts[key]) {
          if (state.worldPlaces.receipts[key] !== fingerprint) throw conflict("This request ID was already used.");
          return;
        }
        if (!place || place.disabled || !place.knownBy.includes("player")) throw notFound("That Place is not known.");
        if (place.revision !== row.expectedRevision) throw conflict("The Place changed. Refresh it.");
        if (!place.visited || !place.prepared || place.report)
          throw conflict("Visit and verify this Place before adding it as a Venue.");
        const map = villageMap(state, row.mapId);
        assertMapRevision(map, row.expectedMapRevision);
        if (place.location.presentation.mapId !== map.id) throw conflict("Use this Place's known map.");
        if (
          state.venues.some(
            (venue) =>
              venue.presentation.mapId === map.id &&
              venue.presentation.x !== null &&
              venue.presentation.y !== null &&
              Math.abs(venue.presentation.x - row.x) < 0.055 &&
              Math.abs(venue.presentation.y - row.y) < 0.055,
          )
        )
          throw conflict("That spot overlaps a Venue.");
        admitLocation(state, id);
        Object.assign(place.location.presentation, { x: row.x, y: row.y });
        map.revision++;
        state.worldPlaces.revision++;
        state.worldPlaces.receipts[key] = fingerprint;
      },
      { memories: true },
    );
  });
}

const requestSchema = z
  .object({
    worldScope: z.string().min(1).max(100),
    requestId: z.string().min(1).max(100),
    mapId: z.string().min(1).max(200),
    intent: z.string().trim().max(1000).default(""),
    expectedRevision: z.number().int().nonnegative().optional(),
  })
  .strict();
const publicOperation = (operation: PlaceOperation) => ({
  id: operation.id,
  attempt: operation.attempt,
  kind: operation.kind,
  status: operation.status,
  placeId: operation.placeId,
});

export async function generatePlace(value: unknown, placeId?: string) {
  const parsed = requestSchema.safeParse(value);
  if (!parsed.success) throw badRequest("Invalid Place request.");
  const input = parsed.data;
  const world = await readVillageState({ memories: true });
  if (input.worldScope !== villageWorldScope(world)) throw conflict("The Village changed. Open a fresh Place request.");
  if (!world.setupAt || !world.maps.some((map) => map.id === input.mapId))
    throw conflict("Choose a founded Village map.");
  const kind = placeId ? "prepare" : "explore";
  const priorPlace = placeId ? world.worldPlaces.places[placeId] : undefined;
  if (placeId && (!priorPlace || priorPlace.disabled || !priorPlace.knownBy.includes("player")))
    throw notFound("That Place is not known.");
  if (priorPlace?.prepared) return { placeId: priorPlace.id, status: "ready" };
  if (priorPlace && input.expectedRevision !== priorPlace.revision)
    throw conflict("The Place changed. Refresh it first.");
  const fingerprint = JSON.stringify([kind, placeId ?? "", input.mapId, input.intent, input.expectedRevision]);
  let operation = world.worldPlaces.operations[input.requestId];
  if (operation && operation.fingerprint !== fingerprint) throw conflict("This request ID was already used.");
  if (operation && (operation.status === "ready" || (kind === "prepare" && operation.status === "failed")))
    return publicOperation(operation);
  if (!operation) {
    let inspection: LoreInspection | undefined;
    const sources = playSources(world);
    const play = relationshipPlayView(world, sources);
    const lore = await readVillageLore(
      world.selectedLorebookIds,
      `${villageLoreContext(play)}\n${input.intent}\n${priorPlace?.location.name ?? ""}`,
      undefined,
      world.loreTokenBudget,
      {
        playSources: sources,
        inspect: (report) => {
          inspection = report;
        },
      },
    );
    const messages = [
      {
        role: "system" as const,
        content: PLACE_GENERATION_INSTRUCTION,
      },
      {
        role: "user" as const,
        content: JSON.stringify({
          task: kind,
          intent: input.intent,
          setting: villageCurrentSetting(play),
          rules: play.worldRules,
          lore,
          existingPlace: priorPlace?.location,
          nativeVenues: world.venues
            .filter((venue) => venue.presentation.mapId === input.mapId)
            .map((venue) => ({ id: venue.id, name: venue.name, description: venue.description })),
          relatedPlaces: Object.values(world.worldPlaces.places)
            .filter((row) => !row.disabled && row.location.presentation.mapId === input.mapId)
            .slice(-8)
            .map((place) => ({ ...placeSummary(place), knownToPlayer: place.knownBy.includes("player") })),
          knownPeople: worldCharacterReferences(play, { placeId, mapId: input.mapId, query: input.intent }),
        }),
      },
    ];
    operation = {
      lore: inspectedLoreUse(inspection, "Place draft"),
      id: input.requestId,
      attempt: 1,
      fingerprint,
      kind,
      placeId: placeId ?? `place:${randomUUID()}`,
      status: "started",
      input: { mapId: input.mapId, intent: input.intent, placeRevision: priorPlace?.revision },
      messages,
      connectionId: (
        await villagesLanguageModels().resolveForRequest({ connectionId: await villagesConnectionIdFor("system") })
      ).connectionId,
    };
    const admitted = operation;
    await mutateVillageState(
      (state) => {
        if (state.seed !== world.seed) throw conflict("The Village changed.");
        const existing = state.worldPlaces.operations[input.requestId];
        if (existing && existing.fingerprint !== fingerprint) throw conflict("This request ID was already used.");
        state.worldPlaces.operations[input.requestId] ??= admitted;
        operation = state.worldPlaces.operations[input.requestId];
        state.worldPlaces.revision++;
      },
      { memories: true },
    );
  }
  let admitted = operation!;
  if (admitted.status === "ready") return publicOperation(admitted);
  const packet = JSON.parse(admitted.messages[1].content) as {
    relatedPlaces: { id: string }[];
    knownPeople: { id: string }[];
    nativeVenues: { id: string }[];
    existingPlace?: { access?: { managerIds: string[] } };
  };
  const candidateIds = new Set([...packet.relatedPlaces, ...packet.nativeVenues].map((row) => row.id));
  const npcIds = new Set(packet.knownPeople.map((row) => row.id));
  const validateDraft = (value: unknown) => {
    const draft = placeDraftSchema.parse(value);
    const refs = new Set(draft.people.map((person) => person.ref));
    if (
      draft.people.some((person) => person.existingId && !npcIds.has(person.existingId)) ||
      [...draft.controllers, ...draft.zones.flatMap((zone) => zone.controllers)].some(
        (id) => !refs.has(id) && !npcIds.has(id) && !packet.existingPlace?.access?.managerIds.includes(id),
      )
    )
      throw badRequest("The Place introduced authority outside its supplied identities.");
    return draft;
  };
  const valid = (answer: CapabilityLanguageModelCompletion) => {
    const raw = extractModelJsonObject(answer);
    if (answer.finishReason === "length" || !raw) return false;
    if (raw.existingId !== undefined)
      return kind === "explore" && typeof raw.existingId === "string" && candidateIds.has(raw.existingId);
    if (raw.place === null) return kind === "explore";
    const draft = validateDraft(raw.place);
    if (kind === "explore" && findNamedLocation(world, admitted.input.mapId, draft.name)) return true;
    establishPlace(
      { ...world, worldPlaces: structuredClone(world.worldPlaces) },
      draft,
      admitted.placeId,
      admitted.input.mapId,
      `request:${admitted.id}`,
      villageNow().toISOString(),
      true,
      priorPlace,
    );
    return true;
  };
  let canRecoverPublication = false;
  try {
    let completion =
      kind === "explore"
        ? await reopenSavedResponse(
            mutateDocument,
            `place:${world.seed}:${admitted.id}:${admitted.attempt}`,
            admitted.messages,
          )
        : undefined;
    if (!completion && kind === "explore") {
      if (admitted.status === "failed") return publicOperation(admitted);
      // An older build could advance the attempt before reaching its provider.
      if (admitted.attempt !== 1) throw conflict("This exploration attempt has ended.");
    }
    if (!completion) {
      if (admitted.attempt > 2) throw conflict("This exploration attempt has ended.");
      const model = await villagesLanguageModels().resolveForRequest({ connectionId: admitted.connectionId });
      const fitted = model.fitContext(admitted.messages, { maxTokens: 4096 });
      if (fitted.trimmed || JSON.stringify(fitted.messages) !== JSON.stringify(admitted.messages))
        throw badRequest("The Place request does not fit the System context. No request was made.");
      await recordLoreUse(admitted.lore, kind === "prepare" ? "Place preparation" : "Place discovery");
      for (;;) {
        try {
          completion = await completeWithRoom(model, admitted.messages, Math.min(4096, fitted.maxTokens ?? 4096), {
            temperature: 0.3,
            responseFormat: { type: "json_object" },
            savedRequest: {
              key: `place:${world.seed}:${admitted.id}:${admitted.attempt}`,
              retry: false,
              valid,
            },
          });
          if (!valid(completion)) throw badRequest("Incomplete Place response.");
          break;
        } catch (error) {
          if (kind === "explore" || admitted.attempt >= 2) throw error;
          const attempt = admitted.attempt;
          await mutateVillageState(
            (state) => {
              const saved = state.worldPlaces.operations[admitted.id];
              if (state.seed !== world.seed || !saved) throw conflict("This request already changed.");
              if (saved.attempt === attempt && saved.status === "started") {
                saved.attempt++;
                state.worldPlaces.revision++;
              }
              admitted = saved;
            },
            { memories: true },
          );
          if (admitted.status !== "started") return publicOperation(admitted);
        }
      }
    } else if (!valid(completion)) throw badRequest("Incomplete Place response.");
    canRecoverPublication = kind === "explore";
    const raw = extractModelJsonObject(completion)!;
    await mutateVillageState(
      (state) => {
        if (state.seed !== world.seed) throw conflict("The Village changed.");
        const saved = state.worldPlaces.operations[admitted.id];
        operation = saved;
        if (saved.status === "ready") return;
        if (saved.attempt !== admitted.attempt) throw conflict("A newer Place request replaced this response.");
        const prior = placeId ? state.worldPlaces.places[placeId] : undefined;
        if (placeId && (!prior || prior.revision !== admitted.input.placeRevision))
          throw conflict("The Place changed during preparation.");
        const draft = raw.place ? validateDraft(raw.place) : undefined;
        const duplicate =
          kind === "explore" && draft ? findNamedLocation(state, admitted.input.mapId, draft.name) : undefined;
        const selectedId = typeof raw.existingId === "string" ? raw.existingId : duplicate?.id;
        if (selectedId !== undefined) {
          if (kind !== "explore" || (raw.existingId !== undefined && !candidateIds.has(selectedId)))
            throw conflict("The selected Place is unavailable.");
          const existing = candidateIds.has(selectedId) ? state.worldPlaces.places[selectedId] : undefined;
          saved.placeId = "";
          if (
            existing &&
            !existing.disabled &&
            !existing.knownBy.includes("player") &&
            existing.location.presentation.mapId === admitted.input.mapId
          ) {
            existing.knownBy.push("player");
            existing.revision++;
            saved.placeId = existing.id;
          }
        } else if (raw.place === null) {
          if (placeId) throw badRequest("The known Place could not be prepared. Its discovery is retained.");
          saved.placeId = "";
        } else {
          const created = establishPlace(
            state,
            draft!,
            admitted.placeId,
            input.mapId,
            `request:${admitted.id}`,
            villageNow().toISOString(),
            true,
            prior,
          );
          for (const zone of created.location.zones ?? [])
            if (!prior?.location.zones?.some((row) => row.id === zone.id))
              initializeRoomContinuity(
                state,
                created.id,
                zone.id,
                zone.description,
                `request:${admitted.id}`,
                villageNow().toISOString(),
              );
        }
        saved.status = "ready";
        delete saved.error;
        state.worldPlaces.revision++;
        operation = saved;
      },
      { memories: true },
    );
    return publicOperation(operation!);
  } catch (error) {
    if (canRecoverPublication) throw error;
    await mutateVillageState(
      (state) => {
        if (state.seed !== world.seed) return;
        const saved = state.worldPlaces.operations[admitted.id];
        if (saved?.attempt === admitted.attempt && saved.status === "ready") {
          operation = saved;
          return;
        }
        if (saved?.attempt === admitted.attempt) {
          saved.status = "failed";
          saved.error = safeFailureMessage(error);
          state.worldPlaces.revision++;
        }
      },
      { memories: true },
    );
    return operation?.status === "ready"
      ? publicOperation(operation)
      : { ...publicOperation(admitted), status: "failed" as const };
  }
}
