import type { ServiceToken } from "@madarch/plugin-api";
import type {
  OperationDescriptor,
  OperationProvider,
  OperationScope,
  OperationSpec,
} from "@madarch/contract-operations";

export interface ProviderBinding {
  readonly token: ServiceToken<OperationProvider>;
  readonly owner: string;
  readonly prefix: string;
}
export interface CompiledOperation {
  readonly permission: string;
  readonly scope: OperationScope;
  readonly mode: "read" | "write";
  readonly parse: (input: unknown) => unknown;
  readonly handler: OperationSpec["handler"];
  readonly descriptor: OperationDescriptor;
}
export type OperationTable = ReadonlyMap<string, CompiledOperation>;
const IDENT_RE = /^[a-z][a-z0-9-]*$/;
const OP_NAME_RE = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$/;
function compileValidator(name: string, schema: unknown): (input: unknown) => unknown {
  if (!schema || typeof schema !== "object") throw new Error(`Invalid input schema for operation: ${name}`);
  const desc = Object.getOwnPropertyDescriptor(schema, "parse");
  const raw: unknown = desc && "value" in desc ? desc.value : (schema as { parse?: unknown }).parse;
  if (typeof raw !== "function") throw new Error(`Invalid input schema for operation: ${name}`);
  const parse = raw as (this: unknown, input: unknown) => unknown;
  return (input: unknown): unknown => parse.call(schema, input);
}
function assertNonEmpty(value: unknown, label: string, name: string, noSpace = false): void {
  const badSpace = noSpace && typeof value === "string" && /\s/.test(value);
  if (typeof value !== "string" || !value.trim() || badSpace) throw new Error(`Invalid operation ${label}: ${name}`);
}
const jsonReplacer = (_k: string, v: unknown): unknown => {
  if (typeof v === "function" || typeof v === "symbol" || typeof v === "bigint") throw new Error("Non-JSON value");
  return v;
};
function deepFreeze(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  for (const item of Object.values(value as Record<string, unknown>)) deepFreeze(item);
  return Object.freeze(value);
}
function cloneExample(name: string, value: unknown): unknown {
  let raw: unknown;
  try {
    raw = JSON.stringify(value, jsonReplacer);
  } catch {
    throw new Error(`Invalid operation inputExample: ${name}`);
  }
  if (typeof raw !== "string") throw new Error(`Invalid operation inputExample: ${name}`);
  return deepFreeze(JSON.parse(raw) as unknown);
}
function buildDescriptor(binding: ProviderBinding, spec: OperationSpec): OperationDescriptor {
  if (spec.inputDescription !== undefined) assertNonEmpty(spec.inputDescription, "inputDescription", spec.name);
  const inputExample = spec.inputExample === undefined ? undefined : cloneExample(spec.name, spec.inputExample);
  return Object.freeze({
    name: spec.name,
    owner: binding.owner,
    description: spec.description,
    ...(spec.inputDescription !== undefined ? { inputDescription: spec.inputDescription } : {}),
    ...(inputExample === undefined ? {} : { inputExample }),
    ...(spec.collection && spec.mode !== "write"
      ? { collection: cloneExample(spec.name, spec.collection) as NonNullable<OperationSpec["collection"]> }
      : {}),
  });
}
function compileSpec(binding: ProviderBinding, spec: OperationSpec): CompiledOperation {
  if (!spec.name.startsWith(`${binding.prefix}.`) || !OP_NAME_RE.test(spec.name))
    throw new Error(`Invalid operation name: ${spec.name}`);
  assertNonEmpty(spec.description, "description", spec.name);
  assertNonEmpty(spec.permission, "permission", spec.name, true);
  const parse = compileValidator(spec.name, spec.inputSchema);
  if (typeof spec.handler !== "function") throw new Error(`Invalid operation handler: ${spec.name}`);
  const rawScope: unknown = spec.scope ?? "workspace";
  if (rawScope !== "app" && rawScope !== "workspace") throw new Error(`Invalid operation scope: ${spec.name}`);
  const scope: OperationScope = rawScope;
  return Object.freeze({
    permission: spec.permission,
    scope,
    mode: spec.mode === "write" ? "write" : "read",
    parse,
    handler: spec.handler,
    descriptor: buildDescriptor(binding, spec),
  });
}
export function validateBindings(bindings: readonly ProviderBinding[]): readonly ProviderBinding[] {
  const owners = new Set<string>();
  const prefixes = new Set<string>();
  const tokens = new Set<string>();
  for (const b of bindings) {
    if (!IDENT_RE.test(b.owner) || !IDENT_RE.test(b.prefix) || !b.token.name.trim())
      throw new Error(`Invalid provider binding: ${b.owner}`);
    if (owners.has(b.owner) || prefixes.has(b.prefix) || tokens.has(b.token.name))
      throw new Error(`Duplicate provider binding: ${b.owner}`);
    owners.add(b.owner);
    prefixes.add(b.prefix);
    tokens.add(b.token.name);
  }
  return Object.freeze(bindings.map((b) => Object.freeze({ ...b })));
}
function addProvider(
  table: Map<string, CompiledOperation>,
  binding: ProviderBinding,
  provider: OperationProvider,
): void {
  if (provider.owner !== binding.owner) throw new Error(`Provider owner mismatch: ${provider.owner}`);
  if (provider.prefix !== binding.prefix) throw new Error(`Provider prefix mismatch: ${provider.prefix}`);
  for (const spec of provider.operations) {
    const compiled = compileSpec(binding, spec);
    if (table.has(compiled.descriptor.name)) throw new Error(`Duplicate operation: ${compiled.descriptor.name}`);
    table.set(compiled.descriptor.name, compiled);
  }
}
export function buildTable(
  bindings: readonly ProviderBinding[],
  resolve: (token: ServiceToken<OperationProvider>) => OperationProvider | undefined,
): OperationTable {
  const table = new Map<string, CompiledOperation>();
  for (const binding of bindings) {
    const provider = resolve(binding.token);
    if (!provider) throw new Error(`Missing operation provider: ${binding.owner}`);
    addProvider(table, binding, provider);
  }
  return Object.freeze(table);
}
type WriteOutcome = "rolled_back" | "committed" | "unknown";
const WRITE_OUTCOMES = new Set<string>(["rolled_back", "committed", "unknown"]);
function writeOutcome(result: unknown): WriteOutcome | undefined {
  if (typeof result !== "object" || result === null || Array.isArray(result)) return undefined;
  if (!Object.hasOwn(result, "outcome")) return undefined;
  const { outcome } = result as Record<string, unknown>;
  return typeof outcome === "string" && WRITE_OUTCOMES.has(outcome) ? (outcome as WriteOutcome) : undefined;
}
export function settleWrite(result: unknown, verify: () => void): unknown {
  const outcome = writeOutcome(result);
  if (outcome === "unknown") return Object.freeze({ outcome: "unknown" as const });
  if (outcome === undefined) {
    verify();
    return result;
  }
  try {
    verify();
    return result;
  } catch {
    return Object.freeze({ outcome });
  }
}
