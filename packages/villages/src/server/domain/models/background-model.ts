import type { ResponseDiagnostics } from "../rules/response-diagnostics.js";
import type { WorkFailure } from "../rules/work-failure.js";
import type { BackgroundCompletion } from "./background-completion-model.js";
import type { VillageState } from "./world.js";

export type BackgroundKind =
  | "schedule-influence"
  | "starting-ties"
  | "resident-planning"
  | "world-development"
  | "agenda"
  | "weekly-agenda"
  | "wish"
  | "personal-mail";
export type BackgroundStatus = "queued" | "running" | "paused" | "failed" | "interrupted" | "completed" | "obsolete";
export type BackgroundSummary = {
  id: string;
  instanceId: string;
  kind: BackgroundKind;
  subjectId: string;
  label: string;
  status: BackgroundStatus;
  attempt: number;
  completedSteps: number;
  requests: number;
  tokens: number | null;
  error: string;
  connectionPaused: boolean;
  foundingTask?: true;
  arrivalIds?: string[];
  savedHistoryDigest?: string;
  savedWork?: true;
  canStopMail?: true;
  simulation?: true;
  canSkip?: true;
  supportDiagnostic?: import("../../../shared/contracts/support-diagnostic.js").SupportDiagnostic;
  failure?: WorkFailure;
  updatedAt?: string;
  failedAt?: string;
};
// First answer's actual placements. Keep time ranges only for partially free slots.
export type AgendaSlots = (number | "free" | [number, number][] | null)[];
export type Step = {
  agendaSlots?: AgendaSlots;
  /** Raw late evidence has been adopted but not yet validated by its generator. */
  lateResponse?: boolean;
  key?: string;
  fingerprint: string;
  status: "running" | "completed";
  response?: Awaited<ReturnType<BackgroundCompletion>>;
  responseClaim?: { instanceId: string; attempt: number; id: string };
  responseRef?: { id: string; digest: string };
  responseDiagnostics?: ResponseDiagnostics;
  timing?: {
    queuedAt: string;
    admittedAt: string;
    hostStartedAt?: string;
    hostFinishedAt?: string;
    queueMs: number;
    hostMs?: number;
    requestedOutputTokens: number;
    reasoningRequested?: string;
    outcome: "pending" | "complete" | "unknown";
    firstResponseMs: null;
  };
};
export type BackgroundInput = {
  residentIds?: string[];
  residentId?: string;
  kind: BackgroundKind;
  subjectId: string;
  seed: string;
  revision: string;
  finite: boolean;
  label: string;
  input: unknown;
  initialError?: string;
  automaticDate?: string;
  repeatWeekId?: string;
  simulationStep?: string;
  expectedAttempt?: number;
  /** Paired with expectedAttempt; null asserts that the slot is empty. */
  expectedInstanceId?: string | null;
  /** Server-owned explicit retry admission for a replacement with changed source inputs. */
  retryActionId?: string;
};
export type Job = BackgroundInput & {
  id: string;
  instanceId: string;
  status: BackgroundStatus;
  owner: string;
  attempt: number;
  steps: Step[];
  attemptHistory?: Array<{
    attempt: number;
    requests: number;
    tokens: number | null;
    failure?: WorkFailure;
    steps: Array<Pick<Step, "key" | "status" | "timing" | "responseDiagnostics">>;
  }>;
  result?: unknown;
  hasResult: boolean;
  requests: number;
  tokens: number | null;
  error: string;
  failedStep: number | null;
  retryActions: string[];
  skipPending?: true;
  closedReview?: true;
  automaticRetryUsed?: true;
  retrying: boolean;
  connectionId: string;
  highWaterDate: string;
  replacement?: BackgroundInput;
  connectionPaused: boolean;
  completedCount: number;
  usageComplete: boolean;
  failure?: WorkFailure;
  partialResult?: boolean;
  failedAt?: string;
};
export type GenerationRetry = { previousFailure?: WorkFailure; previousReasoning?: string };
export type Handler = {
  authority?: "raw";
  reserve?(state: VillageState, input: any, attemptId: string): void;
  generate(input: any, retry?: GenerationRetry): Promise<unknown>;
  beforeRetry?(input: any, retry: GenerationRetry): Promise<void>;
  valid(state: VillageState, input: any, admission?: { activityAttemptId: string; activityDate?: string }): boolean;
  apply(
    state: VillageState,
    input: any,
    result: any,
    context: { retrying: boolean; agendaSlots?: AgendaSlots; simulation?: boolean; simulationId?: string },
  ): void | WorkFailure;
  /** Pure local validation of saved replies on deliberate retry, before discarding failed steps. */
  recoverSavedResult?(input: any, steps: readonly Step[], review?: unknown): unknown;
  /** A new revision may accept a paid reply only when its captured generation evidence still matches. */
  canReuseSavedReply?(previous: any, next: any): boolean;
  /** Rebuild a stalled resident's dated week only on a deliberate recovery action. */
  currentWeek?(prior: Job, routine: boolean, commit: (week: BackgroundInput) => Promise<void>): Promise<void>;
  /** Fill in missing capture data for an explicit retry that will start a new request. */
  refreshRetryInput?(
    input: any,
    readState: () => Promise<VillageState>,
    savedSteps?: readonly Step[],
  ): Promise<unknown>;
  afterApply?(input: any, finite: boolean): Promise<void>;
  afterFailure?(input: any, failure?: WorkFailure, recovering?: boolean): Promise<void>;
};
export type Ticket = { start(): Promise<void>; reject(error: Error): void };
