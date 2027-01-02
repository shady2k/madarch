import { MAX_JSON_DEPTH, type ServiceCall } from "@madarch/plugin-api";

export const MAX_JSON_INPUT_NODES = 10_000;
export type RawJsonInput = ServiceCall["args"][number];
export type JsonData = null | boolean | number | string | readonly JsonData[] | JsonObject;
export interface JsonObject {
  readonly [key: string]: JsonData | undefined;
}

export function isJsonArray(value: JsonData | undefined): value is readonly JsonData[] {
  return Array.isArray(value);
}

export function isJsonObject(value: JsonData | undefined): value is JsonObject {
  return value !== null && typeof value === "object" && !isJsonArray(value);
}

type WalkBudget = { remaining: number };

function isPlainObject(value: RawJsonInput): value is object {
  if (value === null || typeof value !== "object") return false;
  const proto = Reflect.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function assertDataDescriptors(value: object, path: string, keys: readonly string[], expectedOwnKeys: number): void {
  if (Reflect.ownKeys(value).length !== expectedOwnKeys)
    throw new Error(`${path} must contain only enumerable data fields`);
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || descriptor.get !== undefined || descriptor.set !== undefined || !descriptor.enumerable) {
      throw new Error(`${path}.${key} must be a data property`);
    }
  }
}

function isJsonPrimitive(value: RawJsonInput): value is null | string | boolean {
  return value === null || typeof value === "string" || typeof value === "boolean";
}

function assertFiniteJsonNumber(value: number, path: string): void {
  if (!Number.isFinite(value)) throw new Error(`${path} must be a finite number`);
}

function walkArray(
  value: readonly RawJsonInput[],
  path: string,
  depth: number,
  seen: Set<object>,
  budget?: WalkBudget,
): void {
  if (Reflect.ownKeys(value).length !== value.length + 1) throw new Error(`${path} must be a dense JSON array`);
  for (let index = 0; index < value.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor || descriptor.get !== undefined || descriptor.set !== undefined || !descriptor.enumerable) {
      throw new Error(`${path}[${String(index)}] must be a data property`);
    }
  }
  for (let index = 0; index < value.length; index++) {
    walkJson(value[index], `${path}[${String(index)}]`, depth + 1, seen, budget);
  }
}

function walkRecord(value: object, path: string, depth: number, seen: Set<object>, budget?: WalkBudget): void {
  if (!isPlainObject(value)) throw new Error(`${path} must be a plain object`);
  const keys = Object.keys(value);
  assertDataDescriptors(value, path, keys, keys.length);
  for (const key of keys) walkJson(readOwnData(value, key), `${path}.${key}`, depth + 1, seen, budget);
}

function consumeBudget(path: string, budget?: WalkBudget): void {
  if (budget !== undefined && --budget.remaining < 0) throw new Error(`${path} exceeds maximum JSON node count`);
}

function walkJson(value: RawJsonInput, path: string, depth: number, seen: Set<object>, budget?: WalkBudget): void {
  consumeBudget(path, budget);
  if (depth > MAX_JSON_DEPTH) throw new Error(`${path} exceeds maximum JSON depth`);
  if (isJsonPrimitive(value)) return;
  if (typeof value === "number") {
    assertFiniteJsonNumber(value, path);
    return;
  }
  if (typeof value !== "object") throw new Error(`${path} must be JSON data`);
  if (seen.has(value)) throw new Error(`${path} must not be cyclic`);
  seen.add(value);
  try {
    if (Array.isArray(value)) walkArray(value, path, depth, seen, budget);
    else walkRecord(value, path, depth, seen, budget);
  } finally {
    seen.delete(value);
  }
}

export function assertJsonData(value: RawJsonInput, path = "$", maxNodes?: number): asserts value is JsonData {
  const budget = maxNodes === undefined ? undefined : { remaining: maxNodes };
  walkJson(value, path, 0, new Set<object>(), budget);
}

// Only the named own, enumerable data property may carry a callback; do not invoke it here.
export function assertCallbackRecord(value: RawJsonInput, field: string, path: string): void {
  if (!isPlainObject(value)) {
    throw new Error(`${path} must be a plain object`);
  }
  const keys = Object.keys(value);
  assertDataDescriptors(value, path, keys, keys.length);
  const descriptor = Object.getOwnPropertyDescriptor(value, field);
  if (!descriptor?.enumerable || typeof descriptor.value !== "function") {
    throw new Error(`${path}.${field} must be a callback`);
  }
  for (const key of keys) {
    if (key !== field) assertJsonData(readOwnData(value, key), `${path}.${key}`);
  }
}

export function readOwnData(value: object, key: string): RawJsonInput {
  const raw: RawJsonInput = Object.getOwnPropertyDescriptor(value, key)?.value;
  return raw;
}
