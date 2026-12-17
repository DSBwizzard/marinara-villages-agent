import { useCallback, useRef, type SetStateAction } from "react";
import type {
  RoomLine,
  RoomOperation,
  RoomRecordEvent,
  SceneView,
  VillageSnapshot,
  VillageVenue,
} from "../../../shared/contracts/village.js";
import { request, VillageApiError } from "../../shared/api.js";
import { createVillagesClientId } from "../../shared/request-id.js";
import { recordTurnTiming } from "../../shared/turn-timing.js";
import { useSceneEntryLifetime } from "./entry-lifetime.js";
import { useSceneRequestLifetime } from "./request-lifetime.js";
import {
  completedGreetingAfterFailure,
  currentRoom,
  openingFailure,
  refreshSceneAfterFailure,
  staleVenueReason,
} from "./ScenePanel.js";
import {
  sceneSubmissionReminder,
  sceneSubmissionPlan,
  sameScenePlan,
  sameSceneMoveWith,
  sameSceneAccessRequest,
  sceneSubmissionAccessRequest,
  sceneSubmissionAction,
  sceneSubmissionMoveWith,
  sceneSubmissionComposition,
  sceneSubmissionText,
  useTurnRecovery,
} from "./turn-recovery.js";
import { sceneFailure, type SceneFailure, type SceneGreetingFailure } from "./scene-error-report.js";
import type { ContactRecovery } from "./useScenesState.js";
import { sceneResend } from "./villages-venue-send";
import {
  sameSceneComposition,
  sceneCompositionFields,
  sceneInputComposition,
  type SceneComposition,
} from "../../../shared/helpers/scene-composer.js";
import { hasPublishedRoomSubmission } from "./villages-room-reading.js";

function sameSavedOperation(
  expected: RoomOperation,
  actual: RoomOperation | null | undefined,
  includeInput = true,
): boolean {
  return (
    !!actual &&
    expected.id === actual.id &&
    expected.kind === actual.kind &&
    expected.attemptId === actual.attemptId &&
    expected.status === actual.status &&
    (!includeInput || JSON.stringify(expected.input) === JSON.stringify(actual.input))
  );
}

function hasPendingContact(operation: RoomOperation | null): boolean {
  return !!operation && (operation.status !== "complete" || !!operation.error) && operation.input?.mode === "contact";
}

export function useReceiveRoomRecordEvents(ports: {
  dismissedRoomEventIdsRef: React.RefObject<Set<string>>;
  seenRoomEventIdsRef: React.RefObject<Set<string>>;
  setRoomNotices: React.Dispatch<SetStateAction<RoomRecordEvent[]>>;
}) {
  const { dismissedRoomEventIdsRef, seenRoomEventIdsRef, setRoomNotices } = ports;
  return useCallback(
    (events: readonly RoomRecordEvent[]) => {
      const fresh: RoomRecordEvent[] = [];
      for (const event of events) {
        if (seenRoomEventIdsRef.current.has(event.id) || dismissedRoomEventIdsRef.current.has(event.id)) continue;
        seenRoomEventIdsRef.current.add(event.id);
        fresh.push(event);
      }
      if (fresh.length > 0) setRoomNotices((current) => [...current, ...fresh]);
    },
    [dismissedRoomEventIdsRef, seenRoomEventIdsRef, setRoomNotices],
  );
}

export function useDismissRoomNotice(ports: {
  dismissedRoomEventIdsRef: React.RefObject<Set<string>>;
  room: SceneView;
  seenRoomEventIdsRef: React.RefObject<Set<string>>;
  setRoomError: React.Dispatch<SetStateAction<string | SceneFailure>>;
  setRoomNotices: React.Dispatch<SetStateAction<RoomRecordEvent[]>>;
}) {
  const { dismissedRoomEventIdsRef, room, seenRoomEventIdsRef, setRoomError, setRoomNotices } = ports;
  return useCallback(
    (id: string) => {
      if (!room?.id) return;
      dismissedRoomEventIdsRef.current.add(id);
      setRoomNotices((current) => current.filter((event) => event.id !== id));
      void request(`/rooms/${encodeURIComponent(room.id)}/notices/dismiss`, {
        method: "POST",
        body: JSON.stringify({ noticeId: id }),
      }).catch((cause) => {
        dismissedRoomEventIdsRef.current.delete(id);
        seenRoomEventIdsRef.current.delete(id);
        setRoomError(
          sceneFailure(cause, "The notice dismissal could not be saved. It will return after refresh.", "notice"),
        );
      });
    },
    [dismissedRoomEventIdsRef, room?.id, seenRoomEventIdsRef, setRoomError, setRoomNotices],
  );
}

export function useCloseRoom(ports: {
  isFounded: boolean | undefined;
  onUnknownSceneExit?: () => void;
  leavingRoomPendingRef: React.RefObject<boolean>;
  loadSnapshot: (options?: { signal?: AbortSignal; quiet?: boolean }) => Promise<void>;
  receiveRoomRecordEvents: (events: readonly RoomRecordEvent[]) => void;
  room: SceneView;
  roomBusy: boolean;
  roomCompletionRef: React.RefObject<{ roomId: string; submissionId: string }>;
  roomEnded: boolean;
  roomSendInFlightRef: React.RefObject<boolean>;
  seenRoomEventIdsRef: React.RefObject<Set<string>>;
  setLastSceneEnding: React.Dispatch<SetStateAction<string>>;
  setRoom: React.ActionDispatch<[next: SetStateAction<SceneView>]>;
  setRoomBusy: React.Dispatch<SetStateAction<boolean>>;
  setRoomDraft: React.Dispatch<SetStateAction<string>>;
  setRoomEnded: React.Dispatch<SetStateAction<boolean>>;
  setRoomError: React.Dispatch<SetStateAction<string | SceneFailure>>;
  setRoomGreetingNotice: React.Dispatch<SetStateAction<string>>;
  setRoomNotices: React.Dispatch<SetStateAction<RoomRecordEvent[]>>;
  setRoomOpen: React.Dispatch<SetStateAction<boolean>>;
  setScreen: React.Dispatch<SetStateAction<"menu" | "venue" | "home" | "setup" | "preparing" | "room" | "person">>;
}) {
  const {
    isFounded,
    onUnknownSceneExit,
    leavingRoomPendingRef,
    loadSnapshot,
    receiveRoomRecordEvents,
    room,
    roomBusy,
    roomCompletionRef,
    roomEnded,
    roomSendInFlightRef,
    seenRoomEventIdsRef,
    setLastSceneEnding,
    setRoom,
    setRoomBusy,
    setRoomDraft,
    setRoomEnded,
    setRoomError,
    setRoomGreetingNotice,
    setRoomNotices,
    setRoomOpen,
    setScreen,
  } = ports;
  const submission = useRef<string | null>(null);
  const lifetime = useSceneRequestLifetime({
    sceneId: room?.id,
    selectionIdentity: room?.id ? undefined : (room ?? undefined),
    isFounded,
    ended: roomEnded || room?.status === "closed",
    inFlight: roomSendInFlightRef,
    submission,
    completion: roomCompletionRef,
    setBusy: setRoomBusy,
  });
  return useCallback(async () => {
    if (!room || roomBusy || roomSendInFlightRef.current || !lifetime.isCurrent(room.id)) return;
    if (!room.id || room.status === "closed" || roomEnded) {
      // A lost entry reply may have created a server Scene without returning its ID.
      if (!room.id) onUnknownSceneExit?.();
      roomCompletionRef.current = null;
      setRoomOpen(false);
      setRoom(null);
      setRoomNotices([]);
      seenRoomEventIdsRef.current.clear();
      setRoomDraft("");
      setRoomGreetingNotice("");
      setScreen("home");
      void loadSnapshot();
      return;
    }
    const claim = lifetime.begin(room.id);
    if (!claim) return;
    claim.busy = true;
    setRoomBusy(true);
    setRoomError("");
    setRoom({ ...room, status: "closing" });
    roomCompletionRef.current = { roomId: room.id, submissionId: "" };
    claim.completion = roomCompletionRef.current;
    try {
      const answer = await request<{ session: SceneView; recordEvents: RoomRecordEvent[] }>("/rooms/end", {
        method: "POST",
        body: JSON.stringify({
          sessionId: room.id,
          expectedSceneRevision: room.sceneRevision ?? 0,
          ...(room.operation?.status === "interrupted"
            ? { abandonOperationId: room.operation.id, retryOfAttemptId: room.operation.attemptId }
            : {}),
        }),
      });
      if (!lifetime.owns(claim) || leavingRoomPendingRef.current) return;
      setRoom(currentRoom(answer.session));
      setRoomEnded(true);
      receiveRoomRecordEvents(answer.recordEvents ?? []);
      setRoomDraft("");
      setRoomGreetingNotice("");
      if (room.visitorIntroduction) {
        setRoomOpen(false);
        setRoom(null);
        setScreen("home");
      }
      void loadSnapshot();
    } catch (cause) {
      if (!lifetime.owns(claim) || leavingRoomPendingRef.current) return;
      roomCompletionRef.current = null;
      claim.completion = null;
      const staleReason = staleVenueReason(cause);
      if (staleReason) {
        setRoom(null);
        setRoomOpen(false);
        setRoomNotices([]);
        seenRoomEventIdsRef.current.clear();
        setLastSceneEnding(
          staleReason === "inactivity" ? "Interrupted: Inactivity." : "This Scene ended while you were away.",
        );
        setScreen("home");
        void loadSnapshot();
        return;
      }
      const authoritative = await refreshSceneAfterFailure(room.id, undefined, () => lifetime.owns(claim));
      if (!lifetime.owns(claim)) return;
      if (!authoritative) {
        const response = await request<{ operation: RoomOperation | null }>(
          `/rooms/${encodeURIComponent(room.id)}/operations/close`,
        ).catch(() => ({ operation: null }));
        if (!lifetime.owns(claim)) return;
        if (
          response.operation?.terminal &&
          response.operation.status === "complete" &&
          response.operation.id === "close"
        ) {
          setRoom({ ...room, status: "closed" });
          setRoomEnded(true);
          receiveRoomRecordEvents(response.operation.recordEvents ?? []);
          setRoomError("");
          setRoomDraft("");
          void loadSnapshot();
          return;
        }
      }
      if (authoritative) {
        setRoom(currentRoom(authoritative));
        setRoomEnded(authoritative.status === "closed");
      }
      setRoomError(sceneFailure(cause, "You could not leave the venue.", "close"));
    } finally {
      if (lifetime.finish(claim)) setRoomBusy(false);
    }
  }, [
    room,
    roomBusy,
    roomSendInFlightRef,
    lifetime,
    roomEnded,
    setRoomBusy,
    setRoomError,
    setRoom,
    roomCompletionRef,
    onUnknownSceneExit,
    setRoomOpen,
    setRoomNotices,
    seenRoomEventIdsRef,
    setRoomDraft,
    setRoomGreetingNotice,
    setScreen,
    loadSnapshot,
    leavingRoomPendingRef,
    setRoomEnded,
    receiveRoomRecordEvents,
    setLastSceneEnding,
  ]);
}

export function useMoveRoom(ports: {
  isFounded: boolean | undefined;
  loadSnapshot: (options?: { signal?: AbortSignal; quiet?: boolean }) => Promise<void>;
  room: SceneView;
  contactRecovery: ContactRecovery | null;
  roomBusy: boolean;
  roomCompletionRef: React.RefObject<{ roomId: string; submissionId: string }>;
  roomEnded: boolean;
  roomMoveOperationIdRef: React.RefObject<string>;
  roomMoveZoneId: string;
  roomSendInFlightRef: React.RefObject<boolean>;
  setRoom: React.ActionDispatch<[next: SetStateAction<SceneView>]>;
  setRoomBusy: React.Dispatch<SetStateAction<boolean>>;
  setRoomContactBoundary: React.Dispatch<SetStateAction<string>>;
  setRoomError: React.Dispatch<SetStateAction<string | SceneFailure>>;
  setRoomMoveZoneId: React.Dispatch<SetStateAction<string>>;
}) {
  const {
    isFounded,
    loadSnapshot,
    room,
    contactRecovery,
    roomBusy,
    roomCompletionRef,
    roomEnded,
    roomMoveOperationIdRef,
    roomMoveZoneId,
    roomSendInFlightRef,
    setRoom,
    setRoomBusy,
    setRoomContactBoundary,
    setRoomError,
    setRoomMoveZoneId,
  } = ports;
  const lifetime = useSceneRequestLifetime({
    sceneId: room?.id,
    isFounded,
    ended: roomEnded || room?.status === "closed",
    inFlight: roomSendInFlightRef,
    submission: roomMoveOperationIdRef,
    completion: roomCompletionRef,
    setBusy: setRoomBusy,
    clearCompletionOnRetire: false,
  });
  return useCallback(
    async (zoneId: string, trespass = false, companions?: string[]) => {
      if (
        !room?.id ||
        roomEnded ||
        roomBusy ||
        roomSendInFlightRef.current ||
        contactRecovery?.sceneId === room.id ||
        !zoneId ||
        zoneId === room.zoneId
      )
        return;
      if (zoneId !== roomMoveZoneId) roomMoveOperationIdRef.current = null;
      setRoomMoveZoneId(zoneId);
      const claim = lifetime.begin(room.id);
      if (!claim) return;
      const owns = () => lifetime.owns(claim);
      claim.busy = true;
      setRoomBusy(true);
      setRoomError("");
      let operationId = roomMoveOperationIdRef.current ?? createVillagesClientId();
      try {
        const { operation } = await request<{ operation: RoomOperation | null }>(
          `/rooms/${encodeURIComponent(room.id)}/operation`,
        );
        if (!owns()) return;
        if (hasPendingContact(operation)) throw new Error("Review the saved action before moving.");
        const party = companions?.length ? { companions } : { follow: true as const };
        if (
          operation?.input?.trespass !== (trespass ? true : undefined) ||
          operation?.input?.follow !== party.follow ||
          JSON.stringify(operation?.input?.companions) !== JSON.stringify(party.companions)
        )
          operationId = createVillagesClientId();
        const resend = sceneResend(
          operation,
          {
            zoneId,
            ...party,
            ...(trespass ? { trespass: true } : {}),
          },
          operationId,
        );
        operationId = resend.submissionId;
        roomMoveOperationIdRef.current = operationId;
        claim.submission = operationId;
        const { session } = await request<{ session: SceneView }>("/rooms/zone", {
          method: "POST",
          body: JSON.stringify({
            sessionId: room.id,
            zoneId,
            ...party,
            ...(trespass ? { trespass: true } : {}),
            operationId,
            expectedSceneRevision: room.sceneRevision ?? 0,
            retryOfAttemptId: resend.retryOfAttemptId,
          }),
        });
        if (!owns()) return;
        setRoom(currentRoom(session));
        setRoomMoveZoneId("");
        setRoomContactBoundary("");
        roomMoveOperationIdRef.current = null;
        claim.submission = null;
        void loadSnapshot();
      } catch (cause) {
        if (!owns()) return;
        const latest = await refreshSceneAfterFailure(room.id, operationId, owns);
        if (!owns()) return;
        const { operation: completed } = await request<{ operation: RoomOperation | null }>(
          `/rooms/${encodeURIComponent(room.id)}/operations/${encodeURIComponent(operationId)}`,
        ).catch(() => ({ operation: null }));
        if (!owns()) return;
        if (latest) setRoom(currentRoom(latest));
        if (latest && completed?.status === "complete" && !completed.error) {
          setRoomMoveZoneId("");
          setRoomContactBoundary("");
          roomMoveOperationIdRef.current = null;
          claim.submission = null;
          void loadSnapshot();
        } else setRoomError(sceneFailure(cause, "That Zone could not be entered.", "move"));
      } finally {
        if (lifetime.finish(claim)) setRoomBusy(false);
      }
    },
    [
      room,
      contactRecovery,
      roomMoveZoneId,
      roomEnded,
      roomBusy,
      loadSnapshot,
      lifetime,
      roomMoveOperationIdRef,
      roomSendInFlightRef,
      setRoom,
      setRoomBusy,
      setRoomContactBoundary,
      setRoomError,
      setRoomMoveZoneId,
    ],
  );
}

export function useSendRoom(ports: {
  visible?: boolean;
  loadSnapshot: (options?: { signal?: AbortSignal; quiet?: boolean }) => Promise<void>;
  receiveRoomRecordEvents: (events: readonly RoomRecordEvent[]) => void;
  composerEditVersionRef?: React.RefObject<number>;
  room: SceneView;
  contactRecovery: ContactRecovery | null;
  setContactRecovery: React.Dispatch<SetStateAction<ContactRecovery | null>>;
  roomBusy: boolean;
  roomCompletionRef: React.RefObject<{ roomId: string; submissionId: string }>;
  roomDraft: string;
  roomDraftParts: import("./useScenesState.js").ScenesState["roomDraftParts"];
  roomEnded: boolean;
  roomSendInFlightRef: React.RefObject<boolean>;
  roomSubmissionIdRef: React.RefObject<string>;
  seenRoomEventIdsRef: React.RefObject<Set<string>>;
  setLastSceneEnding: React.Dispatch<SetStateAction<string>>;
  setRoom: React.ActionDispatch<[next: SetStateAction<SceneView>]>;
  setRoomBusy: React.Dispatch<SetStateAction<boolean>>;
  setRoomDraft: React.Dispatch<SetStateAction<string>>;
  setRoomEnded: React.Dispatch<SetStateAction<boolean>>;
  setRoomError: React.Dispatch<SetStateAction<string | SceneFailure>>;
  setRoomGreetingNotice: React.Dispatch<SetStateAction<string>>;
  setRoomNotices: React.Dispatch<SetStateAction<RoomRecordEvent[]>>;
  setRoomOpen: React.Dispatch<SetStateAction<boolean>>;
  setScreen: React.Dispatch<SetStateAction<"menu" | "venue" | "home" | "setup" | "preparing" | "room" | "person">>;
  snapshot: VillageSnapshot;
}) {
  const { composerEditVersionRef } = ports;

  const {
    loadSnapshot,
    receiveRoomRecordEvents,
    room,
    contactRecovery,
    setContactRecovery,
    roomBusy,
    roomCompletionRef,
    roomDraft,
    roomEnded,
    roomSendInFlightRef,
    roomSubmissionIdRef,
    seenRoomEventIdsRef,
    setLastSceneEnding,
    setRoom,
    setRoomBusy,
    setRoomDraft,
    setRoomEnded,
    setRoomError,
    setRoomGreetingNotice,
    setRoomNotices,
    setRoomOpen,
    setScreen,
    snapshot,
  } = ports;
  const lifetime = useSceneRequestLifetime({
    sceneId: room?.id,
    isFounded: snapshot?.isFounded,
    ended: roomEnded || room?.status === "closed",
    inFlight: roomSendInFlightRef,
    submission: roomSubmissionIdRef,
    completion: roomCompletionRef,
    setBusy: setRoomBusy,
  });
  const recovery = useTurnRecovery({
    visible: ports.visible,
    worldScope: snapshot?.worldScope,
    draft: roomDraft,
    draftParts: ports.roomDraftParts,
    room,
    setRoom,
    setRoomEnded,
    setRoomError,
    setRoomDraft,
    submission: roomSubmissionIdRef,
    completion: roomCompletionRef,
    editVersion: composerEditVersionRef,
    receiveRoomRecordEvents,
    refreshSnapshot: () => void loadSnapshot({ quiet: true }),
  });
  const {
    pending: recoveryPending,
    attempt: uncertain,
    currentAttempt,
    check,
    begin: beginRecovery,
    finish,
    track,
  } = recovery;
  const sendRoom = useCallback(
    async (
      replacement?: ContactRecovery,
      composition?: SceneComposition,
      authored?: {
        plan?: import("../../../shared/contracts/agenda.js").ScenePlan;
        moveWith?: import("../../../shared/contracts/village.js").SceneMoveWith;
        accessRequest?: import("../../../shared/contracts/village.js").SceneAccessRequest;
        sceneAction?: import("../../../shared/contracts/village.js").SceneAction;
        message: string;
      },
      recipient?: Extract<
        import("../../../shared/contracts/village.js").SceneAction,
        { kind: "address" | "call" | "whisper" }
      >,
    ) => {
      if (contactRecovery?.sceneId === room?.id && !replacement) return;
      const editVersion = composerEditVersionRef?.current ?? 0;
      const text = authored?.message ?? roomDraft;
      const plan = authored?.plan;
      const moveWith = authored?.moveWith;
      const accessRequest = authored?.accessRequest;
      const sceneAction = authored?.sceneAction ?? recipient;
      const turnInput = {
        message: text,
        mode: "chat" as const,
        targetId:
          moveWith?.actorId ??
          plan?.actorId ??
          accessRequest?.actorId ??
          (sceneAction && "actorId" in sceneAction ? sceneAction.actorId : ""),
        ...(plan && { plan }),
        ...(moveWith && { moveWithZoneId: moveWith.zoneId }),
        ...(accessRequest && { accessRequest }),
        ...(sceneAction && { sceneAction }),
        ...sceneCompositionFields(composition),
      };
      if (room === null || !room.id || roomEnded || roomBusy || roomSendInFlightRef.current || text.trim().length === 0)
        return;
      const claim = lifetime.begin(room.id);
      if (!claim) return;
      const owns = () => lifetime.owns(claim);
      setRoomBusy(true);
      claim.busy = true;
      let submissionId = createVillagesClientId();
      let resend: ReturnType<typeof sceneResend>;
      let sharedIdentity = false;
      let keptUnconfirmedId = false;
      const before = room;
      recordTurnTiming(room.id, submissionId, "send");
      try {
        let { operation } = await request<{ operation: RoomOperation | null }>(
          `/rooms/${encodeURIComponent(room.id)}/operation`,
          { signal: AbortSignal.timeout(5_000) },
        );
        if (!owns()) return;
        if (
          operation?.kind === "turn" &&
          operation.input?.mode === "chat" &&
          operation.status !== "running" &&
          operation.error &&
          !operation.recoverable &&
          !replacement
        ) {
          const current = await refreshSceneAfterFailure(room.id, operation.id, owns);
          if (!owns()) return;
          if (!current) throw new Error("The Scene could not be checked. Your draft is preserved.");
          setRoom(current);
          if (
            current.status !== "active" ||
            current.sceneRevision !== room.sceneRevision ||
            current.operation?.id !== operation.id
          )
            throw new Error("The Scene changed. Review who is here before sending your draft.");
          if (current.operation.stage === "draft") operation = { ...operation, ...current.operation };
        }
        if (operation?.status === "running")
          setRoom((current) =>
            current?.id === room.id &&
            current.status === room.status &&
            current.sceneRevision === room.sceneRevision &&
            current.operation?.id === room.operation?.id &&
            current.operation?.attemptId === room.operation?.attemptId &&
            current.operation?.status === room.operation?.status
              ? { ...current, operation }
              : current,
          );
        const pending = currentAttempt();
        if (pending?.sceneId === room.id) {
          const previous =
            operation?.id === pending.submissionId
              ? operation
              : (
                  await request<{ operation: RoomOperation | null }>(
                    `/rooms/${encodeURIComponent(room.id)}/operations/${encodeURIComponent(pending.submissionId)}`,
                    { signal: AbortSignal.timeout(5_000) },
                  )
                ).operation;
          if (!owns()) return;
          if (
            currentAttempt() === pending &&
            (previous?.committed || previous?.terminal || previous?.status === "running")
          ) {
            await check(previous);
            if (lifetime.finish(claim)) setRoomBusy(false);
            return;
          }
          if (!previous && currentAttempt() === pending) {
            // One submission ID lets the server admit either input while a late original is still possible.
            submissionId = pending.submissionId;
            sharedIdentity =
              !!pending.changed ||
              text !== pending.text ||
              pending.rememberFor !== undefined ||
              !sameScenePlan(pending.plan, plan) ||
              !sameSceneMoveWith(pending.moveWith, moveWith) ||
              !sameSceneAccessRequest(pending.accessRequest, accessRequest) ||
              JSON.stringify(pending.sceneAction) !== JSON.stringify(sceneAction) ||
              !sameSceneComposition(composition, pending.composition);
            keptUnconfirmedId = true;
          }
        }
        if (
          !replacement &&
          (operation?.status !== "complete" || !!operation.error) &&
          operation?.input?.mode === "contact"
        )
          throw new Error("Review the saved action before sending a new message.");
        if (replacement && (replacement.sceneId !== room.id || !sameSavedOperation(replacement.operation, operation)))
          throw new Error("The saved action changed. Review it before replacing it.");
        resend = sceneResend(operation, turnInput, submissionId);
        submissionId = resend.submissionId;
        finish();
        track({
          sceneId: room.id,
          submissionId,
          text,
          editVersion,
          started: Date.now(),
          changed: sharedIdentity,
          plan,
          moveWith,
          accessRequest,
          sceneAction,
          composition: composition,
        });
        roomSubmissionIdRef.current = submissionId;
        claim.submission = submissionId;
      } catch (cause) {
        if (!lifetime.finish(claim)) return;
        setRoomBusy(false);
        const staleReason = staleVenueReason(cause);
        if (staleReason) {
          setRoom(null);
          setRoomOpen(false);
          setRoomNotices([]);
          seenRoomEventIdsRef.current.clear();
          setLastSceneEnding(
            staleReason === "inactivity" ? "Interrupted: Inactivity." : "This Scene ended while you were away.",
          );
          setScreen("home");
          void loadSnapshot();
        } else setRoomError(sceneFailure(cause, "The Scene could not be checked.", "send"));
        return;
      }
      const mine: RoomLine = {
        id: "optimistic:" + submissionId,
        speakerId: "",
        name: "",
        role: "user",
        content: text,
        at: new Date().toISOString(),
      };
      setRoomError("");
      if (
        (!authored || (composition !== undefined && sceneAction?.kind === "whisper")) &&
        (!composerEditVersionRef || composerEditVersionRef.current === editVersion)
      )
        setRoomDraft((current) => (current === roomDraft ? "" : current));
      setRoom({ ...room, lines: [...room.lines, mine] });
      roomCompletionRef.current = { roomId: room.id, submissionId };
      claim.completion = roomCompletionRef.current;
      try {
        const answer = await request<{
          session: SceneView;
          recordEvents: RoomRecordEvent[];
        }>("/rooms/turn", {
          method: "POST",
          body: JSON.stringify({
            sessionId: room.id,
            ...turnInput,
            ...resend,
            expectedSceneRevision: room.sceneRevision ?? 0,
          }),
          signal: AbortSignal.timeout(300_000),
        });
        if (!owns()) return;
        finish();
        recordTurnTiming(room.id, submissionId, "responseReceived");
        if (
          authored &&
          composition !== undefined &&
          (!composerEditVersionRef || composerEditVersionRef.current === editVersion)
        )
          setRoomDraft((current) => (current === roomDraft ? "" : current));
        setRoom(currentRoom(answer.session));
        setRoomEnded(answer.session.status === "closed");
        if (answer.session.status !== "closed") {
          roomCompletionRef.current = null;
          claim.completion = null;
        }
        receiveRoomRecordEvents(answer.recordEvents ?? []);
        if (replacement) setContactRecovery(null);
        roomSubmissionIdRef.current = null;
        claim.submission = null;
        setRoomGreetingNotice("");
        void loadSnapshot();
        return true;
      } catch (cause) {
        if (!owns()) return;
        const rejectedInput = cause instanceof VillageApiError && cause.code === "SUBMISSION_MISMATCH";
        const staleReason = staleVenueReason(cause);
        const uncertainResponse =
          !rejectedInput &&
          (!(cause instanceof VillageApiError) ||
            cause.status === 0 ||
            cause.status >= 500 ||
            ["RESPONSE_READ_FAILED", "INVALID_RESPONSE"].includes(cause.code ?? "") ||
            keptUnconfirmedId);
        if (uncertainResponse && !staleReason && !replacement) {
          // The reconnect observer owns reads after a lost ordinary Send.
          setRoom((current) =>
            current?.id === room.id
              ? { ...current, lines: current.lines.filter((line) => line.id !== mine.id) }
              : current,
          );
          const failure = sceneFailure(cause, "Couldn’t confirm your reply.", "send", submissionId);
          beginRecovery(
            submissionId,
            text,
            editVersion,
            failure.message,
            sharedIdentity,
            failure.trace,
            undefined,
            composition,
            plan,
            moveWith,
            accessRequest,
            sceneAction,
          );
          return;
        }
        const { operation } = await request<{ operation: RoomOperation | null }>(
          `/rooms/${encodeURIComponent(room.id)}/operations/${encodeURIComponent(submissionId)}`,
          { signal: AbortSignal.timeout(5_000) },
        ).catch(() => ({ operation: null }));
        if (!owns()) return;
        const latest = await refreshSceneAfterFailure(room.id, submissionId, owns);
        if (!owns()) return;
        const recovered =
          hasPublishedRoomSubmission(latest, submissionId) ||
          (latest && operation?.id === submissionId && operation.committed && operation.replyReady)
            ? latest
            : null;
        if (recovered) {
          const acceptedText = sceneSubmissionText(operation, submissionId);
          if (sharedIdentity && !rejectedInput && acceptedText === undefined) {
            const failure = sceneFailure(cause, "The reply connection was interrupted.", "send", submissionId);
            setRoom(currentRoom(recovered));
            beginRecovery(
              submissionId,
              text,
              editVersion,
              failure.message,
              sharedIdentity,
              failure.trace,
              undefined,
              composition,
              plan,
              moveWith,
              accessRequest,
              sceneAction,
            );
            return;
          }
          finish();
          if (replacement) setContactRecovery(null);
          setRoom(currentRoom(recovered));
          setRoomEnded(recovered.status === "closed");
          if (recovered.status !== "closed") {
            roomCompletionRef.current = null;
            claim.completion = null;
          }
          const differentInput =
            sharedIdentity &&
            (rejectedInput ||
              acceptedText !== text ||
              sceneSubmissionReminder(operation, submissionId) !== undefined ||
              !sameScenePlan(sceneSubmissionPlan(operation, submissionId), plan) ||
              !sameSceneMoveWith(sceneSubmissionMoveWith(operation, submissionId), moveWith) ||
              !sameSceneAccessRequest(sceneSubmissionAccessRequest(operation, submissionId), accessRequest) ||
              JSON.stringify(sceneSubmissionAction(operation, submissionId)) !== JSON.stringify(sceneAction) ||
              !sameSceneComposition(sceneSubmissionComposition(operation, submissionId), composition));
          if (differentInput) {
            if (
              (!authored || composition !== undefined) &&
              (!composerEditVersionRef || composerEditVersionRef.current === editVersion)
            )
              setRoomDraft((current) => current || text);
            setRoomError(sceneFailure(cause, "An earlier version of this message went through.", "send"));
          } else setRoomError("");
          roomSubmissionIdRef.current = null;
          claim.submission = null;
          setRoomGreetingNotice("");
          void loadSnapshot();
          return !differentInput;
        }
        roomCompletionRef.current = null;
        claim.completion = null;
        if (staleReason) {
          finish();
          if (latest) setRoom(currentRoom(latest));
          setRoom(null);
          setRoomOpen(false);
          setRoomNotices([]);
          seenRoomEventIdsRef.current.clear();
          setLastSceneEnding(
            staleReason === "inactivity" ? "Interrupted: Inactivity." : "This Scene ended while you were away.",
          );
          setScreen("home");
          void loadSnapshot();
          return;
        }
        if (latest) setRoom(currentRoom(latest));
        else setRoom(before);
        if (
          rejectedInput ||
          (cause instanceof VillageApiError && (cause.code === "SCENE_BUSY" || cause.code === "SCENE_STALE"))
        )
          roomSubmissionIdRef.current = null;
        claim.submission = roomSubmissionIdRef.current;
        const confirmedFailure =
          operation?.id === submissionId &&
          (operation.acceptance === "abandoned" ||
            operation.status === "interrupted" ||
            (operation.status === "complete" && !!operation.error));
        if (operation?.id === submissionId && operation.acceptance === "abandoned") {
          roomSubmissionIdRef.current = null;
          claim.submission = null;
        }
        const stillUncertain = uncertainResponse && !confirmedFailure;
        if (stillUncertain) {
          const failure = sceneFailure(cause, "The reply connection was interrupted.", "send", submissionId);
          beginRecovery(
            submissionId,
            text,
            editVersion,
            failure.message,
            sharedIdentity,
            failure.trace,
            undefined,
            composition,
            plan,
            moveWith,
            accessRequest,
            sceneAction,
          );
          setRoomError("");
        } else {
          finish();
          if (
            (!authored || composition !== undefined) &&
            (!composerEditVersionRef || composerEditVersionRef.current === editVersion)
          )
            setRoomDraft((current) => current || text);
          setRoomError(
            sceneFailure(
              cause,
              "That line could not be sent.",
              "send",
              confirmedFailure && !rejectedInput ? submissionId : undefined,
            ),
          );
        }
      } finally {
        if (lifetime.finish(claim)) setRoomBusy(false);
      }
    },
    [
      currentAttempt,
      check,
      finish,
      track,
      composerEditVersionRef,
      roomDraft,
      contactRecovery,
      setContactRecovery,
      room,
      roomEnded,
      roomBusy,
      roomSendInFlightRef,
      lifetime,
      roomSubmissionIdRef,
      setRoomBusy,
      setRoomError,
      setRoomDraft,
      setRoom,
      roomCompletionRef,
      setRoomOpen,
      setRoomNotices,
      seenRoomEventIdsRef,
      setLastSceneEnding,
      setScreen,
      loadSnapshot,
      setRoomEnded,
      receiveRoomRecordEvents,
      setRoomGreetingNotice,
      beginRecovery,
    ],
  );
  const trace = uncertain && { action: "send" as const, ...uncertain.trace, submissionId: uncertain.submissionId };
  return {
    sendRoom,
    turnRecovery: recovery.status && trace ? { message: recovery.status, trace } : recovery.status,
    replyPending: recoveryPending,
  };
}

type EntryGreeting = { owns(): boolean; handoff(session: SceneView): boolean };
export function useGreetRoom(ports: {
  isFounded: boolean | undefined;
  room: SceneView;
  roomBusy: boolean;
  roomEnded: boolean;
  roomCompletionRef: React.RefObject<{ roomId: string; submissionId: string }>;
  roomSendInFlightRef: React.RefObject<boolean>;
  loadSnapshot: (options?: { signal?: AbortSignal; quiet?: boolean }) => Promise<void>;
  setRoom: React.ActionDispatch<[next: SetStateAction<SceneView>]>;
  setRoomBusy: React.Dispatch<SetStateAction<boolean>>;
  setRoomError: React.Dispatch<SetStateAction<string | SceneFailure>>;
  setRoomGreetingError: React.Dispatch<SetStateAction<SceneGreetingFailure>>;
  setRoomGreetingNotice: React.Dispatch<SetStateAction<string>>;
}) {
  const {
    isFounded,
    room,
    roomBusy,
    roomEnded,
    roomCompletionRef,
    roomSendInFlightRef,
    loadSnapshot,
    setRoom,
    setRoomBusy,
    setRoomError,
    setRoomGreetingError,
    setRoomGreetingNotice,
  } = ports;
  const submission = useRef<string | null>(null);
  const lifetime = useSceneRequestLifetime({
    sceneId: room?.id,
    isFounded,
    ended: roomEnded || room?.status === "closed",
    inFlight: roomSendInFlightRef,
    submission,
    completion: roomCompletionRef,
    setBusy: setRoomBusy,
    clearCompletionOnRetire: false,
  });
  return useCallback(
    async (sessionId: string, entry?: EntryGreeting) => {
      if (!entry && roomBusy) return;
      const claim = entry ? null : lifetime.begin(sessionId);
      if (!entry && !claim) return;
      const owns = entry?.owns ?? (() => lifetime.owns(claim!));
      if (!owns()) return;
      if (claim) claim.busy = true;
      setRoomBusy(true);
      setRoomError("");
      setRoomGreetingError(null);
      setRoomGreetingNotice("");
      try {
        const answer = await request<{ session: SceneView }>("/rooms/greet", {
          method: "POST",
          body: JSON.stringify({ sessionId }),
        });
        if (!owns()) return;
        if (entry && !entry.handoff(answer.session)) return;
        setRoom((current) => (current?.id === sessionId ? currentRoom(answer.session) : current));
        setRoomGreetingError((current) => (current?.sessionId === sessionId ? null : current));
        void loadSnapshot();
      } catch (cause) {
        if (!owns()) return;
        const recovered = await completedGreetingAfterFailure(sessionId, owns);
        if (!owns()) return;
        if (recovered) {
          if (entry && !entry.handoff(recovered)) return;
          setRoom((current) => (current?.id === sessionId ? recovered : current));
          setRoomGreetingError((current) => (current?.sessionId === sessionId ? null : current));
        } else
          setRoomGreetingError((current) =>
            current && current.sessionId !== sessionId ? current : { sessionId, ...openingFailure(cause) },
          );
      } finally {
        if (claim && lifetime.finish(claim)) setRoomBusy(false);
      }
    },
    [roomBusy, lifetime, setRoomBusy, setRoomError, setRoomGreetingError, setRoomGreetingNotice, setRoom, loadSnapshot],
  );
}

/** Automatic reactions are ordinary recoverable turns and never consume the unsent composer. */
export function useReactToTrespass(
  ports: Parameters<typeof useGreetRoom>[0] & { receiveRoomRecordEvents: (events: readonly RoomRecordEvent[]) => void },
) {
  const {
    room,
    isFounded,
    roomEnded,
    roomBusy,
    roomSendInFlightRef,
    roomCompletionRef,
    setRoomBusy,
    setRoom,
    setRoomError,
    loadSnapshot,
    receiveRoomRecordEvents,
  } = ports;
  const submission = useRef<string | null>(null);
  const lifetime = useSceneRequestLifetime({
    sceneId: room?.id,
    isFounded,
    ended: roomEnded || room?.status === "closed",
    inFlight: roomSendInFlightRef,
    submission,
    completion: roomCompletionRef,
    setBusy: setRoomBusy,
    clearCompletionOnRetire: false,
  });
  return useCallback(async () => {
    const reaction = room?.trespassReactionId;
    if (!isFounded || !room?.id || !reaction || roomBusy || roomEnded || roomSendInFlightRef.current) return;
    const claim = lifetime.begin(room.id);
    if (!claim) return;
    const owns = () => lifetime.owns(claim);
    claim.busy = true;
    claim.submission = reaction;
    submission.current = reaction;
    setRoomBusy(true);
    setRoomError("");
    try {
      const { session, recordEvents } = await request<{ session: SceneView; recordEvents?: RoomRecordEvent[] }>(
        "/rooms/react",
        {
          method: "POST",
          body: JSON.stringify({ sessionId: room.id, reactionId: reaction, expectedSceneRevision: room.sceneRevision }),
        },
      );
      if (!owns()) return;
      setRoom(currentRoom(session));
      receiveRoomRecordEvents(recordEvents ?? []);
      void loadSnapshot();
    } catch (cause) {
      if (!owns()) return;
      const latest = await refreshSceneAfterFailure(room.id, reaction, owns);
      if (!owns()) return;
      if (latest) setRoom(currentRoom(latest));
      if (latest?.operation?.id !== reaction || latest.operation.status !== "complete" || latest.operation.error)
        setRoomError(sceneFailure(cause, "The trespass response could not be completed.", "send"));
    } finally {
      if (lifetime.finish(claim)) setRoomBusy(false);
    }
  }, [
    room,
    isFounded,
    roomEnded,
    roomBusy,
    roomSendInFlightRef,
    lifetime,
    setRoomBusy,
    setRoom,
    setRoomError,
    loadSnapshot,
    receiveRoomRecordEvents,
  ]);
}

export function useRetrySavedScene(ports: {
  isFounded: boolean | undefined;
  loadSnapshot: (options?: { signal?: AbortSignal; quiet?: boolean }) => Promise<void>;
  receiveRoomRecordEvents: (events: readonly RoomRecordEvent[]) => void;
  room: SceneView;
  setContactRecovery: React.Dispatch<SetStateAction<ContactRecovery | null>>;
  roomBusy: boolean;
  roomCompletionRef: React.RefObject<{ roomId: string; submissionId: string }>;
  roomDraft: string;
  roomDraftParts: import("./useScenesState.js").ScenesState["roomDraftParts"];
  roomEnded: boolean;
  roomMoveOperationIdRef: React.RefObject<string>;
  roomSendInFlightRef: React.RefObject<boolean>;
  roomSubmissionIdRef: React.RefObject<string>;
  composerEditVersionRef?: React.RefObject<number>;
  setRoom: React.ActionDispatch<[next: SetStateAction<SceneView>]>;
  setRoomBusy: React.Dispatch<SetStateAction<boolean>>;
  setRoomContactBoundary: React.Dispatch<SetStateAction<string>>;
  setRoomDraft: React.Dispatch<SetStateAction<string>>;
  setRoomEnded: React.Dispatch<SetStateAction<boolean>>;
  setRoomError: React.Dispatch<SetStateAction<string | SceneFailure>>;
  setRoomGreetingError: React.Dispatch<SetStateAction<SceneGreetingFailure>>;
  setRoomMoveZoneId: React.Dispatch<SetStateAction<string>>;
  setRoomTargetId: React.Dispatch<SetStateAction<string>>;
}) {
  const {
    isFounded,
    loadSnapshot,
    receiveRoomRecordEvents,
    room,
    setContactRecovery,
    roomBusy,
    roomCompletionRef,
    roomDraft,
    roomDraftParts,
    roomEnded,
    roomMoveOperationIdRef,
    roomSendInFlightRef,
    roomSubmissionIdRef,
    composerEditVersionRef,
    setRoom,
    setRoomBusy,
    setRoomContactBoundary,
    setRoomDraft,
    setRoomEnded,
    setRoomError,
    setRoomGreetingError,
    setRoomMoveZoneId,
    setRoomTargetId,
  } = ports;
  const submission = useRef<string | null>(null);
  const lifetime = useSceneRequestLifetime({
    sceneId: room?.id,
    isFounded,
    ended: roomEnded || room?.status === "closed",
    allowEnded: true,
    inFlight: roomSendInFlightRef,
    submission,
    completion: roomCompletionRef,
    setBusy: setRoomBusy,
    clearCompletionOnRetire: false,
  });
  return useCallback(
    async (expected?: ContactRecovery) => {
      if (!room?.id || roomBusy) return;
      if (
        !room.operation ||
        (expected && (expected.sceneId !== room.id || !sameSavedOperation(expected.operation, room.operation, false)))
      ) {
        if (expected) setRoomError("The saved action changed. Review it before retrying.");
        return;
      }
      const claim = lifetime.begin(room.id);
      if (!claim) return;
      claim.busy = true;
      setRoomBusy(true);
      const editVersion = composerEditVersionRef?.current;
      try {
        const { operation } = await request<{ operation: RoomOperation }>(
          `/rooms/${encodeURIComponent(room.id)}/operations/${encodeURIComponent(room.operation.id)}`,
          { signal: AbortSignal.timeout(5_000) },
        );
        if (!lifetime.owns(claim)) return;
        if (!expected && operation?.kind === "turn" && operation.input?.mode === "contact")
          throw new Error("Review the saved action before retrying.");
        if (
          (room.operation.kind === "greet" || !!expected) &&
          (!operation ||
            operation.id !== room.operation.id ||
            operation.kind !== room.operation.kind ||
            operation.attemptId !== room.operation.attemptId ||
            operation.status !== room.operation.status ||
            (room.operation.kind === "greet" && !!operation.recoverable !== !!room.operation.recoverable) ||
            (!!expected && !sameSavedOperation(expected.operation, operation)))
        )
          throw new Error(
            room.operation.kind === "greet"
              ? "The opening request changed. Review the current Scene before retrying."
              : "The saved request changed. Review the current Scene before retrying.",
          );
        const path =
          operation.kind === "move"
            ? "/rooms/zone"
            : operation.kind === "greet"
              ? "/rooms/greet"
              : operation.kind === "turn"
                ? operation.input?.trespassReaction
                  ? "/rooms/react"
                  : operation.input?.mode === "leave"
                    ? "/rooms/leave"
                    : "/rooms/turn"
                : "/rooms/end";
        const replaceFailedTurn =
          operation.kind === "turn" &&
          (operation.input?.mode === "chat" || (operation.input?.mode === "contact" && operation.freshReply)) &&
          !operation.input.trespassReaction &&
          !operation.committed &&
          !operation.recoverable &&
          operation.acceptance !== "pending";
        const answer = await request<{ session: SceneView; recordEvents?: RoomRecordEvent[] }>(path, {
          method: "POST",
          signal: AbortSignal.timeout(300_000),
          body: JSON.stringify({
            ...operation.input,
            sessionId: room.id,
            submissionId: replaceFailedTurn ? createVillagesClientId() : operation.id,
            ...(replaceFailedTurn ? { replaceOfOperationId: operation.id } : {}),
            operationId: operation.id,
            ...(operation.input?.trespassReaction ? { reactionId: operation.id } : {}),
            expectedSceneRevision: room.sceneRevision ?? 0,
            ...(operation.kind === "greet" && operation.recoverable
              ? { recovery: true }
              : { retryOfAttemptId: operation.attemptId }),
          }),
        });
        if (!lifetime.owns(claim)) return;
        setRoom(currentRoom(answer.session));
        setRoomEnded(answer.session.status === "closed");
        receiveRoomRecordEvents(answer.recordEvents ?? []);
        if (expected) setContactRecovery(null);
        const parts = roomDraftParts.current;
        const composition = parts?.sceneId === room.id && parts.text === roomDraft ? parts.composition : undefined;
        if (
          (!composerEditVersionRef || composerEditVersionRef.current === editVersion) &&
          !operation.input?.plan &&
          !operation.input?.moveWithZoneId &&
          !operation.input?.accessRequest &&
          (!operation.input?.sceneAction ||
            operation.input.sceneAction.kind === "address" ||
            operation.input.sceneAction.kind === "call") &&
          roomDraft === operation.input?.message &&
          sameSceneComposition(composition, sceneInputComposition(operation.input))
        )
          setRoomDraft("");
        roomSubmissionIdRef.current = null;
        roomCompletionRef.current = null;
        claim.completion = null;
        setRoomError("");
        if (operation.kind === "greet")
          setRoomGreetingError((current) => (current?.sessionId === room.id ? null : current));
        if (operation.kind === "move") {
          setRoomMoveZoneId("");
          setRoomContactBoundary("");
          roomMoveOperationIdRef.current = null;
        }
        if (operation.kind === "turn" && operation.input?.mode === "contact") setRoomTargetId("");
        void loadSnapshot();
      } catch (cause) {
        if (!lifetime.owns(claim)) return;
        const latest = await refreshSceneAfterFailure(room.id, undefined, () => lifetime.owns(claim));
        if (!lifetime.owns(claim)) return;
        if (latest) setRoom(currentRoom(latest));
        setRoomError(sceneFailure(cause, "The saved request could not be recovered.", "retry"));
      } finally {
        if (lifetime.finish(claim)) setRoomBusy(false);
      }
    },
    [
      lifetime,
      room,
      roomBusy,
      roomDraft,
      roomDraftParts,
      setContactRecovery,
      receiveRoomRecordEvents,
      loadSnapshot,
      roomCompletionRef,
      roomMoveOperationIdRef,
      roomSubmissionIdRef,
      composerEditVersionRef,
      setRoom,
      setRoomBusy,
      setRoomContactBoundary,
      setRoomDraft,
      setRoomEnded,
      setRoomError,
      setRoomGreetingError,
      setRoomMoveZoneId,
      setRoomTargetId,
    ],
  );
}

export function useContinueRoomWithoutGreeting(ports: {
  isFounded: boolean | undefined;
  room: SceneView;
  roomBusy: boolean;
  roomCompletionRef: React.RefObject<{ roomId: string; submissionId: string }>;
  roomEnded: boolean;
  roomSendInFlightRef: React.RefObject<boolean>;
  setRoom: React.ActionDispatch<[next: SetStateAction<SceneView>]>;
  setRoomBusy: React.Dispatch<SetStateAction<boolean>>;
  setRoomError: React.Dispatch<SetStateAction<string | SceneFailure>>;
  setRoomGreetingNotice: React.Dispatch<SetStateAction<string>>;
}) {
  const {
    isFounded,
    room,
    roomBusy,
    roomCompletionRef,
    roomEnded,
    roomSendInFlightRef,
    setRoom,
    setRoomBusy,
    setRoomError,
    setRoomGreetingNotice,
  } = ports;
  const submission = useRef<string | null>(null);
  const lifetime = useSceneRequestLifetime({
    sceneId: room?.id,
    isFounded,
    ended: roomEnded || room?.status === "closed",
    inFlight: roomSendInFlightRef,
    submission,
    completion: roomCompletionRef,
    setBusy: setRoomBusy,
    clearCompletionOnRetire: false,
  });
  return useCallback(
    async (sessionId: string) => {
      if (roomBusy) return;
      const claim = lifetime.begin(sessionId);
      if (!claim) return;
      claim.busy = true;
      setRoomBusy(true);
      try {
        const { session } = await request<{ session: SceneView }>("/rooms/continue", {
          method: "POST",
          body: JSON.stringify({ sessionId }),
          signal: AbortSignal.timeout(10_000),
        });
        if (!lifetime.owns(claim)) return;
        setRoom(currentRoom(session));
        setRoomGreetingNotice(session.lines.length === 0 ? "The opening failed. You can continue the Scene now." : "");
        setRoomError("");
      } catch (cause) {
        if (!lifetime.owns(claim)) return;
        setRoomError(sceneFailure(cause, "The Scene could not continue. Retry or leave the venue.", "continue"));
      } finally {
        if (lifetime.finish(claim)) setRoomBusy(false);
      }
    },
    [roomBusy, lifetime, setRoom, setRoomBusy, setRoomError, setRoomGreetingNotice],
  );
}

export function useOpenRoom(ports: {
  greetRoom: (sessionId: string, entry?: EntryGreeting) => Promise<void>;
  isFounded: boolean | undefined;
  roomBusy: boolean;
  roomEnded: boolean;
  roomSendInFlightRef: React.RefObject<boolean>;
  leavingRoomPendingRef: React.RefObject<boolean>;
  loadSnapshot: (options?: { signal?: AbortSignal; quiet?: boolean }) => Promise<void>;
  room: SceneView;
  roomCompletionRef: React.RefObject<{ roomId: string; submissionId: string }>;
  seenRoomEventIdsRef: React.RefObject<Set<string>>;
  setLastSceneEnding: React.Dispatch<SetStateAction<string>>;
  setOpenPlaceId: React.Dispatch<SetStateAction<string>>;
  setPlaceProblem: React.Dispatch<SetStateAction<{ id: string; text: string }>>;
  setRoom: React.ActionDispatch<[next: SetStateAction<SceneView>]>;
  setRoomBusy: React.Dispatch<SetStateAction<boolean>>;
  setRoomDraft: React.Dispatch<SetStateAction<string>>;
  setRoomEnded: React.Dispatch<SetStateAction<boolean>>;
  setRoomError: React.Dispatch<SetStateAction<string | SceneFailure>>;
  setRoomGreetingNotice: React.Dispatch<SetStateAction<string>>;
  setRoomNotices: React.Dispatch<SetStateAction<RoomRecordEvent[]>>;
  setRoomOpen: React.Dispatch<SetStateAction<boolean>>;
  setRoomTargetId: React.Dispatch<SetStateAction<string>>;
  setScreen: React.Dispatch<SetStateAction<"menu" | "venue" | "home" | "setup" | "preparing" | "room" | "person">>;
}) {
  const {
    greetRoom,
    isFounded,
    roomBusy,
    roomEnded,
    roomSendInFlightRef,
    leavingRoomPendingRef,
    loadSnapshot,
    room,
    roomCompletionRef,
    seenRoomEventIdsRef,
    setLastSceneEnding,
    setOpenPlaceId,
    setPlaceProblem,
    setRoom,
    setRoomBusy,
    setRoomDraft,
    setRoomEnded,
    setRoomError,
    setRoomGreetingNotice,
    setRoomNotices,
    setRoomOpen,
    setRoomTargetId,
    setScreen,
  } = ports;
  const lifetime = useSceneEntryLifetime({
    room,
    isFounded,
    ended: roomEnded,
    inFlight: roomSendInFlightRef,
    completion: roomCompletionRef,
    setBusy: setRoomBusy,
  });
  return useCallback(
    async (place: VillageVenue, zoneId?: string) => {
      if (roomBusy) return;
      const zoneOnly = !!(room?.id && room.status === "active" && room.placeId === place.id && zoneId);
      if (room?.id && room.status !== "closed" && !zoneOnly) {
        setScreen("room");
        return;
      }
      const claim = lifetime.begin(zoneOnly);
      if (!claim) return;
      const owns = () => lifetime.owns(claim);
      claim.busy = true;
      if (zoneOnly) {
        setRoomBusy(true);
        setRoomError("");
        try {
          const { session } = await request<{ session: SceneView }>("/rooms/zone", {
            method: "POST",
            body: JSON.stringify({
              sessionId: room.id,
              zoneId,
              follow: true,
              expectedSceneRevision: room.sceneRevision ?? 0,
            }),
          });
          if (!owns()) return;
          setRoom(currentRoom(session));
          setRoomTargetId("");
          setScreen("room");
          setRoomOpen(true);
          void loadSnapshot();
        } catch (cause) {
          if (!owns()) return;
          setRoomError(sceneFailure(cause, "That zone could not be entered.", "move"));
        } finally {
          if (lifetime.finish(claim)) setRoomBusy(false);
        }
        return;
      }
      leavingRoomPendingRef.current = false;
      roomCompletionRef.current = null;
      claim.completion = null;
      setOpenPlaceId(null);
      setPlaceProblem(null);
      setRoomDraft("");
      lifetime.handoff(claim, room, false);
      setRoomEnded(false);
      setRoomError("");
      setRoomGreetingNotice("");
      setRoomNotices([]);
      seenRoomEventIdsRef.current.clear();
      setRoomBusy(true);
      const placeholder: SceneView = {
        version: 1,
        id: "",
        placeId: place.id,
        placeName: place.name,
        startedAt: "",
        endedAt: "",
        status: "opening",
        activeIds: [],
        participants: [],
        lines: [],
        playback: { sceneId: "", scope: "", version: "", total: 0, totalParagraphs: 0, moments: [] },
      };
      lifetime.handoff(claim, placeholder, false);
      setRoom(placeholder);
      setRoomOpen(true);
      setScreen("room");
      try {
        const { session } = await request<{ session: SceneView }>("/rooms", {
          method: "POST",
          body: JSON.stringify({
            venueId: place.id,
            follow: true,
            zoneId: zoneId ?? place.zones?.find((zone) => zone.kind === "exterior")?.id,
            expectedSceneRevision: room?.sceneRevision,
          }),
        });
        if (!owns()) return;
        lifetime.handoff(claim, currentRoom(session), false);
        setRoom(currentRoom(session));
        setRoomTargetId("");
        setLastSceneEnding("");
        setRoomEnded(session.status === "closed");
        setRoomOpen(true);
        void loadSnapshot();
        if (session.status === "opening" && !session.visitEventOpening)
          await greetRoom(session.id, {
            owns,
            handoff: (next) => lifetime.handoff(claim, next, false),
          });
      } catch (cause) {
        if (!owns()) return;
        setRoomError(sceneFailure(cause, "That Zone could not be opened. Retry or leave the venue.", "open"));
      } finally {
        if (lifetime.finish(claim)) setRoomBusy(false);
      }
    },
    [
      roomBusy,
      room,
      lifetime,
      leavingRoomPendingRef,
      roomCompletionRef,
      setOpenPlaceId,
      setPlaceProblem,
      setRoomDraft,
      setRoomEnded,
      setRoomError,
      setRoomGreetingNotice,
      setRoomNotices,
      seenRoomEventIdsRef,
      setRoomBusy,
      setRoom,
      setRoomOpen,
      setScreen,
      setRoomTargetId,
      loadSnapshot,
      setLastSceneEnding,
      greetRoom,
    ],
  );
}
