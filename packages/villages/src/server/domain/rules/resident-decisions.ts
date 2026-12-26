// New history stores stable codes. Older saves used these English labels.
const previous = {
  freeTime: "Free time",
  reply: "Invitation reply",
  meeting: "Planned meeting",
  invite: "Sent an invitation",
  stopBy: "Planned a visit",
  outing: "Planned a personal outing",
  protectedTime: "Kept time for an Agenda activity",
  wish: "Pursued a Wish",
  decline: "Declined the invitation",
  counter: "Proposed a different arrangement",
  agreeCounter: "Agreed to a counteroffer",
  accept: "Accepted the invitation",
  intention: "Considered a private intention",
  conversation: "Shared an encounter",
  discovery: "Noticed something",
  letter: "Wrote a letter",
  quiet: "No change",
} as const;
export type ResidentDecision = keyof typeof previous;
const legacy = new Map<string, ResidentDecision>(
  Object.entries(previous).map(([key, text]) => [text, key as ResidentDecision]),
);
export function decisionCode(value: string) {
  return legacy.get(value) ?? value;
}
export function decisionLabel(code: string) {
  return Object.hasOwn(previous, code) ? previous[code as ResidentDecision] : code;
}
