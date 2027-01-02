import type { AuditRunResult, AuditTarget } from "@madarch/contract-audit";
export { defineOperation, type OperationImplementation, type TypedOperation } from "./typed.ts";
export * from "./authoring-guide.ts";
export { listOperations, operationListSchema } from "./discovery.ts";
export {
  attachCallerValidationIssues,
  isOperationErrorCode,
  isWriteVersionConflict,
  localizeWriteRefusal,
  operationLocale,
  PublicOperationError,
  publicOperationFailure,
  readCallerValidationIssues,
  readOperationErrorCode,
  readOperationValidationIssues,
  readRollbackValidation,
  withRollbackValidation,
  type OperationErrorCode,
  type OperationValidationIssue,
} from "./refusal.ts";
import type { EventPurpose } from "@madarch/contract-event-log";
import type { Audit, SafeJson } from "@madarch/contract-audit";
import type { ServiceToken } from "@madarch/plugin-api";
export type OperationScope = "app" | "workspace";
export type Principal = Readonly<{ id: string; types?: readonly string[] }>;
export type ActorContext = Readonly<{
  principal: Principal;
  audit?: Audit;
}>;
/** The human or client identity recorded on written facts, never the delegated owner id. */
export function operationActor({ principal, audit }: ActorContext): string {
  const actor = audit?.actor;
  if (!actor || actor.kind === "system") return principal.id;
  const name = actor.name.trim();
  return name && name !== actor.kind ? name : actor.id || principal.id;
}
type SchemaRequirement = { target: string | readonly string[]; count: number; targetOwnerRelation?: string };
type SchemaDirectedRelation = { relation?: string | undefined; from: string; to: string };
type SchemaGroundingRelation = {
  readonly relation?: string;
  readonly targets: readonly string[];
  readonly count?: number;
  readonly minCount?: boolean;
  readonly incoming?: boolean;
  readonly parent?: boolean;
  readonly requiredFor?: readonly string[];
  readonly targetContext?: Readonly<Record<string, readonly { target: string }[]>>;
};
export interface EntityWriteDescription {
  readonly operation: string;
  readonly inputSchema: OperationSchema;
  readonly parse?: (input: unknown) => unknown;
}
export interface EntitySchemaMetadata {
  title?: string;
  kind?: string;
  collection?: CollectionPresentation;
  menu?: string;
  idPrefix?: string;
  fieldRules?: Readonly<
    Record<
      string,
      {
        readonly type: string;
        readonly requiredOnCreate?: boolean;
        readonly generatedOnCreate?: boolean;
        readonly internal?: true;
        readonly nullable?: boolean;
        readonly values?: readonly string[];
      }
    >
  >;
  keyEdge?: { target: string; relationType: string; optional?: boolean; requiredForFill?: boolean };
  dag?: EntityDependencies;
  directedRelations?: { outgoing: readonly SchemaDirectedRelation[]; inverse: readonly SchemaDirectedRelation[] };
  structuralGrounding?: true;
  grounding?: {
    publication?: { readonly field?: string; readonly values?: readonly string[] };
    blocks?: readonly { readonly field: string; readonly kind: string; readonly required?: boolean }[];
    requiredRelations?: readonly SchemaGroundingRelation[];
    allowedReferenceTargets?: Readonly<Record<string, readonly string[]>>;
  };
  relations?: {
    exact?: readonly { relation: string; to: string }[];
    managed?: readonly string[];
    keyOnly?: readonly string[];
    in?: readonly string[];
    out?: readonly string[];
    required?: Readonly<Record<string, SchemaRequirement>>;
    endpoints?: Readonly<Record<string, readonly [readonly string[], readonly string[]]>>;
  };
}

export interface OperationContext {
  readonly eventPurpose?: EventPurpose | undefined;
  readonly readEntityList?: (type: string, input: unknown, signal: AbortSignal) => Promise<unknown>;
  readonly visibleEntitySchemas?: () => ReadonlyMap<string, EntitySchemaMetadata>;
  readonly principal: Principal;
  readonly workspaceId: string;
  readonly revision: string;
  readonly opaque: unknown;
  readonly audit?: Audit;
  readonly eventId?: string;
  readonly journalTarget?: (target: AuditTarget) => void;
  readonly journalRun?: (run: AuditRunResult) => void;
  readonly can?: (permission: string) => boolean;
  readonly canPlanEntityWrite?: (type: string, action: EntityWriteAction) => boolean;
  /** Read-only compiled input schemas for the caller's permitted write actions on a type. */
  readonly describeEntityWrites?: (
    type: string,
  ) => Readonly<Partial<Record<EntityWriteAction, EntityWriteDescription>>>;
  /** Resolve a registered write primitive without dispatching a nested operation. */
  readonly inEntityWriteTransaction?: true;
  readonly resolveEntityWrite?: (type: string, action: EntityWriteAction) => EntityWritePrimitive | undefined;
  readonly signal: AbortSignal;
  readonly runPrincipal?: RunPrincipal;
  readonly invoke?: Operations["invoke"];
  readonly scopedInvoke?: Operations["invoke"];
  readonly safeArgsFor?: (name: string, input: unknown) => SafeJson;
  readonly describeWorkspaceReads?: (
    names?: readonly string[],
    kind?: "entity-schema",
    options?: { readonly includeEntitySchemas?: true },
  ) => readonly OperationDescriptor[];
}
export function entityTypesForRead(context: OperationContext): readonly string[] | undefined {
  const types = context.principal.types;
  if (types === undefined) return;
  const schemas = context.visibleEntitySchemas?.();
  return schemas ? [...schemas.keys()] : types;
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
    readonly readyPath?: readonly [string, ...string[]];
    readonly details?: {
      readonly operation: string;
      readonly label: string;
      readonly fields: readonly { readonly label: string; readonly path: readonly [string, ...string[]] }[];
    };
    readonly readyActionLabel?: string;
    readonly loadingHint?: string;
    readonly errorHint?: string;
    readonly action?: { readonly label: string; readonly href: string };
  };
  readonly fields: readonly DispatchField[];
  readonly locales: Readonly<Record<string, Readonly<Record<string, string>>>>;
}
type SchemaType = "object" | "array" | "string" | "integer" | "number" | "boolean";
type Nullable<T extends SchemaType> = readonly [T, "null"] | readonly ["null", T];
type SchemaKeyword =
  | string
  | number
  | boolean
  | null
  | readonly SchemaKeyword[]
  | { readonly [key: string]: SchemaKeyword | undefined };
export type OperationSchema =
  | {
      readonly type: "object" | Nullable<"object">;
      readonly additionalProperties: false;
      readonly [keyword: string]: SchemaKeyword | undefined;
    }
  | {
      readonly type: Exclude<SchemaType, "object"> | "null" | Nullable<Exclude<SchemaType, "object">>;
      readonly [keyword: string]: SchemaKeyword | undefined;
    }
  | {
      readonly anyOf: readonly [OperationSchema, ...OperationSchema[]];
      readonly [keyword: string]: SchemaKeyword | undefined;
    };
export const entityBaseAttributes = {
  id: { en: "Record ID", ru: "ID записи" },
  shortId: { en: "Code", ru: "Код" },
  title: { en: "Title", ru: "Название" },
  summary: { en: "Summary", ru: "Краткое описание" },
  entityType: { en: "Entity type", ru: "Тип сущности" },
  createdAt: { en: "Created at", ru: "Создано" },
  updatedAt: { en: "Updated at", ru: "Изменено" },
  createdBy: { en: "Created by", ru: "Кто создал" },
  updatedBy: { en: "Updated by", ru: "Кто изменил" },
  version: { en: "Version", ru: "Версия" },
  provenance: { en: "Provenance", ru: "Происхождение" },
  evidence: { en: "Evidence", ru: "Подтверждения" },
} as const;
export interface EntityDependency {
  readonly relationType: string;
  readonly role: string;
  readonly targets: readonly string[];
  readonly requiredForFillOnly: boolean;
}
export interface EntityDependencies {
  readonly root: boolean;
  readonly dependencies: readonly EntityDependency[];
}
interface CollectionPresentation {
  readonly space: string;
  readonly label: string;
  readonly locales?: Readonly<Record<string, Readonly<Record<string, string>>>>;
  readonly columns: readonly string[];
  readonly fieldKeys?: readonly string[];
  readonly enumFields?: readonly string[];
  readonly labelListFields?: readonly string[];
  readonly schemaOperation?: string;
  readonly requiredOwner?: string;
  readonly actions?: readonly EntityWriteAction[];
  readonly titleField?: string;
  readonly idPrefix?: string;
  readonly keyField?: string;
  readonly badgeColumns?: readonly string[];
  readonly summaryField?: string;
  readonly detail?: Record<"operation" | "idField" | "inputField", string> &
    Partial<Record<"entityField" | "titleField" | "outgoingField" | "incomingField", string>>;
  readonly fields?: Readonly<Record<string, string>>;
}
export type EntityWriteAction = "create" | "update" | "relation.link" | "relation.unlink" | "confirm";
export type EntityWritePrimitive = Readonly<{
  parse: (input: unknown) => unknown;
  write: OperationSpec["handler"];
}>;
export interface OperationSpec extends OperationMetadata {
  /** Purpose for this operation and nested writes, declared by its owner. */
  readonly eventPurpose?: EventPurpose;
  /** Opt-in to the universal write engine; both surfaces share this primitive. */
  readonly universalWrite?: EntityWriteAction;
  readonly entitySchema?: () => EntitySchemaMetadata;
  readonly internalToWorkspace?: true;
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
  readonly objectRole?: "blocks" | "rows" | "views" | "save-view" | "sources";
  readonly collection?: CollectionPresentation;
  readonly entityKind?: string;
  readonly entityType?: string;
  /** Canonical entity kind when the operation prefix matches its registered entity metadata. */
  readonly registeredEntityKind?: string;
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
  readonly entitySchema?: EntitySchemaMetadata;
  readonly mode?: "read" | "write";
  readonly inputSchema?: OperationSchema;
  readonly dispatch?: OperationDispatch;
  readonly inputFields?: OperationInputFields;
}
export function isEntityCollection(op: OperationDescriptor): boolean {
  return op.collection !== undefined && (op.entityType !== undefined || op.entityKind !== undefined);
}
interface OperationProviderBase {
  readonly owner: string;
  readonly prefix: string;
  readonly operations: readonly OperationSpec[];
}
export type OperationProvider = OperationProviderBase &
  (
    | {
        readonly entityType?: never;
        readonly entitySchema?: never;
      }
    | {
        readonly entityType: string;
        readonly entitySchema: () => EntitySchemaMetadata;
      }
  );
type ClientGrant = Readonly<{
  readonly live?: () => boolean;
  readonly actions?: readonly string[];
  readonly types?: readonly string[];
  readonly principalId?: string;
  readonly grantId?: string | undefined;
  readonly revision?: string;
  readonly workspaceId?: string | null;
  readonly via?: string | undefined;
  readonly name?: string;
  readonly issuedBy?: string;
}>;
export interface Operations {
  forWeb?(grant?: ClientGrant): Operations;
  auditDenied?(name: string): Promise<void>;
  forClient?(grant: ClientGrant): Operations;
  list(): readonly string[];
  describeAll?(): readonly OperationDescriptor[];
  describe(name: string): OperationDescriptor | undefined;
  invoke: (name: string, input: unknown, signal?: AbortSignal) => Promise<unknown>;
}
export interface OperationWriteTransaction {
  run(
    scope: Readonly<{ graphId: string; subject: string; revision: string }>,
    signal: AbortSignal,
    work: () => Promise<void>,
  ): Promise<{ outcome: "committed" | "rolled_back" | "unknown" }>;
}
export const operationWriteTransaction: ServiceToken<OperationWriteTransaction> = {
  name: "operations.write-transaction",
  version: "1.0.0",
  contract: { requiredMethods: ["run"], controls: { run: { 1: "signal", 2: "callback" } } },
};
export interface OperationRegistry {
  register(provider: OperationProvider, binding: { readonly owner: string; readonly prefix: string }): () => void;
}
export type EntityTypeMap = Readonly<{
  readonly known: readonly string[];
  readonly aliases: Readonly<Record<string, string>>;
}>;
function prefixOf(name: string): string | undefined {
  const dot = name.indexOf(".");
  return dot > 0 ? name.slice(0, dot) : undefined;
}
function legacyKinds(descriptors: readonly (OperationDescriptor | undefined)[]) {
  const kinds = new Map<string, Set<string>>();
  for (const descriptor of descriptors) {
    const kind = descriptor?.registeredEntityKind;
    const prefix = descriptor ? prefixOf(descriptor.name) : undefined;
    if (!kind || !prefix) continue;
    const found = kinds.get(prefix);
    if (found) found.add(kind);
    else kinds.set(prefix, new Set([kind]));
  }
  return kinds;
}
function aliasOf(kinds: ReadonlySet<string>): string | undefined {
  return kinds.size === 1 ? [...kinds][0] : undefined;
}
export function entityTypeMap(descriptors: readonly (OperationDescriptor | undefined)[]): EntityTypeMap {
  const known = new Set(
    descriptors.flatMap((descriptor) => (descriptor?.registeredEntityKind ? [descriptor.registeredEntityKind] : [])),
  );
  const entries: [string, string][] = [];
  for (const [legacy, kinds] of legacyKinds(descriptors)) {
    const kind = aliasOf(kinds);
    if (kind && !known.has(legacy) && known.has(kind)) entries.push([legacy, kind]);
  }
  return Object.freeze({
    known: Object.freeze([...known].sort()),
    aliases: Object.freeze(Object.fromEntries(entries)),
  });
}
export function canonicalEntityTypes(values: readonly string[], map: EntityTypeMap): string[] | undefined {
  const result: string[] = [];
  for (const value of values) {
    const canonical = map.known.includes(value) ? value : map.aliases[value];
    if (!canonical || !map.known.includes(canonical)) return undefined;
    if (!result.includes(canonical)) result.push(canonical);
  }
  return result;
}
function inverseAliases(aliases: Readonly<Record<string, string>>): Map<string, string | undefined> {
  const inverse = new Map<string, string | undefined>();
  for (const [legacy, canonical] of Object.entries(aliases)) {
    if (inverse.has(canonical) && inverse.get(canonical) !== legacy) inverse.set(canonical, undefined);
    else if (!inverse.has(canonical)) inverse.set(canonical, legacy);
  }
  return inverse;
}
export function legacyEntityTypes(values: readonly string[], map: EntityTypeMap): string[] | undefined {
  const inverse = inverseAliases(map.aliases);
  const result: string[] = [];
  for (const value of values) {
    const legacy = inverse.get(value);
    if (!legacy) return undefined;
    if (!result.includes(legacy)) result.push(legacy);
  }
  return result;
}
export interface RunPrincipal {
  readonly runId: string;
  readonly workspaceId: string;
  readonly automationId: string;
  readonly principalId: string;
  readonly expiresAt: string;
  readonly allowedOperations: readonly string[];
  readonly writeOperations: readonly string[];
  readonly entityTypes?: readonly string[];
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

const diagnosticErrorCodes = [
  "internal",
  "render_failed",
  "render_output_missing",
  "render_unavailable",
  "render_timeout",
  "preview_source_rejected",
] as const;

export type OperationDiagnosticCode = (typeof diagnosticErrorCodes)[number];

export function isOperationDiagnosticCode(value: unknown): value is OperationDiagnosticCode {
  return diagnosticErrorCodes.some((code) => code === value);
}

export function readOperationDiagnosticCode(error: unknown): OperationDiagnosticCode | undefined {
  const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
  return isOperationDiagnosticCode(code) ? code : undefined;
}

export const operationDiagnosticMessages = {
  render_label_overflow: {
    code: "render_failed",
    message: "Component label does not fit inside its box",
  },
  render_invalid_geometry: {
    code: "render_failed",
    message: "Invalid component geometry in Archify diagram",
  },
  render_invalid_size: {
    code: "render_failed",
    message: "Invalid component size in Archify diagram",
  },
  render_header_capacity: {
    code: "render_failed",
    message: "Header text does not fit inside ERD element",
  },
  render_attribute_capacity: {
    code: "render_failed",
    message: "Attribute text does not fit inside ERD element",
  },
  render_domain_layout: {
    code: "render_failed",
    message: "ERD domain could not be laid out",
  },
  preview_repo_evidence_rejected: {
    code: "preview_source_rejected",
    message: "Repository evidence is not supported by diagram previews",
  },
  render_output_missing: {
    code: "render_output_missing",
    message: "Archify renderer produced no output file",
  },
  render_unavailable: {
    code: "render_unavailable",
    message: "Archify renderer is unavailable",
  },
  preview_invalid_source: {
    code: "preview_source_rejected",
    message: "Archify source must be a valid JSON object",
  },
  preview_source_required: {
    code: "preview_source_rejected",
    message: "Archify source is required",
  },
  render_timeout: {
    code: "render_timeout",
    message: "Archify rendering timed out",
  },
  render_aborted: {
    code: "render_timeout",
    message: "Archify rendering was aborted",
  },
  render_failed: {
    code: "render_failed",
    message: "Archify rendering failed",
  },
} as const satisfies Record<string, { readonly code: OperationDiagnosticCode; readonly message: string }>;

export type OperationDiagnosticId = keyof typeof operationDiagnosticMessages;

export function isOperationDiagnosticId(value: unknown): value is OperationDiagnosticId {
  return typeof value === "string" && Object.hasOwn(operationDiagnosticMessages, value);
}

/** Trusted structured internal failure identified strictly by a closed-set diagnostic ID. */
export class OperationDiagnosticError extends Error {
  readonly code: OperationDiagnosticCode;
  constructor(readonly diagnosticId: OperationDiagnosticId) {
    const entry = isOperationDiagnosticId(diagnosticId) ? operationDiagnosticMessages[diagnosticId] : undefined;
    super(entry?.message ?? "Operation failed");
    this.code = entry?.code ?? "internal";
    this.name = "OperationDiagnosticError";
  }
}
