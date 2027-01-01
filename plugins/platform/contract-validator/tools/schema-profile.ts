import { JSON_DICTIONARY_PATTERN } from "@madarch/plugin-api";
import {
  assertJsonData,
  isJsonArray,
  isJsonObject,
  type JsonData,
  type JsonObject,
  type RawJsonInput,
} from "../src/json-data.ts";
import { createReferences } from "./schema-references.ts";

type ChildSchema = (schema: JsonData | undefined, path: string) => void;

type SchemaType = "object" | "array" | "string" | "integer" | "number" | "boolean" | "null";

const TYPES = new Set<SchemaType>(["object", "array", "string", "integer", "number", "boolean", "null"]);
const COMMON = ["type", "description", "enum"];
const TYPE_KEYS: Readonly<Record<SchemaType, readonly string[]>> = {
  object: [...COMMON, "properties", "required", "additionalProperties", "patternProperties"],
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

function schemaType(record: JsonObject, path: string): SchemaType {
  const type =
    isJsonArray(record.type) && record.type.length === 2 && record.type.includes("null")
      ? record.type.find((part) => part !== "null")
      : record.type;
  if (typeof type !== "string" || !TYPES.has(type as SchemaType))
    fail(`${path}.type`, " must declare one closed profile type, optionally nullable");
  return type as SchemaType;
}

function assertKnownKeys(record: JsonObject, allowed: readonly string[], path: string): void {
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) fail(path, `.${key} is not allowed by the closed schema profile`);
  }
}

function assertEnum(record: JsonObject, path: string): void {
  const values = record.enum;
  if (values === undefined) return;
  if (!isJsonArray(values) || values.length === 0) fail(`${path}.enum`, " must be a non-empty array");
}

function assertNonNegativeInteger(record: JsonObject, key: string, path: string): void {
  const value = record[key];
  if (value === undefined) return;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0)
    fail(`${path}.${key}`, " must be a non-negative integer");
}

function assertFiniteNumber(record: JsonObject, key: string, path: string): void {
  const value = record[key];
  if (value === undefined) return;
  if (typeof value !== "number" || !Number.isFinite(value)) fail(`${path}.${key}`, " must be a finite number");
}

function assertPositiveNumber(record: JsonObject, key: string, path: string): void {
  const value = record[key];
  if (value === undefined) return;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0)
    fail(`${path}.${key}`, " must be a positive finite number");
}

function assertRange(record: JsonObject, minKey: string, maxKey: string, path: string): void {
  const min = record[minKey];
  const max = record[maxKey];
  if (typeof min === "number" && typeof max === "number" && min > max)
    fail(path, ` ${minKey} must not exceed ${maxKey}`);
}

function stringArray(value: JsonData | undefined, path: string): readonly string[] {
  if (!isJsonArray(value)) fail(`${path}.required`, " must be a string array");
  const keys: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") fail(`${path}.required`, " must be a string array");
    keys.push(item);
  }
  return keys;
}

function readProperties(record: JsonObject, path: string, child: ChildSchema): JsonObject | undefined {
  const properties = record.properties;
  if (properties === undefined) return undefined;
  if (!isJsonObject(properties)) fail(`${path}.properties`, " must be a plain object map");
  for (const [key, value] of Object.entries(properties)) {
    if (key === "__proto__") fail(`${path}.properties.${key}`, " is not supported by standalone Ajv");
    child(value, `${path}.properties.${key}`);
  }
  return properties;
}

function assertRequired(record: JsonObject, properties: JsonObject | undefined, path: string): void {
  if (record.required === undefined) return;
  const keys = stringArray(record.required, path);
  const unique = new Set(keys);
  if (unique.size !== keys.length) fail(`${path}.required`, " must name declared properties once");
  for (const key of keys) {
    if (!Object.hasOwn(properties ?? {}, key)) fail(`${path}.required`, " must name declared properties once");
  }
}

function assertDictionary(record: JsonObject, path: string, child: ChildSchema, atRoot: boolean): void {
  const patterns = record.patternProperties;
  if (atRoot) fail(path, " must not use a dictionary at the operation root");
  if (record.type !== "object" || Object.hasOwn(record, "properties") || Object.hasOwn(record, "required"))
    fail(path, " must declare a dictionary without properties, required, or a nullable type");
  if (
    !isJsonObject(patterns) ||
    Object.keys(patterns).length !== 1 ||
    !Object.hasOwn(patterns, JSON_DICTIONARY_PATTERN)
  )
    fail(`${path}.patternProperties`, " must contain only the closed dictionary pattern");
  child(patterns[JSON_DICTIONARY_PATTERN], `${path}.patternProperties[${JSON.stringify(JSON_DICTIONARY_PATTERN)}]`);
}

function assertObjectProfile(record: JsonObject, path: string, child: ChildSchema, atRoot: boolean): void {
  if (record.additionalProperties !== false) fail(`${path}.additionalProperties`, " must be false for closed objects");
  if (Object.hasOwn(record, "patternProperties")) assertDictionary(record, path, child, atRoot);
  else assertRequired(record, readProperties(record, path, child), path);
}

function assertArrayProfile(record: JsonObject, path: string, child: ChildSchema): void {
  if (record.items === undefined) fail(`${path}.items`, " must declare a closed item schema");
  child(record.items, `${path}.items`);
  assertNonNegativeInteger(record, "minItems", path);
  assertNonNegativeInteger(record, "maxItems", path);
  assertRange(record, "minItems", "maxItems", path);
}

function assertStringProfile(record: JsonObject, path: string): void {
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

function assertNumberProfile(record: JsonObject, path: string): void {
  for (const key of ["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum"])
    assertFiniteNumber(record, key, path);
  assertPositiveNumber(record, "multipleOf", path);
  assertRange(record, "minimum", "maximum", path);
  assertRange(record, "exclusiveMinimum", "exclusiveMaximum", path);
}

const PROFILE_CHECK: Readonly<
  Record<SchemaType, ((record: JsonObject, path: string, child: ChildSchema, atRoot: boolean) => void) | undefined>
> = {
  object: assertObjectProfile,
  array: assertArrayProfile,
  string: assertStringProfile,
  integer: assertNumberProfile,
  number: assertNumberProfile,
  boolean: undefined,
  null: undefined,
};

function assertUnion(value: JsonObject, path: string, branch: ChildSchema): void {
  assertKnownKeys(value, ["anyOf", "description"], path);
  const branches = value.anyOf;
  if (!isJsonArray(branches) || branches.length === 0) fail(`${path}.anyOf`, " must be a non-empty array");
  for (const [index, node] of branches.entries()) branch(node, `${path}.anyOf[${String(index)}]`);
}

function validateShape(
  value: JsonData | undefined,
  path: string,
  child: ChildSchema,
  branch: ChildSchema,
  atRoot: boolean,
): void {
  if (!isJsonObject(value)) fail(path, " must be a closed object schema");
  if (value.description !== undefined && typeof value.description !== "string")
    fail(`${path}.description`, " must be a string");
  if (Object.hasOwn(value, "anyOf")) {
    assertUnion(value, path, branch);
    return;
  }
  const type = schemaType(value, path);
  assertKnownKeys(value, TYPE_KEYS[type], path);
  assertEnum(value, path);
  PROFILE_CHECK[type]?.(value, path, child, atRoot);
}

export function assertClosedSchema(value: RawJsonInput, path = "$"): asserts value is JsonObject {
  assertJsonData(value, path);
  if (!isJsonObject(value)) fail(path, " must be a closed object schema");
  const { definitions, ...root } = value;
  if (Object.hasOwn(root, "$ref")) assertKnownKeys(value, ["$ref"], path);
  const references = createReferences(definitions, `${path}.definitions`, validate);

  function validate(node: JsonData | undefined, location: string, atRoot: boolean): void {
    if (isJsonObject(node) && Object.hasOwn(node, "$ref")) {
      assertKnownKeys(node, ["$ref"], location);
      references.follow(node.$ref, `${location}.$ref`, atRoot);
      return;
    }
    validateShape(
      node,
      location,
      (child, p) => {
        validate(child, p, false);
      },
      (branch, p) => {
        validate(branch, p, atRoot);
      },
      atRoot,
    );
  }

  validate(root, path, true);
  references.checkAll();
}
