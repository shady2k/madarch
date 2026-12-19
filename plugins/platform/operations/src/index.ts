import type { Plugin } from "@madarch/plugin-api";
import { operations } from "@madarch/contract-operations";
import type { OperationContext, Operations } from "@madarch/contract-operations";
import {
  ERR_FAILED,
  ERR_INVALID_INPUT,
  ERR_NOT_FOUND,
  ERR_STOPPED,
  assertActive,
  awaitWithSignal,
  isVisible,
  readAuthorized,
  verifyAccess,
  watch,
  type GenerationState,
  type Host,
  type HostAccess,
} from "./access.ts";
import { buildTable, settleWrite, validateBindings, type ProviderBinding } from "./registry.ts";

interface OperationsOptions {
  readonly host: Host;
  readonly providers?: readonly ProviderBinding[];
}

function toContext(access: HostAccess, signal: AbortSignal): OperationContext {
  return Object.freeze({
    principal: Object.freeze({ id: access.principal.id }),
    workspaceId: access.workspaceId,
    revision: access.revision,
    opaque: access.opaque,
    signal,
  });
}

async function parseInput(
  parse: (input: unknown) => unknown,
  input: unknown,
  signal: AbortSignal,
  check: () => void,
): Promise<unknown> {
  try {
    const parsed = await awaitWithSignal(parse(input), signal);
    check();
    return parsed;
  } catch {
    check();
    throw new Error(ERR_INVALID_INPUT);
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
    throw new Error(ERR_FAILED);
  }
  if (mode === "write") return settleWrite(result, check);
  check();
  return result;
}

async function execute(
  host: Host,
  state: GenerationState,
  name: string,
  input: unknown,
  signal?: AbortSignal,
): Promise<unknown> {
  assertActive(state);
  const entry = state.table.get(name);
  if (!entry) throw new Error(ERR_NOT_FOUND);
  const access = readAuthorized(host, entry.permission);
  const watcher = watch(host, state, entry.permission, access);
  const signals = [state.abort.signal, state.pluginSignal, access.signal, watcher.signal, ...(signal ? [signal] : [])];
  const combined = AbortSignal.any(signals);
  const check = () => {
    verifyAccess(host, state, entry.permission, access, watcher.signal, signal);
  };
  try {
    check();
    const parsed = await parseInput(entry.parse, input, combined, check);
    return await invokeHandler(entry.handler, parsed, toContext(access, combined), entry.mode, check);
  } finally {
    watcher.stop();
  }
}

function makeApi(host: Host, state: GenerationState): Operations {
  return Object.freeze({
    list: () => {
      assertActive(state);
      return [...state.table.values()].filter((e) => isVisible(host, state, e)).map((e) => e.descriptor.name);
    },
    describe: (name: string) => {
      assertActive(state);
      const entry = state.table.get(name);
      return entry && isVisible(host, state, entry) ? entry.descriptor : undefined;
    },
    invoke: (name: string, input: unknown, signal?: AbortSignal) => execute(host, state, name, input, signal),
  });
}

function retire(state: GenerationState, reason: string): void {
  if (state.stopped) return;
  state.stopped = true;
  state.abort.abort(new Error(reason));
}

export function createOperations(options: OperationsOptions): Plugin {
  const bindings = validateBindings(options.providers ?? []);
  const requires = bindings.map((b) => b.token.name);
  const active: { state?: GenerationState | undefined } = {};
  return {
    manifest: { id: "operations", requires, provides: [operations.name] },
    setup(ctx) {
      const table = buildTable(bindings, (token) => ctx.get(token));
      if (ctx.signal.aborted) throw new Error(ERR_STOPPED);
      const state: GenerationState = { stopped: false, abort: new AbortController(), pluginSignal: ctx.signal, table };
      const previous = active.state;
      active.state = state;
      if (previous && previous !== state) retire(previous, ERR_STOPPED);
      ctx.effect(() => () => {
        retire(state, ERR_STOPPED);
        if (active.state === state) active.state = undefined;
      });
      ctx.provide(operations, makeApi(options.host, state));
    },
  };
}
