import { isRecord, type RecordData } from "./graph.ts";
type FieldType =
  | "text"
  | "path"
  | "timestamp"
  | "git-remote"
  | "value-set-value"
  | "integer"
  | "bigint"
  | "boolean"
  | "text-list";
interface Field {
  readonly type: FieldType;
  readonly nullable?: boolean;
  readonly values?: readonly string[];
}
export interface KeyEdge {
  readonly role: string;
  readonly relationType: string;
  readonly side: "from" | "to";
  readonly target: string;
  readonly optional?: boolean;
}
export interface EntitySchema {
  readonly prefix: string;
  readonly catalogId: string;
  readonly kind: string;
  readonly title: string;
  readonly menu: string;
  readonly titleField: string;
  readonly fields: Readonly<Record<string, Field>>;
  readonly key: readonly string[];
  readonly keyEdge?: KeyEdge;
  readonly relations: { readonly out: readonly string[]; readonly in: readonly string[] };
  readonly template?: { readonly format: "markdown"; readonly source: string };
}
const types = {
  text: (v: unknown) => typeof v === "string",
  path: (v: unknown) => typeof v === "string" && v.length > 0,
  timestamp: (v: unknown) => typeof v === "string" && Number.isFinite(Date.parse(v)),
  "git-remote": (v: unknown) => typeof v === "string" && v.length > 0,
  "value-set-value": (v: unknown) => typeof v === "string" && v.length > 0,
  integer: (v: unknown) => Number.isSafeInteger(v),
  bigint: (v: unknown) => Number.isSafeInteger(v) || (typeof v === "string" && /^-?\d+$/.test(v)),
  boolean: (v: unknown) => typeof v === "boolean",
  "text-list": (v: unknown) => Array.isArray(v) && v.every((i) => typeof i === "string"),
} satisfies Record<FieldType, (v: unknown) => boolean>;
export function record(value: unknown): RecordData {
  if (!isRecord(value)) throw new Error("Expected an object");
  return value;
}
export function string(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw new Error("Expected a nonempty string");
  return value;
}
export function integer(value: unknown, fallback: number, min: number, max: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max)
    throw new Error("Invalid pagination");
  return value;
}
function isEvidenceObj(v: RecordData): boolean {
  const strKeys = ["source", "path", "commitSha", "digest", "verifiedAt"] as const;
  const strsOk = strKeys.every((k) => typeof v[k] === "string" && v[k].trim().length > 0);
  return strsOk && Number.isSafeInteger(v["lineStart"]) && Number.isSafeInteger(v["lineEnd"]);
}
export function parseEvidence(value: unknown): unknown {
  if (typeof value === "string") return string(value);
  if (isRecord(value) && isEvidenceObj(value)) return structuredClone(value);
  throw new Error("Invalid evidence");
}
const PROV_KEYS = ["evidence", "validFrom", "verifiedAt", "commitSha", "producerId", "fillMode"] as const;
const PROV_SET = new Set<string>(PROV_KEYS);
function parseProvEntry(key: (typeof PROV_KEYS)[number], val: unknown): unknown {
  if (key === "evidence") return parseEvidence(val);
  if (key === "validFrom" || key === "verifiedAt") {
    if (!types.timestamp(val)) throw new Error(`Invalid ${key}`);
    return val;
  }
  if (key === "fillMode" && val !== "deterministic" && val !== "agent") throw new Error("Invalid fillMode");
  return string(val);
}
export function splitProvenance(input: RecordData, schema?: EntitySchema): { fields: RecordData; prov: RecordData } {
  const fields: Record<string, unknown> = {};
  const prov: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    const isField = schema && Object.hasOwn(schema.fields, k);
    if (PROV_SET.has(k) && !isField) prov[k] = parseProvEntry(k as (typeof PROV_KEYS)[number], v);
    else fields[k] = v;
  }
  return { fields, prov };
}
function normVal(v: unknown): unknown {
  if (isRecord(v) && isEvidenceObj(v)) {
    const { source, path, lineStart, lineEnd, commitSha, digest } = v;
    return { source, path, lineStart, lineEnd, commitSha, digest };
  }
  return v === undefined ? null : v;
}
function sameProps(a: RecordData, b: RecordData, keys: readonly string[]): boolean {
  return keys.every(
    (k) => k === "validFrom" || k === "verifiedAt" || JSON.stringify(normVal(a[k])) === JSON.stringify(normVal(b[k])),
  );
}
export { sameProps };
function valid(field: Field, value: unknown): boolean {
  if (value === null) return field.nullable === true;
  if (field.values && (typeof value !== "string" || !field.values.includes(value))) return false;
  return types[field.type](value);
}
function checkRequired(schema: EntitySchema, fields: RecordData): void {
  for (const [name, field] of Object.entries(schema.fields))
    if (!field.nullable && !Object.hasOwn(fields, name)) throw new Error(`Missing field: ${name}`);
  for (const name of schema.key) string(fields[name]);
}
export function validateFields(schema: EntitySchema, fields: RecordData, patch: boolean): RecordData {
  for (const [name, value] of Object.entries(fields)) {
    const field = Object.hasOwn(schema.fields, name) ? schema.fields[name] : undefined;
    if (!field || !valid(field, value)) throw new Error(`Invalid field: ${name}`);
    if (patch && schema.key.includes(name)) throw new Error(`Immutable key: ${name}`);
  }
  if (!patch) checkRequired(schema, fields);
  return fields;
}
const reserved = new Set([
  "id",
  "entityType",
  "version",
  "createdAt",
  "updatedAt",
  "updatedBy",
  "requestId",
  "ownerId",
  "ownerEvidence",
  "evidence",
  "validFrom",
  "producerId",
  "fillMode",
]);
function checkField(name: string, field: Field): void {
  if (reserved.has(name) || !Object.hasOwn(types, field.type)) throw new Error(`Invalid field declaration: ${name}`);
  if (field.values && (!field.values.length || field.type !== "value-set-value"))
    throw new Error(`Invalid enum declaration: ${name}`);
}
export function validateSchema(schema: EntitySchema): EntitySchema {
  if (!/^[a-z][a-z0-9-]*$/.test(schema.prefix)) throw new Error("Invalid entity prefix");
  if (!schema.key.length || new Set(schema.key).size !== schema.key.length) throw new Error("Invalid entity key");
  for (const field of [...schema.key, schema.titleField])
    if (!Object.hasOwn(schema.fields, field)) throw new Error(`Undeclared field: ${field}`);
  for (const [name, field] of Object.entries(schema.fields)) checkField(name, field);
  return schema;
}
export function schemaView(schema: EntitySchema) {
  return Object.freeze({
    ...structuredClone(schema),
    pluginId: `system.entity.${schema.prefix}`,
    entityType: schema.prefix,
    owner: schema.prefix,
    category: "entity",
    fieldRules: structuredClone(schema.fields),
    fields: Object.keys(schema.fields),
    content: { field: schema.titleField, format: "text" },
    navigation: { label: schema.menu, collection: schema.prefix },
  });
}
