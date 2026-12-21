import type { ServiceToken } from "@madarch/plugin-api";
export type OperationScope = "app" | "workspace";
export interface Principal {
  readonly id: string;
}
export interface OperationContext {
  readonly principal: Principal;
  readonly workspaceId: string;
  readonly revision: string;
  readonly opaque: unknown;
  readonly signal: AbortSignal;
  /** Discover readable workspace operations under this invocation's current authority. */
  readonly describeWorkspaceReads?: (names: readonly string[]) => readonly OperationDescriptor[];
}
export interface OperationSchema {
  parse(input: unknown): unknown;
}
/** Optional presentation of a read operation. Each collection returns an array or an object containing items. */
interface CollectionPresentation {
  readonly space: string;
  readonly label: string;
  readonly locales?: Readonly<Record<string, Readonly<Record<string, string>>>>;
  readonly columns: readonly string[];
  readonly detail?: {
    readonly operation: string;
    readonly idField: string;
    readonly inputField: string;
    readonly entityField?: string;
    readonly titleField?: string;
    readonly outgoingField?: string;
    readonly incomingField?: string;
  };
  readonly fields?: Readonly<Record<string, string>>;
}
export interface OperationSpec extends OperationMetadata {
  readonly name: string;
  readonly description: string;
  readonly permission: string;
  readonly scope?: OperationScope;
  readonly inputSchema: OperationSchema;
  readonly mode?: "read" | "write";
  readonly handler: (input: unknown, context: OperationContext) => Promise<unknown>;
}
interface OperationMetadata {
  readonly collection?: CollectionPresentation;
  readonly entityKind?: string;
  readonly inputDescription?: string;
  readonly inputExample?: unknown;
}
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
export interface Operations {
  list(): readonly string[];
  describeAll?(): readonly OperationDescriptor[];
  describe(name: string): OperationDescriptor | undefined;
  invoke(name: string, input: unknown, signal?: AbortSignal): Promise<unknown>;
}
export interface OperationRegistry {
  register(provider: OperationProvider, binding: { readonly owner: string; readonly prefix: string }): () => void;
}
export interface RuleAuthority {
  readonly ruleId: string;
  readonly workspaceId: string;
  readonly principalId: string;
}
export interface ScopedOperations {
  invoke(
    authority: RuleAuthority,
    permissions: readonly string[],
    name: string,
    input: unknown,
    signal: AbortSignal,
    onRevoked: () => void,
  ): Promise<unknown>;
}
export const scopedOperations: ServiceToken<ScopedOperations> = { name: "operations.scoped", version: "1.0.0" };
export const operations: ServiceToken<Operations> = { name: "operations", version: "1.0.0" };
export const operationRegistry: ServiceToken<OperationRegistry> = { name: "operations.registry", version: "1.0.0" };
