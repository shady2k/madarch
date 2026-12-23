import { isRecord, type RecordData } from "./graph.ts";
type FieldType = keyof typeof types;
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
export interface RelationRules {
  readonly out: readonly string[];
  readonly in: readonly string[];
  readonly keyOnly?: readonly string[];
  readonly legacyIds?: readonly string[];
  readonly endpoints?: Readonly<Record<string, readonly [readonly string[], readonly string[]]>>;
}
type Collection = NonNullable<import("@madarch/contract-operations").OperationDescriptor["collection"]>;
export interface EntitySchema extends Pick<Collection, "locales" | "summaryField" | "idPrefix"> {
  readonly prefix: string;
  readonly catalogId: string;
  readonly kind: string;
  readonly title: string;
  readonly menu: string;
  readonly titleField: string;
  readonly fields: Readonly<Record<string, Field>>;
  readonly key: readonly string[];
  readonly legacyKey?: readonly string[];
  readonly keyEdge?: KeyEdge;
  readonly pathProjection?: { readonly path: string; readonly measures?: readonly string[] };
  readonly relations: RelationRules;
  readonly presentation?: Readonly<Record<string, unknown>>;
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
  "text-list": (v: unknown) => Array.isArray(v) && v.every((i: unknown) => typeof i === "string"),
};
export const record = (v: unknown): RecordData => {
  if (!isRecord(v)) throw new Error("Expected object");
  return v;
};
export const string = (v: unknown): string => {
  if (typeof v !== "string" || !v.trim()) throw new Error("Expected string");
  return v;
};
export function parseOwner(s: EntitySchema, input: unknown) {
  if (input === undefined) return undefined;
  if (!s.keyEdge) throw new Error("Unexpected ownerId");
  return string(input);
}
export const integer = (v: unknown, fb: number, min: number, max: number, label = "pagination"): number => {
  if (v === undefined) return fb;
  if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) throw new Error(`Invalid ${label}`);
  return v;
};
const EV_KEYS = ["source", "path", "commitSha", "digest", "verifiedAt"];
const isEv = (v: RecordData) =>
  EV_KEYS.every((k) => typeof v[k] === "string" && v[k].trim()) &&
  Number.isSafeInteger(v["lineStart"]) &&
  Number.isSafeInteger(v["lineEnd"]);
export const parseEvidence = (v: unknown): unknown => {
  if (typeof v === "string") return string(v);
  if (isRecord(v) && isEv(v)) return structuredClone(v);
  throw new Error("Invalid evidence");
};
const PROV = new Set(["evidence", "validFrom", "verifiedAt", "commitSha", "producerId", "fillMode"]);
const parseProv = (k: string, v: unknown): unknown => {
  if (k === "evidence") return parseEvidence(v);
  if ((k === "validFrom" || k === "verifiedAt") && !types.timestamp(v)) throw new Error(`Invalid ${k}`);
  if (k === "fillMode" && v !== "deterministic" && v !== "agent") throw new Error("Invalid fillMode");
  return string(v);
};
export function splitProvenance(input: RecordData, s?: EntitySchema): { fields: RecordData; prov: RecordData } {
  const [fields, prov]: [Record<string, unknown>, Record<string, unknown>] = [{}, {}];
  for (const [k, v] of Object.entries(input)) {
    if (PROV.has(k) && !(s && Object.hasOwn(s.fields, k))) prov[k] = parseProv(k, v);
    else fields[k] = v;
  }
  return { fields, prov };
}
const NORM_EV = ["source", "path", "lineStart", "lineEnd", "commitSha", "digest"];
const norm = (v: unknown): unknown => (isRecord(v) && isEv(v) ? NORM_EV.map((k) => v[k]) : (v ?? null));
export const sameProps = (a: RecordData, b: RecordData, ks: readonly string[]) =>
  ks.every((k) => k === "validFrom" || k === "verifiedAt" || JSON.stringify(norm(a[k])) === JSON.stringify(norm(b[k])));
const validVal = (f: Field, v: unknown) =>
  v === null ? f.nullable === true : (!f.values || (typeof v === "string" && f.values.includes(v))) && types[f.type](v);
function checkRequired(s: EntitySchema, fields: RecordData): void {
  for (const [n, f] of Object.entries(s.fields))
    if (!f.nullable && !Object.hasOwn(fields, n)) throw new Error(`Missing field: ${n}`);
  for (const n of s.key) string(fields[n]);
}
export function validateField(s: EntitySchema, n: string, v: unknown): void {
  const f = Object.hasOwn(s.fields, n) ? s.fields[n] : undefined;
  if (!f || !validVal(f, v)) throw new Error(`Invalid field: ${n}`);
}
export function validateFields(s: EntitySchema, fields: RecordData, patch: boolean): RecordData {
  for (const [n, v] of Object.entries(fields)) {
    validateField(s, n, v);
    if (patch && s.key.includes(n)) throw new Error(`Immutable key: ${n}`);
  }
  if (!patch) checkRequired(s, fields);
  return fields;
}
const SYSTEM = "id entityType version createdAt updatedAt updatedBy";
const INPUT = "requestId ownerId ownerEvidence evidence validFrom producerId fillMode";
const RESERVED = new Set(`${SYSTEM} ${INPUT}`.split(" "));
const okStrs = (v: unknown, one = false): v is readonly string[] =>
  Array.isArray(v) && (!one || v.length > 0) && v.every((x: unknown) => typeof x === "string" && x.trim());
const checkPair = (k: string, p: unknown) => {
  const pair: readonly unknown[] = Array.isArray(p) && p.length === 2 ? (p as readonly unknown[]) : [];
  if (!k.trim() || !okStrs(pair[0], true) || !okStrs(pair[1], true)) throw new Error(`Invalid endpoint: ${k}`);
};
function checkField(n: string, f: Field): void {
  const badEnum = Boolean(f.values && (!f.values.length || f.type !== "value-set-value"));
  if (RESERVED.has(n) || !Object.hasOwn(types, f.type) || badEnum) throw new Error(`Invalid field: ${n}`);
}
function checkRelations({ out, in: incoming, keyOnly = [], legacyIds = [], endpoints }: RelationRules): void {
  if (![out, incoming, keyOnly, legacyIds].every((rules) => okStrs(rules))) throw new Error("Invalid relations");
  if (endpoints !== undefined && !isRecord(endpoints)) throw new Error("Invalid endpoints");
  for (const [key, pair] of Object.entries(endpoints ?? {})) checkPair(key, pair);
}
function checkKeyFields(s: EntitySchema): void {
  const { legacyKey: lk, keyEdge, pathProjection, fields } = s;
  if (lk !== undefined && (!lk.length || new Set(lk).size !== lk.length || keyEdge))
    throw new Error("Invalid legacyKey");
  if (pathProjection && fields[string(pathProjection.path)]?.type !== "path") throw new Error("Invalid path field");
}
export function validateSchema(s: EntitySchema): EntitySchema {
  if (!/^[a-z][a-z0-9-]*$/.test(s.prefix) || !s.key.length || new Set(s.key).size !== s.key.length)
    throw new Error("Invalid entity");
  checkKeyFields(s);
  for (const f of [...s.key, ...(s.legacyKey ?? []), s.titleField, ...[s.summaryField].filter((f) => f !== undefined)])
    if (!Object.hasOwn(s.fields, f)) throw new Error(`Undeclared field: ${f}`);
  for (const [n, f] of Object.entries(s.fields)) checkField(n, f);
  checkRelations(s.relations);
  return s;
}
export const schemaView = (s: EntitySchema) =>
  Object.freeze({
    ...structuredClone(s),
    pluginId: `system.entity.${s.prefix}`,
    entityType: s.prefix,
    owner: s.prefix,
    category: "entity",
    fieldRules: structuredClone(s.fields),
    fields: Object.keys(s.fields),
    content: { field: s.titleField, format: "text" },
    navigation: { label: s.menu, collection: s.prefix },
  });
