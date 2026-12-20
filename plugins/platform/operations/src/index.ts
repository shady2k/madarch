import type { Plugin } from "@madarch/plugin-api";
import {
  operationRegistry as regTok,
  operations,
  scopedOperations,
  type RuleAuthority,
  type ScopedOperations,
  type OperationContext,
  type OperationRegistry,
  type Operations,
} from "@madarch/contract-operations";
import * as A from "./access.ts";
import {
  type CompiledOperation,
  buildTable,
  registerProvider,
  settleWrite,
  validateBindings,
  type ProviderBinding,
} from "./registry.ts";
interface OperationsOptions {
  readonly host: A.Host;
  readonly ruleHost?: (authority: RuleAuthority) => A.Host | undefined;
  readonly providers?: readonly ProviderBinding[];
  readonly allowRegistration?: boolean;
  readonly providerAvailability?: (workspaceId: string) => (owner: string) => boolean;
}
async function parseInput(parse: (i: unknown) => unknown, input: unknown, signal: AbortSignal, check: () => void) {
  try {
    return await A.awaitWithSignal(parse(input), signal);
  } catch {
    check();
    throw new Error(A.ERR_INVALID_INPUT);
  }
}
async function invokeHandler(
  entry: CompiledOperation,
  parsed: unknown,
  context: OperationContext,
  verify: () => void,
  callerSignal?: AbortSignal,
): Promise<unknown> {
  const check = () => checkCaller(verify, callerSignal);
  const result = await Promise.resolve()
    .then(() => entry.handler(parsed, context))
    .catch(() => {
      check();
      throw new Error(A.ERR_FAILED);
    });
  if (entry.mode === "write") return settleWrite(result, verify, callerSignal);
  check();
  return result;
}
const checkCaller = (verify: () => void, callerSignal?: AbortSignal) => {
  verify();
  if (callerSignal?.aborted) throw new Error(A.ERR_ABORTED);
};
type Invocation = [...Parameters<Operations["invoke"]>, onRevoked?: () => void];
async function execute(options: OperationsOptions, state: A.GenerationState, ...args: Invocation): Promise<unknown> {
  const [name, input, signal, onRevoked] = args;
  const { host } = options;
  A.assertActive(state);
  const entry = state.table.get(name);
  if (!entry || (onRevoked && entry.scope === "app")) throw new Error(A.ERR_NOT_FOUND);
  const access = A.readAuthorized(host, entry.permission, entry.scope);
  const watcher = A.watch(host, state, entry.permission, entry.scope, access);
  if (onRevoked) {
    if (watcher.signal.aborted) onRevoked();
    else watcher.signal.addEventListener("abort", onRevoked, { once: true });
  }
  const signals = [state.abort.signal, state.pluginSignal, access.signal, watcher.signal, ...(signal ? [signal] : [])];
  const combined = AbortSignal.any(signals);
  const verify = () => {
    A.verifyAccess(host, state, entry.permission, entry.scope, access, watcher.signal);
    if (options.providerAvailability?.(access.workspaceId)(entry.descriptor.owner) === false)
      throw new Error(A.ERR_NOT_FOUND);
  };
  const check = () => checkCaller(verify, signal);
  try {
    check();
    const parsed = await parseInput(entry.parse, input, combined, check);
    check();
    const context: OperationContext = Object.freeze({
      principal: Object.freeze({ id: access.principal.id }),
      workspaceId: access.workspaceId,
      revision: access.revision,
      opaque: access.opaque,
      signal: combined,
      describeWorkspaceReads: (names: readonly string[]) => (check(), discover(options, state, names, true)),
    });
    return await invokeHandler(entry, parsed, context, verify, signal);
  } finally {
    if (onRevoked) watcher.signal.removeEventListener("abort", onRevoked);
    watcher.stop();
  }
}
const isWorkspaceRead = ({ scope, mode }: CompiledOperation) => scope === "workspace" && mode === "read";
function discover(opt: OperationsOptions, state: A.GenerationState, names: Iterable<string>, scoped = false) {
  A.assertActive(state);
  const availability = (id: string) => opt.providerAvailability?.(id) ?? (() => true);
  const enabled = new Map<string, (owner: string) => boolean>();
  return [...names].flatMap((name) => {
    const e = state.table.get(name);
    if (!e || (scoped && !isWorkspaceRead(e))) return [];
    try {
      const { workspaceId } = A.readAuthorized(opt.host, e.permission, e.scope);
      const allowed = enabled.get(workspaceId) ?? availability(workspaceId);
      enabled.set(workspaceId, allowed);
      return allowed(e.descriptor.owner) ? [e.descriptor] : [];
    } catch {
      return [];
    }
  });
}
function makeApi(options: OperationsOptions, state: A.GenerationState): Operations {
  return Object.freeze({
    list: () => discover(options, state, state.table.keys()).map((e) => e.name),
    describe: (name: string) => discover(options, state, [name])[0],
    invoke: (name: string, input: unknown, signal?: AbortSignal) => execute(options, state, name, input, signal),
  });
}
function scopedHost(host: A.Host, authority: RuleAuthority, permissions: readonly string[]): A.Host {
  const ceiling = new Set(permissions);
  return {
    subscribe: (listener) => host.subscribe(listener),
    current() {
      const access = host.current();
      if (access.workspaceId !== authority.workspaceId || access.principal.id !== authority.principalId)
        throw new Error(A.ERR_NOT_FOUND);
      return { ...access, permissions: access.permissions.filter((p) => ceiling.has(p)) };
    },
  };
}
function scopedApi(options: OperationsOptions, state: A.GenerationState): ScopedOperations {
  const invoke: ScopedOperations["invoke"] = async (authority, permissions, name, input, signal, onRevoked) => {
    const binding = Object.freeze({ ...authority });
    const host = binding.ruleId && binding.workspaceId && binding.principalId && options.ruleHost?.(binding);
    if (!host) throw new Error(A.ERR_NOT_FOUND);
    return execute({ ...options, host: scopedHost(host, binding, permissions) }, state, name, input, signal, onRevoked);
  };
  return Object.freeze({ invoke });
}
const retire = (state: A.GenerationState): void => {
  state.abort.abort(new Error(A.ERR_STOPPED));
};
export function createOperations(options: OperationsOptions): Plugin {
  const bindings = validateBindings(options.providers ?? []);
  let active: A.GenerationState | undefined;
  return {
    manifest: {
      id: "operations",
      requires: bindings.map((b) => b.token.name),
      provides: [
        operations.name,
        ...(options.allowRegistration ? [regTok.name] : []),
        ...(options.ruleHost ? [scopedOperations.name] : []),
      ],
    },
    setup(ctx) {
      const table = buildTable(bindings, (token) => ctx.get(token));
      if (ctx.signal.aborted) throw new Error(A.ERR_STOPPED);
      const state = { abort: new AbortController(), pluginSignal: ctx.signal, table };
      if (active) retire(active);
      active = state;
      ctx.effect(() => () => {
        retire(state);
        if (active === state) active = undefined;
      });
      ctx.provide(operations, makeApi(options, state));
      if (options.ruleHost) ctx.provide(scopedOperations, scopedApi(options, state));
      if (options.allowRegistration) {
        const registry: OperationRegistry = {
          register: (p, b) => (A.assertActive(state), registerProvider(table, b, p)),
        };
        ctx.provide(regTok, Object.freeze(registry));
      }
    },
  };
}
