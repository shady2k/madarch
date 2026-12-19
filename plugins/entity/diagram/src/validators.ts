export type JsonRecord = Readonly<Record<string, unknown>>;

export function asRecord(value: unknown, label: string): JsonRecord {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value as JsonRecord;
}

export function reqString(obj: JsonRecord, key: string, allowEmpty = false): string {
  const val = obj[key];
  if (typeof val !== "string" || (!allowEmpty && !val.trim())) {
    throw new Error(`${key} must be a non-empty string`);
  }
  return val;
}

export function optString(obj: JsonRecord, key: string, allowEmpty = false): string | undefined {
  const val = obj[key];
  if (val === undefined) return undefined;
  if (typeof val !== "string" || (!allowEmpty && !val.trim())) {
    throw new Error(`${key} must be a string`);
  }
  return val;
}

export function reqEnum<T extends string>(obj: JsonRecord, key: string, allowed: readonly T[]): T {
  const val = reqString(obj, key);
  if (!(allowed as readonly string[]).includes(val)) {
    throw new Error(`Invalid ${key}: ${val}`);
  }
  return val as T;
}

export function optEnum<T extends string>(obj: JsonRecord, key: string, allowed: readonly T[]): T | undefined {
  const val = optString(obj, key);
  if (val === undefined) return undefined;
  if (!(allowed as readonly string[]).includes(val)) {
    throw new Error(`Invalid ${key}: ${val}`);
  }
  return val as T;
}

export function optStringArray(obj: JsonRecord, key: string): readonly string[] | undefined {
  const val = obj[key];
  if (val === undefined) return undefined;
  if (!Array.isArray(val) || val.some((item) => typeof item !== "string" || !item.trim())) {
    throw new Error(`${key} must be an array of non-empty strings`);
  }
  return Object.freeze([...new Set(val as string[])]);
}

export function optInt(obj: JsonRecord, key: string, fallback: number, min: number, max: number): number {
  const val = obj[key];
  if (val === undefined) return fallback;
  if (typeof val !== "number" || !Number.isInteger(val) || val < min || val > max) {
    throw new Error(`${key} must be an integer between ${String(min)} and ${String(max)}`);
  }
  return val;
}

export function optBool(obj: JsonRecord, key: string, fallback: boolean): boolean {
  const val = obj[key];
  if (val === undefined) return fallback;
  if (typeof val !== "boolean") throw new Error(`${key} must be a boolean`);
  return val;
}

const ENTITY_ID_RE = /^[a-z0-9][a-z0-9._:-]*$/;

export function checkEntityId(id: string): string {
  if (!ENTITY_ID_RE.test(id)) throw new Error(`Invalid id: ${id}`);
  return id;
}

export function assertAllowedKeys(obj: JsonRecord, allowed: readonly string[], label: string): void {
  const set = new Set(allowed);
  for (const key of Object.keys(obj)) {
    if (!set.has(key)) throw new Error(`Unknown ${label} field: ${key}`);
  }
}
