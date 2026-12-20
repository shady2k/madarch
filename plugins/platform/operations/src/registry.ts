import type { ServiceToken } from "@madarch/plugin-api";
import type {
  OperationDescriptor as D,
  OperationProvider as Prov,
  OperationScope,
  OperationSpec,
} from "@madarch/contract-operations";
export type ProviderBinding = { token: ServiceToken<Prov>; owner: string; prefix: string };
export type CompiledOperation = Pick<OperationSpec, "permission" | "handler"> & {
  scope: OperationScope;
  mode: "read" | "write";
  parse: (i: unknown) => unknown;
  descriptor: D;
};
export type OperationTable = Map<string, CompiledOperation>;
type Base = Pick<ProviderBinding, "owner" | "prefix">;
const [IDENT_RE, OP_RE] = [/^[a-z][a-z0-9-]*$/, /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$/];
const assertId = (b: Base) => {
  if (!IDENT_RE.test(b.owner) || !IDENT_RE.test(b.prefix)) throw new Error(`Invalid provider binding: ${b.owner}`);
};
const assertStr = (v: unknown, l: string, n: string, ns = false) => {
  if (typeof v !== "string" || !v.trim() || (ns && /\s/.test(v))) throw new Error(`Invalid operation ${l}: ${n}`);
};
function compileValidator(name: string, schema: unknown): (input: unknown) => unknown {
  if (!schema || typeof schema !== "object") throw new Error(`Invalid input schema for operation: ${name}`);
  const raw = (schema as { parse?: unknown }).parse;
  if (typeof raw !== "function") throw new Error(`Invalid input schema for operation: ${name}`);
  return (input: unknown): unknown => (raw as (this: unknown, i: unknown) => unknown).call(schema, input);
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
function buildDescriptor(b: Base, s: OperationSpec): D {
  if (s.inputDescription !== undefined) assertStr(s.inputDescription, "inputDescription", s.name);
  if (s.entityKind !== undefined) assertStr(s.entityKind, "entityKind", s.name, true);
  const ex = s.inputExample === undefined ? undefined : cloneEx(s.name, s.inputExample);
  const col = s.collection && s.mode !== "write" ? cloneEx(s.name, s.collection) : undefined;
  const optional = {
    entityKind: s.entityKind,
    inputDescription: s.inputDescription,
    inputExample: ex,
    collection: col,
  };
  const present = Object.fromEntries(Object.entries(optional).filter(([, value]) => value !== undefined));
  return Object.freeze({ name: s.name, owner: b.owner, description: s.description, ...present });
}
function compileSpec(b: Base, s: OperationSpec): CompiledOperation {
  if (!s.name.startsWith(`${b.prefix}.`) || !OP_RE.test(s.name)) throw new Error(`Invalid operation name: ${s.name}`);
  assertStr(s.description, "description", s.name);
  assertStr(s.permission, "permission", s.name, true);
  if (typeof s.handler !== "function") throw new Error(`Invalid operation handler: ${s.name}`);
  const scope: unknown = s.scope ?? "workspace";
  if (scope !== "app" && scope !== "workspace") throw new Error(`Invalid operation scope: ${s.name}`);
  const mode = s.mode === "write" ? "write" : "read";
  const parse = compileValidator(s.name, s.inputSchema);
  const descriptor = buildDescriptor(b, s);
  return Object.freeze({ permission: s.permission, scope, mode, parse, handler: s.handler, descriptor });
}
export function validateBindings(bindings: readonly ProviderBinding[]): readonly ProviderBinding[] {
  const [o, p, t] = [new Set<string>(), new Set<string>(), new Set<string>()];
  for (const b of bindings) {
    assertId(b);
    if (!b.token.name.trim()) throw new Error(`Invalid provider binding: ${b.owner}`);
    if (o.has(b.owner) || p.has(b.prefix) || t.has(b.token.name))
      throw new Error(`Duplicate provider binding: ${b.owner}`);
    o.add(b.owner);
    p.add(b.prefix);
    t.add(b.token.name);
  }
  return Object.freeze(bindings.map((b) => Object.freeze({ ...b })));
}
function addProvider(table: OperationTable, b: Base, provider: Prov): CompiledOperation[] {
  if (provider.owner !== b.owner) throw new Error(`Provider owner mismatch: ${provider.owner}`);
  if (provider.prefix !== b.prefix) throw new Error(`Provider prefix mismatch: ${provider.prefix}`);
  const added = provider.operations.map((s) => compileSpec(b, s));
  const seen = new Set(table.keys());
  for (const c of added) {
    if (seen.has(c.descriptor.name)) throw new Error(`Duplicate operation: ${c.descriptor.name}`);
    seen.add(c.descriptor.name);
  }
  for (const c of added) table.set(c.descriptor.name, c);
  return added;
}
export function registerProvider(table: OperationTable, b: Base, p: Prov): () => void {
  assertId(b);
  const added = addProvider(table, b, p);
  return () => {
    for (const c of added) if (table.get(c.descriptor.name) === c) table.delete(c.descriptor.name);
  };
}
type Resolve = (token: ServiceToken<Prov>) => Prov | undefined;
export function buildTable(bindings: readonly ProviderBinding[], resolve: Resolve): OperationTable {
  const table: OperationTable = new Map();
  for (const b of bindings) {
    const p = resolve(b.token);
    if (!p) throw new Error(`Missing operation provider: ${b.owner}`);
    addProvider(table, b, p);
  }
  return table;
}
const OUT = new Set<string>(["rolled_back", "committed", "unknown"]);
const readOut = (r: unknown): "rolled_back" | "committed" | "unknown" | undefined => {
  const ok = typeof r === "object" && r !== null && !Array.isArray(r) && Object.hasOwn(r, "outcome");
  const o = ok ? (r as Record<string, unknown>).outcome : undefined;
  return typeof o === "string" && OUT.has(o) ? (o as "rolled_back" | "committed" | "unknown") : undefined;
};
function explicitUnchanged(result: unknown): boolean | undefined {
  const value = (result as { value?: unknown }).value;
  if (!value || typeof value !== "object" || !Object.hasOwn(value, "unchanged")) return undefined;
  const flag = (value as { unchanged: unknown }).unchanged;
  return typeof flag === "boolean" ? flag : undefined;
}
export function settleWrite(result: unknown, verify: () => void, callerSignal?: AbortSignal): unknown {
  const outcome = readOut(result);
  if (outcome === "unknown") return Object.freeze({ outcome: "unknown" as const });
  try {
    verify();
  } catch (error) {
    if (outcome === undefined) throw error;
    return Object.freeze({ outcome });
  }
  if (!callerSignal?.aborted) return result;
  if (outcome === undefined) throw new Error("Aborted");
  const unchanged = outcome === "committed" ? explicitUnchanged(result) : undefined;
  return Object.freeze(unchanged === undefined ? { outcome } : { outcome, unchanged });
}
