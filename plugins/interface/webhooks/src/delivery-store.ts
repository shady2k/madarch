import { randomUUID } from "node:crypto";

export type DeliveryState = "in_flight" | "retry_scheduled" | "delivered" | "failed";

export type DeliveryClaimResult =
  | { readonly outcome: "claimed"; readonly token: string; readonly reclaimed?: boolean }
  | { readonly outcome: "delivered" }
  | { readonly outcome: "in_flight"; readonly leaseExpiresAtMs: number }
  | { readonly outcome: "failed" }
  | { readonly outcome: "stale_attempt" };

/**
 * Atomic per-delivery phase store keyed by `eventId:subscriptionId`.
 * Production adapters persist these states in PostgreSQL so restarts
 * keep confirmed deliveries deduplicated and expired leases can be
 * reclaimed safely with fencing tokens and the same `x-madarch-delivery-id`.
 */
export interface WebhookDeliveryStore {
  claim(key: string, attempt: number, nowMs: number, leaseMs: number): Promise<DeliveryClaimResult>;
  markDelivered(key: string, token: string, nowMs: number): Promise<void>;
  markRetry(key: string, token: string, nextAttempt: number, nowMs: number): Promise<void>;
  markFailed(key: string, token: string, nowMs: number): Promise<void>;
  releaseLease(key: string, token: string): Promise<void>;
  getStatus?(key: string): Promise<DeliveryState | undefined>;
}

type RecordEntry =
  | { readonly phase: "in_flight"; readonly token: string; readonly leaseExpiresAtMs: number }
  | { readonly phase: "retry_scheduled"; readonly nextAttempt: number; readonly updatedAtMs: number }
  | { readonly phase: "delivered"; readonly updatedAtMs: number }
  | { readonly phase: "failed"; readonly updatedAtMs: number };

function evaluateClaim(entry: RecordEntry | undefined, attempt: number, nowMs: number): DeliveryClaimResult | boolean {
  if (!entry) return false;
  if (entry.phase === "delivered") return { outcome: "delivered" };
  if (entry.phase === "failed") return { outcome: "failed" };
  if (entry.phase === "in_flight") {
    return entry.leaseExpiresAtMs > nowMs ? { outcome: "in_flight", leaseExpiresAtMs: entry.leaseExpiresAtMs } : true;
  }
  return attempt < entry.nextAttempt ? { outcome: "stale_attempt" } : false;
}

function transitionIfOwned(
  entries: Map<string, RecordEntry>,
  key: string,
  token: string,
  next: RecordEntry | undefined,
): Promise<void> {
  const current = entries.get(key);
  if (current?.phase === "in_flight" && current.token === token) {
    if (next) entries.set(key, next);
    else entries.delete(key);
  }
  return Promise.resolve();
}

export function createInMemoryWebhookDeliveryStore(): WebhookDeliveryStore {
  const entries = new Map<string, RecordEntry>();
  return {
    claim(key, attempt, nowMs, leaseMs) {
      const check = evaluateClaim(entries.get(key), attempt, nowMs);
      if (typeof check !== "boolean") return Promise.resolve(check);
      const token = randomUUID();
      entries.set(key, { phase: "in_flight", token, leaseExpiresAtMs: nowMs + leaseMs });
      return Promise.resolve(check ? { outcome: "claimed", token, reclaimed: true } : { outcome: "claimed", token });
    },
    markDelivered: (key, token, nowMs) =>
      transitionIfOwned(entries, key, token, { phase: "delivered", updatedAtMs: nowMs }),
    markRetry: (key, token, nextAttempt, nowMs) =>
      transitionIfOwned(entries, key, token, { phase: "retry_scheduled", nextAttempt, updatedAtMs: nowMs }),
    markFailed: (key, token, nowMs) => transitionIfOwned(entries, key, token, { phase: "failed", updatedAtMs: nowMs }),
    releaseLease: (key, token) => transitionIfOwned(entries, key, token, undefined),
    getStatus: (key) => Promise.resolve(entries.get(key)?.phase),
  };
}
