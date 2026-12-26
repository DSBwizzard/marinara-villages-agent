import { decisionCode, decisionLabel } from "./resident-decisions.js";
import type { VillageState } from "../models/world.js";
import type { PlannerWeek, PlannerEvent } from "../../../shared/contracts/weekly-planner.js";
import { plannerDate, plannerMonday } from "../../../shared/contracts/weekly-planner.js";
import { ZonedDate } from "../../../shared/helpers/zoned-date.js";
import { localDateKey } from "./resident-planning.js";
import { continuityHolderKey, witnessedMemoryText, latestPerspectives, relationshipKey } from "./continuity.js";
import { memoryHash } from "./memory-integrity.js";
import { cardCharacters } from "./visitors.js";
import { badRequest } from "./errors.js";

// Keep links to accepted evidence, never another copy of the reply or private prose.
// Capture both ends of a change now. A later repair or a new day can change the baseline.
export function plannerSource(
  before: VillageState,
  after: VillageState,
  opportunityId: string,
  people: string[],
  housing: string[],
  planId?: string,
) {
  const added = after.continuity.versions.slice(before.continuity.versions.length);
  const newWishes = new Set(
    added
      .filter((v) => v.class === "desire" && !before.continuity.records.some((r) => r.id === v.rootId))
      .map((v) => v.rootId),
  ).size;
  const owners = new Map(after.continuity.records.map((r) => [r.id, r.owner]));
  const prior = latestPerspectives(before.continuity);
  const changes = added.flatMap((version) => {
    const owner = owners.get(version.rootId),
      subject = version.about[0];
    if (!version.relationship || !owner || !subject) return [];
    const start = prior.get(relationshipKey(owner, subject));
    return [
      { from: owner.id, to: subject.id, ...(start?.text && start.id ? { before: start.id } : {}), after: version.id },
    ];
  });
  const involved = new Set([...people, ...changes.flatMap((c) => [c.from, c.to])]);
  const incarnations = Object.fromEntries(
    cardCharacters(after)
      .filter((v) => involved.has(v.characterId))
      .map((v) => [v.characterId, v.incarnation]),
  );
  return {
    opportunityId,
    ...(newWishes ? { newWishes } : {}),
    incarnations,
    versions: added.map((v) => v.id),
    changes,
    ...(housing.length ? { housing } : {}),
    ...(planId ? { planId } : {}),
  };
}
const outcomes: Record<string, [PlannerEvent["kind"], string]> = {
  Invitation: ["invitation", "Invitation"],
  invite: ["invitation", "Invitation sent"],
  stopBy: ["thought", "Planned a visit"],
  outing: ["thought", "Personal outing"],
  protectedTime: ["thought", "Protected Agenda time"],
  wish: ["thought", "Personal intention"],
  decline: ["invitation", "Invitation declined"],
  counter: ["invitation", "Counteroffer sent"],
  agreeCounter: ["invitation", "Counteroffer accepted"],
  accept: ["invitation", "Invitation accepted"],
  intention: ["thought", "Private thought"],
  conversation: ["meeting", "Encounter"],
  discovery: ["plan", "Discovery"],
  letter: ["letter", "Letter"],
  "Used basic Agenda": ["plan", "Basic Agenda"],
  "Skipped decision": ["quiet", "Skipped decision"],
  quiet: ["quiet", "Quiet review"],
};

export function weeklyPlanner(
  state: VillageState,
  requested?: string,
  clockAt = state.simulatedThrough || state.foundedAt || state.setupAt,
): PlannerWeek {
  if (
    requested !== undefined &&
    (!/^\d{4}-\d{2}-\d{2}$/.test(requested) ||
      !Number.isFinite(Date.parse(requested)) ||
      plannerDate(requested, 0) !== requested)
  )
    throw badRequest("Choose a calendar date.");
  const zone = state.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const stamp = (iso: string) => {
    const at = new ZonedDate(iso, zone);
    return { date: localDateKey(at), minute: at.getHours() * 60 + at.getMinutes() };
  };
  const today = stamp(clockAt).date;
  const log = (state.eventAttempts?.decisions ?? []).map((row) => ({
    ...row,
    kind: decisionCode(row.kind),
    result:
      decisionCode(row.result) === "outing" &&
      state.residentPlans.plans.some((p) => p.id === row.source?.planId && p.continuation?.hold)
        ? "protectedTime"
        : decisionCode(row.result),
  }));
  const records = state.episodes.records.filter((e) => !e.sceneId);
  const episodes = records.filter((e) => e.opportunity);
  const letters = Object.values(state.mailbox.messages).filter(
    (m) =>
      m.id.startsWith("resident-mail-") &&
      m.id === "resident-mail-" + memoryHash([state.seed, m.requestId]).slice(0, 32),
  );
  const mailByOpportunity = new Map(letters.map((m) => [m.requestId, m]));
  const world = state.narrative?.receipts.filter((row) => row.source === "world" && !row.rejected) ?? [];
  const plans = state.residentPlans.plans;
  const selected =
    requested ??
    [
      ...log.map((x) => stamp(x.at).date),
      ...episodes.map((x) => stamp(x.capturedAt).date),
      ...letters.map((x) => stamp(x.at).date),
      ...world.map((x) => stamp(x.at).date),
      ...plans.filter((p) => p.status !== "planned").map((p) => p.dateKey),
    ]
      .filter((d) => d <= today)
      .sort()
      .at(-1) ??
    today;
  const first = plannerMonday(selected),
    last = plannerDate(first, 6);
  const within = (date: string) => date >= first && date <= last;
  const events: PlannerEvent[] = [];
  const current = new Map(cardCharacters(state).map((v) => [v.characterId, v.incarnation]));
  const person = (id: string, incarnation?: string) => (incarnation && current.get(id) !== incarnation ? "" : id);
  const venue = (id?: string) => state.venues.find((v) => v.id === id)?.name;
  const versions = new Map(state.continuity.versions.map((v) => [v.id, v]));
  const wishes = new Set(state.continuity.versions.filter((v) => v.class === "desire").map((v) => v.rootId));
  const roots = new Map(state.continuity.records.map((r) => [r.id, r]));
  function memories(ids: string[]): PlannerEvent["memories"] {
    return ids.flatMap((id) => {
      const v = versions.get(id),
        root = v && roots.get(v.rootId);
      if (
        !v ||
        !root ||
        !v.text ||
        [root, v.parentId ? roots.get(v.parentId) : undefined].some(
          (r) => r && Object.values(r.protection).some((p) => p.forgotten || p.repair),
        )
      )
        return [];
      const evidence =
        v.class === "perspective" && v.sources.some((s) => s.kind === "self") ? witnessedMemoryText(v.sources) : "";
      const latest = root.owner && root.heads[continuityHolderKey(root.owner)]?.versionId === id;
      return [
        {
          text: v.text,
          ...(evidence ? { evidence } : {}),
          ...(latest ? { rootId: root.id } : {}),
          ...(v.closed ? { status: v.closed.reason } : {}),
          kind:
            v.class === "desire"
              ? "Wish"
              : v.facet === "approach" && v.parentId && wishes.has(v.parentId)
                ? "Pursued a Wish"
                : v.class,
          owner: root.owner && person(root.owner.id, root.owner.incarnation),
        },
      ];
    });
  }
  const native = new Map(
    records.flatMap((e) => e.commandReceipts.filter((r) => r.kind === "meeting").map((r) => [r.id, { r, e }] as const)),
  );
  const byId = new Map(episodes.map((e) => [e.opportunity!.id, e]));
  const included = new Set<string>();
  const meetings = new Set<string>();
  type Decision = (typeof log)[number];
  function decision(row: Decision, index: number, episode?: (typeof episodes)[number], letterId?: string) {
    const when = stamp(row.at);
    const source = row.source,
      id = source?.opportunityId ?? episode?.opportunity?.id ?? letterId;
    if (id) included.add(id);
    const [kind, title] = outcomes[row.result] ?? ["plan", row.result];
    if (id && kind === "meeting") meetings.add(id.replace(/[-:]encounter$/, ""));
    if (!within(when.date)) return;
    const who = (key: string) =>
      person(key, source?.incarnations[key] ?? episode?.actors.find((a) => a.id === key)?.incarnation);
    const people =
      kind === "thought" && episode?.segments[0]?.heardBy?.length === 1
        ? episode.segments[0].heardBy.map(who)
        : row.people.map(who);
    // Invitation motives are owner-only Memories, never part of the shared proposal.
    const hiddenThought = kind === "thought" && episode?.continuityVersionIds.some((id) => !memories([id]).length);
    const lines = (kind === "invitation" || hiddenThought ? [] : (episode?.segments ?? [])).map((s) => ({
      text: s.content,
      author: kind === "thought" ? people[0] : s.kind === "dialogue" ? who(s.speakerId) : undefined,
    }));
    const facts = (episode?.commandReceipts ?? []).map((r) => r.text);
    // Rejection details can contain raw replies and private evidence. Show safe reasons only.
    for (const skipped of episode?.rejectedEffects ?? []) {
      facts.push(
        [
          "Memory: A shared Wish needs its owner's current aim and a witnessed contribution",
          "Memory: A Wish needs its owner's current aim and a witnessed contribution",
          "Memory: A Wish needs an actual contribution from the required person",
        ].includes(skipped.reason)
          ? "Villages left a Wish open. The reply did not establish the required outcome."
          : "Villages skipped an optional update that failed validation.",
      );
    }
    const invitation = native.get(id + ":invitation");
    if (invitation) facts.push(invitation.r.text);
    if (kind === "meeting" && id)
      facts.push(
        id.startsWith("social-plan-") ? "They kept a scheduled meeting." : "They shared a Zone without a booking.",
      );
    if (row.companions !== undefined)
      facts.push(
        row.companions === 0
          ? "No invitation fit the available time and remaining reviews."
          : row.companions === 1
            ? "Villages offered one person to invite."
            : "Villages offered " + row.companions + " people to invite.",
      );
    if (row.sameOuting !== undefined)
      facts.push(
        row.sameOuting
          ? "They could have invited " +
              row.sameOuting +
              (row.sameOuting === 1 ? " person" : " people") +
              " at this exact place and time."
          : "Villages offered no invitation for this exact outing.",
      );
    if (row.result === "Used basic Agenda")
      facts.push("Weekly personalization was unavailable. Villages kept the usual routine and existing commitments.");
    if (row.reducedRecall) facts.push("Villages shortened optional recall to fit this request.");
    if (kind === "letter" && id) {
      const message = mailByOpportunity.get(id);
      if (message) people.splice(0, people.length, person(message.from.id, message.from.incarnation));
      if (message && !message.withheld && message.status !== "cancelled")
        lines.push({ author: people[0], text: message.text });
    }
    for (const home of source?.housing ?? []) facts.push("Proposed a move to " + (venue(home) ?? "a home") + ".");
    const plan = plans.find((p) => p.id === source?.planId);
    if (plan && !invitation)
      facts.push(
        (plan.continuation?.hold
          ? "Protected Agenda time"
          : plan.personal
            ? "Planned personal time"
            : plan.kind === "avoidance"
              ? "Chose time apart"
              : "Planned a meeting") +
          " at " +
          (venue(plan.venueId) ?? "a former venue") +
          " on " +
          plan.dateKey +
          ".",
      );
    const notes = memories(source?.versions ?? episode?.continuityVersionIds ?? []).filter(
      (m) => !facts.includes(m.text),
    );
    if (!lines.length && !facts.length && !notes.length)
      facts.push(kind === "quiet" ? "The review ended without a change." : decisionLabel(row.result) + ".");
    events.push({
      ...when,
      id: "decision-" + index,
      title: kind === "meeting" ? (venue(episode?.opportunity?.venueId) ?? title) : title,
      kind,
      people,
      lines,
      facts,
      memories: notes,
      changes: (source?.changes ?? []).flatMap((c) => {
        const before = c.before && memories([c.before])[0]?.text,
          after = memories([c.after])[0]?.text;
        return after ? [{ from: who(c.from), to: who(c.to), ...(before ? { before } : {}), after }] : [];
      }),
    });
  }
  // Old saves lack links. Only attach a transcript to an unambiguous matching review.
  const legacy = log.filter((row) => !row.source);
  const linked = new Set(log.flatMap((row) => (row.source ? [row.source.opportunityId] : [])));
  function soloResult(e: (typeof episodes)[number]) {
    const line = e.segments[0];
    if (e.segments.length !== 1 || line.kind !== "narration" || line.heardBy?.length !== 1) return;
    return line.performedBy ? "discovery" : "intention";
  }
  const matches = (row: Decision, e: (typeof episodes)[number]) => {
    if (row.at !== e.capturedAt || linked.has(e.opportunity!.id)) return false;
    const kind = outcomes[row.result]?.[0];
    const invite = native.get(e.opportunity!.id + ":invitation");
    if (kind === "invitation")
      return (
        (!e.segments.length || !!soloResult(e)) &&
        !!invite &&
        invite.r.witnesses.length === row.people.length &&
        invite.r.witnesses.every((id) => row.people.includes(id))
      );
    if (!row.people.every((id) => e.actors.some((a) => a.id === id))) return false;
    if (kind === "letter" || invite) return false;
    const solo = soloResult(e);
    if (solo) return row.result === solo;
    return e.segments.length
      ? kind === "meeting"
      : kind !== "meeting" && kind !== "thought" && row.result !== "discovery";
  };
  log.forEach((row, index) => {
    if (row.source) {
      decision(row, index, byId.get(row.source.opportunityId));
      return;
    }
    if (row.result === "letter") {
      const candidates = letters.filter(
        (m) => !linked.has(m.requestId) && m.at === row.at && row.people.includes(m.from.id),
      );
      if (candidates.length > 1) return;
      decision(row, index, undefined, candidates[0]?.requestId);
      return;
    }
    const candidates = episodes.filter((e) => matches(row, e));
    if (candidates.length > 1 || candidates.some((e) => legacy.some((other) => other !== row && matches(other, e))))
      return;
    decision(row, index, candidates[0]);
  });
  for (const m of letters) {
    if (!included.has(m.requestId))
      decision(
        { at: m.at, people: [m.from.id], kind: "routine", result: "letter", updates: 0, historical: false },
        log.length + events.length,
        undefined,
        m.requestId,
      );
  }
  for (const e of episodes) {
    if (included.has(e.opportunity!.id)) continue;
    const solo = soloResult(e);
    decision(
      {
        at: e.capturedAt,
        people: e.actors.map((a) => a.id),
        kind: e.opportunity!.kind,
        result: native.has(e.opportunity!.id + ":invitation")
          ? "Invitation"
          : solo
            ? solo
            : e.segments.length
              ? "conversation"
              : "Resident activity",
        updates: 0,
        historical: false,
      },
      log.length + events.length,
      e,
    );
  }
  for (const p of plans) {
    if (!within(p.dateKey) || meetings.has(p.id)) continue;
    const attendance = native.get(p.id + ":attendance");
    const label = p.continuation?.hold
      ? "Protected time"
      : p.personal
        ? "Personal outing"
        : p.kind === "avoidance"
          ? "Time apart"
          : "Meeting";
    events.push({
      id: "plan-" + p.id,
      date: p.dateKey,
      minute: p.startMinute,
      kind: "plan",
      title: label + " " + p.status,
      people: p.actors.map((a) => person(a.id, a.incarnation)),
      lines: [],
      facts: [attendance?.r.text ?? venue(p.venueId) ?? "Former venue"],
      changes: [],
      memories: [],
    });
  }
  for (const [key, { r, e }] of native) {
    if (
      key.endsWith(":invitation") &&
      !included.has(key.slice(0, -":invitation".length)) &&
      !log.some(
        (x) =>
          !x.source &&
          outcomes[x.result]?.[0] === "invitation" &&
          x.people.every((id) => r.witnesses.includes(id)) &&
          stamp(x.at).date === stamp(e.capturedAt).date,
      )
    ) {
      const when = stamp(e.capturedAt);
      if (within(when.date))
        events.push({
          ...when,
          id: "invite-" + key,
          title: "Invitation",
          kind: "invitation",
          people: r.witnesses.map((id) => person(id, e.actors.find((a) => a.id === id)?.incarnation)),
          lines: [],
          facts: [r.text],
          changes: [],
          memories: [],
        });
    }
    const crossing = key.endsWith(":crossing");
    if (
      !crossing &&
      (!key.endsWith(":attendance") || plans.some((p) => p.id === r.targetId) || meetings.has(r.targetId))
    )
      continue;
    const when = stamp(e.capturedAt);
    if (within(when.date))
      events.push({
        ...when,
        id: "attendance-" + key,
        title: crossing ? "Crossed paths" : "Meeting completed",
        kind: "plan",
        people: r.witnesses.map((id) => person(id, e.actors.find((a) => a.id === id)?.incarnation)),
        lines: [],
        facts: [r.text],
        changes: [],
        memories: [],
      });
  }
  for (const receipt of world) {
    const when = stamp(receipt.at);
    if (!within(when.date)) continue;
    const { situations, conditions, weather } = receipt.after;
    const facts = [
      receipt.occurrence,
      ...situations.map((s) => s.summary),
      ...conditions.map((c) => c.observation),
      weather?.description ?? "",
    ].filter(Boolean);
    events.push({
      ...when,
      id: "world-" + receipt.id,
      title: situations[0]?.title ?? (weather ? "Weather" : "Village development"),
      kind: "world",
      people: [],
      lines: [],
      facts: [...new Set(facts)],
      changes: [],
      memories: [],
    });
  }
  events.sort((a, b) => a.date.localeCompare(b.date) || a.minute - b.minute);
  const involved = new Set(events.flatMap((e) => e.people));
  const residents = [...state.villagers, ...(state.visitors ?? []).filter((v) => involved.has(v.characterId))].map(
    (v) => ({ id: v.characterId, name: v.cardSnapshot.name }),
  );
  const activity: NonNullable<PlannerWeek["activity"]> = Object.fromEntries(
    residents.map(({ id }) => {
      const rows = log.filter(
        (r) => within(stamp(r.at).date) && r.people.includes(id) && person(id, r.source?.incarnations[id]),
      );
      const decisions = rows.filter((r) => r.kind === "freeTime" && r.people[0] === id);
      const opportunities = decisions.some((r) => r.invitationOffered === undefined && r.result !== "invite")
        ? null
        : decisions.filter((r) => r.invitationOffered || r.result === "invite").length;
      return [
        id,
        {
          decisions: decisions.length,
          opportunities,
          sent: decisions.filter((r) => r.result === "invite").length,
          received: rows.filter((r) => r.result === "invite" && r.people[1] === id).length,
          outings: decisions.filter((r) => r.result === "outing" || r.result === "stopBy").length,
          encounters: rows.filter((r) => r.result === "conversation").length,
          developments: rows.filter(
            (r) =>
              r.source?.changes.some((c) => c.from === id) ||
              memories(r.source?.versions ?? []).some(
                (m) => m.owner === id && ["Wish", "perspective"].includes(m.kind),
              ),
          ).length,
        },
      ];
    }),
  );
  const run = state.eventAttempts?.simulation;
  return {
    selected,
    activity,
    residents,
    events,
    complete:
      !!run &&
      !run.restored &&
      run.steps === 336 &&
      run.step === run.steps &&
      !!run.finishedAt &&
      within(stamp(run.finishedAt).date),
  };
}
