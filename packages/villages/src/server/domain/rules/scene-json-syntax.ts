import type { SceneJsonIssue } from "../../../shared/contracts/scene-failure-diagnostic.js";

/** Reject duplicate keys rather than resolving an ambiguous repaired object by last-key wins. */
export function parseSceneObject(
  text: string,
  onIssue?: (issue: SceneJsonIssue) => void,
  repeatedStrings?: ReadonlySet<string>,
): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text);
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const stack: Array<Map<string, number> | null> = [];
    const tokens = text.match(/"(?:[^"\\]|\\.)*"|[{}\[\]:,]/gu) ?? [];
    for (let index = 0; index < tokens.length; index++) {
      const token = tokens[index]!;
      if (token === "{") stack.push(new Map());
      else if (token === "[") stack.push(null);
      else if (token === "}" || token === "]") stack.pop();
      else if (token.startsWith('"') && tokens[index + 1] === ":") {
        const keys = stack.at(-1);
        const key = JSON.parse(token) as string;
        const earlier = keys?.get(key);
        if (!keys || earlier !== undefined) {
          // Only an explicit opt-in can accept a byte-identical string literal.
          // Commas in the token stream keep other fields from looking like values.
          if (
            earlier !== undefined &&
            repeatedStrings?.has(key) &&
            tokens[earlier]?.startsWith('"') &&
            tokens[earlier] === tokens[index + 2]
          )
            continue;
          if (keys) onIssue?.("duplicate_key");
          return null;
        }
        keys.set(key, index + 2);
      }
    }
    return value as Record<string, unknown>;
  } catch (error) {
    if (error instanceof SyntaxError && /^(Unexpected end of JSON input|Unterminated string)/u.test(error.message))
      onIssue?.("incomplete_json");
    return null;
  }
}
