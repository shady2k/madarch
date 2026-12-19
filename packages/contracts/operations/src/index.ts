import type { ServiceToken } from "@madarch/plugin-api";

/** Principal and graph Scope come only from the trusted host provider passed to the factory, never request bodies. */
export interface Principal {
  readonly id: string;
}
/**
 * list, describe and invoke share one visibility predicate. Unknown operations and
 * storage.v1/graph.v1 requests are rejected. The host provider synchronously notifies
 * every access change (revocation, expiry, restoration); notification cancels pending
 * reads and writes before COMMIT is passed to the driver, and invalidates issued cursors.
 * After COMMIT is passed to the driver, the transaction determines the outcome; a lost
 * confirmation means unknown outcome, and confirmed success must not become cancellation.
 */
export interface Operations {
  list(): readonly string[];
  describe(name: string): string | undefined;
  invoke(name: string, input: unknown, signal?: AbortSignal): Promise<unknown>;
}
export const operations: ServiceToken<Operations> = { name: "operations.v1" };
