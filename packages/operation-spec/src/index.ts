import type { OperationDescriptor as D, OperationScope, OperationSpec } from "@madarch/contract-operations";
export type OperationBase = { readonly owner: string; readonly prefix: string };
export type CompiledOperation = Pick<OperationSpec, "permission" | "handler"> & {
  scope: OperationScope;
  mode: "read" | "write";
  parse: (i: unknown) => unknown;
  descriptor: D;
  schema: OperationSpec["inputSchema"];
};
const [IDENT_RE, OP_RE] = [/^[a-z][a-z0-9-]*$/, /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$/];
const OP_PREFIX = /^([a-z][a-z0-9-]*)\./;
export const assertBindingId = (b: OperationBase): void => {
  if (!IDENT_RE.test(b.owner) || !IDENT_RE.test(b.prefix)) throw new Error(`Invalid provider binding: ${b.owner}`);
};
const assertStr = (v: unknown, l: string, n: string, ns = false) => {
  if (typeof v !== "string" || !v.trim() || (ns && /\s/.test(v))) throw new Error(`Invalid operation ${l}: ${n}`);
};
type Compile = (schema: unknown) => (input: unknown) => void;
function snapshotInput(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  return structuredClone(value);
}
function compileValidator(spec: OperationSpec, compile?: Compile): (input: unknown) => unknown {
  const { name, validate } = spec;
  const schema: unknown = spec.inputSchema;
  if (!schema || typeof schema !== "object") throw new Error(`Invalid input schema for operation: ${name}`);
  if ("parse" in schema) throw new Error(`Invalid input schema for operation: ${name}`);
  if (!compile) throw new Error(`Invalid input schema for operation: ${name}; configure a contract validator`);
  const assert = compileDeclaration(name, schema, compile);
  return (input) => {
    const value = snapshotInput(input === undefined && spec.optionalInput ? {} : input);
    assert(value);
    if (validate && !validate(value)) throw new Error(`Input rejected by operation: ${name}`);
    return value;
  };
}
function compileDeclaration(name: string, schema: object, compile: Compile): (input: unknown) => void {
  try {
    return compile(schema);
  } catch (cause) {
    throw new Error(`Invalid input schema for operation: ${name}; declare it and regenerate standalone validators`, {
      cause,
    });
  }
}
const jsonReplacer = (_k: string, v: unknown): unknown => {
  if (typeof v === "function" || typeof v === "symbol" || typeof v === "bigint") throw new Error("Non-JSON value");
  return v;
};
const freeze = (v: unknown): unknown =>
  v !== null && typeof v === "object"
    ? (Object.values(v as Record<string, unknown>).forEach(freeze), Object.freeze(v))
    : v;
const cloneEx = (name: string, value: unknown): unknown => {
  const raw = JSON.stringify(value, jsonReplacer);
  if (typeof raw !== "string") throw new Error(`Invalid operation inputExample: ${name}`);
  return freeze(JSON.parse(raw) as unknown);
};
function dispatchOf(s: OperationSpec): unknown {
  return s.dispatch ? cloneEx(s.name, s.dispatch) : undefined;
}
function registeredEntityKind(s: OperationSpec): string | undefined {
  const kind = s.entityKind?.trim();
  const prefix = OP_PREFIX.exec(s.name)?.[1];
  if (!kind || !prefix) return undefined;
  const local = kind.slice(kind.lastIndexOf(".") + 1);
  return [kind, local, s.entityType?.trim()].includes(prefix) ? kind : undefined;
}
function buildDescriptor(b: OperationBase, s: OperationSpec): D {
  if (s.inputDescription !== undefined) assertStr(s.inputDescription, "inputDescription", s.name);
  if (s.entityKind !== undefined) assertStr(s.entityKind, "entityKind", s.name, true);
  if (s.entityType !== undefined) assertStr(s.entityType, "entityType", s.name);
  const ex = s.inputExample === undefined ? undefined : cloneEx(s.name, s.inputExample);
  const col = s.collection && s.mode !== "write" ? cloneEx(s.name, s.collection) : undefined;
  const loc = s.locales === undefined ? undefined : cloneEx(s.name, s.locales);
  const registeredKind = registeredEntityKind(s);
  const optional = {
    entityKind: s.entityKind,
    entityType: s.entityType,
    registeredEntityKind: registeredKind,
    objectRole: s.objectRole,
    inputDescription: s.inputDescription,
    inputExample: ex,
    collection: col,
    locales: loc,
    dispatch: dispatchOf(s),
  };
  const present = Object.fromEntries(Object.entries(optional).filter(([, value]) => value !== undefined));
  return Object.freeze({ name: s.name, owner: b.owner, description: s.description, ...present });
}
const hasExplicitInvalid = (value: unknown, allowed: readonly string[]): boolean =>
  value !== undefined && (typeof value !== "string" || !allowed.includes(value));
function checkExplicitRoleFields(s: OperationSpec): void {
  if (hasExplicitInvalid(s.mode, ["read", "write"])) throw new Error(`Invalid operation mode: ${s.name}`);
  if (hasExplicitInvalid(s.scope, ["app", "workspace"])) throw new Error(`Invalid operation scope: ${s.name}`);
}
function checkObjectRole(s: OperationSpec, mode: "read" | "write", scope: OperationScope): void {
  const role = s.objectRole;
  if (role === undefined) return;
  checkExplicitRoleFields(s);
  const valid = mode === "write" ? role === "save-view" : ["blocks", "rows", "views"].some((v) => v === role);
  if (!valid || scope !== "workspace" || (role === "rows" && !s.entityKind))
    throw new Error(`Invalid object role: ${s.name}`);
}
export function compileSpec(b: OperationBase, s: OperationSpec, compile?: Compile): CompiledOperation {
  if (!s.name.startsWith(`${b.prefix}.`) || !OP_RE.test(s.name)) throw new Error(`Invalid operation name: ${s.name}`);
  assertStr(s.description, "description", s.name);
  assertStr(s.permission, "permission", s.name, true);
  if (typeof s.handler !== "function") throw new Error(`Invalid operation handler: ${s.name}`);
  const scope: unknown = s.scope ?? "workspace";
  if (scope !== "app" && scope !== "workspace") throw new Error(`Invalid operation scope: ${s.name}`);
  const mode = s.mode === "write" ? "write" : "read";
  checkObjectRole(s, mode, scope);
  const parse = compileValidator(s, compile);
  const descriptor = buildDescriptor(b, s);
  return Object.freeze({
    permission: s.permission,
    scope,
    mode,
    parse,
    schema: s.inputSchema,
    handler: s.handler,
    descriptor,
  });
}
