import type { ServiceToken } from "@madarch/plugin-api";
import type {
  OperationDescriptor,
  OperationProvider,
  OperationSchema,
  OperationSpec,
} from "@madarch/contract-operations";

export interface ProviderBinding {
  readonly token: ServiceToken<OperationProvider>;
  readonly owner: string;
  readonly prefix: string;
  readonly optional?: boolean;
}

export interface CompiledOperation {
  readonly spec: OperationSpec;
  readonly descriptor: OperationDescriptor;
}

export type OperationTable = ReadonlyMap<string, CompiledOperation>;

const IDENT_RE = /^[a-z][a-z0-9-]*$/;
const OP_NAME_RE = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$/;

function assertValidSchema(name: string, schema: unknown): asserts schema is OperationSchema {
  if (!schema || typeof schema !== "object" || typeof (schema as OperationSchema).parse !== "function") {
    throw new Error(`Invalid input schema for operation: ${name}`);
  }
}

function assertNonEmpty(value: unknown, label: string, name: string, noSpace = false): void {
  const badSpace = noSpace && typeof value === "string" && /\s/.test(value);
  if (typeof value !== "string" || !value.trim() || badSpace) {
    throw new Error(`Invalid operation ${label}: ${name}`);
  }
}

function validateSpec(binding: ProviderBinding, spec: OperationSpec): void {
  const prefixDot = `${binding.prefix}.`;
  if (!spec.name.startsWith(prefixDot) || !OP_NAME_RE.test(spec.name)) {
    throw new Error(`Invalid operation name: ${spec.name}`);
  }
  assertNonEmpty(spec.description, "description", spec.name);
  assertNonEmpty(spec.permission, "permission", spec.name, true);
  assertValidSchema(spec.name, spec.inputSchema);
  if (typeof spec.handler !== "function") {
    throw new Error(`Invalid operation handler: ${spec.name}`);
  }
}

export function validateBindings(bindings: readonly ProviderBinding[]): readonly ProviderBinding[] {
  const owners = new Set<string>();
  const prefixes = new Set<string>();
  const tokens = new Set<string>();
  for (const b of bindings) {
    if (!IDENT_RE.test(b.owner) || !IDENT_RE.test(b.prefix) || !b.token.name.trim()) {
      throw new Error(`Invalid provider binding: ${b.owner}`);
    }
    if (owners.has(b.owner) || prefixes.has(b.prefix) || tokens.has(b.token.name)) {
      throw new Error(`Duplicate provider binding: ${b.owner}`);
    }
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
    validateSpec(binding, spec);
    if (table.has(spec.name)) throw new Error(`Duplicate operation: ${spec.name}`);
    const descriptor = Object.freeze({
      name: spec.name,
      owner: binding.owner,
      description: spec.description,
    });
    table.set(spec.name, Object.freeze({ spec: Object.freeze({ ...spec }), descriptor }));
  }
}

export function buildTable(
  bindings: readonly ProviderBinding[],
  resolve: (token: ServiceToken<OperationProvider>) => OperationProvider | undefined,
): OperationTable {
  const table = new Map<string, CompiledOperation>();
  for (const binding of bindings) {
    const provider = resolve(binding.token);
    if (!provider) {
      if (!binding.optional) throw new Error(`Missing operation provider: ${binding.owner}`);
      continue;
    }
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
