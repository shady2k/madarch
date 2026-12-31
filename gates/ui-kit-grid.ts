const OPENERS = new Set(["(", "[", "{"]);
const CLOSERS = new Set([")", "]", "}"]);
const REPEAT_TRACK = /^repeat\(\s*(\d+)\s*,(.*)\)$/;

function splitTopLevel(value: string): string[] {
  const items: string[] = [];
  let start = 0;
  let depth = 0;
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index] ?? "";
    if (OPENERS.has(char)) depth += 1;
    else if (CLOSERS.has(char)) depth -= 1;
    else if (char === "_" && depth === 0) {
      items.push(value.slice(start, index));
      start = index + 1;
    }
  }
  items.push(value.slice(start));
  return items;
}

function countTracks(value: string): number {
  let total = 0;
  for (const item of splitTopLevel(value)) {
    const track = item.trim();
    if (!track) continue;
    const repeat = REPEAT_TRACK.exec(track);
    if (!repeat) {
      total += 1;
      continue;
    }
    total += Number(repeat[1]) * countTracks(repeat[2] ?? "");
  }
  return total;
}

export function arbitraryTracks(classes: readonly string[]): number[] {
  const counts: number[] = [];
  for (const token of classes) {
    const match = /(?:^|:)grid-cols-\[([^\]]+)\]/.exec(token);
    if (match?.[1]) counts.push(countTracks(match[1]));
  }
  return counts;
}

export function isGridContainer(classes: readonly string[]): boolean {
  const grid = classes.some((token) => token === "grid" || token.endsWith(":grid"));
  if (!grid) return false;
  return classes.some((token) => {
    const fixed = /(?:^|:)grid-cols-(\d+)$/.exec(token);
    if (fixed) return Number(fixed[1]) >= 2;
    const arbitrary = /(?:^|:)grid-cols-\[([^\]]+)\]/.exec(token);
    return arbitrary?.[1] !== undefined && countTracks(arbitrary[1]) >= 2;
  });
}
