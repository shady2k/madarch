import type { ServiceToken } from "@madarch/plugin-api";

/** graphId is the isolation boundary. */
export interface Scope {
  readonly graphId: string;
  readonly subject: string;
  readonly revision: string;
}
export interface Justification {
  readonly id: string;
  readonly fact: unknown;
  readonly validFrom: string;
  readonly revokedAt?: string;
}
export interface SupportChange {
  readonly action: "support" | "revoke";
  readonly justification: Justification;
}
export interface Change {
  readonly kind: string;
  readonly value: unknown;
}
/** A cursor is bound to the issuing graphId, subject and rights revision; reject forged or foreign cursors. */
export interface Query {
  readonly cursor?: string;
  readonly limit?: number;
  /** ISO timestamp selecting the historical support state. */
  readonly asOf?: string;
}
export interface Page {
  readonly items: readonly unknown[];
  readonly cursor?: string;
}
/** Machine-readable result of Graph.apply: rolled_back before COMMIT, committed after confirmation,
 * or unknown when confirmation is lost (must not be treated as rollback or blindly retried). */
export interface ApplyOutcome {
  readonly outcome: "rolled_back" | "committed" | "unknown";
}
export interface Graph {
  /** Before COMMIT is passed to the driver, cancellation rolls back and returns { outcome: "rolled_back" }.
   * Confirmed commit returns { outcome: "committed" }. If confirmation is lost after COMMIT is sent,
   * return { outcome: "unknown" } (not cancelled). */
  apply(scope: Scope, requestId: string, changes: readonly Change[], signal: AbortSignal): Promise<ApplyOutcome>;
  /** An aborted read must not return an unfinished result. */
  read(scope: Scope, query: Query, signal: AbortSignal): Promise<Page>;
}
export const graph: ServiceToken<Graph> = { name: "graph.v1" };
