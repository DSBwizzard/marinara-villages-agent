import type {
  VillageBackgroundPace,
  VillageLorebookOption,
  VillageSnapshot,
} from "../../../shared/contracts/village.js";

/** Inputs consumed by renderGeneralSettingsPage; assembled by the shell. */
export type GeneralSettingsPagePorts = {
  readonly category: "general" | "advanced";
  readonly writing: ReturnType<typeof import("./WritingSettings.js").useVillageWriting>;
  readonly connections: ReturnType<typeof import("./AgentConnections.js").useAgentConnections>;
  readonly busy: boolean;
  readonly resetArmed: boolean;
  readonly saveSendOnEnter: (sendOnEnter: boolean) => Promise<void>;
  readonly saveSpontaneousEvents: (enabled: boolean) => Promise<void>;
  readonly saveBackgroundPace: (
    backgroundPace: VillageBackgroundPace,
    consequence?: import("../../../shared/contracts/village.js").VillageNarrativeConsequence,
    villageLife?: import("../../../shared/contracts/village.js").VillageLife,
  ) => Promise<void>;
  readonly setResetArmed: React.Dispatch<React.SetStateAction<boolean>>;
  readonly settingsError: string;
  readonly snapshot: VillageSnapshot | null;
  readonly startOver: () => Promise<void>;
};

/** Inputs consumed by renderVillageSettingsPage; assembled by the shell. */
export type VillageSettingsPagePorts = {
  readonly category: "world" | "visual";
  readonly reportLocalDraftStatus: import("./local-draft-status.js").ReportLocalDraftStatus;
  readonly setSnapshot: React.Dispatch<React.SetStateAction<VillageSnapshot>>;
  readonly busy: boolean;
  readonly loreTokenBudgetDraft: number;
  readonly lorebookDraft: string[];
  readonly lorebooks: VillageLorebookOption[];
  readonly lorebooksError: string;
  readonly mobile: boolean;
  readonly spriteVisualSettings: ReturnType<typeof import("./SpriteVisualSettings.js").useSpriteVisualSettings>;
  readonly scenerySettings: ReturnType<typeof import("./actions.js").useSaveScenerySettings>;
  readonly saveSettings: () => Promise<void>;
  readonly sceneryStyle: string;
  readonly sceneryStyleProfileId: string | null;
  readonly setLoreTokenBudgetDraft: React.Dispatch<React.SetStateAction<number>>;
  readonly setLorebookDraft: React.Dispatch<React.SetStateAction<string[]>>;
  readonly setSceneryStyle: React.Dispatch<React.SetStateAction<string>>;
  readonly setSceneryStyleProfileId: React.Dispatch<React.SetStateAction<string | null>>;
  readonly settingsError: string;
  readonly snapshot: VillageSnapshot | null;
};
