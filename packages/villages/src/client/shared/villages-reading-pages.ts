import type { VillagesMarkdownNode } from "./villages-inline-markdown.js";

export type ReadingPage = { start: number; end: number };

export function readingText(nodes: readonly VillagesMarkdownNode[]): string {
  return nodes.map((node) => (node.kind === "styled" ? readingText(node.children) : node.text)).join("");
}

/** Slice rendered text offsets, retaining formatting and safe link targets across pages. */
export function sliceReadingNodes(
  nodes: readonly VillagesMarkdownNode[],
  start: number,
  end: number,
): VillagesMarkdownNode[] {
  let offset = 0;
  return nodes.flatMap((node) => {
    const length = node.kind === "styled" ? readingText(node.children).length : node.text.length;
    const from = Math.max(0, start - offset),
      to = Math.min(length, end - offset);
    offset += length;
    if (from >= to) return [];
    return [
      node.kind === "styled"
        ? { ...node, children: sliceReadingNodes(node.children, from, to) }
        : { ...node, text: node.text.slice(from, to) },
    ];
  });
}

/** Code and links are atomic. Fenced blocks stay on one scrollable paragraph page. */
export function readingBoundaries(nodes: readonly VillagesMarkdownNode[]): number[] {
  const boundaries: number[] = [];
  let offset = 0;
  const visit = (items: readonly VillagesMarkdownNode[]) => {
    for (const node of items) {
      if (node.kind === "styled") {
        visit(node.children);
        continue;
      }
      if (node.kind === "text") {
        for (const match of node.text.matchAll(/\s+/gu)) boundaries.push(offset + match.index! + match[0].length);
      } else if (offset) boundaries.push(offset);
      offset += node.text.length;
      if (node.kind !== "text") boundaries.push(offset);
    }
  };
  visit(nodes);
  boundaries.push(offset);
  return [...new Set(boundaries)].filter((end) => end > 0).sort((a, b) => a - b);
}

/** Browser supplies actual rendered-height measurements; this policy never rewrites text. */
export function paginateReading(
  nodes: readonly VillagesMarkdownNode[],
  fits: (start: number, end: number) => boolean,
  atomic = false,
  scene = false,
): ReadingPage[] {
  const text = readingText(nodes);
  if (!text.length || atomic) return [{ start: 0, end: text.length }];
  const boundaries = readingBoundaries(nodes);
  const pages: ReadingPage[] = [];
  let start = 0,
    first = 0;
  while (start < text.length) {
    while (boundaries[first]! <= start) first++;
    let low = first,
      // Scene dialogue and narration should pause even on a wide screen.
      high = Math.min(boundaries.length - 1, scene ? first + 31 : Infinity),
      best = first - 1;
    while (low <= high) {
      const middle = Math.floor((low + high) / 2);
      if (fits(start, boundaries[middle]!)) {
        best = middle;
        low = middle + 1;
      } else high = middle - 1;
    }
    if (best < first && scene) {
      const ends = [
        ...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text.slice(start, boundaries[first])),
      ].map(({ index, segment }) => start + index + segment.length);
      let low = 0,
        high = ends.length - 1,
        fit = 0;
      while (low <= high) {
        const middle = Math.floor((low + high) / 2);
        if (fits(start, ends[middle]!)) {
          fit = middle;
          low = middle + 1;
        } else high = middle - 1;
      }
      const end = ends[fit]!;
      pages.push({ start, end });
      start = end;
      continue;
    }
    // Other readers retain their scrollable fallback for atomic content.
    best = Math.max(first, best);
    let chosen = best;
    if (boundaries[best] !== text.length) {
      let clause: number | undefined;
      for (let index = best; index >= first; index--) {
        const tail = text.slice(start, boundaries[index]).trimEnd();
        if (/[.!?…]["'”’)]*$/u.test(tail)) {
          chosen = index;
          break;
        }
        if (
          scene &&
          clause === undefined &&
          tail.length >= (boundaries[best]! - start) / 2 &&
          /[,;:—–]["'”’)]*$/u.test(tail)
        )
          chosen = clause = index;
      }
    }
    const end = boundaries[chosen]!;
    pages.push({ start, end });
    start = end;
    first = chosen + 1;
  }
  return pages;
}
