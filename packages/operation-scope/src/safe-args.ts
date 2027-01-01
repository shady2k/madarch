import type { SafeJson } from "@madarch/contract-audit";
import type { OperationDispatch, OperationSchema } from "@madarch/contract-operations";
import { redactAuditValue } from "./redact.ts";

type ScopeValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly ScopeValue[]
  | { readonly [key: string]: ScopeValue };
type ScopeRecord = Readonly<Record<string, ScopeValue>>;

const object = (v: ScopeValue): ScopeRecord | undefined =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as ScopeRecord) : undefined;
const safeKey = (key: string) =>
  !/password|passwd|secret|authorization|api[_-]?key|cookie|credential|private[_-]?key|token|bearer|grant|headers?|raw[_-]?(?:body|webhook)/i.test(
    key,
  ) && !["__proto__", "constructor", "prototype"].includes(key);

type Projection = {
  definitions: ScopeValue;
  visiting: Set<string>;
};

function compilePatterns(raw: ScopeValue): [RegExp, ScopeValue][] | undefined {
  try {
    return Object.entries(object(raw) ?? {}).map(([pattern, field]) => [new RegExp(pattern, "u"), field]);
  } catch {
    return undefined;
  }
}

function objectFields(schema: ScopeRecord, value: ScopeValue, depth: number, context: Projection) {
  const declared = object(schema.properties);
  const fields = object(value);
  const patterns = compilePatterns(schema.patternProperties);
  if (!fields || !patterns || (!declared && patterns.length === 0)) return undefined;
  return Object.fromEntries(
    Object.keys(fields).flatMap((key) => {
      if (!safeKey(key)) return [];
      const matching = patterns.filter(([pattern]) => pattern.test(key)).map(([, field]) => field);
      if (declared && Object.hasOwn(declared, key)) matching.push(declared[key]);
      // The closed operation profile has exactly one schema for each allowed key.
      if (matching.length !== 1) return [];
      const item = project(matching[0], fields[key], depth + 1, context);
      return item === undefined ? [] : [[key, item]];
    }),
  );
}
function scalar(types: readonly ScopeValue[], value: ScopeValue): SafeJson | undefined {
  if (value === null) return types.includes("null") ? null : undefined;
  if (types.includes("integer") && Number.isInteger(value)) return redactAuditValue(value);
  const kind = typeof value;
  return types.includes(kind) && ["string", "boolean", "number"].includes(kind) ? redactAuditValue(value) : undefined;
}
function matchesRequired(branch: ScopeValue, value: ScopeValue): boolean {
  const required = get(branch, "required");
  if (!Array.isArray(required)) return true;
  const fields = object(value);
  const properties = get(branch, "properties");
  return (
    fields !== undefined &&
    (required as readonly ScopeValue[]).every((key) => {
      if (typeof key !== "string" || !Object.hasOwn(fields, key)) return false;
      const choices = get(get(properties, key), "enum");
      return !Array.isArray(choices) || choices.includes(fields[key]);
    })
  );
}
function alternatives(branches: readonly ScopeValue[], value: ScopeValue, depth: number, context: Projection) {
  const choices = branches
    .filter((branch) => matchesRequired(branch, value))
    .map((branch) => project(branch, value, depth + 1, context))
    .filter((item) => item !== undefined);
  return choices.length === 1 ? choices[0] : undefined;
}
const schemaAt = (raw: ScopeValue, depth: number) => (depth <= 24 ? object(raw) : undefined);
function projectReference(
  ref: ScopeValue,
  value: ScopeValue,
  depth: number,
  context: Projection,
): SafeJson | undefined {
  const name =
    typeof ref === "string" ? /^#\/definitions\/([A-Za-z_][A-Za-z0-9_-]*)(?![\s\S])/u.exec(ref)?.[1] : undefined;
  if (!name || context.visiting.has(name)) return undefined;
  const definition = get(context.definitions, name);
  if (definition === undefined) return undefined;
  context.visiting.add(name);
  try {
    return project(definition, value, depth + 1, context);
  } finally {
    context.visiting.delete(name);
  }
}
function project(raw: ScopeValue, value: ScopeValue, depth: number, context: Projection): SafeJson | undefined {
  const schema = schemaAt(raw, depth);
  if (!schema) return undefined;
  if (Object.hasOwn(schema, "$ref")) return projectReference(schema.$ref, value, depth, context);
  if (Array.isArray(schema.anyOf)) return alternatives(schema.anyOf as readonly ScopeValue[], value, depth, context);
  const types = Array.isArray(schema.type) ? schema.type : [schema.type];
  if (value === null) return scalar(types, value);
  if (types.includes("object")) return objectFields(schema, value, depth, context);
  return types.includes("array") ? projectArray(schema.items, value, depth, context) : scalar(types, value);
}
const projectArray = (items: ScopeValue, value: ScopeValue, depth: number, context: Projection) =>
  Array.isArray(value)
    ? (value as readonly ScopeValue[]).map((item) => project(items, item, depth + 1, context) ?? null)
    : undefined;
const get = (value: ScopeValue, key: string): ScopeValue => {
  const row = object(value);
  return row && Object.hasOwn(row, key) ? row[key] : undefined;
};
const stringList = (raw: ScopeValue) => Array.isArray(raw) && raw.every((v) => typeof v === "string");
const validField = (field: OperationDispatch["fields"][number], raw: ScopeValue) =>
  field.type === "entity-kinds" || field.type === "choice-list"
    ? stringList(raw)
    : field.type === "number"
      ? typeof raw === "number" && Number.isFinite(raw)
      : typeof raw === "string";
function set(out: Record<string, SafeJson>, path: readonly string[], raw: SafeJson) {
  const last = path.at(-1);
  if (last === undefined) return;
  let target = out;
  for (const key of path.slice(0, -1)) {
    const child = object(target[key]);
    target = (child ?? (target[key] = {})) as Record<string, SafeJson>;
  }
  target[last] = raw;
}
function fromDispatch(dispatch: OperationDispatch | undefined, value: ScopeValue): SafeJson {
  const out: Record<string, SafeJson> = {};
  for (const field of dispatch?.fields ?? []) {
    const { path } = field;
    if (!path.every(safeKey)) continue;
    const raw = path.reduce(get, value);
    if (validField(field, raw)) set(out, path, redactAuditValue(raw));
  }
  return Object.keys(out).length ? out : null;
}

export function safeArgsFrom(
  schema: OperationSchema,
  dispatch: OperationDispatch | undefined,
  value: unknown,
): SafeJson {
  if ("parse" in schema) return fromDispatch(dispatch, value as ScopeValue);
  return (
    project(schema as ScopeValue, value as ScopeValue, 0, {
      definitions: get(schema as ScopeValue, "definitions"),
      visiting: new Set(),
    }) ?? null
  );
}
