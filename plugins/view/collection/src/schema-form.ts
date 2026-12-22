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

interface SchemaRule {
  readonly type: string;
  readonly values: readonly string[];
  readonly nullable: boolean;
}

function readSchemaRule(rawRule: unknown): SchemaRule {
  const raw: Partial<Record<"type" | "values" | "nullable", unknown>> | undefined = record(rawRule);
  return {
    type: typeof raw?.["type"] === "string" ? raw["type"] : "text",
    values: strArray(raw?.["values"]),
    nullable: raw?.["nullable"] === true,
  };
}

function strArray(value: unknown): readonly string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function resolveRuleKind(
  name: string,
  rule: SchemaRule,
  isMarkdown: boolean,
  multilineFields: ReadonlySet<string>,
): FieldKind {
  if (rule.values.length > 0) return "enum";
  if (rule.type === "boolean") return "boolean";
  if (rule.type === "integer" || rule.type === "bigint") return "number";
  if (rule.type === "text-list") return "list";
  return isMarkdown || multilineFields.has(name) ? "multiline" : "text";
}

function parseRuleField(
  name: string,
  rawRule: unknown,
  isMarkdown: boolean,
  multilineFields: ReadonlySet<string>,
): ParsedField {
  const rule = readSchemaRule(rawRule);
  const kind = resolveRuleKind(name, rule, isMarkdown, multilineFields);
  return { name, kind, required: !rule.nullable, ...(rule.values.length > 0 ? { values: rule.values } : {}) };
}

function parseLegacyField(
  name: string,
  raw: Record<string, unknown>,
  markdownFields: Readonly<Record<string, string>>,
  multilineFields: ReadonlySet<string>,
): ParsedField {
  const values = name === "status" ? strArray(raw.statuses) : name === "priority" ? strArray(raw.priorities) : [];
  const kind: FieldKind =
    values.length > 0
      ? "enum"
      : name === "tags"
        ? "list"
        : markdownFields[name] === "markdown" || multilineFields.has(name)
          ? "multiline"
          : "text";
  return { name, kind, required: name === "title", ...(values.length > 0 ? { values } : {}) };
}

export function parseEntitySchema(
  prefix: string,
  rawSchema: unknown,
  markdownFields: Readonly<Record<string, string>> = {},
  multilineFields: ReadonlySet<string> = new Set(),
): ParsedSchema {
  const raw = record(rawSchema) ?? {};
  const fields = parseSchemaFields(raw, markdownFields, multilineFields);
  const keyEdge = record(raw.keyEdge);
  const ownerKey = keyEdge ? (keyEdge.optional === true ? "optional" : "required") : undefined;
  const createIdPrefix = typeof raw.createIdPrefix === "string" ? raw.createIdPrefix : undefined;
  return { prefix, key: strArray(raw.key), ownerKey, fields, ...(createIdPrefix ? { createIdPrefix } : {}) };
}

function parseSchemaFields(
  raw: Record<string, unknown>,
  markdownFields: Readonly<Record<string, string>>,
  multilineFields: ReadonlySet<string>,
): readonly ParsedField[] {
  const rules = record(raw.fieldRules);
  if (rules)
    return Object.entries(rules).map(([name, rule]) =>
      parseRuleField(name, rule, markdownFields[name] === "markdown", multilineFields),
    );
  return strArray(raw.fields).map((name) => parseLegacyField(name, raw, markdownFields, multilineFields));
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
