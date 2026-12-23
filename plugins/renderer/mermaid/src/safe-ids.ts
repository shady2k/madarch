export function uniqueSafeIds(elementIds: readonly string[], safe: (id: string) => string): Map<string, string> {
  const candidates = [...elementIds].sort().map((id) => [id, safe(id)] as const);
  const ids = new Map(candidates.filter(([id, base]) => id === base));
  const used = new Set(ids.values());
  for (const [id, base] of candidates) {
    if (id === base) continue;
    let candidate = base;
    for (let n = 2; used.has(candidate); n += 1) candidate = `${base}_${String(n)}`;
    ids.set(id, candidate);
    used.add(candidate);
  }
  return ids;
}
