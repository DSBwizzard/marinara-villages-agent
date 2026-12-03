import { parseSceneObject } from "../../packages/villages/src/server/domain/rules/scene-json-syntax.js";

export function sceneChatDraft(message: string, kind: "say" | "do" = "say") {
  return { message, composition: [{ kind, end: message.length }] };
}

/** Retain the same proposals in packaged fixtures when the active prompt asks for tagged text. */
export function sceneFixtureText(messages: { content: string }[], content: string) {
  const reminder = messages.at(-1)?.content ?? "";
  if (
    !reminder.includes("After every speech header") &&
    !reminder.includes("Put each lasting change on its own tag line.")
  )
    return content;
  const entrance = reminder.includes("Narration [scene]:");
  const visits = JSON.parse(
    reminder
      .split("\n")
      .find((line) => line.startsWith("Visit invitations available in this Scene: "))
      ?.slice("Visit invitations available in this Scene: ".length) ?? "[]",
  );
  const raw = parseSceneObject(content) as Record<string, any> | null;
  if (
    !raw ||
    !Array.isArray(raw.segments) ||
    raw.segments.some((row: any) => !row || typeof row.text !== "string") ||
    Object.keys(raw).some((key) => !["segments", "keep", "commands", "visit"].includes(key))
  )
    return content;
  const index = (id: unknown) =>
    typeof id === "number"
      ? id - 1
      : raw.segments.findIndex((row: any, i: number) => (row.id ?? "segment-" + i) === id);
  const rename = (id: unknown) => {
    const i = index(id);
    return i < 0 ? id : raw.segments[i].encounter ? "encounter-" + raw.segments[i].encounter : "beat-" + (i + 1);
  };
  const source = (proposal: any) => ({
    ...proposal,
    ...(Array.isArray(proposal.source)
      ? {
          source: proposal.source.map((ref: any) => {
            if (typeof ref === "string") return rename(ref);
            if (!ref || typeof ref !== "object") return ref;
            if (Object.hasOwn(ref, "segment")) return { ...ref, segment: rename(ref.segment) };
            if (ref.ground?.at?.before !== undefined)
              return { ...ref, ground: { ...ref.ground, at: { before: rename(ref.ground.at.before) } } };
            if (ref.ground?.at?.after !== undefined)
              return { ...ref, ground: { ...ref.ground, at: { after: rename(ref.ground.at.after) } } };
            return ref;
          }),
        }
      : {}),
  });
  const notes = Array.isArray(raw.keep) ? raw.keep : [];
  const spokenNotes = new Set();
  const groupAsides =
    reminder.includes("After every speech header") && raw.segments.some((part: any) => part.presentation === "aside");
  const lines = raw.segments.flatMap((line: any, i: number) => {
    const required: string[] = Array.isArray(line.requires) ? line.requires : [];
    const bound = notes.filter((row: any) => required.includes(row.id));
    bound.forEach((row: any) => spokenNotes.add(row));
    const bang = required.some((id) => id !== "remember-fact") ? "!" : "";
    const commands = (raw.commands ?? []).filter((row: any) => index(row.at) === i);
    const introduction = commands.findIndex((row: any) => row.type === "npc.introduce" && row.who === line.speakerId);
    if (introduction !== -1) commands.splice(introduction, 1);
    if (line.kind === "crossing" || line.kind === "departure")
      commands.push({
        type: line.kind === "crossing" ? "move" : "depart",
        who: line.who,
        to: line.to,
        trespass: line.trespass,
      });
    const nativeNarration =
      entrance && commands.some(({ type }: any) => ["move", "depart", "npc.admit"].includes(type));
    const marking =
      line.kind === "dialogue"
        ? `[${bang}${line.speakerId}]` +
          (line.delivery === "whisper"
            ? ` [whisper ${line.targetId}]`
            : (line.delivery === "shout" ? " [shout]" : "") + (line.targetId ? ` [to ${line.targetId}]` : "")) +
          (line.presentation === "aside" ? " [aside]" : "") +
          (line.offerAppointment ? " [appointment]" : "") +
          (introduction !== -1 ? " [introduce]" : line.speakerLabel ? ` [name ${line.speakerLabel}]` : "") +
          (required.includes("remember-fact") ? " [remember]" : "")
        : "Narration" +
          (nativeNarration ? "!" : bang) +
          (nativeNarration
            ? ""
            : line.actors?.length
              ? ` [actors ${line.actors.join(" ")}]`
              : entrance
                ? " [scene]"
                : "");
    const grant = commands.find(
      (row: any) =>
        line.kind === "dialogue" &&
        line.speakerId === row.by &&
        (row.source ?? []).some((ref: any) => index(typeof ref === "string" ? ref : ref?.segment) === i) &&
        row.type === "access.decide" &&
        row.decision?.visitor === "player" &&
        ["invite-now", "invite-later", "invite-outside-hours"].includes(row.decision?.outcome),
    );
    const visit =
      grant &&
      visits.find(
        (option: any) => option.actorId === grant.by && option.venueId === grant.venue && option.zoneId === grant.zone,
      );
    if (visit) commands.splice(commands.indexOf(grant), 1);
    const grouped =
      raw.visit?.segment === i + 1 &&
      line.kind === "dialogue" &&
      line.delivery !== "whisper" &&
      visits.find((option: any) => option.option === raw.visit.option && option.actorId === line.speakerId);
    const spokenMark =
      visit || grouped
        ? `[grant-entry ${(visit || grouped).option}${(visit ? grant.decision.accompanies : raw.visit.escort) ? " escort" : ""}]`
        : marking;
    if (line.follow) commands.push({ type: "move.decide", who: line.speakerId, ...line.follow });
    const cue = Object.fromEntries(
      ["sound", "staging", "expression", "look"].flatMap((key) => (line[key] === undefined ? [] : [[key, line[key]]])),
    );
    return [
      ...(groupAsides && line.presentation !== "aside" ? ["[beat]"] : []),
      `${spokenMark}${line.encounter ? " [encounter " + line.encounter + "]" : ""}: ${line.offerAppointment ? "" : line.kind === "dialogue" && reminder.includes("After every speech header") ? JSON.stringify({ words: line.text }) : line.text.replace(/\r?\n/gu, " ")}`,
      ...(Object.keys(cue).length ? ["[cue]: " + JSON.stringify(cue)] : []),
      ...commands.map(({ at: _at, ...row }: any) => "[command]: " + JSON.stringify(source(row))),
      ...bound.map((row: any) => "[keep]: " + JSON.stringify(source(row))),
      ...(!grouped && raw.visit?.segment === i + 1
        ? [`[visit]: ${raw.visit.option}${raw.visit.escort ? " escort" : ""}`]
        : []),
    ];
  });
  if (notes.some((row: any) => !spokenNotes.has(row))) {
    lines.push(
      ...notes
        .filter((row: any) => !spokenNotes.has(row))
        .map(
          (row: any) =>
            "[keep]: " +
            JSON.stringify({ ...source(row), ...(raw.segments.at(-1)?.requires?.length ? { independent: true } : {}) }),
        ),
    );
  }
  return lines.join("\n");
}
