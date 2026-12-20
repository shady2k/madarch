export type ReplayCheckOutcome = "accepted" | "replay" | "full";

export interface ReplayGuard {
  checkAndRecord(key: string, expiresAtMs: number): ReplayCheckOutcome;
}

interface InMemoryReplayGuardOptions {
  readonly now?: () => number;
  readonly maxEntries?: number;
}

const DEFAULT_MAX_ENTRIES = 10_000;

function pruneExpired(entries: Map<string, number>, nowMs: number): void {
  for (const [key, expiresAt] of entries) {
    if (expiresAt <= nowMs) entries.delete(key);
  }
}

export function createInMemoryReplayGuard(options: InMemoryReplayGuardOptions = {}): ReplayGuard {
  const now = options.now ?? (() => Date.now());
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const seen = new Map<string, number>();

  return {
    checkAndRecord(key: string, expiresAtMs: number): ReplayCheckOutcome {
      const nowMs = now();
      const existing = seen.get(key);
      if (existing !== undefined && existing > nowMs) return "replay";
      if (existing !== undefined) seen.delete(key);
      if (seen.size >= maxEntries) pruneExpired(seen, nowMs);
      if (seen.size >= maxEntries) return "full";
      seen.set(key, expiresAtMs);
      return "accepted";
    },
  };
}
