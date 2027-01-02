import { normalizeEntityRelations, type ExactRelation } from "./entity-relations.ts";
import { describeCatalogSources, type CatalogSourceId } from "./catalog-sources.ts";
import {
  authoringGuideBytes,
  readAuthoringGuide,
  MAX_AUTHORING_GUIDE_BYTES,
  type AuthoringGuide,
  entityBaseAttributes,
  type EntityDependencies,
  type EntityDependency,
} from "@madarch/contract-operations";
import { isJsonValue, type JsonValue, type ObjectBodyField, type ObjectPresentation } from "@madarch/contract-object";
import { structuralWriteEvidence } from "@madarch/contract-graph/operations";
import { z } from "zod";
import { resolvePresentation } from "./body-fields.ts";
import { checkGroundingPolicy, type GroundingPolicy } from "./grounding.ts";
import { isRecord, type RecordData } from "./graph.ts";
type FieldType = keyof typeof types;
interface Field {
  readonly recordReferences?: Readonly<Record<string, string>>;
  readonly sourceFile?: "single" | "comma-list";
  readonly type: FieldType;
  readonly translatable?: true;
  readonly technical?: true;
  readonly internal?: true;
  readonly nullable?: boolean;
  readonly values?: readonly string[];
  readonly recordFields?: Readonly<Record<string, Field>>;
}
export interface KeyEdge {
  readonly role: string;
  readonly relationType: string;
  readonly legacyRelationTypes?: readonly string[];
  readonly side: "from" | "to";
  readonly target: string;
  readonly optional?: boolean;
  readonly requiredForFill?: true;
  readonly linkable?: true;
}
export interface RelationEndpointValueRule {
  readonly from?: Readonly<Record<string, readonly string[]>>;
  readonly to?: Readonly<Record<string, readonly string[]>>;
}
interface RequiredRelation {
  readonly target: string | readonly string[];
  readonly count: number;
  readonly targetOwnerRelation?: string;
}
type RelationEndpoint = readonly [readonly string[], readonly string[]];
export interface RelationRules {
  readonly exact?: readonly ExactRelation[];
  /** Relation IDs whose instance links must remain acyclic. */
  readonly acyclic?: readonly string[];
  readonly out: readonly string[];
  readonly in: readonly string[];
  /** Outgoing relations written as a complete set by create/upsert. */
  readonly required?: Readonly<Record<string, RequiredRelation>>;
  /** Readable from the inverse endpoint, managed by the owning entity. */
  /** Outgoing relation types that carry a caller-supplied order. */
  readonly ordered?: readonly string[];
  readonly managed?: readonly string[];
  readonly keyOnly?: readonly string[];
  readonly legacyIds?: readonly string[];
  readonly endpoints?: Readonly<Record<string, RelationEndpoint>>;
  readonly endpointValues?: Readonly<Record<string, RelationEndpointValueRule>>;
}
type Collection = NonNullable<import("@madarch/contract-operations").OperationDescriptor["collection"]>;
export interface StatusSnapshotRule {
  /** Field holding the lifecycle status value. */
  readonly statusField: string;
  /** Status values that require the snapshot fields to be present and non-empty. */
  readonly requireOn: readonly string[];
  /** Fields that must be present and non-empty when status is in `requireOn`. */
  readonly requiredFields: readonly string[];
  /** Status values in which all non-status entity fields are immutable. */
  readonly immutableIn: readonly string[];
  /** Allowed status transitions from an immutable status. */
  readonly allowTransitions?: Readonly<Record<string, readonly string[]>>;
}
export interface EntitySchema extends Pick<Collection, "locales" | "summaryField" | "idPrefix" | "labelListFields"> {
  readonly prefix: string;
  /** Service configuration, not a claim about the workspace domain. */
  readonly systemConfig?: true;
  readonly catalogId: string;
  readonly sources?: readonly CatalogSourceId[];
  readonly kind: string;
  readonly title: string;
  readonly menu: string;
  readonly titleField: string;
  readonly listColumns?: Collection["columns"];
  readonly fields: Readonly<Record<string, Field>>;
  readonly authoringGuide?: AuthoringGuide;
  readonly key: readonly string[];
  readonly legacyUnscopedId?: true;
  readonly unscopedKey?: true;
  readonly idempotentCreate?: true;
  readonly legacyKey?: readonly string[];
  readonly dag?: "root" | "dependencies";
  readonly statusSnapshot?: StatusSnapshotRule;
  readonly keyEdge?: KeyEdge;
  readonly pathProjection?: { readonly path: string; readonly measures?: readonly string[] };
  readonly relations: RelationRules;
  readonly stampsRelationEvidence?: true;
  readonly presentation?: Omit<ObjectPresentation, "bodyFields"> & Pick<Partial<ObjectPresentation>, "bodyFields">;
  readonly structuralGrounding?: true;
  readonly grounding?: GroundingPolicy;
  readonly template?: { readonly format: "markdown"; readonly source: string };
}
const nonEmptyText = z.string().min(1);
const safeInteger = z.number().int();
const recordShape = z.custom<RecordData>(isRecord);
const recordList = z.array(recordShape);
const types = {
  text: z.string(),
  path: nonEmptyText,
  timestamp: z.string().refine((value) => Number.isFinite(Date.parse(value))),
  "git-remote": nonEmptyText,
  "value-set-value": nonEmptyText,
  integer: safeInteger,
  bigint: z.union([safeInteger, z.string().regex(/^-?\d+$/)]),
  boolean: z.boolean(),
  "record-list": recordList,
  "text-list": z.array(z.string()),
};
export const record = (v: Parameters<typeof recordShape.safeParse>[0]): RecordData => {
  const parsed = recordShape.safeParse(v);
  if (!parsed.success) throw new Error("Expected object");
  return parsed.data;
};
const nonBlankText = z.string().refine((value) => value.trim().length > 0);
export const string = (v: Parameters<typeof nonBlankText.safeParse>[0]): string => {
  const parsed = nonBlankText.safeParse(v);
  if (!parsed.success) throw new Error("Expected string");
  return parsed.data;
};
const optionalOwnerId = nonBlankText.optional();
export function parseOwner(s: Pick<EntitySchema, "keyEdge">, input: Parameters<typeof optionalOwnerId.safeParse>[0]) {
  const parsed = optionalOwnerId.safeParse(input);
  if (input !== undefined && !s.keyEdge) throw new Error("Unexpected ownerId");
  if (!parsed.success) throw new Error("Expected string");
  return parsed.data;
}
const optionalInteger = z.number().int().optional();
export function integer(
  v: Parameters<typeof optionalInteger.safeParse>[0],
  fb: number,
  min: number,
  max: number,
  label = "pagination",
): number {
  const parsed = optionalInteger.safeParse(v);
  if (!parsed.success || (parsed.data !== undefined && (parsed.data < min || parsed.data > max)))
    throw new Error(`Invalid ${label}`);
  return parsed.data ?? fb;
}
const evidenceAnchor = z.object({
  source: nonBlankText,
  path: nonBlankText,
  commitSha: nonBlankText,
  digest: nonBlankText,
  verifiedAt: nonBlankText,
  lineStart: z.number().int(),
  lineEnd: z.number().int(),
});
const evidenceRecord = z.union([
  structuralWriteEvidence,
  evidenceAnchor.catchall(z.custom<JsonValue>((value) => isJsonValue(value)).optional()),
]);
type Evidence = string | z.infer<typeof evidenceRecord>;
export const parseEvidence = (v: Parameters<typeof evidenceRecord.safeParse>[0]): Evidence => {
  if (typeof v === "string") return string(v);
  const parsed = evidenceRecord.safeParse(v);
  if (!parsed.success) throw new Error("Invalid evidence");
  return structuredClone(parsed.data);
};
const fillMode = z.enum(["deterministic", "agent"]);
function parseProvenanceScalar(
  key: string,
  schema: typeof types.timestamp | typeof fillMode,
  raw: Parameters<typeof fillMode.safeParse>[0],
): string {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new Error(`Invalid ${key}`);
  return parsed.data;
}
const provenanceReaders = {
  evidence: parseEvidence,
  validFrom: (raw) => parseProvenanceScalar("validFrom", types.timestamp, raw),
  verifiedAt: (raw) => parseProvenanceScalar("verifiedAt", types.timestamp, raw),
  commitSha: string,
  producerId: string,
  fillMode: (raw) => parseProvenanceScalar("fillMode", fillMode, raw),
} satisfies Record<string, (value: Parameters<typeof evidenceRecord.safeParse>[0]) => Evidence>;
type ProvenanceKey = keyof typeof provenanceReaders;
type Provenance = Readonly<Partial<Record<ProvenanceKey, Evidence>>>;
const isProvenanceKey = (key: string): key is ProvenanceKey => Object.hasOwn(provenanceReaders, key);
export function splitProvenance(
  input: RecordData,
  s?: Pick<EntitySchema, "fields">,
): { fields: RecordData; prov: Provenance } {
  const fields: { -readonly [Key in keyof RecordData]: RecordData[Key] } = {};
  const prov: Partial<Record<ProvenanceKey, Evidence>> = {};
  for (const [k, v] of Object.entries(input)) {
    if (isProvenanceKey(k) && !(s && Object.hasOwn(s.fields, k))) prov[k] = provenanceReaders[k](v);
    else fields[k] = v;
  }
  return { fields, prov };
}
const NORM_EV = ["source", "path", "lineStart", "lineEnd", "commitSha", "digest"] as const;
const comparableField = (row: RecordData, field: string): string | undefined => {
  const value = row[field];
  const anchor = isRecord(value) ? evidenceAnchor.safeParse(value).data : undefined;
  const structural = structuralWriteEvidence.safeParse(value);
  if (structural.success) return JSON.stringify(structural.data);
  return JSON.stringify(anchor ? NORM_EV.map((k) => anchor[k]) : (value ?? null));
};
export const sameProps = (a: RecordData, b: RecordData, ks: readonly string[]) =>
  ks.every((k) => k === "validFrom" || k === "verifiedAt" || comparableField(a, k) === comparableField(b, k));
type RawField = Parameters<typeof recordList.safeParse>[0];
function validRecordFields(row: RecordData, fields: Readonly<Record<string, Field>>): boolean {
  return (
    Object.keys(row).every((key) => Object.hasOwn(fields, key)) &&
    Object.entries(fields).every(([key, field]) =>
      row[key] === undefined ? field.nullable === true : validVal(field, row[key]),
    )
  );
}
function validVal(f: Field, v: RawField): boolean {
  if (v === null) return f.nullable === true;
  if (f.values && (typeof v !== "string" || !f.values.includes(v))) return false;
  const { recordFields } = f;
  if (!types[f.type].safeParse(v).success) return false;
  return !recordFields || validRecordList(v, recordFields);
}
function validRecordList(v: RawField, fields: Readonly<Record<string, Field>>): boolean {
  const parsed = recordList.safeParse(v);
  return parsed.success && parsed.data.every((row) => validRecordFields(row, fields));
}
function requireFields({ fields: rules, key, idPrefix }: EntitySchema, fields: RecordData): RecordData {
  const missing = Object.keys(rules).find(
    (n) => !rules[n]?.nullable && !(n === "identifier" && idPrefix !== undefined) && !Object.hasOwn(fields, n),
  );
  if (missing !== undefined) throw new Error(`Missing field: ${missing}`);
  for (const n of key) string(fields[n]);
  return fields;
}
export function validateField(s: EntitySchema, n: string, v: RawField): void {
  const f = Object.hasOwn(s.fields, n) ? s.fields[n] : undefined;
  if (!f || !validVal(f, v)) throw new Error(`Invalid field: ${n}`);
}
export function validateFields(s: EntitySchema, fields: RecordData, patch: boolean): RecordData {
  for (const [n, v] of Object.entries(fields)) {
    validateField(s, n, v);
    if (patch && s.key.includes(n)) throw new Error(`Immutable key: ${n}`);
  }
  return patch ? fields : requireFields(s, fields);
}
const SYSTEM = "id entityType version createdAt updatedAt createdBy updatedBy";
const RESERVED = new Set(
  `${SYSTEM} requestId ownerId ownerEvidence requiredRelations evidence validFrom producerId fillMode`.split(" "),
);
const relationNames = z.array(nonBlankText);
const nonEmptyRelationNames = relationNames.min(1);
const endpointPair = z.tuple([nonEmptyRelationNames, nonEmptyRelationNames]);
const allowedEnum = (f: Field) => !f.values || (f.values.length > 0 && f.type === "value-set-value");
function checkField(n: string, f: Field, keys: readonly string[]): void {
  const allowedTranslation = !f.translatable || (f.type === "text" && !keys.includes(n));
  if (RESERVED.has(n) || !Object.hasOwn(types, f.type) || !allowedEnum(f) || !allowedTranslation)
    throw new Error(`Invalid field: ${n}`);
}
function checkValueRule(raw: RelationEndpointValueRule["from"], label: string): void {
  if (raw === undefined) return;
  for (const [field, vals] of Object.entries(record(raw)))
    if (!field.trim() || !nonEmptyRelationNames.safeParse(vals).success)
      throw new Error(`Invalid endpointValues: ${label}.${field}`);
}
function checkEndpointValues(ev: RelationRules["endpointValues"]): void {
  if (ev === undefined) return;
  record(ev);
  for (const [k, rule] of Object.entries(ev)) {
    record(rule);
    if (!k.trim()) throw new Error(`Invalid endpointValues: ${k}`);
    checkValueRule(rule.from, `${k}.from`);
    checkValueRule(rule.to, `${k}.to`);
  }
}
function checkOrderedRelations(r: RelationRules): void {
  const required = r.required ?? {};
  if (!(r.ordered ?? []).every((type) => r.out.includes(type) && !Object.hasOwn(required, type)))
    throw new Error("Invalid ordered relations");
}
function checkAcyclicRelations(r: RelationRules): void {
  if (r.acyclic?.some((type) => !r.out.includes(type))) throw new Error("Invalid acyclic relation");
}
function checkEndpoints(endpoints: RelationRules["endpoints"]): void {
  if (endpoints === undefined) return;
  record(endpoints);
  for (const [key, pair] of Object.entries(endpoints))
    if (!key.trim() || !endpointPair.safeParse(pair).success) throw new Error(`Invalid endpoint: ${key}`);
}
function checkRelations(r: RelationRules): void {
  if (
    ![r.out, r.in, r.keyOnly ?? [], r.legacyIds ?? [], r.managed ?? []].every(
      (list) => relationNames.safeParse(list).success,
    )
  )
    throw new Error("Invalid relations");
  checkOrderedRelations(r);
  checkAcyclicRelations(r);
  checkEndpoints(r.endpoints);
  checkEndpointValues(r.endpointValues);
}
function checkLegacyKey(lk: EntitySchema["legacyKey"], keyEdge: KeyEdge | undefined): void {
  if (lk !== undefined && (!lk.length || new Set(lk).size !== lk.length || keyEdge))
    throw new Error("Invalid legacyKey");
}
function checkKeyFields({ legacyKey: lk, keyEdge, unscopedKey, pathProjection, fields }: EntitySchema): void {
  checkLegacyKey(lk, keyEdge);
  if (keyEdge?.linkable && (!keyEdge.optional || !unscopedKey))
    throw new Error("Only optional unscoped keyEdge can be linkable");
  if (pathProjection && fields[string(pathProjection.path)]?.type !== "path") throw new Error("Invalid path field");
}
const validOwnerRule = (key: KeyEdge | undefined, relation: string | undefined) =>
  relation === undefined || Boolean(key && !key.optional && relation.trim());
const validRequiredType = (s: EntitySchema, type: string) =>
  s.relations.out.includes(type) && s.keyEdge?.relationType !== type && !s.relations.keyOnly?.includes(type);
const validRequiredTarget = (target: RequiredRelation["target"]): boolean =>
  typeof target === "string"
    ? nonBlankText.safeParse(target).success
    : nonEmptyRelationNames.safeParse(target).success && new Set(target).size === target.length;
function checkRequired(s: EntitySchema) {
  for (const [type, rule] of Object.entries(s.relations.required ?? {})) {
    if (
      !validRequiredType(s, type) ||
      !validRequiredTarget(rule.target) ||
      !Number.isSafeInteger(rule.count) ||
      rule.count < 1 ||
      !validOwnerRule(s.keyEdge, rule.targetOwnerRelation)
    )
      throw new Error(`Invalid required relation: ${type}`);
  }
}
function checkIdPrefix(s: EntitySchema): void {
  if (s.idPrefix === undefined) return;
  if (!/^[A-Z][A-Z0-9]*$/.test(s.idPrefix)) throw new Error(`Invalid idPrefix: ${s.idPrefix}`);
  if (s.fields.identifier?.type !== "text") throw new Error("idPrefix requires a text identifier field");
}
const hasSnapshotValue = (row: RecordData, field: string): boolean => {
  const value = row[field];
  if (value === null || value === undefined) return false;
  if (typeof value === "string") return value.trim().length > 0;
  if (Array.isArray(value)) return value.length > 0 && value.every((item) => typeof item === "string" && item.trim());
  return true;
};
function assertSnapshotTransition(prefix: string, rule: StatusSnapshotRule, from: string, next: RecordData): void {
  const to = next[rule.statusField];
  if (to === from) return;
  const allowed = rule.allowTransitions?.[from] ?? [];
  if (typeof to !== "string" || !allowed.includes(to)) {
    throw new Error(`Immutable ${prefix} snapshot in status "${from}" cannot transition to "${String(to)}"`);
  }
}
function assertSnapshotFieldsUnchanged(s: EntitySchema, statusField: string, cur: RecordData, next: RecordData): void {
  const from = String(cur[statusField]);
  for (const field of Object.keys(s.fields)) {
    if (field !== statusField && comparableField(cur, field) !== comparableField(next, field)) {
      throw new Error(`Immutable ${s.prefix} snapshot in status "${from}" cannot modify field "${field}"`);
    }
  }
}
function assertSnapshotRequired(rule: StatusSnapshotRule, next: RecordData): void {
  const status = next[rule.statusField];
  if (typeof status !== "string" || !rule.requireOn.includes(status)) return;
  for (const field of rule.requiredFields) {
    if (!hasSnapshotValue(next, field)) throw new Error(`Status "${status}" requires non-empty field "${field}"`);
  }
}
export function checkStatusSnapshot(s: EntitySchema, next: RecordData, cur?: RecordData): void {
  const rule = s.statusSnapshot;
  if (!rule) return;
  const curStatus = cur?.[rule.statusField];
  if (cur && typeof curStatus === "string" && rule.immutableIn.includes(curStatus)) {
    assertSnapshotTransition(s.prefix, rule, curStatus, next);
    assertSnapshotFieldsUnchanged(s, rule.statusField, cur, next);
  }
  assertSnapshotRequired(rule, next);
}
function checkTransitions(allowed: ReadonlySet<string>, transitions: StatusSnapshotRule["allowTransitions"]): void {
  for (const [from, tos] of Object.entries(transitions ?? {})) {
    if (!allowed.has(from) || !tos.every((to) => allowed.has(to))) {
      throw new Error(`Invalid statusSnapshot transition from: ${from}`);
    }
  }
}
function checkStatusSnapshotRule(s: EntitySchema): void {
  const rule = s.statusSnapshot;
  if (!rule) return;
  const values = s.fields[rule.statusField]?.values;
  if (!values?.length) throw new Error(`Invalid statusSnapshot statusField: ${rule.statusField}`);
  const allowed = new Set(values);
  if (![...rule.requireOn, ...rule.immutableIn].every((v) => allowed.has(v))) {
    throw new Error("Invalid statusSnapshot status value");
  }
  for (const field of rule.requiredFields) {
    if (!Object.hasOwn(s.fields, field)) throw new Error(`Invalid statusSnapshot requiredField: ${field}`);
  }
  checkTransitions(allowed, rule.allowTransitions);
}
function isAuthoringGuidePath(s: EntitySchema, path: string): boolean {
  const [root, ...rest] = path.split(".");
  if (!root) return false;
  const list = root.endsWith("[]");
  const name = list ? root.slice(0, -2) : root;
  if (!Object.hasOwn(s.fields, name)) return false;
  if (list) return rest.length === 1 && rest[0] === "label" && hasLabelList(s, name);
  return hasNestedField(s.fields[name], rest);
}

function hasLabelList(s: EntitySchema, name: string): boolean {
  // These presentation formats describe JSON lists encoded in text fields.
  const body = s.presentation?.["bodyFields"];
  return (
    Array.isArray(body) &&
    body.some(
      (entry: ObjectBodyField) =>
        isRecord(entry) &&
        entry["field"] === name &&
        (entry["format"] === "step-list" || entry["format"] === "label-list"),
    )
  );
}

function hasNestedField(field: Field | undefined, rest: readonly string[]): boolean {
  for (const part of rest) {
    if (!field?.recordFields || !Object.hasOwn(field.recordFields, part)) return false;
    field = field.recordFields[part];
  }
  return true;
}

function checkAuthoringGuide(s: EntitySchema): void {
  if (s.authoringGuide === undefined) return;
  const guide = readAuthoringGuide(s.authoringGuide);
  if (!guide || authoringGuideBytes(s.authoringGuide) > MAX_AUTHORING_GUIDE_BYTES)
    throw new Error("Invalid authoringGuide: expected bounded English and Russian text");
  const paths = Object.keys(guide.locales.en.hints);
  const ru = guide.locales.ru.hints;
  if (
    Object.keys(ru).length !== paths.length ||
    paths.some((path) => !Object.hasOwn(ru, path) || !isAuthoringGuidePath(s, path))
  )
    throw new Error("Invalid authoringGuide field paths");
}

export function validateSchema(s: EntitySchema): EntitySchema {
  if (![s.key.length, /^[a-z][a-z0-9-]*$/.test(s.prefix), new Set(s.key).size === s.key.length].every(Boolean))
    throw new Error("Invalid entity");
  checkIdPrefix(s);
  checkKeyFields(s);
  const keys = [...s.key, ...(s.legacyKey ?? [])];
  for (const f of [...keys, s.titleField, s.summaryField ?? s.titleField, ...(s.listColumns ?? [])])
    if (!Object.hasOwn(s.fields, f)) throw new Error(`Undeclared field: ${f}`);
  for (const [n, f] of Object.entries(s.fields)) checkField(n, f, keys);
  checkAuthoringGuide(s);
  checkGroundingPolicy(s);
  checkStatusSnapshotRule(s);
  checkRelations(s.relations);
  checkRequired(s);
  return s;
}
const MAX_FALLBACK_TITLE = 80;
export function shortenTitle(text: string, max = MAX_FALLBACK_TITLE): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.5 ? cut.slice(0, space) : cut).trimEnd()}…`;
}
function bodyFieldNames(s: EntitySchema): readonly string[] {
  const raw: unknown = s.presentation?.bodyFields;
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry: unknown) =>
    isRecord(entry) && typeof entry["field"] === "string" ? [entry["field"]] : [],
  );
}
function fallbackTitle(s: EntitySchema, fields: RecordData): string | undefined {
  const keys = [...bodyFieldNames(s), ...(s.summaryField ? [s.summaryField] : []), ...s.key];
  const hit = keys.map((key) => fields[key]).find((value) => typeof value === "string" && value.trim());
  return typeof hit === "string" ? shortenTitle(hit) : undefined;
}
const normalizeTitleText = (text: string): string => text.replace(/\s+/g, " ").trim();
function isLegacyMirroredTitle(s: EntitySchema, cur: RecordData, prevTitle: string): boolean {
  const normalized = normalizeTitleText(prevTitle);
  return bodyFieldNames(s).some((field) => {
    const val = cur[field];
    return typeof val === "string" && normalizeTitleText(val) === normalized;
  });
}
const nonEmptyString = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value : null);
export function nextStoredTitle(
  s: EntitySchema,
  merged: RecordData,
  incoming: RecordData,
  cur?: RecordData,
): string | null {
  if (!s.fields[s.titleField]?.nullable) return string(merged[s.titleField]);
  if (Object.hasOwn(incoming, s.titleField)) return nonEmptyString(incoming[s.titleField]);
  return cur ? nonEmptyString(cur[s.titleField]) : null;
}
export function resolveEntityTitle(s: EntitySchema, fields: RecordData): string {
  const direct = nonEmptyString(fields[s.titleField]);
  const nullable = s.fields[s.titleField]?.nullable === true;
  if (direct) return nullable && isLegacyMirroredTitle(s, fields, direct) ? shortenTitle(direct) : direct;
  const fallback = nullable ? fallbackTitle(s, fields) : undefined;
  return fallback ?? string(fields[s.titleField]);
}
export function describeDependencies(s: Pick<EntitySchema, "keyEdge" | "relations">): EntityDependencies {
  const dependencies: EntityDependency[] = [];
  const edge = s.keyEdge;
  if (edge && (!edge.optional || edge.requiredForFill))
    dependencies.push({
      relationType: edge.relationType,
      role: edge.role,
      targets: [edge.target],
      requiredForFillOnly: Boolean(edge.optional),
    });
  for (const [relationType, rule] of Object.entries(s.relations.required ?? {}))
    dependencies.push({
      relationType,
      role: relationType,
      targets: typeof rule.target === "string" ? [rule.target] : rule.target,
      requiredForFillOnly: false,
    });
  return { root: !dependencies.length, dependencies };
}
type RelationSchema = Pick<EntitySchema, "prefix" | "relations" | "keyEdge">;

function relationDeclaration(s: RelationSchema, graphDirection = false) {
  const endpoints = Object.fromEntries(
    Object.entries(s.relations.endpoints ?? {}).map(([name, [from, to]]) => [name, { from, to }]),
  );
  const key = s.keyEdge;
  // describeDependencies places the key dependency first when it contributes one.
  const reverseKey = graphDirection && key?.side === "to" && (!key.optional || key.requiredForFill);
  return {
    kind: s.prefix,
    endpoints,
    ...(s.relations.exact && { exact: s.relations.exact }),
    parents: describeDependencies(s).dependencies.map(({ relationType, targets, requiredForFillOnly }, index) => ({
      relation: relationType,
      targets,
      fillOnly: requiredForFillOnly,
      ...(reverseKey && index === 0 ? { side: "to" as const } : {}),
    })),
  };
}

export function describeRelationIndex(schemas: readonly RelationSchema[]) {
  return normalizeEntityRelations(schemas.map((schema) => relationDeclaration(schema)));
}

/** Graph direction for type pages. Dependency planning has its own child-to-parent direction. */
export function describeSchemaRelations(s: RelationSchema) {
  const { outgoing, inverse } = normalizeEntityRelations([relationDeclaration(s, true)]);
  return { outgoing: outgoing.get(s.prefix) ?? [], inverse: inverse.get(s.prefix) ?? [] };
}

export function requiredCreateFields(s: Pick<EntitySchema, "fields" | "key" | "idPrefix">): string[] {
  return Object.keys(s.fields).filter(
    (name) =>
      !(name === "identifier" && s.idPrefix !== undefined) && (s.key.includes(name) || !s.fields[name]?.nullable),
  );
}

export const schemaView = (s: EntitySchema) => {
  const dag = describeDependencies(s);
  const required = new Set(requiredCreateFields(s));
  return Object.freeze({
    ...structuredClone(s),
    catalogSources: describeCatalogSources(s.sources),
    dag,
    directedRelations: describeSchemaRelations(s),
    baseAttributes: entityBaseAttributes,
    individualAttributes: Object.keys(s.fields).filter(
      (name) => name !== s.titleField && name !== s.summaryField && !(s.idPrefix && name === "identifier"),
    ),
    pluginId: `system.entity.${s.prefix}`,
    entityType: s.prefix,
    owner: s.prefix,
    category: "entity",
    translatableFields: Object.keys(s.fields).filter((k) => s.fields[k]?.translatable),
    fieldRules: {
      ...Object.fromEntries(
        Object.entries(structuredClone(s.fields)).map(([name, field]) => [
          name,
          {
            ...field,
            requiredOnCreate: required.has(name),
            ...(name === "identifier" && s.idPrefix !== undefined && { generatedOnCreate: true }),
          },
        ]),
      ),
    },
    fields: Object.keys(s.fields),
    presentation: resolvePresentation(s),
    content: { field: s.titleField, format: "text" },
    navigation: { label: s.menu, collection: s.prefix },
  });
};
