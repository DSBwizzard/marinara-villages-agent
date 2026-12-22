/** Build single-part speaker beats for table-driven mock completions. */
export function fixtureBeats(parts) {
  return parts.map(({ who, cross, ...part }) => ({ who, cross, parts: [part] }));
}
