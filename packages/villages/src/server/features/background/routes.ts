import { decisionCode, decisionLabel } from "../../domain/rules/resident-decisions.js";
import type { VillageRoutes } from "../../adapters/http/routes.js";
import type { Job } from "../../domain/models/background-model.js";
import { isResidentSourceFailure, supportWorkDiagnostic, type WorkFailure } from "../../domain/rules/work-failure.js";
import {
  backgroundRecoveryState,
  canChooseCurrentWeek,
  catchupGenerationRetry,
  savedCatchupApplication,
} from "../../domain/rules/work-recovery.js";
import { readAutomaticReport } from "../../adapters/models/usage-ledger.js";
import { randomUUID } from "node:crypto";
import { fail } from "../../adapters/http/route-support.js";
import { villageNow } from "../../adapters/time/clock-gate.js";
import { badRequest } from "../../domain/rules/errors.js";
import { agendaCalendar } from "../../domain/rules/weekly-agenda.js";
import { calendarReplay } from "../../domain/rules/clock-state.js";
import { agendaDateKey } from "../../domain/rules/agenda-week.js";
import { backgroundSlotId } from "../../domain/rules/background-revision.js";
import { FOUNDING_AGENDA_SLOT } from "../../domain/rules/founding-tasks.js";
import {
  AGENDA_WEEK_DAYS,
  agendaCoverage,
  legacyWeeklyAgendaOwnsResident,
  shiftAgendaDate,
  weeklyAgendaDue,
} from "../../domain/rules/weekly-agenda.js";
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
  prepareCurrentReturnCatchup,
  recordReturnVisibility,
  retryReturnCatchup,
  returnDepartureRecovery,
  settlingReturnScene,
} from "./return-catchup.js";
import { weeklyPlanner } from "../../domain/rules/weekly-planner.js";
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
      return agenda
        ? "The System connection needs more room for the character card and its Agenda."
        : "The configured connection needs a higher output limit to retry catch-up.";
  }
}

function automaticRetryReason(job: Job | null, agenda = false): string | undefined {
  if (!job?.automaticRetryUsed || job.retrying || job.connectionPaused || !["queued", "running"].includes(job.status))
    return undefined;
  return (
    catchupFailureMessage(job.attemptHistory?.at(-1)?.failure?.cause, agenda) ?? "The previous attempt couldn’t finish."
  );
}

export function registerBackgroundRoutes(
  engine: VillageRoutes,
  hasStartingPoint: (id: string, world: { seed: string; setupAt: string }) => Promise<boolean> = async () => false,
) {
  const app = engine;
  async function agendaView(): Promise<AgendaCatchupView | null> {
    const state = await readVillageSnapshot();
    const { residents, ready, prepared, start, today } = agendaCoverage(state, villageNow());
    // Optional initial preparation must never hide a resident's missing dated plans.
    const missingInitial =
      prepared.length !== residents.length
        ? []
        : state.villagers.filter(
            (resident) => resident.agenda?.personalizationFailure && !residents.includes(resident),
          );
    if (prepared.length === residents.length && !missingInitial.length) return null;
    const expired = ready.length !== residents.length;
    const finished = expired ? ready : prepared;
    const jobs = await backgroundWorkSummaries();
    const retryable = ["failed", "interrupted", "paused"];
    const relevant = [...residents, ...missingInitial]
      .filter((resident) => !finished.includes(resident))
      .flatMap((resident) => {
        const weeklyId = backgroundSlotId({ kind: "weekly-agenda", subjectId: resident.incarnation });
        const initial = resident.agenda?.personalizationPending || resident.agenda?.personalizationFailure;
        return jobs
          .filter(
            (candidate) =>
              candidate.id === weeklyId ||
              (initial && candidate.kind === "agenda" && candidate.subjectId === resident.characterId),
          )
          .map((job) => ({ resident, job }));
      });
    const reviewing =
      state.returnCatchup?.batch && ["queued", "running", "failed"].includes(state.returnCatchup.batch.status);
    const needsAttention = (job: Pick<(typeof jobs)[number], "status" | "connectionPaused">) =>
      retryable.includes(job.status) && (job.status !== "paused" || job.connectionPaused || !reviewing);
    const failed = relevant.find(({ job }) => !job.foundingTask && needsAttention(job));
    let retryReason: string | undefined;
    for (const { job: candidate } of relevant) {
      if (candidate.kind !== "agenda" || candidate.attempt < 2 || !["queued", "running"].includes(candidate.status))
        continue;
      const saved = await backgroundJobSnapshot(candidate.kind, candidate.subjectId);
      if (saved?.instanceId !== candidate.instanceId || saved.seed !== state.seed) continue;
      retryReason = automaticRetryReason(saved, true);
      if (retryReason) break;
    }
    const legacy = !failed ? await backgroundJobSnapshot("weekly-agenda", "village") : null;
    const startKey = agendaDateKey(start);
    const endKey = agendaDateKey(shiftAgendaDate(start, AGENDA_WEEK_DAYS - 1));
    const legacyOwns = (resident: (typeof residents)[number]) =>
      legacyWeeklyAgendaOwnsResident(legacy, resident, state.seed, startKey, endKey);
    const legacySummary =
      legacy && residents.some((resident) => !finished.includes(resident) && legacyOwns(resident))
        ? jobs.find(
            ({ kind, subjectId, instanceId }) =>
              kind === "weekly-agenda" && subjectId === "village" && instanceId === legacy.instanceId,
          )
        : undefined;
    const job = failed?.job ?? (legacySummary && needsAttention(legacySummary) ? legacySummary : undefined);
    const weekly =
      failed?.job.kind === "weekly-agenda"
        ? await backgroundJobSnapshot("weekly-agenda", failed.resident.incarnation)
        : null;
    const currentWeek =
      weekly &&
      weekly.instanceId === job?.instanceId &&
      weekly.seed === state.seed &&
      !reviewing &&
      !calendarReplay(state, today) &&
      canChooseCurrentWeek(weekly);
    const reason = job?.failure;
    if (!job && prepared.length === residents.length) return null;
    let admissionPending = false;
    if (expired && !job && !reviewing && !calendarReplay(state, today)) {
      for (const resident of residents) {
        if (
          ready.includes(resident) ||
          resident.agenda?.personalizationPending ||
          legacyOwns(resident) ||
          jobs.some(
            (candidate) =>
              ["queued", "running", "paused"].includes(candidate.status) &&
              ((candidate.kind === "weekly-agenda" && candidate.subjectId === resident.incarnation) ||
                (candidate.kind === "agenda" && candidate.subjectId === resident.characterId)),
          )
        )
          continue;
        const prior = await backgroundJobSnapshot("weekly-agenda", resident.incarnation);
        if (weeklyAgendaDue(prior, state.seed, startKey)) {
          admissionPending = true;
          break;
        }
      }
    }
    return {
      expired,
      completed: finished.length,
      total: residents.length + missingInitial.length,
      ...(legacySummary?.status === "running" ||
      relevant.some(({ job }) => job.status === "running" || job.status === "queued")
        ? { working: true as const }
        : {}),
      ...(retryReason ? { automaticRetryReason: retryReason } : {}),
      ...(admissionPending ? { admissionPending: true as const } : {}),
      ...(job
        ? {
            failure: {
              name: failed?.resident.cardSnapshot.name ?? "",
              ...(currentWeek ? { currentWeek: true as const } : {}),
              message:
                reason?.cause === "unknown_request" ||
                job.status === "interrupted" ||
                reason?.cause === "provider_exception"
                  ? "The previous Agenda request may have used model credits."
                  : reason?.message.startsWith("Not enough variety") ||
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
    const recovery = returnDepartureRecovery(state);
    const batch = state.returnCatchup?.batch;
    if (!batch) return null;
    const active = !["completed", "cancelled"].includes(batch.status);
    const counts = {
      id: batch.id,
      from: batch.from,
      until: batch.until,
      completed: batch.records?.filter((row) => ["settled", "rejected"].includes(row.status)).length ?? 0,
      total: batch.records?.length ?? 0,
    };
    if (active && (!state.returnCatchup?.capture || state.returnCatchup.deferredCaptureDamaged)) {
      if (recovery === "recovering") return { ...counts, status: "running", issue: "authority" };
      const unmatched = recovery === "unmatched";
      return {
        ...counts,
        status: "failed",
        issue: "authority",
        failureMessage: unmatched
          ? "No checkpoint matches this catch-up and its saved requests."
          : "Villages couldn’t recover the saved departure.",
        diagnostic: { code: unmatched ? "CATCHUP_CHECKPOINT_UNMATCHED" : "CATCHUP_DEPARTURE_RECOVERY_FAILED" },
        savedWork: true,
      };
    }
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
    const activity =
      opportunity?.kind === "world"
        ? "world"
        : opportunity?.kind === "activity"
          ? "followup"
          : opportunity
            ? "residents"
            : undefined;
    const retryReason =
      batch.status === "running"
        ? (automaticRetryReason(job) ??
          (current?.automaticRetryUsed &&
          current.status === "queued" &&
          current.error &&
          (!job ||
            (job.attempt === 1 && !job.retrying && !job.connectionPaused && ["queued", "running"].includes(job.status)))
            ? "Villages couldn’t start the review."
            : undefined))
        : undefined;
    const issue = batch.status === "failed" ? (current ? (job ? "generation" : "preparation") : "review") : null;
    const retryGeneration = issue === "generation" ? catchupGenerationRetry(job) : undefined;
    const savedApplication = issue === "generation" ? savedCatchupApplication(job) : undefined;
    const failureMessage = isResidentSourceFailure(job?.failure)
      ? "The reply proposed a memory without the encounter or reflection that supports it."
      : catchupFailureMessage(job?.failure?.cause);
    return {
      ...counts,
      status: batch.status,
      activity,
      automaticRetryReason: retryReason,
      failureMessage: batch.status === "failed" ? failureMessage : undefined,
      issue,
      ...(issue
        ? {
            diagnostic:
              issue === "generation"
                ? (supportWorkDiagnostic(job?.failure) ?? { code: "WORK_FAILED" })
                : { code: issue === "preparation" ? "WORK_PREPARATION_FAILED" : "WORLD_ACTION_BLOCKED" },
            ...(job && backgroundRecoveryState(job) === "recoverable" ? { savedWork: true as const } : {}),
            ...(retryGeneration ? { retryGeneration } : {}),
            ...(savedApplication ? { savedApplication } : {}),
            ...(issue === "preparation" && !saved && opportunity
              ? { retryPreparation: { opportunityId: opportunity.id } }
              : {}),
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
          await prepareCurrentReturnCatchup(randomUUID());
          return reconcileVillage();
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
  app.get<{ Querystring: { date?: string } }>("/debug/weekly-planner", async (request, reply) => {
    try {
      const state = await readVillageSnapshot({ memories: true });
      return weeklyPlanner(state, request.query?.date, state.simulatedThrough || villageNow().toISOString());
    } catch (error) {
      return fail(reply, error, "reading private simulation history");
    }
  });
  app.get<{ Querystring: { simulation?: string } }>("/debug/return-catchup", async (_request, reply) => {
    try {
      const summaries = _request.query?.simulation === "1" ? await backgroundWorkSummaries(true) : null;
      const state = await readVillageSnapshot();
      const tracking = state.returnCatchup;
      const batch = tracking?.batch;
      if (summaries) {
        // The batch owns its own retries and the disposition of its jobs.
        const jobs = summaries.filter(
          (job) =>
            ["resident-planning", "world-development", "weekly-agenda"].includes(job.kind) &&
            !job.subjectId.startsWith("return:"),
        );
        const stopped = jobs.find((job) => ["failed", "interrupted", "paused"].includes(job.status));
        const names = (ids: string[]) =>
          ids
            .map(
              (id) =>
                state.villagers.find((person) => person.characterId === id)?.cardSnapshot.name ?? "Former resident",
            )
            .join(", ");
        const today = agendaCalendar(state, new Date(state.clock?.simulationAt ?? villageNow().getTime()));
        const through = state.clock?.replayUntilDate;
        const replaying =
          through &&
          calendarReplay(state, today) &&
          !(state.eventAttempts?.simulation?.repeatOf && state.clock?.simulationAt !== undefined);
        const coverage = agendaCoverage(state, today);
        const missingAgendas = coverage.residents.length - coverage.ready.length;
        return {
          ...(missingAgendas ? { missingAgendas } : {}),
          ...(replaying ? { replayThrough: through } : {}),
          ...(state.eventAttempts?.simulation?.steps === 336 &&
          state.eventAttempts.simulation.startingPoint &&
          (state.eventAttempts.simulation.step === 336 || (replaying && state.clock?.simulationAt === undefined))
            ? {
                canRepeat: await hasStartingPoint(state.eventAttempts.simulation.startingPoint, state).catch(
                  () => false,
                ),
              }
            : {}),
          busy:
            jobs.some((job) => ["running", "queued"].includes(job.status)) ||
            batch?.status === "queued" ||
            batch?.status === "running",
          blocked: !!stopped || batch?.status === "failed",
          ...(stopped
            ? {
                problem: {
                  kind: stopped.kind,
                  paused: stopped.status === "paused",
                  saved: !!stopped.savedWork,
                  diagnostic: stopped.supportDiagnostic,
                  attempts: stopped.attempt,
                },
              }
            : {}),
          simulation: state.eventAttempts?.simulation,
          tokens: await readAutomaticReport(state).catch(() => null),
          requests: state.eventAttempts?.requests?.filter((row) => row.wallTime > Date.now() - 86_400_000).length ?? 0,
          events: (state.eventAttempts?.decisions ?? [])
            .map(({ simulationId, at, kind, people, result, updates, historical, source }) => ({
              outcome: decisionCode(result),
              newWishes: source?.newWishes ?? 0,
              at,
              kind: decisionLabel(kind),
              result: decisionLabel(result),
              updates,
              historical,
              people: names(people),
              lastRun: !!simulationId && simulationId === state.eventAttempts?.simulation?.id,
            }))
            .reverse(),
          meetings: state.residentPlans.plans
            .filter((plan) => plan.followThrough)
            .map((plan) => ({
              people: names(plan.actors.map((a) => a.id)),
              date: plan.dateKey,
              minute: plan.startMinute,
              status: plan.status,
            }))
            .reverse(),
        };
      }
      if (!batch) return { batch: null, history: [] };
      const withJobs = async (period: typeof batch) => ({
        ...period,
        opportunities: period.opportunities?.map((row) =>
          row.sleepingZoneResidentId
            ? {
                id: row.id,
                kind: row.kind,
                startsAt: row.startsAt,
                endsAt: row.endsAt,
                actorIds: [],
                venueId: "",
                facts: [],
              }
            : row,
        ),
        records: period.records?.map((row) =>
          row.error &&
          period.opportunities?.some(
            (opportunity) => opportunity.id === row.opportunityId && opportunity.sleepingZoneResidentId,
          )
            ? { ...row, error: "Room review needs attention." }
            : row,
        ),
        jobs: await Promise.all(
          (period.opportunities ?? []).map(async (opportunity) => {
            const job = await backgroundJobSnapshot(
              opportunity.kind === "world" ? "world-development" : "resident-planning",
              returnCatchupSubject(period.id, opportunity.id),
            );
            const activity =
              job && opportunity.sleepingZoneResidentId
                ? {
                    id: job.id,
                    kind: job.kind,
                    status: job.status,
                    attempt: job.attempt,
                    requests: job.requests,
                    tokens: job.tokens,
                  }
                : job;
            return { opportunityId: opportunity.id, activity };
          }),
        ),
      });
      const current = await withJobs(batch);
      const history = await Promise.all((tracking.history ?? []).map(withJobs));
      return { ...current, history };
    } catch (error) {
      return fail(reply, error, "inspecting Village catch-up");
    }
  });
  app.post<{
    Body: {
      batchId?: unknown;
      actionId?: unknown;
      instanceId?: unknown;
      attempt?: unknown;
      opportunityId?: unknown;
      savedReply?: unknown;
    };
  }>("/background/catchup/retry", async (request, reply) => {
    try {
      if (typeof request.body?.batchId !== "string" || typeof request.body.actionId !== "string")
        throw badRequest("Choose catch-up work to retry.");
      const { batchId, actionId, instanceId, attempt, opportunityId, savedReply } = request.body;
      if (opportunityId !== undefined) {
        if (
          typeof opportunityId !== "string" ||
          !opportunityId ||
          instanceId !== undefined ||
          attempt !== undefined ||
          savedReply !== undefined
        )
          throw badRequest("Choose the unfinished catch-up activity.");
        await retryReturnCatchup(batchId, actionId, { opportunityId });
      } else {
        if (typeof instanceId !== "string" || typeof attempt !== "number" || !Number.isSafeInteger(attempt))
          throw badRequest("Choose the saved catch-up attempt to retry.");
        if (savedReply !== undefined && (typeof savedReply !== "string" || !/^[a-f0-9]{64}$/.test(savedReply)))
          throw badRequest("Choose the saved catch-up reply.");
        await retryReturnCatchup(batchId, actionId, {
          instanceId,
          attempt,
          ...(typeof savedReply === "string" && { savedReply }),
        });
      }
      return { batch: await returnView() };
    } catch (error) {
      return fail(reply, error, "retrying Village catch-up");
    }
  });
  app.post("/background/catchup/agendas", async (_request, reply) => {
    try {
      const view = await agendaView();
      if (!view?.expired || !view.admissionPending) throw badRequest("No Agenda preparation needs to start.");
      await reconcileVillage();
      return { agenda: await agendaView() };
    } catch (error) {
      return fail(reply, error, "starting today’s Agendas");
    }
  });
  app.post<{
    Body: {
      id?: unknown;
      expectedAttempt?: unknown;
      actionId?: unknown;
      expectedInstanceId?: unknown;
      simulationAction?: "skip" | "recover" | "retry";
      weekChoice?: "routine" | "renew";
      startingHistoryReview?: unknown;
    };
  }>("/background/retry", async (request, reply) => {
    try {
      if (
        typeof request.body?.id !== "string" ||
        typeof request.body.actionId !== "string" ||
        typeof request.body.expectedInstanceId !== "string" ||
        !Number.isInteger(request.body.expectedAttempt)
      )
        throw badRequest("Choose a background job to retry.");
      if (
        request.body.simulationAction !== undefined &&
        !["skip", "recover", "retry"].includes(request.body.simulationAction)
      )
        throw badRequest("Choose a simulation action.");
      if (request.body.weekChoice !== undefined && !["routine", "renew"].includes(request.body.weekChoice))
        throw badRequest("Choose how to prepare this week.");
      if (Object.hasOwn(request.body, "startingHistoryReview"))
        throw badRequest("Use the saved starting-history review action.");
      const job = (await backgroundWorkSummaries()).find((row) => row.id === request.body!.id);
      if (job?.kind === "personal-mail") throw badRequest("Retry letter processing from the Mailbox.");
      if (job && (job.kind === "agenda" || job.kind === "wish" || job.id === FOUNDING_AGENDA_SLOT)) {
        const marker = (await readVillageSnapshot()).foundingPreparation;
        const kind = job.kind === "wish" ? "wish" : "routine";
        if (
          job.foundingTask ||
          (marker?.status !== "ready" &&
            Object.values(marker?.tasks ?? {}).some(
              (tasks) => tasks[kind]?.jobId === job.id && tasks[kind]?.status !== "completed",
            ))
        )
          throw badRequest(`Retry the ${kind === "wish" ? "Initial Wish" : "Agenda"} in Founding preparation.`);
      }
      await retryBackgroundJob(
        request.body.id,
        request.body.expectedAttempt as number,
        request.body.actionId,
        request.body.expectedInstanceId,
        undefined,
        undefined,
        request.body.simulationAction,
        request.body.weekChoice,
      );
      return await buildVillageSnapshot();
    } catch (error) {
      return fail(reply, error, "retrying village background work");
    }
  });
  app.post<{
    Body: {
      id: string;
      expectedAttempt: number;
      actionId: string;
      expectedInstanceId: string;
      startingHistoryReview: unknown;
    };
  }>("/background/review-starting-history", async (request, reply) => {
    try {
      const body = request.body;
      if (
        !body ||
        !body.startingHistoryReview ||
        typeof body.id !== "string" ||
        typeof body.actionId !== "string" ||
        typeof body.expectedInstanceId !== "string" ||
        !Number.isInteger(body.expectedAttempt)
      )
        throw badRequest("Choose a saved starting-history response and review each note.");
      await retryBackgroundJob(
        body.id,
        body.expectedAttempt,
        body.actionId,
        body.expectedInstanceId,
        body.startingHistoryReview,
      );
      return await buildVillageSnapshot();
    } catch (error) {
      return fail(reply, error, "reviewing saved starting history");
    }
  });
}
