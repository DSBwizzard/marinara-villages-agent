import { modelJsonWithinBounds } from "./json-reply.js";
import { parseSceneObject } from "./scene-json-syntax.js";

// Only normalize the envelope. Speaker IDs, authored words and record values keep their spelling.
const headerStart = /^(Narration!?|\[[^[\]]+\])((?:\s*\[[^[\]]+\])*)/iu;
const decisionWord = /^(enter|return|follow|grant-entry|action)\s+(\S.*)$/iu;
const metaWord =
  /^(actors|scene|impression|whisper|to|shout|aside|work|appointment|agenda|bedroom|introduce|remember|farewell|encounter|name)(?:\s+(.+))?$/iu;

export const isSceneQualifier = (value: string) =>
  metaWord.test(value) || decisionWord.test(value) || /^trip\s+[1-9]\d*$/iu.test(value);

export function sceneQualifier(raw: string, preserveActorId = false) {
  const tag = raw.trim();
  const parts = metaWord.exec(tag);
  if (!parts || preserveActorId) return "[" + tag + "]";
  return "[" + parts[1].toLowerCase() + (parts[2] ? " " + parts[2] : "") + "]";
}

function sceneHeader(line: string, actorIds: ReadonlySet<string>) {
  line = line.replace(/^(keep|cue|command)\s*([:：])(?=\s*(?:\{|$))/iu, "[$1]$2");
  const bold = line.startsWith("**") ? "**" : line.startsWith("__") ? "__" : "";
  const source = bold ? line.slice(2) : line;
  const match = headerStart.exec(source);
  if (!match) return;
  let tail = source.slice(match[0].length);
  if (bold) {
    if (tail.startsWith(bold)) tail = tail.slice(2);
    else if (/^\s*[:：]\s*/u.test(tail) && tail.replace(/^\s*[:：]\s*/u, "").startsWith(bold))
      tail = ":" + tail.replace(/^\s*[:：]\s*/u, "").slice(2);
    else return;
  }
  const trimmed = tail.trimStart();
  const colon = trimmed.startsWith(":") || trimmed.startsWith("：");
  const attachedBody = match[0].endsWith("]") && /^[\p{L}\p{N}"“‘'{]/u.test(trimmed);
  if (!colon && (trimmed.startsWith("[") || (tail && tail === trimmed && !attachedBody))) return;
  if (!colon && !match[2] && /^narration$/iu.test(match[1])) return;
  const label = match[1].startsWith("[") ? match[1].slice(1, -1).trim() : undefined;
  let first = label === undefined ? match[1] : "[" + label.replace(/^!\s+/u, "!") + "]";
  const decision = label && decisionWord.exec(label);
  if (decision && !actorIds.has(label)) {
    const args = decision[2].trim().replace(/\s+/gu, " ");
    first = "[" + decision[1].toLowerCase() + " " + args + "]";
  }
  const tags = [...match[2].matchAll(/\[([^\]]+)\]/gu)].map(([, raw]) =>
    sceneQualifier(raw, label === undefined && actorIds.has(raw.trim())),
  );
  return {
    header: [first, ...tags].join(" "),
    colon,
    decision:
      !!decision ||
      first.startsWith("[!") ||
      first.toLowerCase() === "narration!" ||
      tags.includes("[introduce]") ||
      tags.includes("[farewell]"),
    body: colon ? trimmed.slice(1).trimStart() : trimmed,
    record:
      /^(?:keep|cue|command)$/iu.test(label ?? "") ||
      tags.some((tag) => ["[agenda]", "[appointment]", "[work]"].includes(tag)),
  };
}

const noActorIds = new Set<string>();

/** A public words field cannot contain a second protocol envelope. Quoted prose remains literal. */
export function nestedSceneEnvelope(text: string) {
  const line = sceneHeader(text.trimStart(), noActorIds);
  return (
    !!line &&
    (line.record ||
      line.decision ||
      /^\[(?:beat|proposal(?:s| [^\]]+))\](?: |$)/iu.test(line.header) ||
      (line.colon && line.header.startsWith("[") && line.body.startsWith("{")))
  );
}

/** A JSON string cannot cross a literal newline. Count braces outside complete strings once per line.
 * The private record parser still checks the entire object, including duplicate keys and limits. */
function objectDepth(line: string) {
  let delta = 0;
  for (const [token] of line.matchAll(/"(?:[^"\\]|\\.)*"|["{}]/gu)) {
    if (token === '"') return undefined;
    if (token === "{") delta++;
    else if (token === "}") delta--;
  }
  return delta;
}

export function sceneReplyLines(
  content: string,
  actorIds: ReadonlySet<string>,
  orderedSceneBeats: boolean | 2 = false,
): string[] | null {
  const physical = content.split(/\r\n|[\r\n\u2028\u2029]/u).filter((line) => line.trim());
  const lines = physical.map((line) => line.trim().replace(/^[\u200b\s]+(?=\[|Narration[!\s:]|\*\*|__)/iu, ""));
  const fenced = /^`{3}(?:text|plaintext|markdown)?$/iu.test(lines[0] ?? "");
  if (fenced) {
    if (lines.at(-1) !== "```" || lines.length < 3 || lines.slice(1, -1).some((line) => line.startsWith("```")))
      return null;
    lines.pop();
    lines.shift();
    physical.shift();
  }
  const result: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (orderedSceneBeats && /^\[beat\]$/iu.test(lines[i])) {
      result.push(lines[i]);
      continue;
    }
    const parsed =
      sceneHeader(lines[i], actorIds) ??
      (orderedSceneBeats === 2 && lines[i].startsWith("{")
        ? { header: "", body: lines[i], record: true, colon: false, decision: false }
        : undefined);
    if (!parsed) {
      if (fenced || /^(?:`{3}|(?:\*\*|__)(?:\[|Narration!))/iu.test(lines[i])) return null;
      result.push(lines[i]);
      continue;
    }
    let { body } = parsed;
    const next = lines[i + 1];
    const record =
      parsed.record ||
      (orderedSceneBeats === 2 && parsed.header.startsWith("[") && (body || next || "").startsWith("{"));
    if (
      !body &&
      next &&
      (record
        ? next.startsWith("{")
        : parsed.colon &&
          (!parsed.decision || /^[ \t]/u.test(physical[i + 1]) || /^(?:"[^"]+"|“[^”]+”)$/u.test(next)) &&
          !/^(?:[\[<{`#*>]|__|[\p{L}\p{N}_][^:：\n]{0,99}[:：])/u.test(next) &&
          !sceneHeader(next, actorIds))
    )
      body = lines[++i];
    if (record && body.startsWith("{")) {
      let depth = objectDepth(body);
      const parts = [body];
      while (depth !== undefined && depth > 0 && i + 1 < lines.length) {
        const nextLine = lines[i + 1];
        if (sceneHeader(nextLine, actorIds) && !/^\[\s*(?:["\d\[\]{}-]|true\b|false\b|null\b)/u.test(nextLine)) break;
        parts.push(nextLine);
        const change = objectDepth(nextLine);
        depth = change === undefined ? undefined : depth + change;
        i++;
      }
      if (depth === undefined && i + 1 < lines.length) return null;
      if (parts.length > 1) {
        const record = parts.join("\n");
        // Only fold whitespace in complete JSON. Leave rejection of bad records to their own validators.
        body = depth === 0 && modelJsonWithinBounds(record) && parseSceneObject(record) ? parts.join(" ") : "{";
      }
    }
    result.push(parsed.header ? parsed.header + ": " + body : body);
  }
  return result;
}
