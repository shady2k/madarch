export function byCodePoint(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function uniqueSafeIds(elementIds: readonly string[], safe: (id: string) => string): Map<string, string> {
  const ids = new Map<string, string>();
  const used = new Set<string>();
  const sorted = [...elementIds].sort(byCodePoint);
  for (const id of sorted.filter((item) => safe(item) === item)) {
    ids.set(id, id);
    used.add(id);
  }
  for (const id of sorted.filter((item) => safe(item) !== item)) {
    const base = safe(id);
    let candidate = base;
    for (let n = 2; used.has(candidate); n += 1) candidate = `${base}_${String(n)}`;
    ids.set(id, candidate);
    used.add(candidate);
  }
  return ids;
}
