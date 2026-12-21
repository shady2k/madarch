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

const MULTILINE = new Set([
  "body",
  "summary",
  "context",
  "decision",
  "consequences",
  "options",
  "recommendation",
  "rationale",
  "criterion",
  "statement",
  "description",
]);

function strArr(value: unknown): readonly string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

function ruleKind(name: string, type: string, values: readonly string[], isMd: boolean): EditFieldKind {
  if (values.length > 0) return "enum";
  if (type === "boolean") return "boolean";
  if (type === "integer" || type === "bigint") return "number";
  if (type === "text-list") return "list";
  return isMd || MULTILINE.has(name) ? "multiline" : "text";
}

function parseRule(name: string, rawRule: unknown, keys: ReadonlySet<string>, isMd: boolean): EditableField {
  const rule = record(rawRule) ?? {};
  const type = typeof rule.type === "string" ? rule.type : "text";
  const values = strArr(rule.values);
  return {
    name,
    kind: ruleKind(name, type, values, isMd),
    immutable: keys.has(name),
    ...(values.length > 0 ? { values } : {}),
  };
}

function parseLegacy(name: string, raw: Record<string, unknown>, md: Readonly<Record<string, string>>): EditableField {
  const values = name === "status" ? strArr(raw.statuses) : name === "priority" ? strArr(raw.priorities) : [];
  const kind: EditFieldKind =
    values.length > 0
      ? "enum"
      : name === "tags"
        ? "list"
        : md[name] === "markdown" || MULTILINE.has(name)
          ? "multiline"
          : "text";
  return { name, kind, immutable: false, ...(values.length > 0 ? { values } : {}) };
}

export function parseEditSchema(rawSchema: unknown, md: Readonly<Record<string, string>> = {}): ParsedEditSchema {
  const raw = record(rawSchema) ?? {};
  const rel = record(raw.relations) ?? {};
  const relationsOut = strArr(rel.out);
  const relationsIn = strArr(rel.in);
  const rules = record(raw.fieldRules);
  if (rules) {
    const keys = new Set(strArr(raw.key));
    const fields = Object.entries(rules).map(([name, r]) => parseRule(name, r, keys, md[name] === "markdown"));
    return { fields, relationsOut, relationsIn };
  }
  const fields = strArr(raw.fields).map((name) => parseLegacy(name, raw, md));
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

function coerce(field: EditableField, raw: string): unknown {
  const trimmed = raw.trim();
  if (!trimmed && field.kind !== "list") return undefined;
  if (field.kind === "number") return Number(trimmed);
  if (field.kind === "boolean") return trimmed === "true";
  if (field.kind === "list") {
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
    const coerced = coerce(field, next);
    if (coerced !== undefined) patch[field.name] = coerced;
  }
  return patch;
}
