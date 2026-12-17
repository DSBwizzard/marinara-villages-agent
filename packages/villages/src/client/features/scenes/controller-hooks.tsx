import { recoverRequest } from "./turn-recovery.js";
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import type { RoomOperation, RoomRecordEvent, SceneChangeIssue, SceneView } from "../../../shared/contracts/village.js";
import { sceneInputComposition } from "../../../shared/helpers/scene-composer.js";
import { useFocusRevision } from "../../shared/activity.js";
import { messageFrom, request, VillageApiError } from "../../shared/api.js";
import type { SceneFailure, SceneGreetingFailure } from "./scene-error-report.js";
import { useSceneEntryLifetime } from "./entry-lifetime.js";
import {
  completedGreetingAfterFailure,
  currentRoom,
  openingFailure,
  refreshSceneAfterFailure,
  staleVenueReason,
} from "./ScenePanel.js";
import { isLocalRoomCompletion, hasPublishedRoomSubmission } from "./villages-room-reading";

export function useSceneChangesPolling(ports: {
  visible: boolean;
  viewing: boolean;
  busy: boolean;
  snapshot: import("../../../shared/contracts/village.js").VillageSnapshot;
  dismissedRoomEventIdsRef: React.RefObject<Set<string>>;
  receiveRoomRecordEvents: (events: readonly import("../../../shared/contracts/village.js").RoomRecordEvent[]) => void;
  room: import("../../../shared/contracts/village.js").SceneView;
  roomNotices: readonly RoomRecordEvent[];
  setRoomNotices: React.Dispatch<
    React.SetStateAction<import("../../../shared/contracts/village.js").RoomRecordEvent[]>
  >;
  setRoomUnresolvedChanges: React.Dispatch<React.SetStateAction<SceneChangeIssue[]>>;
}) {
  const { dismissedRoomEventIdsRef, receiveRoomRecordEvents, room, setRoomNotices, setRoomUnresolvedChanges } = ports;
  const cursorRef = useRef({ sceneId: "", cursor: "" });
  const shownWishIds = useEffectEvent(() =>
    ports.roomNotices
      .filter((event) => event.kind === "wish" && /^notice:[a-f0-9]{64}$/u.test(event.id))
      .map((event) => event.id),
  );
  const focusRevision = useFocusRevision(ports.visible && ports.viewing);
  const sceneChanges = ports.snapshot?.sceneChanges;
  const revision = room?.id && sceneChanges?.sceneId === room.id ? sceneChanges.revision : "";
  useEffect(() => {
    if (!room?.id || !ports.visible || !ports.viewing || ports.busy) return;
    if (cursorRef.current.sceneId !== room.id) {
      cursorRef.current = { sceneId: room.id, cursor: "" };
      setRoomUnresolvedChanges([]);
    }
    const controller = new AbortController();
    let retries = 0;
    let stopped = false,
      timer: ReturnType<typeof setTimeout>;
    let cursor = cursorRef.current.cursor;
    const knownWishes = shownWishIds();
    let reconcileWishes = true;
    const readPage = (limit: number, wishes: string[]) => {
      const query = new URLSearchParams({ cursor, limit: String(limit) });
      if (wishes.length) query.set("shownWishes", wishes.join(","));
      return request<{
        activeRequest?: { status?: string };
        changes: { notices: RoomRecordEvent[] }[];
        notices: RoomRecordEvent[];
        dismissedNoticeIds: string[];
        hiddenWishNoticeIds?: string[];
        nextCursor: string;
        hasMore: boolean;
        unresolved: SceneChangeIssue[];
      }>(`/rooms/${encodeURIComponent(room.id)}/changes?${query}`, { signal: controller.signal });
    };
    const poll = async () => {
      try {
        const wishes = reconcileWishes ? knownWishes : [];
        const answer = await readPage(20, wishes.slice(0, 50));
        const hiddenWishes = new Set(answer.hiddenWishNoticeIds ?? []);
        for (let offset = 50; offset < wishes.length; offset += 50) {
          const result = await readPage(1, wishes.slice(offset, offset + 50));
          for (const id of result.hiddenWishNoticeIds ?? []) hiddenWishes.add(id);
        }
        if (stopped) return;
        reconcileWishes = false;
        for (const id of answer.dismissedNoticeIds ?? []) dismissedRoomEventIdsRef.current.add(id);
        setRoomNotices((current) =>
          current.filter((event) => !dismissedRoomEventIdsRef.current.has(event.id) && !hiddenWishes.has(event.id)),
        );
        receiveRoomRecordEvents(
          [...(answer.notices ?? []), ...(answer.changes ?? []).flatMap((change) => change.notices ?? [])].filter(
            (event) => !hiddenWishes.has(event.id),
          ),
        );
        setRoomUnresolvedChanges(answer.unresolved ?? []);
        cursor = answer.nextCursor ?? cursor;
        cursorRef.current.cursor = cursor;
        retries = 0;
        if (answer.hasMore) timer = setTimeout(() => void poll(), 25);
      } catch {
        if (!stopped && retries++ < 2) timer = setTimeout(() => void poll(), 3000);
      }
    };
    void poll();
    return () => {
      stopped = true;
      controller.abort();
      clearTimeout(timer);
    };
  }, [
    room?.id,
    room?.status,
    room?.sceneRevision,
    room?.operation?.status,
    ports.visible,
    ports.viewing,
    ports.busy,
    revision,
    focusRevision,
    receiveRoomRecordEvents,
    setRoomUnresolvedChanges,
    setRoomNotices,
    dismissedRoomEventIdsRef,
  ]);
}

export function useSceneSelectionReset(ports: {
  snapshot: import("../../../shared/contracts/village.js").VillageSnapshot;
  loadSnapshot: (options?: { signal?: AbortSignal; quiet?: boolean }) => Promise<void>;
  observedRoomIdRef: React.RefObject<string>;
  room: import("../../../shared/contracts/village.js").SceneView;
  roomCompletionRef: React.RefObject<{ roomId: string; submissionId: string }>;
  roomMoveOperationIdRef: React.RefObject<string>;
  screen: "home" | "menu" | "setup" | "preparing" | "venue" | "room" | "person";
  seenRoomEventIdsRef: React.RefObject<Set<string>>;
  setLastSceneEnding: React.Dispatch<React.SetStateAction<string>>;
  setRoom: React.ActionDispatch<[next: React.SetStateAction<import("../../../shared/contracts/village.js").SceneView>]>;
  setRoomContactBoundary: React.Dispatch<React.SetStateAction<string>>;
  setRoomMoveZoneId: React.Dispatch<React.SetStateAction<string>>;
  setRoomNotices: React.Dispatch<
    React.SetStateAction<import("../../../shared/contracts/village.js").RoomRecordEvent[]>
  >;
  setRoomOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setRoomTargetId: React.Dispatch<React.SetStateAction<string>>;
  setScreen: React.Dispatch<
    React.SetStateAction<"home" | "menu" | "setup" | "preparing" | "venue" | "room" | "person">
  >;
}) {
  const {
    loadSnapshot,
    observedRoomIdRef,
    room,
    roomCompletionRef,
    roomMoveOperationIdRef,
    screen,
    seenRoomEventIdsRef,
    setLastSceneEnding,
    setRoom,
    setRoomContactBoundary,
    setRoomMoveZoneId,
    setRoomNotices,
    setRoomOpen,
    setRoomTargetId,
    setScreen,
  } = ports;
  const isFounded = ports.snapshot?.isFounded;
  useLayoutEffect(() => {
    if (isFounded === false && room) {
      setRoom(null);
      setRoomOpen(false);
    }
  }, [isFounded, room, setRoom, setRoomOpen]);
  useEffect(() => {
    if (isFounded !== true || !room?.id || room.status === "closed" || screen !== "room") return;
    if (observedRoomIdRef.current !== room.id) {
      observedRoomIdRef.current = room.id;
      setRoomContactBoundary("");
      setRoomMoveZoneId("");
      setRoomTargetId("");
      roomMoveOperationIdRef.current = null;
    }
    let disposed = false;
    let reading = false;
    const interrupted = (reason: "inactivity" | "elsewhere") => {
      if (disposed || isLocalRoomCompletion(room.id, roomCompletionRef.current)) return;
      setRoom(null);
      setRoomOpen(false);
      setRoomNotices([]);
      seenRoomEventIdsRef.current.clear();
      setLastSceneEnding(
        reason === "inactivity" ? "Interrupted: Inactivity." : "This Scene ended while you were away.",
      );
      setScreen("home");
      void loadSnapshot();
    };
    const validate = () => {
      if (reading || isLocalRoomCompletion(room.id, roomCompletionRef.current)) return;
      reading = true;
      void request<{ session: SceneView | null }>("/rooms/active")
        .then(async ({ session }) => {
          if (disposed || isLocalRoomCompletion(room.id, roomCompletionRef.current)) return;
          if (session?.id === room.id) {
            setRoom((old) =>
              old?.id === session.id && old.sceneRevision > session.sceneRevision ? old : currentRoom(session),
            );
            return;
          }
          const archived = await request<{ visit: SceneView }>(`/rooms/${encodeURIComponent(room.id)}/recovery`).catch(
            () => null,
          );
          if (disposed || isLocalRoomCompletion(room.id, roomCompletionRef.current)) return;
          interrupted(archived?.visit.endReason === "inactivity" ? "inactivity" : "elsewhere");
        })
        .catch((cause) => {
          const reason = staleVenueReason(cause);
          if (reason) interrupted(reason);
        })
        .finally(() => {
          reading = false;
        });
    };
    const onFocus = () => {
      if (!document.hidden) validate();
    };
    if (!document.hidden) validate();
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      disposed = true;
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [
    room?.id,
    room?.status,
    isFounded,
    ports.snapshot?.village.instant,
    screen,
    loadSnapshot,
    observedRoomIdRef,
    setRoomContactBoundary,
    setRoomMoveZoneId,
    setRoomTargetId,
    roomMoveOperationIdRef,
    roomCompletionRef,
    setRoom,
    setRoomOpen,
    setRoomNotices,
    seenRoomEventIdsRef,
    setLastSceneEnding,
    setScreen,
  ]);
}

export function useSceneOpeningWarning(ports: {
  room: import("../../../shared/contracts/village.js").SceneView;
  roomGreetingError: SceneGreetingFailure;
  setRoomGreetingError: React.Dispatch<React.SetStateAction<SceneGreetingFailure>>;
}) {
  const { room, roomGreetingError, setRoomGreetingError } = ports;
  useEffect(() => {
    if (roomGreetingError && (roomGreetingError.sessionId !== room?.id || room?.status !== "opening"))
      setRoomGreetingError(null);
  }, [room?.id, room?.status, roomGreetingError, setRoomGreetingError]);
}

export function useSceneOperationPolling(ports: {
  visible: boolean;
  viewing: boolean;
  recoveryPending: boolean;
  room: import("../../../shared/contracts/village.js").SceneView;
  roomBusy: boolean;
  setRoom: React.ActionDispatch<[next: React.SetStateAction<import("../../../shared/contracts/village.js").SceneView>]>;
  setRoomEnded: React.Dispatch<React.SetStateAction<boolean>>;
  setRoomError: React.Dispatch<React.SetStateAction<string | SceneFailure>>;
}) {
  const { room, roomBusy, setRoom, setRoomEnded, setRoomError } = ports;
  const operationId = room?.operation?.id;
  const attemptId = room?.operation?.attemptId;
  useEffect(() => {
    if (
      !room?.id ||
      !operationId ||
      room.operation?.status !== "running" ||
      roomBusy ||
      !ports.visible ||
      !ports.viewing ||
      ports.recoveryPending
    )
      return;
    let stopped = false;
    let reading = false;
    const poll = async () => {
      if (stopped || reading || document.hidden) return;
      reading = true;
      let latest = await refreshSceneAfterFailure(room.id, operationId, () => !stopped);
      if (!stopped && (!latest || latest.operation?.status === "running")) {
        const expected = latest?.operation ?? { id: operationId, attemptId };
        const { operation } = await request<{ operation: RoomOperation | null }>(
          `/rooms/${encodeURIComponent(room.id)}/operations/${encodeURIComponent(expected.id)}`,
          { signal: AbortSignal.timeout(5_000) },
        ).catch(() => ({ operation: null }));
        if (
          !stopped &&
          operation?.status === "interrupted" &&
          operation.id === expected.id &&
          operation.attemptId === expected.attemptId
        ) {
          if (latest) latest = { ...latest, operation };
          else
            setRoom((current) =>
              current?.id === room.id &&
              current.operation?.status === "running" &&
              current.operation.id === operation.id &&
              current.operation.attemptId === operation.attemptId
                ? { ...current, operation }
                : current,
            );
        }
      }
      reading = false;
      if (!stopped && latest) {
        setRoom(currentRoom(latest));
        setRoomEnded(latest.status === "closed");
        if (latest.operation?.status !== "running") setRoomError("");
      }
    };
    const timer = window.setInterval(() => void poll(), 1500);
    window.addEventListener("focus", poll);
    document.addEventListener("visibilitychange", poll);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", poll);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [
    room?.id,
    operationId,
    attemptId,
    room?.operation?.status,
    roomBusy,
    ports.visible,
    ports.viewing,
    ports.recoveryPending,
    setRoom,
    setRoomEnded,
    setRoomError,
  ]);
}

export function useSceneInterruptedSubmission(ports: {
  composerEditVersionRef: React.RefObject<number>;
  roomDraftParts: import("./useScenesState.js").ScenesState["roomDraftParts"];
  restoredSceneDraftRef: React.RefObject<string>;
  room: import("../../../shared/contracts/village.js").SceneView;
  roomBusy: boolean;
  recoveryPending: boolean;
  setContactRecovery: React.Dispatch<React.SetStateAction<import("./useScenesState.js").ContactRecovery | null>>;
  roomMoveOperationIdRef: React.RefObject<string>;
  setRoomContactBoundary: React.Dispatch<React.SetStateAction<string>>;
  setRoomDraft: React.Dispatch<React.SetStateAction<string>>;
  setRoomMoveZoneId: React.Dispatch<React.SetStateAction<string>>;
  setRoomTargetId: React.Dispatch<React.SetStateAction<string>>;
}) {
  const {
    composerEditVersionRef,
    roomDraftParts,
    restoredSceneDraftRef,
    room,
    roomBusy,
    recoveryPending,
    setContactRecovery,
    roomMoveOperationIdRef,
    setRoomContactBoundary,
    setRoomDraft,
    setRoomMoveZoneId,
    setRoomTargetId,
  } = ports;
  useEffect(() => {
    if (
      roomBusy ||
      recoveryPending ||
      !room?.id ||
      (room.operation?.stage !== "draft" && room.operation?.status !== "interrupted" && !room.operation?.error) ||
      hasPublishedRoomSubmission(room, room.operation?.id)
    )
      return;
    const restoreKey = `${room.id}:${room.operation?.id}:${room.operation?.attemptId}`;
    if (restoredSceneDraftRef.current === restoreKey) return;
    let disposed = false;
    const editVersion = composerEditVersionRef.current;
    void request<{ operation: RoomOperation | null }>(
      `/rooms/${encodeURIComponent(room.id)}/operations/${encodeURIComponent(room.operation.id)}`,
      { signal: AbortSignal.timeout(5_000) },
    )
      .then(({ operation }) => {
        if (disposed || !operation?.input) return;
        if (operation.kind === "move" && operation.input.zoneId) {
          restoredSceneDraftRef.current = restoreKey;
          if (composerEditVersionRef.current === editVersion && editVersion === 0) {
            setRoomMoveZoneId(operation.input.zoneId);
            roomMoveOperationIdRef.current = operation.id;
          }
          return;
        }
        if (operation.input.mode === "contact") {
          setContactRecovery((current) => (current?.sceneId === room.id ? current : { sceneId: room.id, operation }));
        }
        if (!operation.input.message) return;
        // A restored portrait action must never become a public Say draft.
        const { plan, moveWithZoneId, accessRequest, sceneAction } = operation.input;
        if (
          (sceneInputComposition(operation.input) === undefined &&
            (sceneAction?.kind === "whisper" ||
              plan ||
              moveWithZoneId ||
              accessRequest ||
              sceneAction?.kind === "availability")) ||
          sceneAction?.kind === "room" ||
          sceneAction?.kind === "offer" ||
          sceneAction?.kind === "approach"
        )
          return;
        restoredSceneDraftRef.current = restoreKey;
        // The live request owns restoration once the player has edited this composer.
        if ((operation.input.mode !== "contact" && editVersion !== 0) || composerEditVersionRef.current !== editVersion)
          return;
        const text = operation.input.message;
        const recipient = operation.input.sceneAction;
        const composition = sceneInputComposition(operation.input);
        const attachment = recoverRequest(room.id, room.zoneId, {
          plan,
          accessRequest,
          sceneAction,
          moveWith:
            moveWithZoneId && operation.input.targetId
              ? { zoneId: moveWithZoneId, actorId: operation.input.targetId }
              : undefined,
        });
        setRoomDraft((current) => {
          if (current) return current;
          roomDraftParts.current =
            composition === undefined ? null : { sceneId: room.id, text, composition, recipient, attachment };
          return text;
        });
      })
      .catch(() => {});
    return () => {
      disposed = true;
    };
  }, [
    room,
    roomBusy,
    recoveryPending,
    restoredSceneDraftRef,
    composerEditVersionRef,
    roomDraftParts,
    setRoomDraft,
    setRoomMoveZoneId,
    roomMoveOperationIdRef,
    setRoomTargetId,
    setRoomContactBoundary,
    setContactRecovery,
  ]);
}

export function useActiveSceneRestoration(ports: {
  isFounded: boolean | undefined;
  room: SceneView;
  roomEnded: boolean;
  roomCompletionRef: React.RefObject<{ roomId: string; submissionId: string }>;
  roomSendInFlightRef: React.RefObject<boolean>;
  setDebugDiscardEnabled: React.Dispatch<React.SetStateAction<boolean>>;
  setRoom: React.ActionDispatch<[next: React.SetStateAction<import("../../../shared/contracts/village.js").SceneView>]>;
  setRoomBusy: React.Dispatch<React.SetStateAction<boolean>>;
  setRoomGreetingError: React.Dispatch<React.SetStateAction<SceneGreetingFailure>>;
  setRoomOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setScreen: React.Dispatch<
    React.SetStateAction<"home" | "menu" | "setup" | "preparing" | "venue" | "room" | "person">
  >;
}) {
  const {
    isFounded,
    room,
    roomEnded,
    roomCompletionRef,
    roomSendInFlightRef,
    setDebugDiscardEnabled,
    setRoom,
    setRoomBusy,
    setRoomGreetingError,
    setRoomOpen,
    setScreen,
  } = ports;
  const lifetime = useSceneEntryLifetime({
    room,
    isFounded: isFounded === true,
    ended: roomEnded,
    inFlight: roomSendInFlightRef,
    completion: roomCompletionRef,
    setBusy: setRoomBusy,
  });
  const [status, setStatus] = useState<"checking" | "ready" | "error">("checking");
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [world, setWorld] = useState({ isFounded, openingOnLoad: isFounded !== false });
  if (world.isFounded !== isFounded) {
    setWorld({
      isFounded,
      openingOnLoad: world.openingOnLoad && world.isFounded !== true && isFounded !== false,
    });
    setStatus("checking");
    setError("");
    setAttempt(0);
  }
  const restore = useEffectEvent((attempt: number) => {
    if (!world.openingOnLoad && room && attempt === 0) {
      setStatus("ready");
      return;
    }
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let claim: ReturnType<typeof lifetime.begin> = null;
    const check = (retries = 0) => {
      if (controller.signal.aborted) return;
      const timeout = AbortSignal.timeout(10_000);
      void request<{ session: SceneView | null; debugDiscardEnabled: boolean }>("/rooms/active", {
        signal: AbortSignal.any([controller.signal, timeout]),
      })
        .then(async ({ session, debugDiscardEnabled: debugEnabled }) => {
          if (controller.signal.aborted) return;
          setStatus("ready");
          setError("");
          if (!lifetime.isCurrent()) return;
          setDebugDiscardEnabled(debugEnabled);
          if (!session) return;
          const owned = lifetime.begin();
          if (!owned) return;
          claim = owned;
          const owns = () => !controller.signal.aborted && lifetime.owns(owned);
          try {
            const restored = currentRoom(session);
            if (!lifetime.handoff(owned, restored, roomEnded)) return;
            setRoom(restored);
            setRoomOpen(true);
            setScreen("room");
            // Only startup of an existing village can resume its opening automatically.
            if (
              session.status === "opening" &&
              !session.visitEventOpening &&
              world.openingOnLoad &&
              attempt === 0 &&
              retries === 0
            ) {
              owned.busy = true;
              setRoomBusy(true);
              try {
                const { session: greeted } = await request<{ session: SceneView }>("/rooms/greet", {
                  method: "POST",
                  body: JSON.stringify({ sessionId: session.id }),
                });
                if (!owns()) return;
                const next = currentRoom(greeted);
                if (!lifetime.handoff(owned, next, roomEnded)) return;
                setRoom((current) => (current?.id === session.id ? next : current));
                setRoomGreetingError((current) => (current?.sessionId === session.id ? null : current));
              } catch (cause) {
                if (!owns()) return;
                const recovered = await completedGreetingAfterFailure(session.id, owns);
                if (!owns()) return;
                if (recovered) {
                  if (!lifetime.handoff(owned, recovered, roomEnded)) return;
                  setRoom((current) => (current?.id === session.id ? recovered : current));
                  setRoomGreetingError((current) => (current?.sessionId === session.id ? null : current));
                } else
                  setRoomGreetingError((current) =>
                    current && current.sessionId !== session.id
                      ? current
                      : { sessionId: session.id, ...openingFailure(cause) },
                  );
              }
            }
          } finally {
            if (!controller.signal.aborted && lifetime.finish(owned) && owned.busy) setRoomBusy(false);
          }
        })
        .catch((cause) => {
          if (controller.signal.aborted) return;
          let message = timeout.aborted
            ? "Scene check timed out (GET /api/villages/rooms/active)."
            : messageFrom(cause, "Scene check failed.");
          if (cause instanceof VillageApiError && cause.status && !message.includes(`HTTP ${cause.status}`))
            message += ` (HTTP ${cause.status}; GET /api/villages/rooms/active)`;
          setError(message);
          if (
            retries < 2 &&
            (timeout.aborted || (cause instanceof VillageApiError && [0, 502, 503, 504].includes(cause.status)))
          )
            timer = setTimeout(() => check(retries + 1), 1_000 * 2 ** retries);
          else setStatus("error");
        });
    };
    check();
    return () => {
      controller.abort();
      clearTimeout(timer);
      if (claim) lifetime.cancel(claim);
    };
  });
  useEffect(() => {
    if (isFounded === true) return restore(attempt);
  }, [attempt, isFounded]);
  const retry = useCallback(() => {
    if (isFounded !== true) return;
    setStatus("checking");
    setError("");
    setAttempt((current) => current + 1);
  }, [isFounded]);
  return { status, error, retry };
}
