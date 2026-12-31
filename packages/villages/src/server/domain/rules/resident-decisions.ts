// Format codes for the player only. Visible wording never drives the planner.
const labels = {
  agenda: "Agenda",
  simulation: "Simulation",
  activity: "Activity",
  basicAgenda: "Used basic Agenda",
  skipped: "Skipped decision",
  invitation: "Invitation",
  residentActivity: "Resident activity",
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
export type ResidentDecision = keyof typeof labels;
export function decisionLabel(code: string) {
  return Object.hasOwn(labels, code) ? labels[code as ResidentDecision] : code;
}
