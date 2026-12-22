import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { SceneAccessRequest, SceneMoveWith, SceneView } from "../../../shared/contracts/village.js";
import { recordTurnTiming } from "../../shared/turn-timing.js";
import { refreshSceneAfterFailure } from "./ScenePanel.js";
import { hasPublishedRoomSubmission } from "./villages-room-reading.js";
import { request } from "../../shared/api.js";
import type { RoomOperation } from "../../../shared/contracts/village.js";
import type { SceneFailure } from "./scene-error-report.js";
import {
  sameSceneComposition,
  sceneInputComposition,
  validSceneComposition,
  validSceneSayLength,
  type SceneComposition,
} from "../../../shared/helpers/scene-composer.js";
import type { ScenesState } from "./useScenesState.js";

type SceneAction = import("../../../shared/contracts/village.js").SceneAction;
type ScenePlan = import("../../../shared/contracts/agenda.js").ScenePlan;
export type DraftRequest = {
  scene: string;
  zone?: string;
  label: string;
  terms: { moveWith: SceneMoveWith } | { plan: ScenePlan } | { access: SceneAccessRequest } | { action: SceneAction };
};
type Pending = {
  sceneId: string;
  submissionId: string;
  text: string;
  rememberFor?: string;
  plan?: ScenePlan;
  moveWith?: SceneMoveWith;
  accessRequest?: SceneAccessRequest;
  sceneAction?: SceneAction;
  composition?: SceneComposition;
  started: number;
  editVersion: number;
  changed?: boolean;
  failure?: string;
  trace?: SceneFailure["trace"];
};

export function sceneSubmissionText(operation: RoomOperation | null, submissionId: string): string | undefined {
  if (operation?.id === submissionId) return operation.submittedMessage ?? operation.input?.message;
}
export function sceneSubmissionReminder(operation: RoomOperation | null, submissionId: string): string | undefined {
  if (operation?.id === submissionId) return operation.submittedRememberFor ?? operation.input?.rememberFor;
}
export function sceneSubmissionPlan(operation: RoomOperation | null, submissionId: string) {
  if (operation?.id === submissionId) return operation.submittedPlan ?? operation.input?.plan;
}
export function sceneSubmissionMoveWith(operation: RoomOperation | null, submissionId: string) {
  if (operation?.id !== submissionId) return;
  const input = operation.input;
  return (
    operation.submittedMoveWith ??
    (input?.targetId && input.moveWithZoneId ? { actorId: input.targetId, zoneId: input.moveWithZoneId } : undefined)
  );
}
export function sceneSubmissionAccessRequest(operation: RoomOperation | null, submissionId: string) {
  if (operation?.id === submissionId) return operation.submittedAccessRequest ?? operation.input?.accessRequest;
}
export function sceneSubmissionAction(operation: RoomOperation | null, submissionId: string) {
  if (operation?.id === submissionId) return operation.submittedSceneAction ?? operation.input?.sceneAction;
}
export function sameSceneAccessRequest(a?: SceneAccessRequest, b?: SceneAccessRequest) {
  return (
    a?.actorId === b?.actorId && a?.venueId === b?.venueId && a?.zoneId === b?.zoneId && a?.duration === b?.duration
  );
}
export function sameSceneMoveWith(a?: SceneMoveWith, b?: SceneMoveWith) {
  return a?.actorId === b?.actorId && a?.zoneId === b?.zoneId;
}
export function sameScenePlan(a?: ScenePlan, b?: ScenePlan) {
  if (!a || !b) return a === b;
  return (
    a.actorId === b.actorId &&
    a.activity === b.activity &&
    a.replaces === b.replaces &&
    a.replyTo === b.replyTo &&
    a.time.date === b.time.date &&
    a.time.startMinute === b.time.startMinute &&
    a.time.endMinute === b.time.endMinute &&
    a.time.venueId === b.time.venueId &&
    (a.time.zoneId ?? "exterior") === (b.time.zoneId ?? "exterior")
  );
}
export function sceneSubmissionComposition(
  operation: RoomOperation | null,
  submissionId: string,
): SceneComposition | undefined {
  if (operation?.id === submissionId)
    return operation.submittedComposition ?? operation.submittedSayLength ?? sceneInputComposition(operation.input);
}
function writeSession(key: string, text: string) {
  if (!key) return;
  try {
    if (text) sessionStorage.setItem(key, text);
    else sessionStorage.removeItem(key);
  } catch {
    // Drafts remain editable when browser storage is unavailable.
  }
}
function readSession(key: string) {
  try {
    return key ? sessionStorage.getItem(key) : null;
  } catch {
    return null;
  }
}
function readDraftComposition(text: string, value: unknown): SceneComposition | undefined {
  if (validSceneComposition(text, value) || validSceneSayLength(text, value)) return value;
}
export function recoverRequest(
  scene: string,
  zone: string | undefined,
  { plan, accessRequest, moveWith, sceneAction }: Pick<Pending, "plan" | "moveWith" | "accessRequest" | "sceneAction">,
): DraftRequest | undefined {
  const clock = (n: number) => String(Math.floor(n / 60)).padStart(2, "0") + ":" + String(n % 60).padStart(2, "0");
  if (plan)
    return {
      scene,
      zone,
      label: [
        plan.actorId,
        plan.activity,
        plan.time.date,
        clock(plan.time.startMinute) + "–" + clock(plan.time.endMinute),
        plan.time.venueId,
        plan.time.zoneId,
      ]
        .filter(Boolean)
        .join(" — "),
      terms: { plan },
    };
  if (moveWith)
    return { scene, zone, label: "Move with " + moveWith.actorId + " to " + moveWith.zoneId, terms: { moveWith } };
  if (accessRequest)
    return {
      scene,
      zone,
      label: [accessRequest.actorId, accessRequest.venueId, accessRequest.zoneId, accessRequest.duration].join(" — "),
      terms: { access: accessRequest },
    };
  if (sceneAction?.kind === "availability")
    return {
      scene,
      zone,
      label: sceneAction.actorId + " — Availability on " + sceneAction.date,
      terms: { action: sceneAction },
    };
}
export function rememberSceneRecipient(
  world: string,
  sceneId: string,
  text: string,
  editVersion: number,
  recipient?: SceneAction,
  attachment?: DraftRequest,
) {
  if (!world) return;
  const key = `villages:scene:${world}:${sceneId}`;
  const draft = readSceneDraft(key);
  if (draft?.text === text) writeSession(key, JSON.stringify({ ...draft, editVersion, recipient, attachment }));
}

function readSceneDraft(key: string): {
  text: string;
  editVersion: number;
  composition?: SceneComposition;
  recipient?: SceneAction;
  attachment?: DraftRequest;
} | null {
  try {
    const saved = JSON.parse(readSession(key) ?? "null");
    if (typeof saved?.text !== "string" || !Number.isSafeInteger(saved.editVersion)) return null;
    return {
      text: saved.text,
      attachment: saved.attachment?.terms && typeof saved.attachment.label === "string" ? saved.attachment : undefined,
      recipient:
        saved.recipient?.kind === "call" && typeof saved.recipient.zoneId === "string"
          ? { kind: "call", zoneId: saved.recipient.zoneId }
          : saved.recipient?.kind === "address" && typeof saved.recipient.actorId === "string"
            ? { kind: "address", actorId: saved.recipient.actorId }
            : saved.recipient?.kind === "whisper" && typeof saved.recipient.actorId === "string"
              ? saved.recipient
              : undefined,
      editVersion: saved.editVersion,
      composition: readDraftComposition(saved.text, saved.composition ?? saved.sayLength),
    };
  } catch {
    return null;
  }
}
/** Read-only reconciliation. A lost transport never authorizes another turn. */
export function useTurnRecovery(ports: {
  visible?: boolean;
  worldScope?: string;
  draft?: string;
  draftParts: ScenesState["roomDraftParts"];
  room: SceneView;
  setRoom: React.Dispatch<React.SetStateAction<SceneView>>;
  setRoomEnded: React.Dispatch<React.SetStateAction<boolean>>;
  setRoomError: React.Dispatch<React.SetStateAction<string | SceneFailure>>;
  setRoomDraft: React.Dispatch<React.SetStateAction<string>>;
  submission: React.RefObject<string | null>;
  completion?: React.RefObject<{ roomId: string; submissionId: string } | null>;
  editVersion?: React.RefObject<number>;
  receiveRoomRecordEvents?: (events: readonly import("../../../shared/contracts/village.js").RoomRecordEvent[]) => void;
  refreshSnapshot?: () => void;
}) {
  const { completion, editVersion, setRoomDraft, draftParts } = ports;
  const sceneId = ports.room?.id;
  const [pending, setPending] = useState<Pending | null>(null);
  const [status, setStatus] = useState("");
  const key = ports.worldScope && ports.room?.id ? `villages:scene:${ports.worldScope}:${ports.room.id}` : "";
  const attemptKey = key ? key + ":send" : "";
  const latest = useRef(ports);
  const owner = useRef<Pending | null>(null);
  const reading = useRef<object | null>(null);
  const queued = useRef<object | null>(null);
  const activeAttempt = useRef<object | null>(null);
  const completionLease = useRef<{ roomId: string; submissionId: string } | null>(null);
  const draftKey = useRef("");
  useEffect(() => {
    latest.current = ports;
  });
  const holdCompletion = useCallback(
    (attempt: Pending) => {
      if (!completion) return;
      const current = completion.current;
      if (current && (current.roomId !== attempt.sceneId || current.submissionId !== attempt.submissionId)) return;
      completion.current ??= { roomId: attempt.sceneId, submissionId: attempt.submissionId };
      completionLease.current = completion.current;
    },
    [completion],
  );
  const releaseCompletion = useCallback(() => {
    if (completion && completion.current === completionLease.current) completion.current = null;
    completionLease.current = null;
  }, [completion]);
  useLayoutEffect(() => {
    owner.current = null;
    const draft = readSceneDraft(key);
    let saved: (Pending & { sayLength?: number }) | null = null;
    try {
      saved = JSON.parse(readSession(attemptKey) ?? "null");
    } catch {
      // The server can still recover admitted work.
    }
    if (saved?.sceneId !== sceneId || typeof saved?.text !== "string" || typeof saved.submissionId !== "string")
      saved = null;
    if (saved) saved.composition = readDraftComposition(saved.text, saved.composition ?? saved.sayLength);
    if (editVersion) editVersion.current = draft?.editVersion ?? saved?.editVersion ?? 0;
    if (draft && sceneId) {
      const pendingDraft =
        saved?.editVersion === draft.editVersion &&
        saved.text === draft.text &&
        sameSceneComposition(saved.composition, draft.composition)
          ? saved
          : null;
      draftParts.current =
        draft.composition === undefined
          ? null
          : {
              sceneId,
              text: draft.text,
              composition: draft.composition,
              recipient: pendingDraft ? pendingDraft.sceneAction : draft.recipient,
              attachment:
                draft.attachment ??
                (pendingDraft ? recoverRequest(sceneId, latest.current.room?.zoneId, pendingDraft) : undefined),
            };
      setRoomDraft(
        !saved?.plan &&
          !saved?.moveWith &&
          !saved?.accessRequest &&
          (!saved?.sceneAction ||
            saved.sceneAction.kind === "address" ||
            saved.sceneAction.kind === "call" ||
            saved.sceneAction.kind === "whisper") &&
          pendingDraft
          ? ""
          : draft.text,
      );
    }
    owner.current = saved;
    if (saved) holdCompletion(saved);
    setPending(saved);
    setStatus(saved ? "Reconnecting…" : "");
    return () => {
      owner.current = null;
      releaseCompletion();
    };
  }, [sceneId, key, attemptKey, setRoomDraft, editVersion, holdCompletion, releaseCompletion, draftParts]);
  useLayoutEffect(() => {
    if (draftKey.current !== key) {
      draftKey.current = key;
      return;
    }
    if (ports.draft !== undefined) {
      const parts = draftParts.current;
      const composition = parts?.sceneId === sceneId && parts?.text === ports.draft ? parts.composition : undefined;
      writeSession(
        key,
        JSON.stringify({
          text: ports.draft,
          editVersion: editVersion?.current ?? 0,
          composition,
          recipient: composition === undefined ? undefined : parts?.recipient,
          attachment: composition === undefined ? undefined : parts?.attachment,
        }),
      );
    }
  }, [key, ports.draft, editVersion, draftParts, sceneId]);
  const finish = useCallback(() => {
    owner.current = null;
    writeSession(attemptKey, "");
    setPending(null);
    setStatus("");
  }, [attemptKey]);
  const currentAttempt = useCallback(() => owner.current, []);
  const track = useCallback((attempt: Pending) => writeSession(attemptKey, JSON.stringify(attempt)), [attemptKey]);
  const begin = useCallback(
    (
      submissionId: string,
      text: string,
      editVersion: number,
      failure?: string,
      changed?: boolean,
      trace?: SceneFailure["trace"],
      rememberFor?: string,
      composition?: SceneComposition,
      plan?: ScenePlan,
      moveWith?: SceneMoveWith,
      accessRequest?: SceneAccessRequest,
      sceneAction?: SceneAction,
    ) => {
      recordTurnTiming(latest.current.room.id, submissionId, "recoveryStarted");
      const attempt = {
        sceneId: latest.current.room.id,
        submissionId,
        text,
        editVersion,
        started: Date.now(),
        failure,
        changed,
        trace,
        rememberFor,
        composition,
        plan,
        moveWith,
        accessRequest,
        sceneAction,
      };
      track({ ...attempt, failure: undefined });
      owner.current = attempt;
      holdCompletion(attempt);
      setPending(attempt);
      setStatus("Reconnecting…");
    },
    [track, holdCompletion],
  );
  const check = useCallback(
    async function reconcile(observed?: RoomOperation) {
      if (!pending || owner.current !== pending || latest.current.room?.id !== pending.sceneId) return;
      const token = pending;
      const finishDraft = (restore: boolean) => {
        if (
          (pending.composition === undefined &&
            (pending.sceneAction?.kind === "whisper" ||
              pending.plan ||
              pending.accessRequest ||
              pending.moveWith ||
              pending.sceneAction?.kind === "availability")) ||
          pending.sceneAction?.kind === "room" ||
          pending.sceneAction?.kind === "approach" ||
          pending.sceneAction?.kind === "offer"
        )
          return;
        if (!latest.current.editVersion || latest.current.editVersion.current === pending.editVersion)
          latest.current.setRoomDraft((current) => {
            if (restore) {
              if (current) return current;
              latest.current.draftParts.current =
                pending.composition === undefined
                  ? null
                  : {
                      sceneId: pending.sceneId,
                      text: pending.text,
                      composition: pending.composition,
                      recipient: pending.sceneAction,
                      attachment: recoverRequest(pending.sceneId, latest.current.room?.zoneId, pending),
                    };
              return pending.text;
            }
            const parts = latest.current.draftParts.current;
            const composition =
              parts?.sceneId === pending.sceneId && parts.text === current ? parts.composition : undefined;
            return current === pending.text && sameSceneComposition(composition, pending.composition) ? "" : current;
          });
      };
      const reportFailure = (message: string) =>
        latest.current.setRoomError(pending.trace ? { message, trace: pending.trace } : message);
      if (reading.current === token) {
        queued.current = token;
        return;
      }
      queued.current = null;
      reading.current = token;
      holdCompletion(pending);
      const owns = () => owner.current === token && latest.current.room?.id === pending.sceneId;
      const operation =
        observed ??
        (await request<{ operation: RoomOperation | null }>(
          `/rooms/${encodeURIComponent(pending.sceneId)}/operations/${encodeURIComponent(pending.submissionId)}`,
          { signal: AbortSignal.timeout(5_000) },
        ).then(
          ({ operation }) => operation,
          () => undefined,
        ));
      if (!owns()) return;
      if (operation?.id === pending.submissionId && operation.status === "running" && !operation.committed) {
        reading.current = null;
        activeAttempt.current = token;
        setStatus("Waiting for the reply…");
        return;
      }
      if (operation !== undefined)
        activeAttempt.current =
          operation?.id === pending.submissionId && operation.committed && operation.replyReady ? token : null;
      const scene = await refreshSceneAfterFailure(pending.sceneId, pending.submissionId, owns);
      if (reading.current === token) reading.current = null;
      if (!owns()) return;
      if (operation?.id === pending.submissionId && operation.terminal && operation.status === "complete") {
        recordTurnTiming(pending.sceneId, pending.submissionId, "recovered");
        latest.current.receiveRoomRecordEvents?.(operation.recordEvents ?? []);
        latest.current.refreshSnapshot?.();
        latest.current.setRoom((current) =>
          current?.id === pending.sceneId ? { ...current, status: "closed" } : current,
        );
        latest.current.setRoomEnded(true);
        latest.current.setRoomError("The Scene ended. Couldn’t open the reply.");
        finishDraft(false);
        if (latest.current.submission.current === pending.submissionId) latest.current.submission.current = null;
        finish();
        return;
      }
      if (operation?.id === pending.submissionId && operation.terminal && operation.status === "interrupted") {
        latest.current.setRoom((current) =>
          current?.id === pending.sceneId ? { ...current, status: "closed" } : current,
        );
        latest.current.setRoomEnded(true);
        reportFailure(operation.error || "The Scene ended. Couldn’t confirm your reply.");
        finishDraft(true);
        finish();
        return;
      }
      const acceptedText = sceneSubmissionText(operation, pending.submissionId);
      if (
        (!pending.changed || acceptedText !== undefined) &&
        (hasPublishedRoomSubmission(scene, pending.submissionId) ||
          (scene && operation?.id === pending.submissionId && operation.committed && operation.replyReady))
      ) {
        recordTurnTiming(pending.sceneId, pending.submissionId, "recovered");
        latest.current.setRoom(scene);
        latest.current.setRoomEnded(scene.status === "closed");
        if (scene.status !== "closed") releaseCompletion();
        latest.current.refreshSnapshot?.();
        latest.current.setRoomError("");
        if (
          pending.changed &&
          (acceptedText !== pending.text ||
            sceneSubmissionReminder(operation, pending.submissionId) !== pending.rememberFor ||
            !sameScenePlan(sceneSubmissionPlan(operation, pending.submissionId), pending.plan) ||
            !sameSceneMoveWith(sceneSubmissionMoveWith(operation, pending.submissionId), pending.moveWith) ||
            !sameSceneAccessRequest(
              sceneSubmissionAccessRequest(operation, pending.submissionId),
              pending.accessRequest,
            ) ||
            JSON.stringify(sceneSubmissionAction(operation, pending.submissionId)) !==
              JSON.stringify(pending.sceneAction) ||
            !sameSceneComposition(sceneSubmissionComposition(operation, pending.submissionId), pending.composition))
        ) {
          finishDraft(true);
          reportFailure("An earlier version of this message went through.");
        } else finishDraft(false);
        if (latest.current.submission.current === pending.submissionId) latest.current.submission.current = null;
        finish();
        return;
      }
      if (
        operation?.id === pending.submissionId &&
        (operation.stage === "draft" ||
          operation.acceptance === "abandoned" ||
          operation.status === "interrupted" ||
          (operation.status === "complete" && !!operation.error))
      ) {
        latest.current.setRoom((current) => {
          const view = scene ?? current;
          return view?.id === pending.sceneId &&
            view.operation?.id === operation.id &&
            view.operation.attemptId === operation.attemptId
            ? { ...view, operation }
            : view;
        });
        if (latest.current.submission.current === pending.submissionId) latest.current.submission.current = null;
        releaseCompletion();
        finishDraft(true);
        reportFailure(
          operation.error ||
            (operation.acceptance === "abandoned"
              ? "Villages replaced this request."
              : pending.failure || "Your message didn’t finish."),
        );
        finish();
        return;
      }
      if (scene) latest.current.setRoom(scene);
      if (!operation && activeAttempt.current !== token && !hasPublishedRoomSubmission(scene, pending.submissionId)) {
        finishDraft(true);
        setStatus("Couldn’t confirm your reply.");
      }
      if (queued.current === token) {
        queued.current = null;
        void reconcile();
      }
    },
    [pending, finish, holdCompletion, releaseCompletion],
  );
  useEffect(() => {
    if (!pending || ports.visible === false) return;
    const poll = () => {
      if (document.hidden || owner.current !== pending) return;
      if (Date.now() - pending.started < 60_000 || activeAttempt.current === owner.current) void check();
      else if (reading.current !== owner.current) {
        releaseCompletion();
        setStatus("Couldn’t confirm your reply.");
      }
    };
    const resume = () => {
      if (!document.hidden) void check();
    };
    // Returning after the automatic recovery window still retrieves the saved outcome once.
    void check();
    const timer = window.setInterval(poll, 1500);
    window.addEventListener("online", resume);
    window.addEventListener("focus", resume);
    document.addEventListener("visibilitychange", resume);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("online", resume);
      window.removeEventListener("focus", resume);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [pending, check, ports.visible, releaseCompletion]);
  return {
    begin,
    finish,
    track,
    status,
    check,
    attempt: pending?.sceneId === ports.room?.id ? pending : null,
    currentAttempt,
    pending: !!pending && pending.sceneId === ports.room?.id,
  };
}
