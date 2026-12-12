import { readNarrationSubmission } from "../decoding/narration-submission.js";
import type { VenueScene } from "../models/scene-model.js";
import { notFound } from "./errors.js";
import { lastAppliedEpisode, sceneFingerprint, sceneHearingAudience } from "./scene-record.js";
import { isImmutableSceneLine } from "./scene-transcript.js";
import { isImmutableSceneSubmission, mutableSceneSubmission } from "./scene-submissions.js";
import { isImmutableMemoryValue } from "./memory-integrity.js";
import type { VenueOperation } from "../models/operation-model.js";

function mutationSnapshot(session: VenueScene) {
  const bodies: object[] = [];
  function evidence(value: unknown) {
    if (!isImmutableMemoryValue(value)) return value;
    bodies.push(value);
    return null;
  }
  function operation(value: VenueOperation | undefined): unknown {
    if (!value) return value;
    const snapshot = value.snapshot;
    const attempts = (rows: Record<string, { result?: unknown }> | undefined) =>
      rows &&
      Object.fromEntries(
        Object.entries(rows).map(([id, row]) => [
          id,
          { ...row, ...(Object.hasOwn(row, "result") ? { result: evidence(row.result) } : {}) },
        ]),
      );
    return {
      ...value,
      snapshot: snapshot ? { ...snapshot, continuity: evidence(snapshot.continuity) } : snapshot,
      checkpoints: Object.fromEntries(
        Object.entries(value.checkpoints).map(([stage, body]) => [stage, evidence(body)]),
      ),
      attempts: attempts(value.attempts),
    };
  }
  const value = {
    ...session,
    lines: undefined,
    submissions: undefined,
    continuity: evidence(session.continuity),
    operation: operation(session.operation),
  };
  return {
    text: JSON.stringify(value),
    bodies,
    lines: session.lines.map((line) => (isImmutableSceneLine(line) ? line : JSON.stringify(line))),
    submissions: session.submissions.map((row) => (isImmutableSceneSubmission(row) ? row : JSON.stringify(row))),
  };
}

/** Apply the saved Scene rules independently of document reads, writes, and CAS retries. */
export function applySceneMutation(
  session: VenueScene,
  id: string,
  change: (session: VenueScene) => void,
): void | false {
  if (session.id !== id) throw notFound("That Scene is no longer available.");
  for (const turn of session.submissions) readNarrationSubmission(turn);
  const snapshot = mutationSnapshot(session);
  const previousZone = session.zoneId;
  const previousAudience = sceneHearingAudience(session);
  const priorEpisode = lastAppliedEpisode(session);
  const before = sceneFingerprint(session, previousAudience);
  const priorChanges = new Map(
    session.submissions.map((turn) => [
      turn.id,
      {
        value: turn,
        text: isImmutableSceneSubmission(turn)
          ? undefined
          : JSON.stringify([turn.acceptance, turn.recordEvents, turn.progressError]),
      },
    ]),
  );
  change(session);
  for (const turn of session.submissions) readNarrationSubmission(turn);
  for (const turn of session.submissions) {
    const prior = priorChanges.get(turn.id);
    if (prior?.value === turn && isImmutableSceneSubmission(turn)) continue;
    const original =
      prior?.text ??
      (prior && JSON.stringify([prior.value.acceptance, prior.value.recordEvents, prior.value.progressError]));
    if (original !== JSON.stringify([turn.acceptance, turn.recordEvents, turn.progressError]))
      mutableSceneSubmission(session, turn.id)!.changeSequence = session.changeSequence =
        (session.changeSequence ?? 0) + 1;
  }
  const audience = sceneHearingAudience(session);
  if (
    (previousAudience.length || previousZone !== session.zoneId) &&
    !previousAudience.some(([id, , incarnation]) =>
      audience.some(([current, , life]) => id === current && (!incarnation || !life || incarnation === life)),
    )
  ) {
    const through = audience.length ? priorEpisode : lastAppliedEpisode(session);
    if (through) session.conversationThrough = through;
  }
  const fingerprint = sceneFingerprint(session, audience);
  if (
    before[0] !== fingerprint[0] ||
    before[1].length !== fingerprint[1].length ||
    before[1].some((id, i) => id !== fingerprint[1][i])
  )
    session.sceneRevision += 1;
  const after = mutationSnapshot(session);
  if (
    snapshot.text === after.text &&
    snapshot.lines.length === after.lines.length &&
    snapshot.lines.every((line, i) => line === after.lines[i]) &&
    snapshot.submissions.length === after.submissions.length &&
    snapshot.submissions.every((row, i) => row === after.submissions[i]) &&
    snapshot.bodies.length === after.bodies.length &&
    snapshot.bodies.every((body, i) => body === after.bodies[i])
  )
    return false;
}
