import { parseSceneObject } from "../../packages/villages/src/server/domain/rules/scene-json-syntax.js";

export function sceneChatDraft(message: string, kind: "say" | "do" = "say") {
  return { message, composition: [{ kind, end: message.length }] };
}

export function crossingRows(prompt: string): [number, string, string | null, string, ...string[]][] {
  const line = prompt.split("\n").find((row) => row.includes("Crossing choices [N,"));
  return line ? JSON.parse(line.slice(line.indexOf("]: ", line.indexOf("Crossing choices [N,")) + 3)) : [];
}
export function fixtureCrossing(prompt: string, actor: string, to: string | null, trespass = false) {
  const row = crossingRows(prompt).find(
    ([, id, dest, label, ...conditions]) =>
      id === actor && dest === to && label !== "return" && conditions.includes("trespass") === trespass,
  );
  if (!row) throw Error("Fixture attempted an unadvertised crossing for " + actor + " to " + to);
  return row[0];
}

/** Translate the older fixture notation into the current reply format. Deliberately malformed fixtures stay raw. */
export function flatFixtureReply(messages: { content: string }[], content: string) {
  if (!messages.some((row) => row.content.includes('{"scene":['))) return content;
  const raw = parseSceneObject(content) as Record<string, any> | null;
  if (!raw || !Array.isArray(raw.beats) || Object.keys(raw).some((key) => !["beats", "memories"].includes(key)))
    return content;
  const prompt = messages.map((row) => row.content).join("\n");
  const moves = crossingRows(prompt);
  const scene: any[] = [];
  const channels: Record<string, string> = { words: "speech", visible: "visible", private: "impression", room: "room" };
  for (const beat of raw.beats) {
    if (
      !beat ||
      !Array.isArray(beat.parts) ||
      Object.keys(beat).some((key) => !["who", "parts", "cross", "to"].includes(key))
    )
      return content;
    let who = beat.who;
    const crossingActor = beat.cross === undefined ? undefined : moves.find(([id]) => id === beat.cross)?.[1];
    const evidence: number[] = [];
    for (const [index, part] of beat.parts.entries()) {
      if (!part || typeof part !== "object") return content;
      const channelsPresent = Object.keys(part).filter((key) => Object.hasOwn(channels, key));
      if (!channelsPresent.length) return content;
      const rest = Object.fromEntries(Object.entries(part).filter(([key]) => !Object.hasOwn(channels, key)));
      for (const [k, field] of channelsPresent.entries()) {
        const action = index === 0 && k === 0 && beat.cross !== undefined;
        if (action && Object.hasOwn(rest, "choice")) return content;
        const entry: any = {
          kind: channels[field],
          text: part[field],
          ...(who !== undefined ? { who } : !action && crossingActor ? { who: crossingActor } : {}),
          ...rest,
          ...(action ? { choice: beat.cross } : {}),
          ...(field === "words" && beat.to && rest.to === undefined ? { to: beat.to } : {}),
        };
        if (field === "room") evidence.push(scene.length + 1);
        if (
          entry.choice === "circumstance" &&
          entry.terms?.situation &&
          entry.terms.conditions?.some((c: any) => !c.id && c.restriction === "ordinary-use") &&
          evidence.length
        )
          entry.evidence = [...evidence];
        if (
          field === "visible" &&
          !entry.who &&
          !entry.actors &&
          entry.choice === undefined &&
          prompt.includes('give surroundings view:"scene"')
        )
          entry.view ??= "scene";
        scene.push(entry);
        if (who && typeof who === "object") who = who.name;
      }
    }
  }
  return JSON.stringify({ scene, ...(raw.memories === undefined ? {} : { memories: raw.memories }) });
}

/** Retain the same proposals in packaged fixtures when the active prompt asks for tagged text. */
export function sceneFixtureText(messages: { content: string }[], content: string) {
  const flat = flatFixtureReply(messages, content);
  if (flat !== content) return flat;
  const reminder = messages.at(-1)?.content ?? "";
  const writer = messages.some((row) => row.content.includes('{"beats":[') || row.content.includes('{"scene":['));
  const typedSpeech = reminder.includes('{"words":"<audible words>"}');
  if (!writer && !typedSpeech && !reminder.includes("Put each lasting change on its own tag line.")) return content;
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
  if (writer) {
    const beats = raw.segments.map((line: any) => {
      const part: any = line.kind === "dialogue" ? { words: line.text } : { visible: line.text };
      if (line.kind === "crossing" || line.kind === "departure") {
        return {
          cross: fixtureCrossing(reminder, line.who, line.kind === "departure" ? null : line.to, !!line.trespass),
          parts: [part],
        };
      } else if (line.kind === "narration" && !line.actors && reminder.includes('give surroundings view:"scene"')) {
        part.view = "scene";
      }
      if (line.actors) part.actors = line.actors;
      if (line.delivery === "whisper") part.whisper = line.targetId;
      if (line.delivery === "shout") part.shout = true;
      if (line.presentation === "aside") part.aside = true;
      if (line.encounter) part.choice = "encounter " + line.encounter;
      const cue = Object.fromEntries(
        ["sound", "staging", "expression", "look"].filter((k) => line[k] !== undefined).map((k) => [k, line[k]]),
      );
      if (Object.keys(cue).length) part.cue = cue;
      return { who: line.speakerId ?? line.who, parts: [part] };
    });
    for (const note of notes) {
      const ref = note.source
        ?.map((r: any) => index(typeof r === "object" && r ? r.segment : r))
        .find((n: number) => n >= 0);
      const cited = raw.segments.findIndex((s: any) => s.requires?.includes(note.id));
      const part = beats[cited >= 0 ? cited : (ref ?? beats.length - 1)]?.parts[0];
      if (!part) return content;
      (part.keep ??= []).push(source(note));
    }
    for (const command of raw.commands ?? []) {
      const at = index(command.at);
      const beat = beats[at];
      if (!beat) return content;
      const { id: _id, source: _source, at: _at, type, by, who, ...terms } = command;
      beat.who ??= by ?? who;
      const part = beat.parts[0];
      if (beat.who) delete part.view;
      if (type === "npc.admit") {
        const { existingId, localKey, ...profile } = terms;
        beat.who = existingId ?? profile;
        delete part.view;
        const actor = existingId ?? profile.name;
        if (localKey && typeof actor === "string")
          for (const related of beats) {
            if (related.who === localKey) related.who = actor;
            for (const entry of related.parts[0].keep ?? []) {
              if (entry.owner === localKey) entry.owner = actor;
              for (const key of ["for", "about"]) {
                if (Array.isArray(entry[key]))
                  entry[key] = entry[key].map((id: string) => (id === localKey ? actor : id));
              }
            }
          }
        continue;
      }
      if (type === "move" || type === "depart") {
        beat.cross = fixtureCrossing(reminder, who, type === "move" ? terms.to : null, !!terms.trespass);
        delete beat.who;
        continue;
      }
      if (type === "npc.introduce" && (who === beat.who || terms.name === beat.who)) {
        part.choice = "introduce";
        continue;
      }
      if (part.choice && !(part.choice === "encounter response" && type === "access.decide")) return content;
      part.choice = type;
      part.terms = terms;
      if (
        type === "access.decide" &&
        terms.decision?.visitor === "player" &&
        ["invite-now", "invite-later", "invite-outside-hours"].includes(terms.decision?.outcome)
      ) {
        const choices = JSON.parse(
          reminder
            .split("\n")
            .find((line) => line.startsWith("Visit choices "))
            ?.match(/: (\[.*\])\. Add terms/u)?.[1] ?? "[]",
        );
        const choice = choices.find(
          ([_, speaker, venue, zone]: any[]) => speaker === by && terms.venue === venue && terms.zone === zone,
        );
        if (choice) {
          part.choice = choice[0];
          part.terms = terms.decision.accompanies ? { escort: true } : undefined;
        }
      }
    }
    if (raw.visit) {
      const part = beats[raw.visit.segment - 1]?.parts[0];
      if (!part || part.choice) return content;
      part.choice = raw.visit.option;
      if (raw.visit.escort) part.terms = { escort: true };
    }
    return flatFixtureReply(messages, JSON.stringify({ beats }));
  }
  const spokenNotes = new Set();
  const groupAsides = typedSpeech && raw.segments.some((part: any) => part.presentation === "aside");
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
      `${spokenMark}${line.encounter ? " [encounter " + line.encounter + "]" : ""}: ${line.offerAppointment ? "" : line.kind === "dialogue" && typedSpeech ? JSON.stringify({ words: line.text }) : line.text.replace(/\r?\n/gu, " ")}`,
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
