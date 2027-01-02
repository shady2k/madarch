import type { BlockRef, FieldRule, JsonValue, ObjectBodyField, ObjectPresentation } from "./types.ts";
import { isJsonValue, isPlainRecord, nonEmptyString, parseBlockRef, parseObjectPresentation } from "./validate.ts";

type BodyItem =
  | { readonly kind: "value"; readonly id: string; readonly format: string; readonly value: JsonValue }
  | { readonly kind: "embed"; readonly id: string; readonly ref: BlockRef };

type NormalizeValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly NormalizeValue[]
  | { readonly [key: string]: NormalizeValue };
type NormalizeRecord = Readonly<Record<string, NormalizeValue>>;

const visibilityRules = (rule: NormalizeRecord) => ({
  ...(typeof rule.technical === "boolean" ? { technical: rule.technical } : {}),
  ...(rule.internal === true ? { internal: true as const } : {}),
});

const sourceFileRule = (value: NormalizeValue) =>
  value === "single" || value === "comma-list" ? ({ sourceFile: value } as const) : {};

function recordReferenceRule(raw: NormalizeValue) {
  if (!isPlainRecord(raw)) return {};
  const entries = Object.entries(raw).filter((entry): entry is [string, string] => typeof entry[1] === "string");
  return { recordReferences: Object.fromEntries(entries) };
}

function parseFieldRule(raw: NormalizeValue): FieldRule | undefined {
  if (!isPlainRecord(raw) || typeof raw.type !== "string") return undefined;
  const values = Array.isArray(raw.values) && raw.values.every((v) => typeof v === "string") ? raw.values : undefined;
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
  schemaRaw: Readonly<Record<string, unknown>>,
  collectionFields?: Readonly<Record<string, string>>,
): Readonly<Record<string, FieldRule>> {
  const out: Record<string, FieldRule> = {};
  if (isPlainRecord(schemaRaw.fieldRules)) {
    for (const [k, v] of Object.entries(schemaRaw.fieldRules)) {
      const rule = parseFieldRule(v as NormalizeValue);
      if (rule) out[k] = rule;
    }
  }
  const names = [
    ...(Array.isArray(schemaRaw.fields) ? schemaRaw.fields.filter((f): f is string => typeof f === "string") : []),
    ...Object.keys(collectionFields ?? {}),
  ];
  for (const name of names) {
    if (!Object.hasOwn(out, name)) out[name] = { type: "text" };
  }
  return out;
}

export function extractBodyFields(
  schemaRaw: Readonly<Record<string, unknown>>,
  titleField: string,
  declared?: readonly ObjectBodyField[],
  groundedFields?: ReadonlySet<string>,
): readonly ObjectBodyField[] {
  if (declared && declared.length > 0) {
    return declared.filter((f) => f.field !== titleField || groundedFields?.has(f.field));
  }
  if (!isPlainRecord(schemaRaw.content)) return [];
  const field = nonEmptyString(schemaRaw.content.field);
  if (!field || field === titleField) return [];
  const format = nonEmptyString(schemaRaw.content.format) ?? "text";
  return [{ field, format }];
}

function parseSingleBodyItem(item: NormalizeValue): BodyItem | undefined {
  if (!isPlainRecord(item) || typeof item.id !== "string") return undefined;
  if (item.kind === "value" && typeof item.format === "string" && isJsonValue(item.value)) {
    return { kind: "value", id: item.id, format: item.format, value: item.value };
  }
  if (item.kind !== "embed") return undefined;
  const ref = parseBlockRef(item.ref);
  return ref ? { kind: "embed", id: item.id, ref } : undefined;
}

export function parseRawBodyItems(raw: unknown): readonly BodyItem[] {
  if (!isPlainRecord(raw) || !Array.isArray(raw.items)) return [];
  return raw.items.map(parseSingleBodyItem).filter((it): it is BodyItem => it !== undefined);
}

export function extractSchemaIdentity(
  schemaRaw: Readonly<Record<string, unknown>>,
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

function relationTargetId(raw: NormalizeRecord, direction: "in" | "out"): string | undefined {
  const keys = direction === "out" ? ["toId", "targetId", "id"] : ["fromId", "sourceId", "id"];
  for (const key of keys) {
    const val = nonEmptyString(raw[key]);
    if (val) return val;
  }
  return undefined;
}

function relationEntityKind(raw: NormalizeRecord, kindByType: ReadonlyMap<string, string>): string | undefined {
  const direct = nonEmptyString(raw.targetKind) ?? nonEmptyString(raw.entityKind);
  if (direct) return direct;
  const rawType = nonEmptyString(raw.targetType) ?? nonEmptyString(raw.entityType);
  return rawType ? kindByType.get(rawType) : undefined;
}

const relationKey = (raw: NormalizeRecord) => nonEmptyString(raw.relationType) ?? nonEmptyString(raw.type);

const orderedRelationNote = (raw: NormalizeRecord) =>
  typeof raw.order === "number" ? nonEmptyString(raw.note) : undefined;

export function extractRelationMeta(
  raw: unknown,
  direction: "in" | "out",
  kindByType: ReadonlyMap<string, string>,
  kindById?: (id: string) => string | undefined,
) {
  if (!isPlainRecord(raw)) return undefined;
  const rec = raw as NormalizeRecord;
  const id = relationTargetId(rec, direction);
  const key = relationKey(rec);
  if (!id || !key) return undefined;
  const entityKind = relationEntityKind(rec, kindByType) ?? kindById?.(id);
  if (!entityKind) return undefined;
  return {
    id,
    key,
    entityKind,
    label: nonEmptyString(raw.label) ?? id,
    note: orderedRelationNote(rec),
  };
}
