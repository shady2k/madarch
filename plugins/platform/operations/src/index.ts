import type { Plugin } from "@madarch/plugin-api";
import {
  operationRegistry as regTok,
  operations,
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
  readonly providers?: readonly ProviderBinding[];
  readonly allowRegistration?: boolean;
  readonly providerAvailability?: (workspaceId: string) => (owner: string) => boolean;
}
type Discover = NonNullable<OperationContext["describeWorkspaceReads"]>;
const toContext = (a: A.HostAccess, signal: AbortSignal, describeWorkspaceReads: Discover): OperationContext =>
  Object.freeze({
    principal: Object.freeze({ id: a.principal.id }),
    workspaceId: a.workspaceId,
    revision: a.revision,
    opaque: a.opaque,
    signal,
    describeWorkspaceReads,
  });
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
  check: () => void,
): Promise<unknown> {
  const result = await Promise.resolve()
    .then(() => entry.handler(parsed, context))
    .catch(() => {
      check();
      throw new Error(A.ERR_FAILED);
    });
  if (entry.mode === "write") return settleWrite(result, check);
  check();
  return result;
}
async function execute(
  options: OperationsOptions,
  state: A.GenerationState,
  name: string,
  input: unknown,
  signal?: AbortSignal,
): Promise<unknown> {
  const { host } = options;
  A.assertActive(state);
  const entry = state.table.get(name);
  if (!entry) throw new Error(A.ERR_NOT_FOUND);
  const access = A.readAuthorized(host, entry.permission, entry.scope);
  const watcher = A.watch(host, state, entry.permission, entry.scope, access);
  const signals = [state.abort.signal, state.pluginSignal, access.signal, watcher.signal, ...(signal ? [signal] : [])];
  const combined = AbortSignal.any(signals);
  const check = () => {
    A.verifyAccess(host, state, entry.permission, entry.scope, access, watcher.signal, signal);
    if (options.providerAvailability?.(access.workspaceId)(entry.descriptor.owner) === false)
      throw new Error(A.ERR_NOT_FOUND);
  };
  try {
    check();
    const parsed = await parseInput(entry.parse, input, combined, check);
    check();
    const context = toContext(access, combined, (names) => (check(), discover(options, state, names, true)));
    return await invokeHandler(entry, parsed, context, check);
  } finally {
    watcher.stop();
  }
}
const isWorkspaceRead = (e: CompiledOperation) => e.scope === "workspace" && e.mode === "read";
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
function retire(state: A.GenerationState): void {
  state.stopped = true;
  state.abort.abort(new Error(A.ERR_STOPPED));
}
export function createOperations(options: OperationsOptions): Plugin {
  const bindings = validateBindings(options.providers ?? []);
  let active: A.GenerationState | undefined;
  return {
    manifest: {
      id: "operations",
      requires: bindings.map((b) => b.token.name),
      provides: options.allowRegistration ? [operations.name, regTok.name] : [operations.name],
    },
    setup(ctx) {
      const table = buildTable(bindings, (token) => ctx.get(token));
      if (ctx.signal.aborted) throw new Error(A.ERR_STOPPED);
      const state: A.GenerationState = {
        stopped: false,
        abort: new AbortController(),
        pluginSignal: ctx.signal,
        table,
      };
      if (active) retire(active);
      active = state;
      ctx.effect(() => () => {
        retire(state);
        if (active === state) active = undefined;
      });
      ctx.provide(operations, makeApi(options, state));
      if (options.allowRegistration) {
        const register: OperationRegistry["register"] = (p, b) => (
          A.assertActive(state),
          registerProvider(state.table, b, p)
        );
        ctx.provide(regTok, Object.freeze({ register }));
      }
    },
  };
}
