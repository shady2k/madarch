import { extractFieldRules, isJsonValue, type FieldRule, type JsonValue } from "@madarch/contract-object";
import { jsonObject, record, text, type JsonObject } from "@madarch/contract-ui";

export type EditFieldKind = "text" | "multiline" | "enum" | "number" | "boolean" | "list";

export interface EditableField {
  readonly name: string;
  readonly kind: EditFieldKind;
  readonly immutable: boolean;
  readonly required?: boolean;
  readonly values?: readonly string[];
}

export type RelationEndpointMap = Readonly<Record<string, readonly [readonly string[], readonly string[]]>>;
export interface RelationEndpointValueRule {
  readonly from?: Readonly<Record<string, readonly string[]>>;
  readonly to?: Readonly<Record<string, readonly string[]>>;
}
export type RelationEndpointValuesMap = Readonly<Record<string, RelationEndpointValueRule>>;

export interface ParsedEditSchema {
  readonly fields: readonly EditableField[];
  readonly orderedRelations: readonly string[];
  readonly relationsOut: readonly string[];
  readonly relationsIn: readonly string[];
  readonly relationsEndpoints: RelationEndpointMap;
  readonly relationsEndpointValues: RelationEndpointValuesMap;
}

const isJsonArray = (v: JsonValue): v is readonly JsonValue[] => Array.isArray(v);

const strArr = (v: JsonValue | undefined): readonly string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];

const FORMAT_KINDS: Readonly<Record<string, EditFieldKind>> = {
  boolean: "boolean",
  number: "number",
  list: "list",
  markdown: "multiline",
};

function ruleKind(rule: FieldRule, isMd: boolean): EditFieldKind {
  if (rule.values?.length) return "enum";
  const mapped = rule.format ? FORMAT_KINDS[rule.format] : undefined;
  if (mapped) return mapped;
  if (rule.type === "text-list") return "list";
  return isMd ? "multiline" : "text";
}

function parseEndpoints(raw: JsonValue | undefined): RelationEndpointMap {
  const obj = jsonObject(raw);
  if (!obj) return {};
  const out: Record<string, readonly [readonly string[], readonly string[]]> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (!isJsonArray(v) || v.length !== 2) continue;
    const [from, to] = [strArr(v[0]), strArr(v[1])];
    if (from.length && to.length) out[k] = [from, to];
  }
  return out;
}

function parseValueSide(raw: JsonValue | undefined): Readonly<Record<string, readonly string[]>> | undefined {
  const obj = jsonObject(raw);
  if (!obj) return undefined;
  const out: Record<string, readonly string[]> = {};
  for (const [k, v] of Object.entries(obj)) {
    const vals = strArr(v);
    if (vals.length) out[k] = vals;
  }
  return Object.keys(out).length ? out : undefined;
}

function parseEndpointValues(raw: JsonValue | undefined): RelationEndpointValuesMap {
  const obj = jsonObject(raw);
  if (!obj) return {};
  const out: Record<string, RelationEndpointValueRule> = {};
  for (const [k, v] of Object.entries(obj)) {
    const rule = jsonObject(v);
    if (!rule) continue;
    const from = parseValueSide(rule.from);
    const to = parseValueSide(rule.to);
    if (from || to) out[k] = { ...(from ? { from } : {}), ...(to ? { to } : {}) };
  }
  return out;
}

export function allowedRelationsFor(
  types: readonly string[],
  endpointValues: RelationEndpointValuesMap,
  entity: object,
): readonly string[] {
  return types.filter((relType) => {
    const rule = Object.hasOwn(endpointValues, relType) ? endpointValues[relType]?.from : undefined;
    if (!rule) return true;
    return Object.entries(rule).every(([field, allowed]) => {
      const val = record(entity)?.[field];
      return typeof val === "string" && allowed.includes(val);
    });
  });
}

export function parseEditSchema(rawSchema: unknown, md: Readonly<Record<string, string>> = {}): ParsedEditSchema {
  return editSchema(jsonObject(isJsonValue(rawSchema) ? rawSchema : undefined) ?? {}, md);
}

function editSchema(raw: JsonObject, md: Readonly<Record<string, string>>): ParsedEditSchema {
  const rel = jsonObject(raw.relations) ?? {};
  const orderedRelations = strArr(rel.ordered);
  const required = jsonObject(rel.required) ?? {};
  const relationsOut = strArr(rel.out).filter((key) => !Object.hasOwn(required, key));
  const relationsIn = strArr(rel.in);
  const relationsEndpoints = parseEndpoints(rel.endpoints);
  const relationsEndpointValues = parseEndpointValues(rel.endpointValues);
  const keys = new Set(strArr(raw.key));
  const rules = extractFieldRules(raw, md);
  const fields = Object.entries(rules)
    .filter(([, rule]) => !rule.internal)
    .map(([name, rule]) => ({
      name,
      kind: ruleKind(rule, md[name] === "markdown"),
      immutable: keys.has(name),
      ...(rule.values?.length ? { values: rule.values } : {}),
    }));
  return { fields, orderedRelations, relationsOut, relationsIn, relationsEndpoints, relationsEndpointValues };
}

function entityValue(entity: object, field: string): JsonValue | undefined {
  const value = record(entity)?.[field];
  return isJsonValue(value) ? value : undefined;
}

function valueToDraft(value: JsonValue | undefined): string {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) return value.map((item) => text(item)).join("\n");
  return text(value);
}

export function buildInitialDraft(schema: ParsedEditSchema, entity: object): Record<string, string> {
  const out: Record<string, string> = {};
  for (const field of schema.fields) out[field.name] = valueToDraft(entityValue(entity, field.name));
  return out;
}

function coerce(field: EditableField, raw: string, prevValue?: JsonValue): JsonValue | undefined {
  const trimmed = raw.trim();
  const isList = field.kind === "list" || Array.isArray(prevValue);
  if (!trimmed && !isList) return undefined;
  if (field.kind === "number") return Number(trimmed);
  if (field.kind === "boolean") return trimmed === "true";
  if (isList) {
    return raw
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return raw;
}

export function buildPatch(
  schema: ParsedEditSchema,
  entity: object,
  draft: Readonly<Record<string, string>>,
): Record<string, JsonValue> {
  const patch: Record<string, JsonValue> = {};
  for (const field of schema.fields) {
    if (field.immutable) continue;
    const previousValue = entityValue(entity, field.name);
    const prev = valueToDraft(previousValue);
    const next = draft[field.name];
    if (next === undefined || next === prev) continue;
    const coerced = coerce(field, next, previousValue);
    if (coerced !== undefined) patch[field.name] = coerced;
  }
  return patch;
}

export function parseCreateSchema(rawSchema: unknown, md: Readonly<Record<string, string>> = {}): ParsedEditSchema {
  const raw = jsonObject(isJsonValue(rawSchema) ? rawSchema : undefined) ?? {};
  const schema = editSchema(raw, md);
  const createFields = jsonObject(raw.createFields) ?? {};
  const fields = Object.entries(extractFieldRules({ fieldRules: createFields })).map(([name, rule]) => ({
    name,
    kind: ruleKind(rule, md[name] === "markdown"),
    immutable: false,
    required: jsonObject(createFields[name])?.required === true,
  }));
  const names = new Set(fields.map(({ name }) => name));
  return {
    ...schema,
    fields: [
      ...fields.filter(({ required }) => required),
      ...schema.fields.filter(({ name }) => !names.has(name)),
      ...fields.filter(({ required }) => !required),
    ],
  };
}

export function buildCreateFields(schema: ParsedEditSchema, draft: Readonly<Record<string, string>>) {
  return buildPatch({ ...schema, fields: schema.fields.map((field) => ({ ...field, immutable: false })) }, {}, draft);
}
