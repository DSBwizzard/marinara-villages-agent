import type { FastifyInstance } from "fastify";
import type { Job } from "../../domain/models/background-model.js";
import { supportWorkDiagnostic, type WorkFailure } from "../../domain/rules/work-failure.js";
import { backgroundRecoveryState, initialAgendaPersonalization } from "../../domain/rules/work-recovery.js";
import { randomUUID } from "node:crypto";
import { fail } from "../../adapters/http/route-support.js";
import { villageNow } from "../../adapters/time/clock-gate.js";
import { badRequest } from "../../domain/rules/errors.js";
import { asRecord } from "../../domain/rules/coerce.js";
import { agendaDateKey } from "../../domain/rules/agenda-week.js";
import { backgroundSlotId } from "../../domain/rules/background-revision.js";
import { AGENDA_WEEK_DAYS, agendaCoverage, shiftAgendaDate } from "../../domain/rules/weekly-agenda.js";
import {
  backgroundJobSnapshot,
  backgroundWorkSummaries,
  retryBackgroundJob,
  villageBackgroundPresence,
} from "../../jobs/background-work.js";
import { returnCatchupSubject } from "../../domain/rules/return-catchup-authority.js";
import { buildVillageSnapshot } from "../world/snapshot.js";
import { reconcileVillage } from "../world/village.js";
import {
  advanceReturnCatchup,
  prepareReturnCatchup,
  recordReturnVisibility,
  retryReturnCatchup,
  settlingReturnScene,
} from "./return-catchup.js";
import { readVillageSnapshot } from "../world/village-store.js";
import type { AgendaCatchupView, ReturnCatchupView } from "../../../shared/contracts/village.js";

function catchupFailureMessage(cause: WorkFailure["cause"] | undefined, agenda = false): string | undefined {
  const source = agenda ? "planner" : "model";
  switch (cause) {
    case "empty_output":
      return `The ${source} returned an empty reply.`;
    case "output_limit":
      return `The ${source}’s reply was cut short.`;
    case "invalid_json":
    case "invalid_reply":
      return `Villages couldn’t read the ${source}’s reply.`;
    case "missing_result":
      return `The ${source}’s reply was missing required information.`;
    case "duplicate_result":
      return `The ${source} returned a duplicate result.`;
    case "insufficient_budget":
      return agenda ? "The System connection needs more room for the character card and its Agenda." : undefined;
  }
}

function automaticRetryReason(job: Job | null, agenda = false): string | undefined {
  if (!job?.automaticRetryUsed || job.retrying || job.connectionPaused || !["queued", "running"].includes(job.status))
    return undefined;
  return (
    catchupFailureMessage(job.attemptHistory?.at(-1)?.failure?.cause, agenda) ?? "The previous attempt couldn’t finish."
  );
}

export function registerBackgroundRoutes(engine: FastifyInstance) {
  const app = engine;
  async function agendaView(): Promise<AgendaCatchupView | null> {
    const state = await readVillageSnapshot();
    const { residents, ready, prepared, start } = agendaCoverage(state, villageNow());
    if (prepared.length === residents.length) {
      const residentsWithInitialPlans = state.villagers.filter(
        ({ agenda }) => agenda?.personalizationPending || agenda?.personalizationFailure,
      );
      if (
        !residentsWithInitialPlans.length ||
        (state.foundingPreparation && state.foundingPreparation.status !== "ready")
      )
        return null;
      const subjects = new Set(residentsWithInitialPlans.map(({ characterId }) => characterId));
      const jobs = await backgroundWorkSummaries();
      let working = false;
      let held = false;
      let retryReason: string | undefined;
      for (const summary of jobs) {
        if (summary.kind !== "agenda" || !subjects.has(summary.subjectId)) continue;
        const job = await backgroundJobSnapshot("agenda", summary.subjectId);
        if (
          !job ||
          job.instanceId !== summary.instanceId ||
          job.attempt !== summary.attempt ||
          job.seed !== state.seed ||
          !initialAgendaPersonalization(job)
        )
          continue;
        if (
          job.status === "queued" ||
          job.status === "running" ||
          (job.status === "paused" && !summary.connectionPaused) ||
          (job.status === "failed" && summary.status === "queued")
        ) {
          working = true;
          retryReason ??= automaticRetryReason(job, true);
        } else if (["failed", "interrupted", "paused"].includes(job.status)) held = true;
      }
      const counts = { expired: false, completed: residents.length, total: residents.length };
      if (held) return { ...counts, personalizationHeld: true };
      return working
        ? {
            ...counts,
            personalizing: true,
            working: true,
            ...(retryReason ? { automaticRetryReason: retryReason } : {}),
          }
        : null;
    }
    const expired = ready.length !== residents.length;
    const finished = expired ? ready : prepared;
    const jobs = await backgroundWorkSummaries();
    const retryable = ["failed", "interrupted", "paused"];
    const relevant = residents
      .filter((resident) => !finished.includes(resident))
      .flatMap((resident) => {
        const weeklyId = backgroundSlotId({ kind: "weekly-agenda", subjectId: resident.incarnation });
        return jobs.filter((candidate) => candidate.id === weeklyId).map((job) => ({ resident, job }));
      });
    const reviewing =
      state.returnCatchup?.batch && ["queued", "running", "failed"].includes(state.returnCatchup.batch.status);
    const needsAttention = (job: Pick<(typeof jobs)[number], "status" | "connectionPaused">) =>
      retryable.includes(job.status) && (job.status !== "paused" || job.connectionPaused || !reviewing);
    const failed = relevant.find(({ job }) => needsAttention(job));
    const legacy = !failed ? await backgroundJobSnapshot("weekly-agenda", "village") : null;
    const input = asRecord(legacy?.input);
    const startKey = agendaDateKey(start);
    const endKey = agendaDateKey(shiftAgendaDate(start, AGENDA_WEEK_DAYS - 1));
    const batchFailure =
      legacy &&
      typeof input.start === "string" &&
      typeof input.end === "string" &&
      input.start <= endKey &&
      startKey <= input.end
        ? jobs.find(
            (job) =>
              job.id === backgroundSlotId({ kind: "weekly-agenda", subjectId: "village" }) &&
              job.instanceId === legacy.instanceId &&
              needsAttention(job),
          )
        : undefined;
    const job = failed?.job ?? batchFailure;
    const reason = job?.failure;
    return {
      expired,
      completed: finished.length,
      total: residents.length,
      ...(relevant.some(({ job }) => job.status === "running") ? { working: true as const } : {}),
      ...(expired &&
      !job &&
      residents.some(
        (resident) =>
          !ready.includes(resident) &&
          !jobs.some(
            (candidate) =>
              ["queued", "running", "paused"].includes(candidate.status) &&
              (candidate.id === backgroundSlotId({ kind: "weekly-agenda", subjectId: resident.incarnation }) ||
                (candidate.kind === "agenda" && candidate.subjectId === resident.characterId)),
          ),
      )
        ? { admissionPending: true as const }
        : {}),
      ...(job
        ? {
            failure: {
              name: failed?.resident.cardSnapshot.name ?? "",
              message:
                reason?.message.startsWith("Not enough variety") ||
                reason?.message.startsWith("The model returned too few")
                  ? reason.message
                  : (catchupFailureMessage(reason?.cause, true) ?? "The Agenda couldn’t be prepared."),
              id: job.id,
              expectedAttempt: job.attempt,
              expectedInstanceId: job.instanceId,
              diagnostic: supportWorkDiagnostic(reason) ?? {
                code: job.status === "interrupted" ? "WORK_INTERRUPTED" : "WORK_FAILED",
              },
            },
          }
        : {}),
    };
  }
  async function returnView(): Promise<ReturnCatchupView | null> {
    const state = await readVillageSnapshot({ memories: true });
    const batch = state.returnCatchup?.batch;
    if (!batch) return null;
    const active = !["completed", "cancelled"].includes(batch.status);
    const current = batch.records?.find(
      (row) => !["settled", "rejected"].includes(row.status) && (row.status !== "held" || batch.status === "failed"),
    );
    const opportunity = batch.opportunities?.find((row) => row.id === current?.opportunityId);
    const saved =
      active && opportunity
        ? await backgroundJobSnapshot(
            opportunity.kind === "world" ? "world-development" : "resident-planning",
            returnCatchupSubject(batch.id, opportunity.id),
          )
        : null;
    const job = saved?.seed === state.seed ? saved : null;
    const departureNeedsRecovery =
      active && (!state.returnCatchup?.capture || state.returnCatchup.deferredCaptureDamaged);
    const activity =
      opportunity?.kind === "world"
        ? "world"
        : opportunity?.kind === "relationship"
          ? "relationships"
          : opportunity?.kind === "activity"
            ? "followup"
            : opportunity
              ? "residents"
              : undefined;
    const retryReason =
      batch.status === "running" && !departureNeedsRecovery && state.backgroundPace !== "off"
        ? (automaticRetryReason(job) ??
          (current?.automaticRetryUsed &&
          current.status === "queued" &&
          current.error &&
          (!job ||
            (job.attempt === 1 && !job.retrying && !job.connectionPaused && ["queued", "running"].includes(job.status)))
            ? "Villages couldn’t start the review."
            : undefined))
        : undefined;
    const issue = departureNeedsRecovery
      ? "authority"
      : active && state.backgroundPace === "off"
        ? "pace"
        : batch.status === "failed"
          ? current
            ? job
              ? "generation"
              : "preparation"
            : "review"
          : null;
    return {
      id: batch.id,
      status: departureNeedsRecovery ? "failed" : batch.status,
      from: batch.from,
      until: batch.until,
      completed: batch.records?.filter((row) => ["settled", "rejected"].includes(row.status)).length ?? 0,
      total: batch.records?.length ?? 0,
      activity,
      automaticRetryReason: retryReason,
      failureMessage: batch.status === "failed" ? catchupFailureMessage(job?.failure?.cause) : undefined,
      issue,
      ...(issue && issue !== "pace"
        ? {
            diagnostic:
              issue === "generation"
                ? (supportWorkDiagnostic(job?.failure) ?? { code: "WORK_FAILED" })
                : { code: issue === "preparation" ? "WORK_PREPARATION_FAILED" : "WORLD_ACTION_BLOCKED" },
            ...(job && backgroundRecoveryState(job) === "recoverable" ? { savedWork: true as const } : {}),
          }
        : {}),
    };
  }
  app.post<{ Body: { sessionId?: unknown; visible?: unknown } }>("/background/presence", async (request, reply) => {
    try {
      if (typeof request.body?.sessionId !== "string" || typeof request.body.visible !== "boolean")
        throw badRequest("Choose a browser session and visibility.");
      // Catch up before admitting recurring work. An old paused story must not spend on a missed day.
      const snapshot = await villageBackgroundPresence(request.body.sessionId, request.body.visible, {
        beforeResume: async () => {
          await prepareReturnCatchup(villageNow(), randomUUID());
          return reconcileVillage({ returning: true });
        },
        onVisible: () => recordReturnVisibility(villageNow()),
        onHidden: () => recordReturnVisibility(villageNow(), false),
      });
      return {
        status: "ready",
        snapshot: snapshot ? { ...snapshot, backgroundWork: await backgroundWorkSummaries() } : null,
      };
    } catch (error) {
      return fail(reply, error, "updating village presence");
    }
  });
  app.get("/background/catchup", async (_request, reply) => {
    try {
      await advanceReturnCatchup();
      const [batch, agenda] = await Promise.all([returnView(), agendaView()]);
      return { batch, agenda, settlingScene: settlingReturnScene() };
    } catch (error) {
      return fail(reply, error, "checking Village catch-up");
    }
  });
  app.get("/debug/return-catchup", async (_request, reply) => {
    try {
      const tracking = (await readVillageSnapshot()).returnCatchup;
      const batch = tracking?.batch;
      if (!batch) return { batch: null, history: [] };
      const withJobs = async (period: typeof batch) => ({
        ...period,
        jobs: await Promise.all(
          (period.opportunities ?? []).map(async (opportunity) => ({
            opportunityId: opportunity.id,
            activity: await backgroundJobSnapshot(
              opportunity.kind === "world" ? "world-development" : "resident-planning",
              returnCatchupSubject(period.id, opportunity.id),
            ),
          })),
        ),
      });
      const current = await withJobs(batch);
      const history = await Promise.all((tracking.history ?? []).map(withJobs));
      return { ...current, history };
    } catch (error) {
      return fail(reply, error, "inspecting Village catch-up");
    }
  });
  app.post<{ Body: { batchId?: unknown; actionId?: unknown } }>("/background/catchup/retry", async (request, reply) => {
    try {
      if (typeof request.body?.batchId !== "string" || typeof request.body.actionId !== "string")
        throw badRequest("Choose catch-up work to retry.");
      await retryReturnCatchup(request.body.batchId, request.body.actionId);
      return { batch: await returnView() };
    } catch (error) {
      return fail(reply, error, "retrying Village catch-up");
    }
  });
  app.post("/background/catchup/agendas", async (_request, reply) => {
    try {
      const view = await agendaView();
      if (!view?.expired || !view.admissionPending) throw badRequest("No Agenda preparation needs to start.");
      await reconcileVillage({ returning: true });
      return { agenda: await agendaView() };
    } catch (error) {
      return fail(reply, error, "starting today’s Agendas");
    }
  });
  app.post<{ Body: { id?: unknown; expectedAttempt?: unknown; actionId?: unknown; expectedInstanceId?: unknown } }>(
    "/background/retry",
    async (request, reply) => {
      try {
        if (
          typeof request.body?.id !== "string" ||
          typeof request.body.actionId !== "string" ||
          typeof request.body.expectedInstanceId !== "string" ||
          !Number.isInteger(request.body.expectedAttempt)
        )
          throw badRequest("Choose a background job to retry.");
        const job = (await backgroundWorkSummaries()).find((row) => row.id === request.body!.id);
        if (job?.kind === "personal-mail") throw badRequest("Retry letter processing from the Mailbox.");
        await retryBackgroundJob(
          request.body.id,
          request.body.expectedAttempt as number,
          request.body.actionId,
          request.body.expectedInstanceId,
        );
        return await buildVillageSnapshot();
      } catch (error) {
        return fail(reply, error, "retrying village background work");
      }
    },
  );
}
