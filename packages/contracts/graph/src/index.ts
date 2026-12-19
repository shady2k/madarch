import type { ServiceToken } from "@madarch/plugin-api";

export interface Scope {
  readonly graphId: string;
  readonly subject: string;
  readonly revision: string;
}
export interface Change {
  readonly kind: string;
  readonly value: unknown;
}
export interface Query {
  readonly cursor?: string;
  readonly limit?: number;
}
export interface Page {
  readonly items: readonly unknown[];
  readonly cursor?: string;
}
export interface Graph {
  /** Implementations must honor cancellation before committing any changes. */
  apply(scope: Scope, requestId: string, changes: readonly Change[], signal: AbortSignal): Promise<void>;
  /** An aborted read must not return a result. */
  read(scope: Scope, query: Query, signal: AbortSignal): Promise<Page>;
}
export const graph: ServiceToken<Graph> = { name: "graph.v1" };
