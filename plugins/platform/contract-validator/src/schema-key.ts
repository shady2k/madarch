import {
  assertJsonData,
  isJsonArray,
  isJsonObject,
  type JsonData,
  type JsonObject,
  type RawJsonInput,
} from "./json-data.ts";

function sortedRecord(value: JsonObject, map: (key: string) => JsonData | undefined): JsonObject {
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, map(key)]),
  );
}

function canonicalData(value: JsonData): JsonData {
  if (isJsonArray(value)) return value.map(canonicalData);
  return isJsonObject(value)
    ? sortedRecord(value, (key) => canonicalOptional(value[key]))
    : Object.is(value, -0)
      ? 0
      : value;
}

function canonicalOptional(value: JsonData | undefined): JsonData | undefined {
  return value === undefined ? undefined : canonicalData(value);
}

function schemaMember(key: string, value: JsonData | undefined): JsonData | undefined {
  if (key === "items") return canonicalChild(value);
  if (["properties", "definitions", "patternProperties"].includes(key) && isJsonObject(value))
    return sortedRecord(value, (name) => canonicalChild(value[name]));
  if (key === "anyOf" && isJsonArray(value)) return value.map(canonicalSchema);
  return canonicalOptional(value);
}

function canonicalChild(value: JsonData | undefined): JsonData | undefined {
  return value === undefined ? undefined : canonicalSchema(value);
}

function canonicalSchema(value: JsonData): JsonData {
  if (!isJsonObject(value)) return canonicalData(value);
  return canonicalSchemaObject(value);
}

export function canonicalSchemaObject(value: JsonObject): JsonObject {
  const { description, ...rest } = value;
  const schema = typeof description === "string" ? rest : value;
  return sortedRecord(schema, (key) => schemaMember(key, schema[key]));
}

// Only schema-node descriptions are annotations. A property named description,
// or an enum value containing that key, is still part of the validation contract.
export function schemaKey(schema: RawJsonInput): string {
  assertJsonData(schema);
  return JSON.stringify(canonicalSchema(schema));
}
