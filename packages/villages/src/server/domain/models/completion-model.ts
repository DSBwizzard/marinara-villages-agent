import type { CapabilityLanguageModelCompletion } from "@marinara-engine/shared";

export type VillageCompletionOptions = {
  responseFormat?: Readonly<{ type: string; [key: string]: unknown }>;
  /** Stable background request identity; optional for sequential generators. */
  checkpointId?: string;
  /** New-work preflight after replay and before reservation; may lower the output allowance. */
  beforeBackgroundDispatch?: () => Promise<number | void>;
  beforeSceneDispatch?: () => Promise<void>;
  /** Durable replay response for a standalone task, separate from applying its effects. */
  savedRequest?: {
    key: string;
    retry: boolean;
    /** Check authority before recording a new standalone request as admitted. */
    beforeClaim?: () => Promise<void>;
    valid?: (result: CapabilityLanguageModelCompletion) => boolean;
    /** Exact accepted domain projection, using the same parser as application. */
    replayContent?: (result: CapabilityLanguageModelCompletion) => string;
  };
  temperature: number | null;
  reasoningEffort?: "none" | "low" | "medium" | "high" | "xhigh" | "max" | null;
  verbosity?: "low" | "medium" | "high" | null;
  debugMode?: boolean;
  signal?: AbortSignal;
  onAttempt?: (completion: CapabilityLanguageModelCompletion, elapsedMs: number, maxTokens: number) => void;
  automatic?: import("../rules/automatic-input.js").AutomaticInput;
  usagePurpose?: import("./usage-model.js").UsagePurpose;
};
