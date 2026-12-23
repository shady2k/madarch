import { assertJsonData } from "../src/json-data.ts";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

type SchemaType = "object" | "array" | "string" | "integer" | "number" | "boolean" | "null";

const TYPES = new Set<SchemaType>(["object", "array", "string", "integer", "number", "boolean", "null"]);
const COMMON = ["type", "description", "enum"];
const TYPE_KEYS: Readonly<Record<SchemaType, readonly string[]>> = {
  object: [...COMMON, "properties", "required", "additionalProperties"],
  array: [...COMMON, "items", "minItems", "maxItems"],
  string: [...COMMON, "minLength", "maxLength", "pattern"],
  integer: [...COMMON, "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf"],
  number: [...COMMON, "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf"],
  boolean: COMMON,
  null: COMMON,
};

function fail(path: string, message: string): never {
  throw new Error(`${path}${message}`);
}

function schemaType(record: Record<string, unknown>, path: string): SchemaType {
  const type: unknown =
    Array.isArray(record.type) && record.type.length === 2 && record.type.includes("null")
      ? record.type.find((part: unknown) => part !== "null")
      : record.type;
  if (typeof type !== "string" || !TYPES.has(type as SchemaType))
    fail(`${path}.type`, " must declare one closed profile type, optionally nullable");
  return type as SchemaType;
}

function assertKnownKeys(record: Record<string, unknown>, allowed: readonly string[], path: string): void {
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) fail(path, `.${key} is not allowed by the closed schema profile`);
  }
}

function assertEnum(record: Record<string, unknown>, path: string): void {
  const values = record.enum;
  if (values === undefined) return;
  if (!Array.isArray(values) || values.length === 0) fail(`${path}.enum`, " must be a non-empty array");
  assertJsonData(values, `${path}.enum`);
}

function assertNonNegativeInteger(record: Record<string, unknown>, key: string, path: string): void {
  const value = record[key];
  if (value === undefined) return;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0)
    fail(`${path}.${key}`, " must be a non-negative integer");
}

function assertFiniteNumber(record: Record<string, unknown>, key: string, path: string): void {
  const value = record[key];
  if (value === undefined) return;
  if (typeof value !== "number" || !Number.isFinite(value)) fail(`${path}.${key}`, " must be a finite number");
}

function assertPositiveNumber(record: Record<string, unknown>, key: string, path: string): void {
  const value = record[key];
  if (value === undefined) return;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0)
    fail(`${path}.${key}`, " must be a positive finite number");
}

function assertRange(record: Record<string, unknown>, minKey: string, maxKey: string, path: string): void {
  const min = record[minKey];
  const max = record[maxKey];
  if (typeof min === "number" && typeof max === "number" && min > max)
    fail(path, ` ${minKey} must not exceed ${maxKey}`);
}

function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function stringArray(value: unknown, path: string): readonly string[] {
  if (!isUnknownArray(value)) fail(`${path}.required`, " must be a string array");
  const keys: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") fail(`${path}.required`, " must be a string array");
    keys.push(item);
  }
  return keys;
}

function readProperties(record: Record<string, unknown>, path: string): Record<string, unknown> | undefined {
  const properties = record.properties;
  if (properties === undefined) return undefined;
  if (!isRecord(properties)) fail(`${path}.properties`, " must be a plain object map");
  for (const [key, value] of Object.entries(properties)) {
    if (key === "__proto__") fail(`${path}.properties.${key}`, " is not supported by standalone Ajv");
    validateSchema(value, `${path}.properties.${key}`);
  }
  return properties;
}

function assertRequired(
  record: Record<string, unknown>,
  properties: Record<string, unknown> | undefined,
  path: string,
): void {
  if (record.required === undefined) return;
  const keys = stringArray(record.required, path);
  const unique = new Set(keys);
  if (unique.size !== keys.length) fail(`${path}.required`, " must name declared properties once");
  for (const key of keys) {
    if (!Object.hasOwn(properties ?? {}, key)) fail(`${path}.required`, " must name declared properties once");
  }
}

function assertObjectProfile(record: Record<string, unknown>, path: string): void {
  if (record.additionalProperties !== false) fail(`${path}.additionalProperties`, " must be false for closed objects");
  const properties = readProperties(record, path);
  assertRequired(record, properties, path);
}

function assertArrayProfile(record: Record<string, unknown>, path: string): void {
  if (record.items === undefined) fail(`${path}.items`, " must declare a closed item schema");
  validateSchema(record.items, `${path}.items`);
  assertNonNegativeInteger(record, "minItems", path);
  assertNonNegativeInteger(record, "maxItems", path);
  assertRange(record, "minItems", "maxItems", path);
}

function assertStringProfile(record: Record<string, unknown>, path: string): void {
  assertNonNegativeInteger(record, "minLength", path);
  assertNonNegativeInteger(record, "maxLength", path);
  assertRange(record, "minLength", "maxLength", path);
  const pattern = record.pattern;
  if (pattern === undefined) return;
  if (typeof pattern !== "string") fail(`${path}.pattern`, " must be a string");
  try {
    new RegExp(pattern, "u");
  } catch {
    fail(`${path}.pattern`, " must be a valid Unicode pattern");
  }
}

function assertNumberProfile(record: Record<string, unknown>, path: string): void {
  for (const key of ["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum"])
    assertFiniteNumber(record, key, path);
  assertPositiveNumber(record, "multipleOf", path);
  assertRange(record, "minimum", "maximum", path);
  assertRange(record, "exclusiveMinimum", "exclusiveMaximum", path);
}

const PROFILE_CHECK: Readonly<
  Record<SchemaType, ((record: Record<string, unknown>, path: string) => void) | undefined>
> = {
  object: assertObjectProfile,
  array: assertArrayProfile,
  string: assertStringProfile,
  integer: assertNumberProfile,
  number: assertNumberProfile,
  boolean: undefined,
  null: undefined,
};

function assertUnion(value: Record<string, unknown>, path: string): void {
  assertKnownKeys(value, ["anyOf", "description"], path);
  const branches = value.anyOf;
  if (!isUnknownArray(branches) || branches.length === 0) fail(`${path}.anyOf`, " must be a non-empty array");
  for (const [index, branch] of branches.entries()) validateSchema(branch, `${path}.anyOf[${String(index)}]`);
}

function validateSchema(value: unknown, path: string): void {
  if (!isRecord(value)) fail(path, " must be a closed object schema");
  if (value.description !== undefined && typeof value.description !== "string")
    fail(`${path}.description`, " must be a string");
  if (Object.hasOwn(value, "anyOf")) {
    assertUnion(value, path);
    return;
  }
  const type = schemaType(value, path);
  assertKnownKeys(value, TYPE_KEYS[type], path);
  assertEnum(value, path);
  PROFILE_CHECK[type]?.(value, path);
}

export function assertClosedSchema(value: unknown, path = "$"): void {
  assertJsonData(value, path);
  validateSchema(value, path);
}
