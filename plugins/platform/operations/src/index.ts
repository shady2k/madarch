import type { Plugin } from "@madarch/plugin-api";
import * as O from "@madarch/contract-operations";
import * as A from "./access.ts";
import * as R from "./registry.ts";
interface OperationsOptions {
  readonly host: A.Host;
  readonly ruleHost?: (authority: O.RuleAuthority) => A.Host | undefined;
  readonly providers?: readonly R.ProviderBinding[];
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
  entry: R.CompiledOperation,
  parsed: unknown,
  context: O.OperationContext,
  checks: { verify: () => void; check: () => void; caller?: AbortSignal | undefined },
): Promise<unknown> {
  const { verify, check, caller } = checks;
  let result: unknown;
  try {
    result = await entry.handler(parsed, context);
  } catch {
    check();
    throw new Error(A.ERR_FAILED);
  }
  if (entry.mode === "write") return R.settleWrite(result, verify, caller);
  check();
  return result;
}
const contextFor = (
  { principal, workspaceId, revision, opaque }: A.HostAccess,
  signal: AbortSignal,
  describeWorkspaceReads: NonNullable<O.OperationContext["describeWorkspaceReads"]>,
): O.OperationContext =>
  Object.freeze({
    principal: Object.freeze({ id: principal.id }),
    workspaceId,
    revision,
    opaque,
    signal,
    describeWorkspaceReads,
  });
type Invocation = [...Parameters<O.Operations["invoke"]>, onRevoked?: () => void];
async function execute(options: OperationsOptions, state: A.GenerationState, ...args: Invocation): Promise<unknown> {
  const [name, input, signal, onRevoked] = args;
  const host = options.host;
  A.assertActive(state);
  const entry = state.table.get(name);
  if (!entry || (onRevoked && entry.scope === "app")) throw new Error(A.ERR_NOT_FOUND);
  const access = A.readAuthorized(host, entry.permission, entry.scope);
  const watcher = A.watch(host, entry.scope, access);
  if (onRevoked) {
    if (watcher.signal.aborted) onRevoked();
    else watcher.signal.addEventListener("abort", onRevoked, { once: true });
  }
  const combined = AbortSignal.any([
    state.abort.signal,
    state.pluginSignal,
    access.signal,
    watcher.signal,
    signal ?? watcher.signal,
  ]);
  const verify = () => {
    A.verifyAccess(host, state, entry.permission, entry.scope, access, watcher.signal);
    if (options.providerAvailability?.(access.workspaceId)(entry.descriptor.owner) === false)
      throw new Error(A.ERR_NOT_FOUND);
  };
  const check = () => {
    verify();
    if (signal?.aborted) throw new Error(A.ERR_ABORTED);
  };
  try {
    check();
    const parsed = await parseInput(entry.parse, input, combined, check);
    check();
    const context = contextFor(access, combined, (names) => (check(), discover(options, state, names, true)));
    return await invokeHandler(entry, parsed, context, { verify, check, caller: signal });
  } finally {
    if (onRevoked) watcher.signal.removeEventListener("abort", onRevoked);
    watcher.stop();
  }
}
const isWorkspaceRead = ({ scope, mode }: R.CompiledOperation) => scope === "workspace" && mode === "read";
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
function makeApi(options: OperationsOptions, state: A.GenerationState): O.Operations {
  return Object.freeze({
    list: () => discover(options, state, state.table.keys()).map((e) => e.name),
    describeAll: () => discover(options, state, state.table.keys()),
    describe: (name: string) => discover(options, state, [name])[0],
    invoke: (name: string, input: unknown, signal?: AbortSignal) => execute(options, state, name, input, signal),
  });
}
function scopedHost(host: A.Host, authority: O.RuleAuthority, permissions: readonly string[]): A.Host {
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
function scopedApi(options: OperationsOptions, state: A.GenerationState): O.ScopedOperations {
  const invoke: O.ScopedOperations["invoke"] = async (authority, permissions, name, input, signal, onRevoked) => {
    const binding = Object.freeze({ ...authority });
    const host = binding.ruleId && binding.workspaceId && binding.principalId && options.ruleHost?.(binding);
    if (!host) throw new Error(A.ERR_NOT_FOUND);
    return execute({ ...options, host: scopedHost(host, binding, permissions) }, state, name, input, signal, onRevoked);
  };
  return Object.freeze({ invoke });
}
export function createOperations(options: OperationsOptions): Plugin {
  const bindings = R.validateBindings(options.providers ?? []);
  const requires = bindings.map((b) => b.token.name);
  const provides = [O.operations.name];
  if (options.allowRegistration) provides.push(O.operationRegistry.name);
  if (options.ruleHost) provides.push(O.scopedOperations.name);
  let active: A.GenerationState | undefined;
  return {
    manifest: { id: "operations", requires, provides },
    setup(ctx) {
      const table = R.buildTable(bindings, (token) => ctx.get(token));
      const state = { abort: new AbortController(), pluginSignal: ctx.signal, table };
      A.assertActive(state);
      active?.abort.abort(new Error(A.ERR_STOPPED));
      active = state;
      ctx.effect(() => () => {
        state.abort.abort(new Error(A.ERR_STOPPED));
        if (active === state) active = undefined;
      });
      ctx.provide(O.operations, makeApi(options, state));
      if (options.ruleHost) ctx.provide(O.scopedOperations, scopedApi(options, state));
      if (options.allowRegistration) {
        const registry: O.OperationRegistry = {
          register: (p, b) => (A.assertActive(state), R.registerProvider(table, b, p)),
        };
        ctx.provide(O.operationRegistry, Object.freeze(registry));
      }
    },
  };
}
