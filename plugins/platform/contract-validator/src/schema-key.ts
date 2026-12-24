type RecordData = Record<string, unknown>;

function sortedRecord(value: RecordData, map: (key: string) => unknown): RecordData {
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, map(key)]),
  );
}

function isRecord(value: unknown): value is RecordData {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function canonicalData(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalData);
  return isRecord(value) ? sortedRecord(value, (key) => canonicalData(value[key])) : value;
}

function schemaMember(key: string, value: unknown): unknown {
  if (key === "items") return canonicalSchema(value);
  if (["properties", "definitions", "patternProperties"].includes(key) && isRecord(value))
    return sortedRecord(value, (name) => canonicalSchema(value[name]));
  if (key === "anyOf" && Array.isArray(value)) return value.map(canonicalSchema);
  return canonicalData(value);
}

function canonicalSchema(value: unknown): unknown {
  if (!isRecord(value)) return canonicalData(value);
  const { description, ...rest } = value;
  const schema = typeof description === "string" ? rest : value;
  return sortedRecord(schema, (key) => schemaMember(key, schema[key]));
}

// Only schema-node descriptions are annotations. A property named description,
// or an enum value containing that key, is still part of the validation contract.
export function schemaKey(schema: unknown): string {
  return JSON.stringify(canonicalSchema(schema));
}
