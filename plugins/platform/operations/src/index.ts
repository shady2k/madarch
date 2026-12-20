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
const toContext = (a: A.HostAccess, signal: AbortSignal): OperationContext =>
  Object.freeze({
    principal: Object.freeze({ id: a.principal.id }),
    workspaceId: a.workspaceId,
    revision: a.revision,
    opaque: a.opaque,
    signal,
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
    return await invokeHandler(entry, parsed, toContext(access, combined), check);
  } finally {
    watcher.stop();
  }
}
function makeApi(options: OperationsOptions, state: A.GenerationState): Operations {
  const visible = (entry: CompiledOperation, availability = options.providerAvailability) => {
    try {
      const access = A.readAuthorized(options.host, entry.permission, entry.scope);
      return availability?.(access.workspaceId)(entry.descriptor.owner) !== false;
    } catch {
      return false;
    }
  };
  return Object.freeze({
    list: () => {
      A.assertActive(state);
      const snapshots = new Map<string, (owner: string) => boolean>();
      const availability = (id: string) => {
        const enabled = snapshots.get(id) ?? options.providerAvailability?.(id) ?? (() => true);
        snapshots.set(id, enabled);
        return enabled;
      };
      return [...state.table.values()].filter((e) => visible(e, availability)).map((e) => e.descriptor.name);
    },
    describe: (name: string) => {
      A.assertActive(state);
      const entry = state.table.get(name);
      return entry && visible(entry) ? entry.descriptor : undefined;
    },
    invoke: (name: string, input: unknown, signal?: AbortSignal) => execute(options, state, name, input, signal),
  });
}
const retire = (state: A.GenerationState): void => {
  state.stopped = true;
  state.abort.abort(new Error(A.ERR_STOPPED));
};
export function createOperations(options: OperationsOptions): Plugin {
  const bindings = validateBindings(options.providers ?? []);
  const active: { state?: A.GenerationState | undefined } = {};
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
      if (active.state) retire(active.state);
      active.state = state;
      ctx.effect(() => () => {
        retire(state);
        if (active.state === state) active.state = undefined;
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
