import type { Logger, Plugin, ServiceToken } from "@madarch/plugin-api";
import * as O from "@madarch/contract-operations";
import type { ReceiptSink } from "@madarch/contract-operation-receipt";
import * as S from "@madarch/operation-scope";
import * as A from "./access.ts";
import { discover, recordReceipt, requireReceipt, resolveSink } from "./receipt.ts";
import * as R from "./registry.ts";
type Opts = {
  host: A.Host;
  startup?: { host: A.Host; bind: (invoke: O.Operations["invoke"]) => void } | undefined;
  ruleHost?: (a: O.RuleAuthority) => A.Host | undefined;
  providers?: readonly R.ProviderBinding[];
  allowRegistration?: boolean;
  providerAvailability?: (ws: string) => (o: string, name: string) => boolean;
  receiptSinkToken?: ServiceToken<ReceiptSink>;
  onReceipt?: ReceiptSink;
  validator?: { compile: (schema: unknown) => (input: unknown) => void; assertInput: (input: unknown) => void };
};
type ScopeCtx = { binding: O.RuleAuthority; onRevoked: () => void; childInvoke: O.Operations["invoke"] };
type OpState = A.GenerationState & { receiptSink?: ReceiptSink | undefined; log: Logger };
type InvokeCtx = { opt: Opts; state: OpState; scope?: ScopeCtx; client?: boolean };
const outcomeOf = (failed: boolean, settled: unknown) =>
  failed ? "rolled_back" : (R.readOutcome(settled) ?? "committed");
async function invokeHandler(
  ic: InvokeCtx,
  e: R.CompiledOperation,
  parsed: unknown,
  ctx: O.OperationContext,
  c: { verify: () => void; check: () => void; caller?: AbortSignal | undefined },
) {
  let [failed, settled]: [boolean, unknown] = [false, null];
  try {
    const raw = await e.handler(parsed, ctx);
    settled = e.mode === "write" ? R.settleWrite(raw, c.verify, c.caller) : (c.check(), raw);
  } catch {
    failed = true;
  }
  const [rs, sc] = [ic.state.receiptSink, ic.scope];
  if (sc && e.mode === "write" && rs)
    await recordReceipt(rs, sc.binding, [e.descriptor.name, parsed, settled, outcomeOf(failed, settled)], ic.state.log);
  if (failed) {
    c.check();
    throw new Error(A.ERR_FAILED);
  }
  return settled;
}
const allowedRun = (run: O.RunPrincipal, e: R.CompiledOperation) =>
  e.scope !== "app" && S.canOp(run, e.descriptor.name, e.mode);
const lookupOp = (ic: InvokeCtx, name: string) => {
  A.assertActive(ic.state);
  const e = ic.state.table.get(name);
  if (!e || (ic.client && !S.clientOperation(e, A.readAuthorized(ic.opt.host, e.permission, e.scope).clientRights)))
    throw new Error(A.ERR_NOT_FOUND);
  if (ic.scope && !allowedRun(ic.scope.binding.runPrincipal, e)) throw new Error(A.ERR_NOT_FOUND);
  requireReceipt(ic, e.mode);
  return e;
};
async function execute(ic: InvokeCtx, name: string, input: unknown, signal?: AbortSignal): Promise<unknown> {
  const { opt, state, scope } = ic;
  const e = lookupOp(ic, name);
  const access = A.readAuthorized(opt.host, e.permission, e.scope);
  const watcher = A.watch(opt.host, e.scope, access);
  A.watchScope(watcher, scope);
  const sigs = [state.abort.signal, state.pluginSignal, access.signal, watcher.signal, ...(signal ? [signal] : [])];
  const sig = AbortSignal.any(sigs);
  const verify = () => {
    A.verifyAccess(opt.host, state, e.permission, e.scope, access, watcher.signal);
    if (opt.providerAvailability?.(access.workspaceId)(e.descriptor.owner, name) === false)
      throw new Error(A.ERR_NOT_FOUND);
  };
  const check = () => {
    verify();
    if (signal?.aborted) throw new Error(A.ERR_ABORTED);
  };
  try {
    check();
    const parsed = await A.parseInput(e.parse, input, sig, check, opt.validator?.assertInput);
    const { workspaceId, revision, opaque } = access;
    const describeWorkspaceReads = (ns?: readonly string[]) => (
      check(),
      discover(opt.host, opt.providerAvailability, state, ns ?? state.table.keys(), true, ic.client)
    );
    const ctx = Object.freeze({
      ...{ principal: Object.freeze({ ...access.principal }), workspaceId, revision, opaque },
      signal: sig,
      invoke: A.bindInvoke(check, sig, scope?.childInvoke ?? ((n, i, s) => execute(ic, n, i, s))),
      describeWorkspaceReads,
      ...(scope && { runPrincipal: scope.binding.runPrincipal, scopedInvoke: scope.childInvoke }),
    });
    check();
    return await invokeHandler(ic, e, parsed, ctx, { verify, check, caller: signal });
  } finally {
    if (scope) watcher.signal.removeEventListener("abort", scope.onRevoked);
    watcher.stop();
  }
}
const makeApi = (opt: Opts, state: OpState, client = false): O.Operations => {
  const describe = (ns: Iterable<string>) => discover(opt.host, opt.providerAvailability, state, ns, false, client);
  const api: O.Operations = {
    list: () => describe(state.table.keys()).map((e) => e.name),
    describeAll: () => describe(state.table.keys()),
    describe: (name: string) => describe([name])[0],
    invoke: (name: string, input: unknown, signal?: AbortSignal) =>
      execute({ opt, state, client }, name, input, signal),
  };
  if (!client) api.forClient = (grant) => makeApi({ ...opt, host: S.clientHost(opt.host, grant) }, state, true);
  return Object.freeze(api);
};
function scopedApi(opt: Opts, state: OpState): O.ScopedOperations {
  const invoke: O.ScopedOperations["invoke"] = async (authority, permissions, name, input, signal, onRevoked) => {
    const binding = S.bindAuthority(authority);
    const host = binding && opt.ruleHost?.(binding);
    if (!binding || !host) throw new Error(A.ERR_NOT_FOUND);
    const run = (h: A.Host, n: string, inp: unknown, sg: AbortSignal) =>
      execute(
        {
          opt: { ...opt, host: S.scopedHost(h, binding, permissions, A.ERR_NOT_FOUND) },
          state,
          scope: { binding, onRevoked, childInvoke },
        },
        n,
        inp,
        sg,
      );
    const childInvoke: O.Operations["invoke"] = async (cn, ci, cs) => {
      const live = S.isLive(binding.runPrincipal) && !signal.aborted && !cs?.aborted && opt.ruleHost?.(binding);
      if (!live) throw new Error(A.ERR_NOT_FOUND);
      return run(live, cn, ci, cs ? AbortSignal.any([signal, cs]) : signal);
    };
    return run(host, name, input, signal);
  };
  return Object.freeze({ invoke });
}
function providedServices(options: Opts): string[] {
  return [
    O.operations.name,
    ...(options.allowRegistration ? [O.operationRegistry.name] : []),
    ...(options.ruleHost ? [O.scopedOperations.name] : []),
  ];
}
export function createOperations(options: Opts): Plugin {
  const { receiptSinkToken: tok, startup } = options;
  resolveSink(tok, options.onReceipt);
  const bindings = R.validateBindings(options.providers ?? []);
  const requires = [...bindings.map((b) => b.token.name), ...(tok ? [tok.name] : [])];
  let active: A.GenerationState | undefined;
  return {
    manifest: { id: "operations", requires, provides: providedServices(options) },
    setup(ctx) {
      const table = R.buildTable(bindings, (t) => ctx.get(t), options.validator?.compile);
      const receiptSink = resolveSink(tok, options.onReceipt, (t) => ctx.get(t));
      const state: OpState = {
        abort: new AbortController(),
        pluginSignal: ctx.signal,
        table,
        receiptSink,
        log: ctx.log,
      };
      A.assertActive(state);
      active?.abort.abort(new Error(A.ERR_STOPPED));
      active = state;
      ctx.effect(() => () => {
        state.abort.abort(new Error(A.ERR_STOPPED));
        if (active === state) active = undefined;
      });
      if (startup) startup.bind(makeApi({ ...options, host: startup.host }, state).invoke);
      ctx.provide(O.operations, makeApi(options, state));
      if (options.ruleHost) ctx.provide(O.scopedOperations, scopedApi(options, state));
      if (options.allowRegistration)
        ctx.provide(
          O.operationRegistry,
          R.registryApi(table, A.assertActive.bind(null, state), options.validator?.compile),
        );
    },
  };
}
