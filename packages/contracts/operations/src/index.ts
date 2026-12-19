import type { ServiceToken } from "@madarch/plugin-api";

/** Authenticated identity bound by the host, never supplied by request input. */
export interface Principal {
  readonly id: string;
}

/** Opaque host-bound execution context passed from the host into admitted providers. */
export interface OperationContext {
  readonly principal: Principal;
  readonly workspaceId: string;
  readonly revision: string;
  readonly opaque: unknown;
  readonly signal: AbortSignal;
}

/** Input schema validated by the registry before invoking a provider handler. */
export interface OperationSchema {
  parse(input: unknown): unknown;
}

/** Optional presentation of a read operation. Each collection returns an array or an object containing items. */
export interface CollectionPresentation {
  readonly space: string;
  readonly label: string;
  readonly columns: readonly string[];
  readonly detail?: { readonly operation: string; readonly idField: string; readonly inputField: string };
  readonly fields?: Readonly<Record<string, "markdown" | "mermaid" | "links" | "backlinks" | "history" | "provenance">>;
}

/** Single operation contributed by an admitted OperationProvider during generation build. */
export interface OperationSpec {
  readonly name: string;
  readonly description: string;
  readonly permission: string;
  readonly inputSchema: OperationSchema;
  /** Optional safe description of expected input shape for describe() discovery. */
  readonly inputDescription?: string;
  /** Optional safe JSON-serializable example input for list -> describe -> invoke discovery. */
  readonly inputExample?: unknown;
  /**
   * For mode "write", handlers return { outcome: "rolled_back" } after confirmed rollback,
   * { outcome: "committed", value? } after confirmed commit, or { outcome: "unknown" } when
   * commit confirmation is lost. On access loss after the write call, the registry strips
   * extra fields and returns only { outcome }. Any other return (including undefined) does
   * not prove write settlement and still requires post-invoke access check.
   */
  readonly mode?: "read" | "write";
  readonly collection?: CollectionPresentation;
  readonly handler: (input: unknown, context: OperationContext) => Promise<unknown>;
}

/** Public immutable metadata returned by describe(). Never exposes handlers. */
export interface OperationDescriptor {
  readonly name: string;
  readonly owner: string;
  readonly description: string;
  readonly inputDescription?: string;
  readonly inputExample?: unknown;
  readonly collection?: CollectionPresentation;
}

/** Provider contract contributing operations to one immutable registry generation. */
export interface OperationProvider {
  readonly owner: string;
  readonly prefix: string;
  readonly operations: readonly OperationSpec[];
}

/**
 * Client-facing operations registry. Only list, describe and invoke are exposed;
 * clients cannot register actions. list, describe and invoke share one visibility
 * predicate. The host binds principal, workspaceId, permissions, revision and opaque
 * context and notifies synchronously on access changes (revocation, expiry, restoration),
 * cancelling in-flight calls and re-checking access before invoke and before returning
 * results. Write commit semantics and resource-level checks belong to each provider.
 */
export interface Operations {
  list(): readonly string[];
  describe(name: string): OperationDescriptor | undefined;
  invoke(name: string, input: unknown, signal?: AbortSignal): Promise<unknown>;
}

export const operations: ServiceToken<Operations> = { name: "operations.v1" };
