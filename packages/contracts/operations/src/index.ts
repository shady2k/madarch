import type { ServiceToken } from "@madarch/plugin-api";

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

export interface OperationSchema {
  parse(input: unknown): unknown;
}

/** Optional presentation of a read operation. Each collection returns an array or an object containing items. */
export interface CollectionPresentation {
  readonly space: string;
  readonly label: string;
  readonly columns: readonly string[];
  readonly detail?: {
    readonly operation: string;
    readonly idField: string;
    readonly inputField: string;
    /** Detail results are records or envelopes containing the entity at this key. */
    readonly entityField?: string;
    readonly titleField?: string;
    /** Keys in the detail result for outgoing and incoming relation references. */
    readonly outgoingField?: string;
    readonly incomingField?: string;
  };
  /** Entity field names mapped to explicit renderer format identifiers. */
  readonly fields?: Readonly<Record<string, string>>;
}

/** Single operation contributed by an admitted OperationProvider during generation build. */
export interface OperationSpec extends OperationMetadata {
  readonly name: string;
  readonly description: string;
  readonly permission: string;
  readonly inputSchema: OperationSchema;
  /**
   * For mode "write", handlers return { outcome: "rolled_back" } after confirmed rollback,
   * { outcome: "committed", value? } after confirmed commit, or { outcome: "unknown" } when
   * commit confirmation is lost. On access loss after the write call, the registry strips
   * extra fields and returns only { outcome }. Any other return (including undefined) does
   * not prove write settlement and still requires post-invoke access check.
   */
  readonly mode?: "read" | "write";
  readonly handler: (input: unknown, context: OperationContext) => Promise<unknown>;
}

interface OperationMetadata {
  readonly collection?: CollectionPresentation;
  readonly inputDescription?: string;
  /** Safe JSON-serializable example for list → describe → invoke discovery. */
  readonly inputExample?: unknown;
}

/** Public immutable metadata returned by describe(). Never exposes handlers. */
export interface OperationDescriptor extends OperationMetadata {
  readonly name: string;
  readonly owner: string;
  readonly description: string;
}

export interface OperationProvider {
  readonly owner: string;
  readonly prefix: string;
  readonly operations: readonly OperationSpec[];
}

/**
 * Client-facing operations registry. Only list, describe and invoke are exposed;
 * clients cannot register actions. All methods share the same host-bound visibility
 * predicate. Access changes cancel pending calls and access is checked before invocation
 * and before returning data. Providers own write settlement and resource-level checks.
 */
export interface Operations {
  list(): readonly string[];
  describe(name: string): OperationDescriptor | undefined;
  invoke(name: string, input: unknown, signal?: AbortSignal): Promise<unknown>;
}

export const operations: ServiceToken<Operations> = { name: "operations.v1" };
