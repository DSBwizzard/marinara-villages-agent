
/** The three primary chat modes the engine supports. */
export type ChatMode = "conversation" | "roleplay" | "game";

export type ConversationPresenceStatus = "online" | "idle" | "dnd" | "offline";

/** Role of a message in the conversation. */
export type MessageRole = "user" | "assistant" | "system" | "narrator";

/** A single day's auto-generated conversation summary. */
export interface DaySummaryEntry {
    /** Narrative recap of the day. */
    summary: string;
    /** Short strings the characters must remember going forward. */
    keyDetails: string[];
}

/** A single week's consolidated conversation summary (Monday → Sunday). */
export interface WeekSummaryEntry {
    /** Narrative recap of the week. */
    summary: string;
    /** Consolidated key details the characters must remember going forward. */
    keyDetails: string[];
}

/** Rolling summary entry category. Extensible beyond rolling summaries later. */
export type ChatSummaryEntryKind = "rolling";

/** Whether a rolling summary entry was user-created, agent-created, or migrated from the legacy blob. */
export type ChatSummaryEntryOrigin = "manual" | "automated" | "legacy";

/** Source selector used to create a rolling summary entry. */
export type ChatSummaryEntrySource = "last" | "range" | "agent";

/** A fact only some characters know, kept beside a summary entry's shared text (#10960). */
export interface ChatSummaryPrivateNote {
    /** The chat characters who know it. */
    characterIds: string[];
    /** One self-contained fact, written so it makes sense on its own. */
    text: string;
    /**
     * Label of the summary the note was written for (`Messages #3–#9 · Day 1 — Title`), fixed when it was made,
     * so the note keeps its context after a combine.
     */
    source?: string;
}

/** A single structured rolling chat summary entry. */
export interface ChatSummaryEntry {
    id: string;
    kind: ChatSummaryEntryKind;
    origin: ChatSummaryEntryOrigin;
    title: string;
    /** When in the story the summarized messages take place ("Day 1, evening"). Omitted when unknown. */
    timeframe?: string;
    /** The shared summary text. Empty only when the entry carries private notes alone. */
    content: string;
    /** Facts only some characters know (#10960). Omitted when there are none. */
    privateNotes?: ChatSummaryPrivateNote[];
    enabled: boolean;
    sourceMode: ChatSummaryEntrySource;
    messageCount?: number;
    rangeStartIndex?: number;
    rangeEndIndex?: number;
    messageIds?: string[];
    /**
     * The exact messages this entry hid from AI when "Hide summarised messages" was
     * on (the summarized set minus the protected tail). Persisted so deletion can
     * restore precisely what was hidden, rather than assuming it equals messageIds.
     * Absent on entries created before this field or when nothing was hidden.
     */
    hiddenMessageIds?: string[];
    /**
     * Fingerprint of the covered messages' text when the summary was written (#10996). The entry counts as stale once
     * the messages no longer match it. Absent on entries written before it and on entries without messages.
     */
    sourceFingerprint?: string;
    /** Set once the entry's title, timeframe, text or notes were written or changed by hand; Re-summarize clears it. */
    editedByHand?: boolean;
    promptTemplateId?: string | null;
    tokenEstimate: number;
    createdAt: string;
    updatedAt: string;
}
