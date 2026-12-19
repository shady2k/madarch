import type { ServiceToken } from "@madarch/plugin-api";

/** graphId is the isolation boundary. */
export interface Scope {
  readonly graphId: string;
  readonly subject: string;
  readonly revision: string;
}
export interface Change {
  readonly kind: string;
  readonly value: unknown;
}
/** A cursor is valid only within the graphId and scope that issued it. */
export interface Query {
  readonly cursor?: string;
  readonly limit?: number;
}
export interface Page {
  readonly items: readonly unknown[];
  readonly cursor?: string;
}
export interface Graph {
  /** Implementations must honor AbortSignal before commit: aborted writes must not commit. */
  apply(scope: Scope, requestId: string, changes: readonly Change[], signal: AbortSignal): Promise<void>;
  /** An aborted read must not return an unfinished result. */
  read(scope: Scope, query: Query, signal: AbortSignal): Promise<Page>;
}
export const graph: ServiceToken<Graph> = { name: "graph.v1" };
