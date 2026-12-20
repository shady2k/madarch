import { randomUUID } from "node:crypto";

export type ReplayClaimResult =
  | { readonly outcome: "claimed"; readonly token: string }
  | { readonly outcome: "in_flight" | "replayed" | "full" };

export interface ReplayGuard {
  claim(key: string, expiresAtMs: number): ReplayClaimResult | Promise<ReplayClaimResult>;
  commit(key: string, token: string, expiresAtMs: number): void | Promise<void>;
  release(key: string, token: string): void | Promise<void>;
}

interface ReplayEntry {
  readonly state: "in_flight" | "committed";
  readonly token: string;
  readonly expiresAtMs: number;
}

interface InMemoryReplayGuardOptions {
  readonly now?: () => number;
  readonly maxEntries?: number;
}

const DEFAULT_MAX_ENTRIES = 10_000;

function pruneExpired(entries: Map<string, ReplayEntry>, nowMs: number): void {
  for (const [key, entry] of entries) {
    if (entry.expiresAtMs <= nowMs) entries.delete(key);
  }
}

export function createInMemoryReplayGuard(options: InMemoryReplayGuardOptions = {}): ReplayGuard {
  const now = options.now ?? (() => Date.now());
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const seen = new Map<string, ReplayEntry>();

  return {
    claim(key: string, expiresAtMs: number): ReplayClaimResult {
      const nowMs = now();
      const existing = seen.get(key);
      if (existing && existing.expiresAtMs > nowMs) {
        return { outcome: existing.state === "committed" ? "replayed" : "in_flight" };
      }
      if (existing) seen.delete(key);
      if (seen.size >= maxEntries) pruneExpired(seen, nowMs);
      if (seen.size >= maxEntries) return { outcome: "full" };
      const token = randomUUID();
      seen.set(key, { state: "in_flight", token, expiresAtMs });
      return { outcome: "claimed", token };
    },
    commit(key: string, token: string, expiresAtMs: number): void {
      const existing = seen.get(key);
      if (existing?.state === "in_flight" && existing.token === token) {
        seen.set(key, { state: "committed", token, expiresAtMs });
      }
    },
    release(key: string, token: string): void {
      const existing = seen.get(key);
      if (existing?.state === "in_flight" && existing.token === token) seen.delete(key);
    },
  };
}
