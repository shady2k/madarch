import type { Plugin } from "@madarch/plugin-api";
import { operations } from "@madarch/contract-operations";
import type { OperationContext, Operations, Principal } from "@madarch/contract-operations";
import {
  buildTable,
  settleWrite,
  validateBindings,
  type CompiledOperation,
  type OperationTable,
  type ProviderBinding,
} from "./registry.ts";

interface HostAccess {
  readonly principal: Principal;
  readonly workspaceId: string;
  readonly revision: string;
  readonly permissions: readonly string[];
  readonly opaque: unknown;
  readonly signal: AbortSignal;
}

interface AccessChange {
  readonly workspaceId?: string;
  readonly principalId?: string;
}

interface Host {
  current(): HostAccess;
  subscribe(listener: (change?: AccessChange) => void): () => void;
}

interface OperationsOptions {
  readonly host: Host;
  readonly providers?: readonly ProviderBinding[];
}

interface GenerationState {
  stopped: boolean;
  readonly abort: AbortController;
  readonly table: OperationTable;
}

function assertActive(state: GenerationState): void {
  if (state.stopped) throw new Error("Operations registry stopped");
}

function sameAccess(a: HostAccess, b: HostAccess): boolean {
  return a.principal.id === b.principal.id && a.workspaceId === b.workspaceId && a.revision === b.revision;
}

function readAuthorized(host: Host, permission: string): HostAccess {
  const access = host.current();
  access.signal.throwIfAborted();
  if (!access.principal.id || !access.workspaceId || !access.revision) throw new Error("Forbidden");
  if (!access.permissions.includes(permission)) throw new Error("Forbidden");
  return access;
}

function isVisible(host: Host, state: GenerationState, entry: CompiledOperation): boolean {
  assertActive(state);
  try {
    readAuthorized(host, entry.spec.permission);
    return true;
  } catch {
    return false;
  }
}

function matchesChange(access: HostAccess, change?: AccessChange): boolean {
  if (!change) return true;
  const wsMatch = change.workspaceId === undefined || change.workspaceId === access.workspaceId;
  const pMatch = change.principalId === undefined || change.principalId === access.principal.id;
  return wsMatch && pMatch;
}

function verifyAccess(
  host: Host,
  state: GenerationState,
  permission: string,
  initial: HostAccess,
  signal: AbortSignal,
): void {
  assertActive(state);
  signal.throwIfAborted();
  if (!sameAccess(initial, readAuthorized(host, permission))) throw new Error("Forbidden");
}

function watch(
  host: Host,
  state: GenerationState,
  perm: string,
  initial: HostAccess,
): { signal: AbortSignal; stop(): void } {
  const controller = new AbortController();
  const stop = host.subscribe((change) => {
    if (matchesChange(initial, change)) controller.abort(new Error("Access changed"));
  });
  try {
    verifyAccess(host, state, perm, initial, controller.signal);
  } catch (error) {
    controller.abort(error);
  }
  return { signal: controller.signal, stop };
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

async function execute(
  host: Host,
  state: GenerationState,
  name: string,
  input: unknown,
  signal?: AbortSignal,
): Promise<unknown> {
  assertActive(state);
  const entry = state.table.get(name);
  if (!entry) throw new Error("Unknown operation");
  const access = readAuthorized(host, entry.spec.permission);
  const watcher = watch(host, state, entry.spec.permission, access);
  const combined = AbortSignal.any([state.abort.signal, access.signal, watcher.signal, ...(signal ? [signal] : [])]);
  const check = () => {
    verifyAccess(host, state, entry.spec.permission, access, combined);
  };
  try {
    combined.throwIfAborted();
    const parsed = entry.spec.inputSchema.parse(input);
    check();
    const result = await entry.spec.handler(parsed, toContext(access, combined));
    if (entry.spec.mode === "write") return settleWrite(result, check);
    check();
    return result;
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

export function createOperations(options: OperationsOptions): Plugin {
  const bindings = validateBindings(options.providers ?? []);
  const requires = bindings.filter((b) => !b.optional).map((b) => b.token.name);
  const optional = bindings.filter((b) => b.optional).map((b) => b.token.name);
  return {
    manifest: { id: "operations", requires, ...(optional.length ? { optional } : {}), provides: [operations.name] },
    setup(ctx) {
      const table = buildTable(bindings, (token) => ctx.get(token));
      const state: GenerationState = { stopped: false, abort: new AbortController(), table };
      ctx.effect(() => () => {
        state.stopped = true;
        state.abort.abort(new Error("Operations registry stopped"));
      });
      ctx.provide(operations, makeApi(options.host, state));
    },
  };
}
