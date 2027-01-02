import type { BlockRef, FieldRule, JsonObject, JsonValue, ObjectBodyField, ObjectPresentation } from "./types.ts";
import { isJsonValue, isPlainRecord, nonEmptyString, parseBlockRef, parseObjectPresentation } from "./validate.ts";

type BodyItem =
  | { readonly kind: "value"; readonly id: string; readonly format: string; readonly value: JsonValue }
  | { readonly kind: "embed"; readonly id: string; readonly ref: BlockRef };

function isJsonObject(value: JsonValue | undefined): value is JsonObject {
  return isPlainRecord(value);
}

function isJsonArray(value: JsonValue | undefined): value is readonly JsonValue[] {
  return Array.isArray(value);
}

const visibilityRules = (rule: JsonObject) => ({
  ...(typeof rule.technical === "boolean" ? { technical: rule.technical } : {}),
  ...(rule.internal === true ? { internal: true as const } : {}),
});

const sourceFileRule = (value: JsonValue | undefined) =>
  value === "single" || value === "comma-list" ? ({ sourceFile: value } as const) : {};

function recordReferenceRule(raw: JsonValue | undefined) {
  if (!isJsonObject(raw)) return {};
  const entries = Object.entries(raw).filter((entry): entry is [string, string] => typeof entry[1] === "string");
  return { recordReferences: Object.fromEntries(entries) };
}

function parseFieldRule(raw: JsonValue | undefined): FieldRule | undefined {
  if (!isJsonObject(raw) || typeof raw.type !== "string") return undefined;
  const values =
    isJsonArray(raw.values) && raw.values.every((v): v is string => typeof v === "string") ? raw.values : undefined;
  return {
    ...visibilityRules(raw),
    ...sourceFileRule(raw.sourceFile),
    ...recordReferenceRule(raw.recordReferences),
    type: raw.type,
    ...(typeof raw.nullable === "boolean" ? { nullable: raw.nullable } : {}),
    ...(values ? { values } : {}),
    ...(typeof raw.format === "string" ? { format: raw.format } : {}),
  };
}

export function extractFieldRules(
  schemaRaw: JsonObject,
  collectionFields?: Readonly<Record<string, string>>,
): Readonly<Record<string, FieldRule>> {
  const out: Record<string, FieldRule> = {};
  if (isJsonObject(schemaRaw.fieldRules)) {
    for (const [k, v] of Object.entries(schemaRaw.fieldRules)) {
      const rule = parseFieldRule(v);
      if (rule) out[k] = rule;
    }
  }
  const names = [
    ...(isJsonArray(schemaRaw.fields) ? schemaRaw.fields.filter((f): f is string => typeof f === "string") : []),
    ...Object.keys(collectionFields ?? {}),
  ];
  for (const name of names) {
    if (!Object.hasOwn(out, name)) out[name] = { type: "text" };
  }
  return out;
}

export function extractBodyFields(
  schemaRaw: JsonObject,
  titleField: string,
  declared?: readonly ObjectBodyField[],
  groundedFields?: ReadonlySet<string>,
): readonly ObjectBodyField[] {
  if (declared && declared.length > 0) {
    return declared.filter((f) => f.field !== titleField || groundedFields?.has(f.field));
  }
  if (!isJsonObject(schemaRaw.content)) return [];
  const field = nonEmptyString(schemaRaw.content.field);
  if (!field || field === titleField) return [];
  const format = nonEmptyString(schemaRaw.content.format) ?? "text";
  return [{ field, format }];
}

function parseValueBodyItem(item: object, id: string): BodyItem | undefined {
  if (!("format" in item) || typeof item.format !== "string" || !("value" in item) || !isJsonValue(item.value)) {
    return undefined;
  }
  return { kind: "value", id, format: item.format, value: item.value };
}

function checkedBlockRef(value: Parameters<typeof isPlainRecord>[0]) {
  return isPlainRecord(value) ? parseBlockRef(value) : undefined;
}

function parseSingleBodyItem(item: object): BodyItem | undefined {
  if (!("id" in item) || typeof item.id !== "string" || !("kind" in item)) return undefined;
  if (item.kind === "value") return parseValueBodyItem(item, item.id);
  if (item.kind !== "embed" || !("ref" in item)) return undefined;
  const ref = checkedBlockRef(item.ref);
  return ref ? { kind: "embed", id: item.id, ref } : undefined;
}

export function parseRawBodyItems(raw: object | undefined): readonly BodyItem[] {
  if (!isPlainRecord(raw) || !Array.isArray(raw.items)) return [];
  return raw.items
    .map((item) => (isPlainRecord(item) ? parseSingleBodyItem(item) : undefined))
    .filter((item): item is BodyItem => item !== undefined);
}

export function extractSchemaIdentity(
  schemaRaw: JsonObject,
  expectedKind: string,
):
  | { readonly entityType: string; readonly titleField?: string; readonly presentation?: ObjectPresentation }
  | undefined {
  if (schemaRaw.kind !== expectedKind || typeof schemaRaw.entityType !== "string") return undefined;
  const titleField = typeof schemaRaw.titleField === "string" ? schemaRaw.titleField : undefined;
  const presentation =
    schemaRaw.presentation !== undefined ? parseObjectPresentation(schemaRaw.presentation) : undefined;
  return {
    entityType: schemaRaw.entityType,
    ...(titleField ? { titleField } : {}),
    ...(presentation ? { presentation } : {}),
  };
}

function relationTargetId(raw: JsonObject, direction: "in" | "out"): string | undefined {
  const keys = direction === "out" ? ["toId", "targetId", "id"] : ["fromId", "sourceId", "id"];
  for (const key of keys) {
    const val = nonEmptyString(raw[key]);
    if (val) return val;
  }
  return undefined;
}

function relationEntityKind(raw: JsonObject, kindByType: ReadonlyMap<string, string>): string | undefined {
  const direct = nonEmptyString(raw.targetKind) ?? nonEmptyString(raw.entityKind);
  if (direct) return direct;
  const rawType = nonEmptyString(raw.targetType) ?? nonEmptyString(raw.entityType);
  return rawType ? kindByType.get(rawType) : undefined;
}

const relationKey = (raw: JsonObject) => nonEmptyString(raw.relationType) ?? nonEmptyString(raw.type);

const orderedRelationNote = (raw: JsonObject) => (typeof raw.order === "number" ? nonEmptyString(raw.note) : undefined);

export function extractRelationMeta(
  raw: JsonValue | undefined,
  direction: "in" | "out",
  kindByType: ReadonlyMap<string, string>,
  kindById?: (id: string) => string | undefined,
) {
  if (!isJsonObject(raw)) return undefined;
  const id = relationTargetId(raw, direction);
  const key = relationKey(raw);
  if (!id || !key) return undefined;
  const entityKind = relationEntityKind(raw, kindByType) ?? kindById?.(id);
  if (!entityKind) return undefined;
  return {
    id,
    key,
    entityKind,
    label: nonEmptyString(raw.label) ?? id,
    note: orderedRelationNote(raw),
  };
}
