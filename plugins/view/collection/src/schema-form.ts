import { createRequestId, record } from "@madarch/contract-ui";

export type FieldKind = "text" | "multiline" | "enum" | "number" | "boolean" | "list";

export interface ParsedField {
  readonly name: string;
  readonly kind: FieldKind;
  readonly required: boolean;
  readonly values?: readonly string[];
}

export interface ParsedSchema {
  readonly prefix: string;
  readonly createIdPrefix?: string;
  readonly key: readonly string[];
  readonly ownerKey: "required" | "optional" | undefined;
  readonly fields: readonly ParsedField[];
}

const MULTILINE_NAMES = new Set([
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

function strArray(value: unknown): readonly string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function resolveRuleKind(name: string, type: string, values: readonly string[], isMarkdown: boolean): FieldKind {
  if (values.length > 0) return "enum";
  if (type === "boolean") return "boolean";
  if (type === "integer" || type === "bigint") return "number";
  if (type === "text-list") return "list";
  return isMarkdown || MULTILINE_NAMES.has(name) ? "multiline" : "text";
}

function parseRuleField(name: string, rawRule: unknown, isMarkdown: boolean): ParsedField {
  const rule: { readonly type?: unknown; readonly values?: unknown; readonly nullable?: unknown } =
    record(rawRule) ?? {};
  const type = typeof rule.type === "string" ? rule.type : "text";
  const values = strArray(rule.values);
  const kind = resolveRuleKind(name, type, values, isMarkdown);
  return { name, kind, required: rule.nullable !== true, ...(values.length > 0 ? { values } : {}) };
}

function parseLegacyField(
  name: string,
  raw: Record<string, unknown>,
  markdownFields: Readonly<Record<string, string>>,
): ParsedField {
  const values = name === "status" ? strArray(raw.statuses) : name === "priority" ? strArray(raw.priorities) : [];
  const kind: FieldKind =
    values.length > 0
      ? "enum"
      : name === "tags"
        ? "list"
        : markdownFields[name] === "markdown" || MULTILINE_NAMES.has(name)
          ? "multiline"
          : "text";
  return { name, kind, required: name === "title", ...(values.length > 0 ? { values } : {}) };
}

export function parseEntitySchema(
  prefix: string,
  rawSchema: unknown,
  markdownFields: Readonly<Record<string, string>> = {},
): ParsedSchema {
  const raw = record(rawSchema) ?? {};
  const rules = record(raw.fieldRules);
  const keyEdge = record(raw.keyEdge);
  const fields = rules
    ? Object.entries(rules).map(([name, rule]) => parseRuleField(name, rule, markdownFields[name] === "markdown"))
    : strArray(raw.fields).map((name) => parseLegacyField(name, raw, markdownFields));
  const ownerKey = keyEdge ? (keyEdge.optional === true ? "optional" : "required") : undefined;
  const createIdPrefix = typeof raw.createIdPrefix === "string" ? raw.createIdPrefix : undefined;
  return { prefix, key: strArray(raw.key), ownerKey, fields, ...(createIdPrefix ? { createIdPrefix } : {}) };
}

function coerceFieldValue(field: ParsedField, raw: string): unknown {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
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

export function buildCreateInput(
  schema: ParsedSchema,
  draft: Readonly<Record<string, string>>,
): Record<string, unknown> {
  const requestId = createRequestId();
  const values: Record<string, unknown> = {
    requestId,
    ...(schema.createIdPrefix ? { id: schema.createIdPrefix + requestId } : {}),
  };
  for (const field of schema.fields) {
    const coerced = coerceFieldValue(field, draft[field.name] ?? "");
    if (coerced !== undefined) values[field.name] = coerced;
  }
  return values;
}

export function initialDraft(schema: ParsedSchema): Record<string, string> {
  const draft: Record<string, string> = {};
  for (const field of schema.fields) draft[field.name] = field.values?.[0] ?? "";
  return draft;
}
