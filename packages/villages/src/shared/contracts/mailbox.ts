export type MailboxFolder = "inbox" | "sent";
export type MailboxQuery = { scope?: string; folder?: MailboxFolder; cursor?: string; recoveryCursor?: string };
export type PersonalMailThread = {
  id: string;
  residentId: string;
  residentName: string;
  former?: true;
  letterFontId?: string;
  revision: number;
};
export type PersonalMailSummary = {
  token: string;
  id: string;
  fromId: string;
  preview: string;
  visitRequest?: "invite" | "space";
  at: string;
  status: "pending" | "applying" | "delivered" | "cancelled" | "undeliverable";
  read: boolean;
  withheld?: "protection-changed";
  replyPending: boolean;
  replyStatus?: "received" | "unavailable" | "none";
  error?: string;
  processingDiagnostic?: import("./support-diagnostic.js").SupportDiagnostic;
  retryAvailable: boolean;
};
export type PersonalLetterSummary = { thread: PersonalMailThread; message: PersonalMailSummary };
export type PersonalLetter = {
  scope: string;
  thread: PersonalMailThread;
  message: PersonalMailSummary & { text: string };
  keepsake?: Keepsake;
  stopToken?: string;
  proposal?: { plan: import("./agenda.js").ScenePlan; place: string };
  meeting?: import("./agenda.js").AgendaAppointmentOffer;
};
export type Keepsake = { id: string; caption: string; sender: string; at: string };
export type MailboxMutation = { scope: string; threadId: string; messageId: string; token: string };
export type MailboxView = {
  scope: string;
  folder: MailboxFolder;
  letters: PersonalLetterSummary[];
  pendingCorrespondents: string[];
  total: number;
  nextCursor?: string;
  recovery: {
    token: string;
    threadId: string;
    messageId: string;
    label: string;
    recipient: string;
    at: string;
    reinterpretRequired: boolean;
    processingDiagnostic?: import("./support-diagnostic.js").SupportDiagnostic;
  }[];
  recoveryTotal: number;
  recoveryNextCursor?: string;
};
