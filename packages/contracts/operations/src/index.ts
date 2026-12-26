import type { Audit, SafeJson } from "@madarch/contract-audit";
import type { ServiceToken } from "@madarch/plugin-api";
export type OperationScope = "app" | "workspace";
export type Principal = Readonly<{ id: string; types?: readonly string[] }>;
export interface OperationContext {
  readonly principal: Principal;
  readonly workspaceId: string;
  readonly revision: string;
  readonly opaque: unknown;
  readonly audit?: Audit;
  readonly eventId?: string;
  readonly can?: (permission: string) => boolean;
  readonly signal: AbortSignal;
  readonly runPrincipal?: RunPrincipal;
  readonly invoke?: Operations["invoke"];
  readonly scopedInvoke?: Operations["invoke"];
  readonly safeArgsFor?: (name: string, input: unknown) => SafeJson;
  readonly describeWorkspaceReads?: (names?: readonly string[]) => readonly OperationDescriptor[];
}
type DispatchChoice = { readonly value: string; readonly label: string };
type DispatchCondition = { readonly path: readonly [string, ...string[]]; readonly contains: string };
export type DispatchField = {
  readonly path: readonly [string, ...string[]];
  readonly label: string;
  readonly when?: DispatchCondition;
} & (
  | { readonly type: "string"; readonly required?: boolean }
  | { readonly type: "number"; readonly min?: number; readonly max?: number }
  | { readonly type: "choice"; readonly options: readonly DispatchChoice[] }
  | {
      readonly type: "choice-list";
      readonly options: readonly DispatchChoice[];
      readonly defaultValue?: readonly string[];
    }
  | { readonly type: "entity-kinds" }
);
export interface OperationDispatch {
  readonly sourceSelection?: {
    readonly operation: string;
    readonly page: string;
    readonly path: readonly [string, ...string[]];
  };
  readonly availability?: {
    readonly operation: string;
    readonly when?: DispatchCondition;
    readonly forward?: readonly (readonly [string, ...string[]])[];
    readonly problemPath: readonly [string, ...string[]];
    readonly hint: string;
    readonly action?: { readonly label: string; readonly href: string };
  };
  readonly fields: readonly DispatchField[];
  readonly locales: Readonly<Record<string, Readonly<Record<string, string>>>>;
}
type SchemaType = "object" | "array" | "string" | "integer" | "number" | "boolean";
type Nullable<T extends SchemaType> = readonly [T, "null"] | readonly ["null", T];
export type OperationSchema =
  | {
      readonly type: "object" | Nullable<"object">;
      readonly additionalProperties: false;
      readonly [keyword: string]: unknown;
    }
  | {
      readonly type: Exclude<SchemaType, "object"> | "null" | Nullable<Exclude<SchemaType, "object">>;
      readonly [keyword: string]: unknown;
    }
  | { readonly anyOf: readonly [OperationSchema, ...OperationSchema[]]; readonly [keyword: string]: unknown };
interface CollectionPresentation {
  readonly space: string;
  readonly label: string;
  readonly locales?: Readonly<Record<string, Readonly<Record<string, string>>>>;
  readonly columns: readonly string[];
  readonly enumFields?: readonly string[];
  readonly schemaOperation?: string;
  readonly requiredOwner?: string;
  readonly titleField?: string;
  readonly idPrefix?: string;
  readonly keyField?: string;
  readonly badgeColumns?: readonly string[];
  readonly summaryField?: string;
  readonly detail?: Record<"operation" | "idField" | "inputField", string> &
    Partial<Record<"entityField" | "titleField" | "outgoingField" | "incomingField", string>>;
  readonly fields?: Readonly<Record<string, string>>;
}
export interface OperationSpec extends OperationMetadata {
  readonly name: string;
  readonly description: string;
  readonly permission: string;
  readonly scope?: OperationScope;
  readonly inputSchema: OperationSchema;
  readonly optionalInput?: true;
  readonly dispatch?: OperationDispatch;
  readonly validate?: (input: unknown) => boolean;
  readonly mode?: "read" | "write";
  readonly handler: (input: unknown, context: OperationContext) => Promise<unknown>;
}
export type OperationLocales = Readonly<Record<string, Readonly<{ readonly title: string }>>>;
interface OperationMetadata {
  readonly objectRole?: "blocks" | "rows" | "views" | "save-view";
  readonly collection?: CollectionPresentation;
  readonly entityKind?: string;
  readonly inputDescription?: string;
  readonly inputExample?: unknown;
  readonly locales?: OperationLocales;
}
export interface OperationInputFields {
  readonly required: readonly string[];
  readonly optional: readonly string[];
  readonly allowed: readonly string[];
  readonly variants?: readonly OperationInputFields[];
}
export interface OperationDescriptor extends OperationMetadata, Pick<OperationSpec, "name" | "description"> {
  readonly owner: string;
  readonly dispatch?: OperationDispatch;
  readonly inputFields?: OperationInputFields;
}
export interface OperationProvider {
  readonly owner: string;
  readonly prefix: string;
  readonly operations: readonly OperationSpec[];
}
type ClientGrant = Readonly<Record<string, unknown>>;
export interface Operations {
  forWeb?(grant?: ClientGrant): Operations;
  auditDenied?(name: string): Promise<void>;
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
  readonly audit?: Pick<Audit, "actor" | "via" | "causedBy">;
}
export interface ScopedOperations {
  safeArgsFor?(name: string, input: unknown): SafeJson;
  invoke(
    authority: RuleAuthority,
    permissions: readonly string[],
    name: string,
    input: unknown,
    signal: AbortSignal,
    onRevoked: () => void,
  ): Promise<unknown>;
}
export const scopedOperations: ServiceToken<ScopedOperations> = {
  name: "operations.scoped",
  version: "1.0.0",
  contract: { requiredMethods: ["invoke"], controls: { invoke: { 4: "signal", 5: "callback" } } },
};
export const operations: ServiceToken<Operations> = {
  name: "operations",
  version: "1.0.0",
  contract: {
    requiredMethods: ["list", "describe", "invoke"],
    facades: ["forClient", "forWeb"],
    controls: {
      forClient: { 0: "client-grant" },
      forWeb: { 0: "client-grant" },
      invoke: { 2: "signal" },
      "forClient().invoke": { 2: "signal" },
      "forWeb().invoke": { 2: "signal" },
    },
  },
};
export const operationRegistry: ServiceToken<OperationRegistry> = {
  name: "operations.registry",
  version: "1.0.0",
  contract: { requiredMethods: ["register"], controls: { register: { 0: "operation-provider" } } },
};

const publicErrorCodes = [
  "validation",
  "source_absolute_path_required",
  "source_git_url_invalid",
  "access_denied",
  "source_root_not_allowed",
  "source_location_unavailable",
  "source_git_root_required",
  "source_git_host_not_allowed",
] as const;

export type OperationErrorCode = (typeof publicErrorCodes)[number];

export function isOperationErrorCode(value: unknown): value is OperationErrorCode {
  return publicErrorCodes.some((code) => code === value);
}

export function readOperationErrorCode(error: unknown): OperationErrorCode | undefined {
  const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
  return isOperationErrorCode(code) ? code : undefined;
}
export interface OperationValidationIssue {
  readonly path: string;
  readonly code: string;
  readonly expected?: string;
  readonly received?: string;
  readonly message: string;
  readonly fix: string;
}
const MAX_VALIDATION_ISSUES = 20;
const MAX_ISSUE_TEXT = 240;
function safeIssueText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.slice(0, MAX_ISSUE_TEXT) : undefined;
}
function optionalIssueFields(raw: Record<string, unknown>): Pick<OperationValidationIssue, "expected" | "received"> {
  const expected = safeIssueText(raw.expected);
  const received = safeIssueText(raw.received);
  const result: { expected?: string; received?: string } = {};
  if (expected) result.expected = expected;
  if (received) result.received = received;
  return result;
}
function readIssue(value: unknown): OperationValidationIssue | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  const [path, code, message, fix] = [raw.path, raw.code, raw.message, raw.fix].map(safeIssueText);
  if (!path || !code || !message || !fix) return undefined;
  return { path, code, message, fix, ...optionalIssueFields(raw) };
}
export function readOperationValidationIssues(error: unknown): readonly OperationValidationIssue[] | undefined {
  if (!error || typeof error !== "object" || !("issues" in error)) return undefined;
  const raw = (error as { issues?: unknown }).issues;
  if (!Array.isArray(raw)) return undefined;
  const issues = raw
    .slice(0, MAX_VALIDATION_ISSUES)
    .map(readIssue)
    .filter((issue): issue is OperationValidationIssue => issue !== undefined);
  return issues.length ? Object.freeze(issues.map((issue) => Object.freeze(issue))) : undefined;
}

/** Only a fixed code and safe validation diagnostics cross the public operation boundary. */
export class PublicOperationError extends Error {
  readonly issues?: readonly OperationValidationIssue[];
  constructor(
    readonly code: OperationErrorCode,
    message: string = code,
    issues?: readonly OperationValidationIssue[],
  ) {
    super(message);
    const safe = readOperationValidationIssues({ issues });
    if (safe) this.issues = safe;
  }
}
