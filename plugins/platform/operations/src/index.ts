import type { Plugin } from "@madarch/plugin-api";
import {
  operationRegistry as regTok,
  operations,
  type OperationContext,
  type OperationRegistry,
  type Operations,
} from "@madarch/contract-operations";
import * as A from "./access.ts";
import { buildTable, registerProvider, settleWrite, validateBindings, type ProviderBinding } from "./registry.ts";
interface OperationsOptions {
  readonly host: A.Host;
  readonly providers?: readonly ProviderBinding[];
  readonly allowRegistration?: boolean;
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
    const p = await A.awaitWithSignal(parse(input), signal);
    check();
    return p;
  } catch {
    check();
    throw new Error(A.ERR_INVALID_INPUT);
  }
}
async function invokeHandler(
  handler: (input: unknown, context: OperationContext) => Promise<unknown>,
  parsed: unknown,
  context: OperationContext,
  mode: "read" | "write",
  check: () => void,
): Promise<unknown> {
  let result: unknown;
  try {
    result = await handler(parsed, context);
  } catch {
    check();
    throw new Error(A.ERR_FAILED);
  }
  if (mode === "write") return settleWrite(result, check);
  check();
  return result;
}
async function execute(
  host: A.Host,
  state: A.GenerationState,
  name: string,
  input: unknown,
  signal?: AbortSignal,
): Promise<unknown> {
  A.assertActive(state);
  const entry = state.table.get(name);
  if (!entry) throw new Error(A.ERR_NOT_FOUND);
  const access = A.readAuthorized(host, entry.permission, entry.scope);
  const watcher = A.watch(host, state, entry.permission, entry.scope, access);
  const signals = [state.abort.signal, state.pluginSignal, access.signal, watcher.signal, ...(signal ? [signal] : [])];
  const combined = AbortSignal.any(signals);
  const check = A.verifyAccess.bind(
    undefined,
    host,
    state,
    entry.permission,
    entry.scope,
    access,
    watcher.signal,
    signal,
  );
  try {
    check();
    const parsed = await parseInput(entry.parse, input, combined, check);
    return await invokeHandler(entry.handler, parsed, toContext(access, combined), entry.mode, check);
  } finally {
    watcher.stop();
  }
}
const makeApi = (host: A.Host, st: A.GenerationState): Operations =>
  Object.freeze({
    list: () => (
      A.assertActive(st),
      [...st.table.values()].filter((e) => A.isVisible(host, st, e)).map((e) => e.descriptor.name)
    ),
    describe: (name: string) => {
      A.assertActive(st);
      const e = st.table.get(name);
      return e && A.isVisible(host, st, e) ? e.descriptor : undefined;
    },
    invoke: (name: string, input: unknown, signal?: AbortSignal) => execute(host, st, name, input, signal),
  });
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
      ctx.provide(operations, makeApi(options.host, state));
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
