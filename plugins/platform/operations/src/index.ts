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
type Checks = { verify: () => void; check: () => void; caller?: AbortSignal | undefined };
async function invokeHandler(entry: R.CompiledOperation, parsed: unknown, ctx: O.OperationContext, checks: Checks) {
  const { verify, check, caller } = checks;
  let result: unknown;
  try {
    result = await entry.handler(parsed, ctx);
  } catch {
    check();
    throw new Error(A.ERR_FAILED);
  }
  if (entry.mode === "write") return R.settleWrite(result, verify, caller);
  check();
  return result;
}
type DR = NonNullable<O.OperationContext["describeWorkspaceReads"]>;
const contextFor = (a: A.HostAccess, signal: AbortSignal, describeWorkspaceReads: DR, runPrincipal?: O.RunPrincipal) =>
  Object.freeze({
    principal: Object.freeze({ id: a.principal.id }),
    workspaceId: a.workspaceId,
    revision: a.revision,
    opaque: a.opaque,
    signal,
    describeWorkspaceReads,
    ...(runPrincipal ? { runPrincipal } : {}),
  });
type Invocation = [...Parameters<O.Operations["invoke"]>, onRevoked?: () => void, runPrincipal?: O.RunPrincipal];
async function execute(options: OperationsOptions, state: A.GenerationState, ...args: Invocation): Promise<unknown> {
  const [name, input, signal, onRevoked, runPrincipal] = args;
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
  const sigs = [state.abort.signal, state.pluginSignal, access.signal, watcher.signal, signal ?? watcher.signal];
  const combined = AbortSignal.any(sigs);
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
    const context = contextFor(access, combined, (ns) => (check(), discover(options, state, ns, true)), runPrincipal);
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
const strList = (v: unknown): readonly string[] | undefined =>
  Array.isArray(v) && v.every((s) => typeof s === "string") ? Object.freeze(v.slice()) : undefined;
const matchesAuth = (a: O.RuleAuthority, rp: O.RunPrincipal) =>
  [a.ruleId, a.workspaceId, a.principalId, a.runId].every((v) => typeof v === "string" && v.length > 0) &&
  [rp.runId === a.runId, rp.workspaceId === a.workspaceId, rp.principalId === a.principalId].every(Boolean);
function bindAuthority(a: O.RuleAuthority): O.RuleAuthority | undefined {
  const rp = a.runPrincipal as O.RunPrincipal | null | undefined;
  if (!rp || typeof rp !== "object" || ![rp.automationId, rp.expiresAt].every((v) => typeof v === "string")) return;
  const [allowedOperations, writeOperations] = [strList(rp.allowedOperations), strList(rp.writeOperations)];
  if (!allowedOperations || !writeOperations || !matchesAuth(a, rp)) return;
  const { runId, workspaceId, automationId, principalId, expiresAt } = rp;
  const p = { runId, workspaceId, automationId, principalId, expiresAt, allowedOperations, writeOperations };
  return Object.freeze({ ruleId: a.ruleId, workspaceId, principalId, runId, runPrincipal: Object.freeze(p) });
}
function scopedApi(options: OperationsOptions, state: A.GenerationState): O.ScopedOperations {
  const invoke: O.ScopedOperations["invoke"] = async (authority, permissions, name, input, signal, onRevoked) => {
    const binding = bindAuthority(authority);
    const host = binding && options.ruleHost?.(binding);
    if (!binding || !host) throw new Error(A.ERR_NOT_FOUND);
    const opts = { ...options, host: scopedHost(host, binding, permissions) };
    return execute(opts, state, name, input, signal, onRevoked, binding.runPrincipal);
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
      const reg: O.OperationRegistry["register"] = (p, b) => (A.assertActive(state), R.registerProvider(table, b, p));
      if (options.allowRegistration) ctx.provide(O.operationRegistry, Object.freeze({ register: reg }));
    },
  };
}
