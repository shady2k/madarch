import type { ServiceToken } from "@madarch/plugin-api";
export type OperationScope = "app" | "workspace";
export type Principal = Readonly<{ id: string }>;
export interface OperationContext {
  readonly principal: Principal;
  readonly workspaceId: string;
  readonly revision: string;
  readonly opaque: unknown;
  readonly signal: AbortSignal;
  readonly runPrincipal?: RunPrincipal;
  readonly invoke?: Operations["invoke"];
  readonly scopedInvoke?: Operations["invoke"];
  readonly describeWorkspaceReads?: (names: readonly string[]) => readonly OperationDescriptor[];
  readonly allowedTypes?: readonly string[];
}
export type OperationSchema = { parse(input: unknown): unknown };
type CollectionPresentation = {
  readonly space: string;
  readonly label: string;
  readonly locales?: Readonly<Record<string, Readonly<Record<string, string>>>>;
  readonly columns: readonly string[];
  readonly schemaOperation?: string;
  readonly detail?: Record<"operation" | "idField" | "inputField", string> &
    Partial<Record<"entityField" | "titleField" | "outgoingField" | "incomingField", string>>;
  readonly fields?: Readonly<Record<string, string>>;
} & Readonly<{ titleField?: string; idPrefix?: string; summaryField?: string }>;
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
  readonly objectRole?: "blocks" | "rows" | "views" | "save-view";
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
type ClientGrant = Readonly<{ principalId: string; grantId: string; workspaceId: string | null }> &
  Readonly<{ revision: string; actions: readonly string[]; types: readonly string[]; live: () => boolean }>;
export interface Operations {
  forClient?(grant: ClientGrant): Operations;
  list(): readonly string[];
  describeAll?(): readonly OperationDescriptor[];
  describe(name: string): OperationDescriptor | undefined;
  invoke: (name: string, input: unknown, signal?: AbortSignal) => Promise<unknown>;
}
export interface OperationRegistry {
  register(provider: OperationProvider, binding: { readonly owner: string; readonly prefix: string }): () => void;
}
export interface RunPrincipal {
  readonly runId: string;
  readonly workspaceId: string;
  readonly automationId: string;
  readonly principalId: string;
  readonly expiresAt: string;
  readonly allowedOperations: readonly string[];
  readonly writeOperations: readonly string[];
}
export interface RuleAuthority extends Pick<RunPrincipal, "workspaceId" | "principalId" | "runId"> {
  readonly ruleId: string;
  readonly runPrincipal: RunPrincipal;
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
