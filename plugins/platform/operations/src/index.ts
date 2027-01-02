import type { AuditRunResult, AuditTarget } from "@madarch/contract-audit";
import type { Audit, Via } from "@madarch/contract-audit";
import type { Logger, Plugin, PluginContext, ServiceToken } from "@madarch/plugin-api";
import * as O from "@madarch/contract-operations";
import type { ReceiptSink } from "@madarch/contract-operation-receipt";
import * as S from "@madarch/operation-scope";
import * as A from "./access.ts";
import { discover, requireReceipt, resolveSink } from "./receipt.ts";
import * as R from "./registry.ts";
import { append, invocationJournal, noteDenied, safeFor, type JournalContext } from "./audit.ts";
type InvocationInput = Parameters<O.Operations["invoke"]>[1];
type InvocationResult = Awaited<ReturnType<O.Operations["invoke"]>>;
type InvocationError = Parameters<typeof O.readOperationValidationIssues>[0];
type Opts = {
  host: A.Host;
  startup?: { host: A.Host; bind: (invoke: O.Operations["invoke"]) => void } | undefined;
  ruleHost?: (a: O.RuleAuthority) => A.Host | undefined;
  providers?: readonly R.ProviderBinding[];
  allowRegistration?: boolean;
  providerAvailability?: (ws: string) => (o: string, name: string) => boolean;
  receiptSinkToken?: ServiceToken<ReceiptSink>;
  onReceipt?: ReceiptSink;
  validator?: {
    compile: NonNullable<Parameters<typeof R.buildTable>[2]>;
    assertInput: (input: InvocationInput) => void;
  };
};
type ScopeCtx = { binding: O.RuleAuthority; onRevoked: () => void };
type OpState = A.GenerationState & {
  receiptSink?: ReceiptSink | undefined;
  entities: R.EntityRegistry;
  log: Logger;
  tracing: Pick<PluginContext, "withSpan" | "currentSpan">;
};
type InvokeCtx = {
  opt: Opts;
  state: OpState;
  scope?: ScopeCtx;
  client?: boolean;
  via?: Via;
  cause?: Audit["causedBy"];
  eventPurpose?: O.OperationSpec["eventPurpose"];
  startedAt?: number;
  span?: ReturnType<NonNullable<PluginContext["currentSpan"]>>;
};
const allowedRun = (run: O.RunPrincipal, e: R.CompiledOperation) =>
  e.scope !== "app" && S.canOp(run, e.descriptor.name, e.mode);
function normalizedTypes(types: readonly string[], table: ReadonlyMap<string, R.CompiledOperation>) {
  const map = O.entityTypeMap([...table.values()].map(({ descriptor }) => descriptor));
  let changed = false;
  const normalized = new Set<string>();
  for (const type of types) {
    if (type === "*" || map.known.includes(type)) normalized.add(type);
    else {
      changed = true;
      const kind = map.aliases[type];
      if (kind) normalized.add(kind);
    }
  }
  return changed ? [...normalized] : undefined;
}
function normalizeClientGrant(
  grant: Parameters<typeof S.clientHost>[1],
  table: ReadonlyMap<string, R.CompiledOperation>,
) {
  if (!grant || typeof grant !== "object") return grant;
  const types = grant.types;
  if (!Array.isArray(types) || !types.every((type): type is string => typeof type === "string")) return grant;
  const normalized = normalizedTypes(types, table);
  return normalized ? { ...grant, types: normalized } : grant;
}
function hiddenFromSurface(entry: R.CompiledOperation, client: boolean | undefined, via: Via | undefined) {
  return entry.internalToWorkspace && (client || via === "web");
}
function invocationHidden(ic: InvokeCtx, entry: R.CompiledOperation): boolean {
  return (Boolean(ic.client) || ic.cause === undefined) && Boolean(hiddenFromSurface(entry, ic.client, ic.via));
}
const lookupOp = (ic: InvokeCtx, name: string) => {
  A.assertActive(ic.state);
  const e = ic.state.table.get(name);
  if (
    !e ||
    invocationHidden(ic, e) ||
    (ic.client && !S.clientOperation(e, A.readAuthorized(ic.opt.host, e.permission, e.scope).clientRights))
  )
    throw new Error(A.ERR_NOT_FOUND);
  if (ic.scope && !allowedRun(ic.scope.binding.runPrincipal, e)) throw new Error(A.ERR_NOT_FOUND);
  requireReceipt(ic, e.mode);
  return e;
};
function traced<T>(ic: InvokeCtx, run: (call: InvokeCtx) => Promise<T>): Promise<T> {
  const { withSpan, currentSpan } = ic.state.tracing;
  const operation = () =>
    withSpan("operations.invoke", () => {
      const span = currentSpan?.();
      return run({ ...ic, startedAt: performance.now(), ...(span && { span }) });
    });
  if (currentSpan?.()?.requestId) return operation();
  return withSpan(`request.${sourceOf(ic)}`, operation, { requestId: crypto.randomUUID() });
}
function sourceOf(ic: InvokeCtx): Via {
  if (ic.scope) return ic.scope.binding.audit?.via ?? "automation:event";
  try {
    return ic.opt.host.current().via ?? ic.via ?? "system";
  } catch {
    return ic.via ?? "system";
  }
}
function execute(ic: InvokeCtx, name: string, input: InvocationInput, signal?: AbortSignal): Promise<InvocationResult> {
  return traced(ic, (call) => dispatch(call, name, input, signal));
}
async function dispatch(
  ic: InvokeCtx,
  name: string,
  input: InvocationInput,
  signal?: AbortSignal,
): Promise<InvocationResult> {
  return dispatchEntry(ic, name, input, signal, () => lookupOp(ic, name));
}
async function dispatchEntry(
  ic: InvokeCtx,
  name: string,
  input: InvocationInput,
  signal: AbortSignal | undefined,
  entry: () => R.CompiledOperation,
): Promise<InvocationResult> {
  const { opt, scope } = ic;
  const eventId = `op-receipt:${crypto.randomUUID()}`;
  let e: R.CompiledOperation;
  let access: A.HostAccess;
  try {
    e = entry();
    access = A.readAuthorized(opt.host, e.permission, e.scope);
  } catch (error) {
    await noteDenied(ic, name, eventId);
    throw error;
  }
  let watcher: ReturnType<typeof A.watch>;
  try {
    watcher = A.watch(opt.host, e.scope, access);
  } catch (error) {
    await noteDenied(ic, name, eventId);
    throw error;
  }
  try {
    A.watchScope(watcher, scope);
    return await perform(ic, e, access, input, { eventId, signal, watch: watcher.signal });
  } finally {
    if (scope) watcher.signal.removeEventListener("abort", scope.onRevoked);
    watcher.stop();
  }
}
type Call = { eventId: string; watch: AbortSignal; signal: AbortSignal | undefined };
function checks(ic: InvokeCtx, e: R.CompiledOperation, access: A.HostAccess, call: Call) {
  const { opt, state } = ic;
  const { signal, watch } = call;
  const sig = AbortSignal.any([
    state.abort.signal,
    state.pluginSignal,
    access.signal,
    watch,
    ...(signal ? [signal] : []),
  ]);
  const verify = () => {
    A.verifyAccess(opt.host, state, e.permission, e.scope, access, watch);
    if (opt.providerAvailability?.(access.workspaceId)(e.descriptor.owner, e.descriptor.name) === false)
      throw new Error(A.ERR_NOT_FOUND);
  };
  return {
    sig,
    verify,
    check: () => {
      verify();
      if (signal?.aborted) throw new Error(A.ERR_ABORTED);
    },
  };
}
function availableEntityWrite(ic: InvokeCtx, access: A.HostAccess, type: string, action: O.EntityWriteAction) {
  const { opt, state, scope } = ic;
  const entry = state.entities.writes.get(`${type}.${action}`);
  if (!entry || !matchesWrite(entry, type, action)) return;
  if (!access.permissions.includes(entry.permission)) return;
  if (!permitsDelegatedWrite(entry, access, scope)) return;
  if (opt.providerAvailability?.(access.workspaceId)(entry.descriptor.owner, entry.descriptor.name) === false) return;
  return entry;
}
function entityWriteResolver(ic: InvokeCtx, access: A.HostAccess, check: () => void) {
  return (type: string, action: O.EntityWriteAction): O.EntityWritePrimitive | undefined => {
    check();
    const entry = availableEntityWrite(ic, access, type, action);
    if (!entry) return;
    return {
      parse: entry.parse,
      write: (input, context) => entry.handler(input, { ...context, inEntityWriteTransaction: true }),
    };
  };
}
const DESCRIBED_WRITE_ACTIONS: readonly O.EntityWriteAction[] = [
  "create",
  "update",
  "relation.link",
  "relation.unlink",
  "confirm",
];
function entityWriteDescriber(ic: InvokeCtx, access: A.HostAccess, check: () => void) {
  return (type: string): Readonly<Partial<Record<O.EntityWriteAction, O.EntityWriteDescription>>> => {
    check();
    const out: Partial<Record<O.EntityWriteAction, O.EntityWriteDescription>> = {};
    for (const action of DESCRIBED_WRITE_ACTIONS) {
      const entry = availableEntityWrite(ic, access, type, action);
      const inputSchema = entry?.descriptor.inputSchema;
      if (!entry || !inputSchema) continue;
      out[action] = { operation: entry.descriptor.name, inputSchema, parse: entry.parse };
    }
    return out;
  };
}
function permitsRunEntity(run: O.RunPrincipal, entry: R.CompiledOperation, operation: string) {
  const { entityType } = entry.descriptor;
  if (run.entityTypes === undefined) return allowedRun(run, entry);
  return entityType !== undefined && run.entityTypes.includes(entityType) && S.canOp(run, operation, entry.mode);
}
function permitsDelegatedWrite(entry: R.CompiledOperation, access: A.HostAccess, scope?: ScopeCtx) {
  return (
    (!access.clientRights || S.clientOperation(entry, access.clientRights)) &&
    (!scope || permitsRunEntity(scope.binding.runPrincipal, entry, "graph.write"))
  );
}
function matchesWrite(entry: R.CompiledOperation, type: string, action: O.EntityWriteAction) {
  return (
    entry.universalWrite === action &&
    entry.mode === "write" &&
    entry.scope === "workspace" &&
    entry.permission === `${type}.write` &&
    entry.descriptor.entityType === type
  );
}
function admittedEntitySchema(ic: InvokeCtx, schemaOp: string): O.EntitySchemaMetadata | undefined {
  A.assertActive(ic.state);
  let entry: R.CompiledOperation;
  try {
    entry = lookupOp(ic, schemaOp);
    const access = A.readAuthorized(ic.opt.host, entry.permission, entry.scope);
    const available = ic.opt.providerAvailability?.(access.workspaceId) ?? (() => true);
    if (!available(entry.descriptor.owner, entry.descriptor.name)) return undefined;
  } catch {
    return undefined;
  }
  const readSchema = entry.entitySchema;
  if (!readSchema) throw new Error(`Missing entity schema metadata for ${schemaOp}`);
  return readSchema();
}
function describeWorkspaceReads(
  ic: InvokeCtx,
  check: () => void,
  ns?: readonly string[],
  kind?: "entity-schema",
  options?: { readonly includeEntitySchemas?: true },
) {
  check();
  const descriptors = discover(
    ic.opt.host,
    ic.opt.providerAvailability,
    ic.state,
    workspaceReadNames(ic.state, ns, kind),
    true,
    ic.client,
  );
  if (!options?.includeEntitySchemas) return descriptors;
  const visibleNames = new Set(descriptors.map((descriptor) => descriptor.name));
  const isVisibleSchema = (schemaOp: string) =>
    ns === undefined && kind === undefined
      ? visibleNames.has(schemaOp)
      : discover(ic.opt.host, ic.opt.providerAvailability, ic.state, [schemaOp], true, ic.client).length > 0;
  return descriptors.map((descriptor) => {
    const schemaOp = descriptor.collection?.schemaOperation;
    if (!O.isEntityCollection(descriptor) || !schemaOp || !isVisibleSchema(schemaOp)) return descriptor;
    const entitySchema = admittedEntitySchema(ic, schemaOp);
    return entitySchema === undefined ? descriptor : { ...descriptor, entitySchema };
  });
}
function entitySchemas(ic: InvokeCtx, check: () => void) {
  check();
  const { opt, state, client, scope } = ic;
  const table = state.entities.schemas;
  const names = [...table]
    .filter(([, entry]) => !scope || permitsRunEntity(scope.binding.runPrincipal, entry, "graph.types"))
    .map(([name]) => name);
  const visible = discover(opt.host, opt.providerAvailability, { ...state, table }, names, true, client);
  return new Map(
    visible.flatMap(({ name, entityType }) => {
      const schema = table.get(name)?.entitySchema;
      return schema && entityType ? [[entityType, schema()] as const] : [];
    }),
  );
}
function entityListReader(
  ic: InvokeCtx,
  { sig, check, cause }: Pick<ReturnType<typeof checks>, "sig" | "check"> & { cause: NonNullable<Audit["causedBy"]> },
): NonNullable<O.OperationContext["readEntityList"]> {
  return (type, input, signal) => {
    check();
    const entry = ic.state.entities.lists.get(type);
    if (!entry) throw new Error(A.ERR_NOT_FOUND);
    const call = { ...ic, cause };
    const invoke = A.bindInvoke(check, sig, (_name, _input, signal) =>
      dispatchEntry(call, entry.descriptor.name, input, signal, () => {
        A.assertActive(ic.state);
        const access = A.readAuthorized(ic.opt.host, entry.permission, entry.scope);
        if (ic.client && !S.clientOperation(entry, access.clientRights)) throw new Error(A.ERR_NOT_FOUND);
        if (ic.scope && !permitsRunEntity(ic.scope.binding.runPrincipal, entry, "graph.search"))
          throw new Error(A.ERR_NOT_FOUND);
        return entry;
      }),
    );
    return invoke(entry.descriptor.name, input, signal);
  };
}
function planEntityWrite(ic: InvokeCtx, access: A.HostAccess, check: () => void) {
  const { opt, state, scope } = ic;
  return (type: string, action: O.EntityWriteAction) => {
    check();
    const batch = state.table.get("graph.write");
    return Boolean(
      batch &&
      (!scope || (state.receiptSink && allowedRun(scope.binding.runPrincipal, batch))) &&
      discover(opt.host, opt.providerAvailability, state, [batch.descriptor.name], false, ic.client).length &&
      availableEntityWrite(ic, access, type, action),
    );
  };
}
function workspaceReadNames(state: OpState, names?: readonly string[], kind?: "entity-schema") {
  if (kind !== "entity-schema") return names ?? state.table.keys();
  const schemas = state.entities.schemas;
  return names ? names.filter((name) => schemas.has(name)) : schemas.keys();
}
// These are privileges of the three built-in dispatch entrypoints, not entity discovery rules.
const contextFeatures = new Map<string, { plan?: true; write?: "always" | "web"; list?: true }>([
  ["graph.types", { plan: true, write: "web" }],
  ["graph.write", { write: "always" }],
  ["graph.search", { list: true }],
]);
const allowsWriteContext = (write: "always" | "web" | undefined, via: Via | undefined) =>
  write === "always" || (write === "web" && via === "web");

function journalCallbacks(journal: JournalContext) {
  return {
    journalTarget: (target: AuditTarget) => {
      journal.target = target;
    },
    journalRun: (run: AuditRunResult) => {
      journal.run = run;
    },
  };
}

function operationContext(
  ic: InvokeCtx,
  access: A.HostAccess,
  journal: JournalContext,
  checksResult: ReturnType<typeof checks>,
  operation: string,
): O.OperationContext {
  const { eventId, audit, purpose } = journal;
  const { workspaceId, revision } = access;
  const { sig, check } = checksResult;
  const cause = { eventId, actor: audit.actor, via: audit.via };
  const control = { sig, check, cause };
  const invoke = ctxInvoke(ic, check, sig, cause, purpose);
  const features = contextFeatures.get(operation);
  return Object.freeze<O.OperationContext>({
    principal: Object.freeze({ ...access.principal }),
    workspaceId,
    revision,
    signal: sig,
    audit,
    eventPurpose: purpose,
    eventId,
    ...journalCallbacks(journal),
    invoke,
    can: (permission: string) => (check(), !ic.client && !ic.scope && access.permissions.includes(permission)),
    ...(features?.plan && {
      canPlanEntityWrite: planEntityWrite(ic, access, check),
      describeEntityWrites: entityWriteDescriber(ic, access, check),
    }),
    ...(allowsWriteContext(features?.write, ic.via) && {
      resolveEntityWrite: entityWriteResolver(ic, access, check),
    }),
    safeArgsFor: (name, value) => safeFor(ic.state.table.get(name), value),
    ...(features?.list && { readEntityList: entityListReader(ic, control) }),
    visibleEntitySchemas: () => entitySchemas(ic, check),
    describeWorkspaceReads: (ns, kind, options) =>
      describeWorkspaceReads({ ...ic, cause: control.cause }, check, ns, kind, options),
    ...(ic.scope && { runPrincipal: ic.scope.binding.runPrincipal, scopedInvoke: invoke }),
  });
}
const hasMessage = (error: InvocationError, message: string) => error instanceof Error && error.message === message;

const publicCode = (error: InvocationError) =>
  error instanceof O.PublicOperationError ? O.readOperationErrorCode(error) : undefined;
const wasAborted = (error: InvocationError, signal?: AbortSignal) =>
  signal?.aborted && hasMessage(error, A.ERR_ABORTED);

function internalFailureResponse(source: InvocationError) {
  if (source instanceof O.OperationDiagnosticError && O.isOperationDiagnosticId(source.diagnosticId)) {
    const entry = O.operationDiagnosticMessages[source.diagnosticId];
    return {
      kind: "internal",
      code: entry.code,
      message: entry.message,
    } as const;
  }
  return { kind: "internal" } as const;
}

function failureResponse(
  error: InvocationError,
  code: O.OperationErrorCode | undefined,
  internalError?: O.OperationDiagnosticError,
) {
  if (!code) return internalFailureResponse(internalError ?? error);
  const issues = O.readOperationValidationIssues(error);
  return {
    kind: "validation",
    ...(code !== "validation" ? { code } : {}),
    ...(issues && { issues }),
  } as const;
}
function failure(
  error: InvocationError,
  began: boolean,
  mode: "read" | "write",
  signal?: AbortSignal,
  internalError?: O.OperationDiagnosticError,
) {
  const code = publicCode(error);
  if (hasMessage(error, A.ERR_NOT_FOUND) || code === "access_denied")
    return { outcome: "denied", response: { kind: "denied" } } as const;
  if (wasAborted(error, signal)) return { outcome: "aborted", response: { kind: "aborted" } } as const;
  return {
    outcome: began && mode === "write" ? "rolled_back" : "failed",
    response: failureResponse(error, code, internalError),
  } as const;
}
function responseKind(value: InvocationResult) {
  if (value == null) return "empty";
  if (Array.isArray(value)) return "array";
  return typeof value === "object" ? "object" : "value";
}
function missingOwnerId(required: O.OperationSchema["required"], input: InvocationInput) {
  return (
    Array.isArray(required) &&
    required.includes("ownerId") &&
    input !== null &&
    typeof input === "object" &&
    !Array.isArray(input) &&
    !Object.hasOwn(input, "ownerId")
  );
}
async function parseOperationInput(
  ic: InvokeCtx,
  e: R.CompiledOperation,
  input: InvocationInput,
  sig: AbortSignal,
  check: () => void,
) {
  try {
    return await A.parseInput(e.parse, input, sig, check, ic.opt.validator?.assertInput);
  } catch (error) {
    if (!(error instanceof O.PublicOperationError) || error.code !== "validation") throw error;
    if (missingOwnerId(e.schema["required"], input)) {
      throw new O.PublicOperationError("owner_id_required");
    }
    throw error;
  }
}
function logHandlerFailure(
  log: OpState["log"],
  operation: string,
  mode: "read" | "write",
  eventId: string,
  error: InvocationError,
) {
  log.log("operation.handler failed", {
    operation,
    mode,
    eventId,
    error: error instanceof Error ? error.message : String(error),
  });
}
function settledResponse(outcome: string, result: InvocationResult) {
  const issue =
    outcome === "rolled_back" && result && typeof result === "object" ? O.readRollbackValidation(result) : undefined;
  if (issue) return { kind: "validation", code: issue.code, issues: [issue] } as const;
  return { kind: outcome === "committed" ? responseKind(result) : "internal" } as const;
}
async function perform(
  ic: InvokeCtx,
  e: R.CompiledOperation,
  access: A.HostAccess,
  input: InvocationInput,
  call: Call,
) {
  const journal = invocationJournal(ic, access, e, call.eventId);
  const control = checks(ic, e, access, call);
  const { sig, verify, check } = control;
  const name = e.descriptor.name;
  let parsed: InvocationInput;
  let began = false;
  let internalError: O.OperationDiagnosticError | undefined;
  try {
    check();
    parsed = await parseOperationInput(ic, e, input, sig, check);
    const ctx = operationContext(ic, access, journal, control, name);
    check();
    began = true;
    let raw: InvocationResult;
    try {
      raw = await e.handler(parsed, ctx);
    } catch (error) {
      check();
      if (error instanceof O.PublicOperationError) throw error;
      if (error instanceof O.OperationDiagnosticError) internalError = error;
      logHandlerFailure(ic.state.log, name, e.mode, call.eventId, error);
      throw new Error(A.ERR_FAILED);
    }
    const settled = e.mode === "write" ? R.settleWrite(raw, verify, call.signal) : (check(), raw);
    const outcome = R.readOutcome(settled) ?? "committed";
    await append(ic, journal, name, e.mode, outcome, parsed, e, settledResponse(outcome, settled), settled);
    return settled;
  } catch (error) {
    const { outcome, response } = failure(error, began, e.mode, call.signal, internalError);
    await append(ic, journal, name, e.mode, outcome, parsed ?? input, e, response);
    throw error;
  }
}
const ctxInvoke = (
  ic: InvokeCtx,
  check: () => void,
  sig: AbortSignal,
  cause: NonNullable<Audit["causedBy"]>,
  purpose: O.OperationSpec["eventPurpose"],
) => A.bindInvoke(check, sig, (n, i, s) => execute({ ...ic, cause, eventPurpose: purpose }, n, i, s));
const makeApi = (opt: Opts, state: OpState, client = false, via?: Via): O.Operations => {
  const describe = (ns: Iterable<string>) => {
    const names = [...ns].filter((name) => {
      const entry = state.table.get(name);
      return entry && !hiddenFromSurface(entry, client, via);
    });
    return discover(opt.host, opt.providerAvailability, state, names, false, client);
  };
  const ic: InvokeCtx = { opt, state, client, ...(via && { via }) };
  const api: O.Operations = {
    auditDenied: (name) => traced(ic, (call) => noteDenied(call, name)),
    list: () => describe(state.table.keys()).map((e) => e.name),
    describeAll: () => describe(state.table.keys()),
    describe: (name: string) => describe([name])[0],
    invoke: (name, input, signal) => execute(ic, name, input, signal),
  };
  if (!client && !via)
    api.forWeb = (grant) =>
      makeApi(grant ? { ...opt, host: S.clientHost(opt.host, grant, true) } : opt, state, false, "web");
  if (!client && !via)
    api.forClient = (grant) =>
      makeApi({ ...opt, host: S.clientHost(opt.host, normalizeClientGrant(grant, state.table)) }, state, true);
  return Object.freeze(api);
};
function scopedApi(opt: Opts, state: OpState): O.ScopedOperations {
  const invoke: O.ScopedOperations["invoke"] = async (authority, permissions, name, input, signal, onRevoked) => {
    const binding = S.bindAuthority(authority);
    if (!binding) throw new Error(A.ERR_NOT_FOUND);
    const host = opt.ruleHost?.(binding);
    const scope = { binding, onRevoked };
    if (!host) {
      await traced({ opt, state, scope }, (call) => noteDenied(call, name));
      throw new Error(A.ERR_NOT_FOUND);
    }
    const scoped = S.scopedHost(host, binding, permissions, A.ERR_NOT_FOUND);
    return execute({ opt: { ...opt, host: scoped }, state, scope }, name, input, signal);
  };
  return Object.freeze({
    invoke,
    safeArgsFor: (name: string, input: InvocationInput) => safeFor(state.table.get(name), input),
  });
}
function providedServices(options: Opts) {
  return [
    O.operations,
    ...(options.allowRegistration ? [O.operationRegistry] : []),
    ...(options.ruleHost ? [O.scopedOperations] : []),
  ];
}
export function createOperations(options: Opts): Plugin {
  const { receiptSinkToken: tok, startup } = options;
  resolveSink(tok, options.onReceipt);
  const bindings = R.validateBindings(options.providers ?? []);
  const requires = [...bindings.map((b) => b.token), ...(tok ? [tok] : [])];
  let active: A.GenerationState | undefined;
  return {
    manifest: { version: "0.1.0", id: "operations", requires, provides: providedServices(options) },
    setup(ctx) {
      const { table, entities } = R.buildTable(bindings, (t) => ctx.get(t), options.validator?.compile);
      const receiptSink = resolveSink(tok, options.onReceipt, (t) => ctx.get(t));
      const state: OpState = {
        abort: new AbortController(),
        pluginSignal: ctx.signal,
        table,
        entities,
        receiptSink,
        log: ctx.log,
        tracing: ctx,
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
          R.registryApi(table, A.assertActive.bind(null, state), options.validator?.compile, entities),
        );
    },
  };
}
