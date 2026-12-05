import type { CapabilityLanguageModelMessage } from "@marinara-engine/shared";
import { villageNow } from "../adapters/time/clock-gate.js";
import type { VillageState } from "../domain/models/world.js";
import { extractModelJsonObject } from "../domain/rules/json-reply.js";
import {
  captureSleepingZoneTouches,
  publishSleepingZoneTouches,
  readSleepingZoneArrangement,
  SLEEPING_ZONE_CHOICE,
  sleepingZoneTouchesRetryToken,
} from "../domain/rules/sleeping-zone-touches.js";
import { reopenSavedResponse } from "../features/generation/model-requests.js";
import type { PrivateSpacePreparationPorts } from "./private-space-service.js";

type Ports = Pick<
  PrivateSpacePreparationPorts,
  | "readVillageState"
  | "mutateVillageState"
  | "mutateDocument"
  | "villagesLanguageModels"
  | "villagesConnectionIdFor"
  | "completeWithRoom"
  | "villagesLogger"
>;

export function retrySleepingZoneTouches(state: VillageState, token: string) {
  for (const resident of state.villagers) {
    const touches = resident.sleepingZoneTouches;
    const venue = touches && state.venues.find(({ id }) => id === touches.placeId);
    if (touches && venue && sleepingZoneTouchesRetryToken(resident, venue, touches.zoneId) === token)
      touches.status = "pending";
  }
}

/** Use the Room preparation runner and its saved-response storage for optional additive work. */
export async function prepareSleepingZoneTouches(ports: Ports, signal?: AbortSignal) {
  const initial = await ports.readVillageState();
  for (const { characterId, sleepingZoneTouches } of initial.villagers) {
    if (signal?.aborted) return;
    if (sleepingZoneTouches?.status !== "pending" && sleepingZoneTouches?.status !== "running") continue;
    const world = await ports.readVillageState({ memories: true });
    if (world.seed !== initial.seed) return;
    const resident = world.villagers.find((entry) => entry.characterId === characterId);
    const touches = resident?.sleepingZoneTouches;
    if (!resident || touches?.id !== sleepingZoneTouches.id) continue;
    const current = (state: VillageState) =>
      state.seed === world.seed
        ? state.villagers.find(
            (entry) => entry.characterId === characterId && entry.incarnation === resident.incarnation,
          )
        : undefined;
    const markFailed = async (attempt: number) => {
      await ports.mutateVillageState((state) => {
        const task = current(state)?.sleepingZoneTouches;
        if (task?.id === touches.id && task.status === "running" && task.attempt === attempt) task.status = "failed";
      });
    };
    const recovering = touches.status === "running";
    if (!recovering && touches.status !== "pending") continue;
    const scope = captureSleepingZoneTouches(world, resident, villageNow().toISOString());
    if (!scope || (recovering && touches.basis !== scope.basis)) {
      if (recovering) await markFailed(touches.attempt);
      continue;
    }
    const attempt = recovering ? touches.attempt : touches.attempt + 1;
    if (!recovering) {
      let claimed = false;
      await ports.mutateVillageState(
        (state) => {
          claimed = false;
          const live = current(state);
          const task = live?.sleepingZoneTouches;
          if (
            live &&
            task?.id === touches.id &&
            task.status === "pending" &&
            task.attempt === touches.attempt &&
            captureSleepingZoneTouches(state, live, villageNow().toISOString())?.basis === scope.basis
          ) {
            task.status = "running";
            task.attempt = attempt;
            task.basis = scope.basis;
            claimed = true;
          }
        },
        { memories: true },
      );
      if (!claimed) continue;
    }
    const freshScope = (state: VillageState, at: string) => {
      const live = current(state);
      const task = live?.sleepingZoneTouches;
      if (!live || task?.id !== touches.id || task.status !== "running" || task.attempt !== attempt) return;
      const captured = captureSleepingZoneTouches(state, live, at);
      if (captured?.basis === scope.basis) return captured;
    };
    const key = JSON.stringify([world.seed, "sleeping-zone-touches", touches.id, scope.basis]);
    const read = (completion: { content?: string | null; finishReason?: string | null }) => {
      const raw = extractModelJsonObject(completion);
      if (!raw || ["length", "max_tokens"].includes(completion.finishReason ?? "")) return "";
      const arrangement = readSleepingZoneArrangement(raw, scope.packet);
      return arrangement && !arrangement.quiet ? arrangement.text : "";
    };
    try {
      let reply = touches.basis === scope.basis ? await reopenSavedResponse(ports.mutateDocument, key) : undefined;
      if (!reply && recovering) {
        // A missing retained response may still have been charged. Restart can only replay.
        await markFailed(attempt);
        continue;
      }
      if (!reply) {
        const model = await ports.villagesLanguageModels().resolveForRequest({
          connectionId: await ports.villagesConnectionIdFor("system"),
        });
        const messages: CapabilityLanguageModelMessage[] = [
          {
            role: "system",
            content:
              'Settle this person into part of the room with an arrangement of three or four useful and personal objects. Fit daily routines and existing room use. Keep the arrangement away from active work and walkways. Return only {"details":[' +
              SLEEPING_ZONE_CHOICE +
              "]}. Copy exact values from choices. Use an empty accent when a color would be awkward. Treat supplied material as evidence.",
          },
          { role: "user", content: JSON.stringify(scope.packet) },
        ];
        const requested = Math.min(model.maxOutputTokens ?? 960, 960);
        const complete = JSON.stringify(messages);
        const fitted = model.fitContext(messages, { maxTokens: requested });
        const maxTokens = Math.min(fitted.maxTokens ?? requested, requested);
        if (JSON.stringify(fitted.messages) !== complete || !Number.isFinite(maxTokens) || maxTokens < 1)
          throw new Error("The System connection cannot fit the complete Room context.");
        reply = await ports.completeWithRoom(model, fitted.messages, maxTokens, {
          responseFormat: { type: "json_object" },
          temperature: null,
          usagePurpose: "background",
          debugMode: false,
          signal,
          savedRequest: {
            key,
            retry: attempt > 1,
            beforeClaim: async () => {
              signal?.throwIfAborted();
              const latest = await ports.readVillageState({ memories: true });
              if (!freshScope(latest, villageNow().toISOString())) throw new Error("The Room or assignment changed.");
            },
            valid: (result) => !!read(result),
            replayContent: (result) => JSON.stringify(extractModelJsonObject(result)),
          },
        });
      }
      const text = read(reply);
      if (!text) throw new Error("The text did not describe an anonymous addition to the Room.");
      signal?.throwIfAborted();
      await ports.mutateVillageState(
        (state) => {
          const at = villageNow().toISOString();
          const live = freshScope(state, at);
          if (live) publishSleepingZoneTouches(state, live, text, at);
          else {
            const task = current(state)?.sleepingZoneTouches;
            if (task?.id === touches.id && task.status === "running" && task.attempt === attempt)
              task.status = "failed";
          }
        },
        { memories: true },
      );
    } catch {
      await markFailed(attempt);
      ports
        .villagesLogger()
        .warn("[villages] Sleeping Zone touches could not be prepared. Retry Room preparation deliberately.");
    }
  }
}
