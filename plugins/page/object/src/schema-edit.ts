import { extractFieldRules, type FieldRule } from "@madarch/contract-object";
import { record, text } from "@madarch/contract-ui";

export type EditFieldKind = "text" | "multiline" | "enum" | "number" | "boolean" | "list";

export interface EditableField {
  readonly name: string;
  readonly kind: EditFieldKind;
  readonly immutable: boolean;
  readonly values?: readonly string[];
}

export interface ParsedEditSchema {
  readonly fields: readonly EditableField[];
  readonly relationsOut: readonly string[];
  readonly relationsIn: readonly string[];
}

const strArr = (v: unknown): readonly string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];

function ruleKind(rule: FieldRule, isMd: boolean): EditFieldKind {
  if (rule.values?.length) return "enum";
  if (rule.format === "boolean") return "boolean";
  if (rule.format === "number") return "number";
  if (rule.format === "list") return "list";
  return isMd || rule.format === "markdown" ? "multiline" : "text";
}

export function parseEditSchema(rawSchema: unknown, md: Readonly<Record<string, string>> = {}): ParsedEditSchema {
  const raw = record(rawSchema) ?? {};
  const rel = record(raw.relations) ?? {};
  const relationsOut = strArr(rel.out);
  const relationsIn = strArr(rel.in);
  const keys = new Set(strArr(raw.key));
  const rules = extractFieldRules(raw, md);
  const fields = Object.entries(rules).map(([name, rule]) => ({
    name,
    kind: ruleKind(rule, md[name] === "markdown"),
    immutable: keys.has(name),
    ...(rule.values?.length ? { values: rule.values } : {}),
  }));
  return { fields, relationsOut, relationsIn };
}

function valueToDraft(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) return value.map((item) => text(item)).join(", ");
  return text(value);
}

export function buildInitialDraft(
  schema: ParsedEditSchema,
  entity: Readonly<Record<string, unknown>>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const field of schema.fields) out[field.name] = valueToDraft(entity[field.name]);
  return out;
}

function coerce(field: EditableField, raw: string, prevValue?: unknown): unknown {
  const trimmed = raw.trim();
  const isList = field.kind === "list" || Array.isArray(prevValue);
  if (!trimmed && !isList) return undefined;
  if (field.kind === "number") return Number(trimmed);
  if (field.kind === "boolean") return trimmed === "true";
  if (isList) {
    return trimmed
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return raw;
}

export function buildPatch(
  schema: ParsedEditSchema,
  entity: Readonly<Record<string, unknown>>,
  draft: Readonly<Record<string, string>>,
): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  for (const field of schema.fields) {
    if (field.immutable) continue;
    const prev = valueToDraft(entity[field.name]);
    const next = draft[field.name];
    if (next === undefined || next === prev) continue;
    const coerced = coerce(field, next, entity[field.name]);
    if (coerced !== undefined) patch[field.name] = coerced;
  }
  return patch;
}

export function buildCreateFields(schema: ParsedEditSchema, draft: Readonly<Record<string, string>>) {
  return buildPatch({ ...schema, fields: schema.fields.map((field) => ({ ...field, immutable: false })) }, {}, draft);
}
