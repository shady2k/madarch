import type { Actor, Audit, AuditRunResult, AuditTarget, Via } from "@madarch/contract-audit";
import type { OperationReceipt } from "@madarch/contract-operation-receipt";
import type { RuleAuthority } from "@madarch/contract-operations";
import { safeArgsFrom } from "@madarch/operation-scope";
import type { Host, HostAccess } from "./access.ts";
import type { ReceiptSink } from "@madarch/contract-operation-receipt";
import type { Logger, PluginContext } from "@madarch/plugin-api";
import type { CompiledOperation } from "./registry.ts";
import { recordReceipt } from "./receipt.ts";

type InvokeCtx = {
  opt: { host: Host };
  state: { receiptSink?: ReceiptSink | undefined; log: Logger; table: ReadonlyMap<string, CompiledOperation> };
  startedAt?: number;
  eventPurpose?: OperationReceipt["purpose"];
  span?: ReturnType<NonNullable<PluginContext["currentSpan"]>>;
  scope?: { binding: RuleAuthority };
  via?: Via;
  cause?: Audit["causedBy"];
};
export type JournalContext = {
  workspaceId: string;
  audit: Audit;
  eventId: string;
  target?: AuditTarget;
  run?: AuditRunResult;
  purpose?: OperationReceipt["purpose"];
};

function defaultActor(binding: RuleAuthority | undefined, { principal: { id }, actor }: HostAccess): Actor {
  if (binding) return { kind: "automation", id: binding.ruleId, name: binding.ruleId };
  if (actor) return actor;
  return id === "local" ? { kind: "system", id, name: "Local owner" } : { kind: "user", id, name: id };
}
const viaFor = (ic: InvokeCtx, access: HostAccess, binding?: RuleAuthority) =>
  binding ? (binding.audit?.via ?? "automation:event") : (access.via ?? ic.via ?? "system");
const copy = (values: readonly string[]) => Object.freeze([...values]);
function granted(access: HostAccess, denied: boolean, run?: RuleAuthority["runPrincipal"]) {
  const rights = access.clientRights;
  return Object.freeze({
    permissions: copy(denied ? [] : access.permissions),
    ...(rights && { actions: copy(rights.actions), types: copy(rights.types) }),
    ...(run && {
      allowedOperations: run.allowedOperations,
      writeOperations: run.writeOperations,
      expiresAt: run.expiresAt,
    }),
  });
}
const freezeCause = (cause?: Audit["causedBy"]) =>
  cause && { causedBy: Object.freeze({ ...cause, actor: Object.freeze({ ...cause.actor }) }) };
const ruleOf = (ic: InvokeCtx) => ic.scope?.binding;
const provenanceFor = (ic: InvokeCtx, binding?: RuleAuthority) => ic.cause ?? binding?.audit?.causedBy;
const actorFor = (binding: RuleAuthority | undefined, access: HostAccess, via: Via) =>
  binding?.audit?.actor ??
  (via === "system" && !access.permissions.includes("workspace.owner")
    ? ({ kind: "system", id: "system", name: "System" } as const)
    : defaultActor(binding, access));
export function auditFor(ic: InvokeCtx, access: HostAccess, denied = false): Audit {
  const binding = ruleOf(ic);
  const via = viaFor(ic, access, binding);
  const actor = actorFor(binding, access, via);
  return Object.freeze({
    actor: Object.freeze({ ...actor }),
    via,
    ...(access.issuedBy && { issuedBy: access.issuedBy }),
    effectivePrincipal: Object.freeze({
      id: access.principal.id,
      revision: access.revision,
      scope: granted(access, denied, binding?.runPrincipal),
    }),
    ...freezeCause(provenanceFor(ic, binding)),
    ...(binding && { runId: binding.runId }),
  });
}
export function invocationJournal(
  ic: InvokeCtx,
  access: HostAccess,
  entry: CompiledOperation,
  eventId: string,
): JournalContext {
  return {
    workspaceId: access.workspaceId,
    audit: auditFor(ic, access),
    eventId,
    purpose: entry.eventPurpose ?? (entry.mode === "write" ? ic.eventPurpose : undefined),
  };
}
export const safeFor = (e: CompiledOperation | undefined, input: Parameters<typeof safeArgsFrom>[2]) =>
  e ? safeArgsFrom(e.schema, e.descriptor.dispatch, input) : null;
// The live journal re-reads this list on append. Do not let that read append back into the journal.
const isLiveJournalRead = (operation: string, mode: OperationReceipt["mode"], outcome: OperationReceipt["outcome"]) =>
  operation === "events.list" && mode === "read" && outcome === "committed";

function receiptMetadata(
  context: JournalContext,
  e: CompiledOperation | undefined,
  mode: OperationReceipt["mode"],
  outcome: OperationReceipt["outcome"],
) {
  const genericTitle =
    mode === "read"
      ? { en: { title: "Read data" }, ru: { title: "Чтение данных" } }
      : { en: { title: "Write data" }, ru: { title: "Запись данных" } };
  const allowed = outcome !== "denied";
  return {
    title: (allowed && e?.descriptor.locales) || genericTitle,
    ...(allowed && context.target && { target: context.target }),
    ...(context.run && { run: context.run }),
  };
}

export function append(
  ic: InvokeCtx,
  context: JournalContext,
  operation: string,
  mode: OperationReceipt["mode"],
  outcome: OperationReceipt["outcome"],
  args: Parameters<typeof safeFor>[1],
  e: CompiledOperation | undefined,
  response: NonNullable<OperationReceipt["response"]>,
  result: Parameters<typeof recordReceipt>[2] = response,
) {
  const { receiptSink, log } = ic.state;
  if (!receiptSink || !context.workspaceId) return;
  if (isLiveJournalRead(operation, mode, outcome)) return;
  const { audit, eventId: id, workspaceId } = context;
  const binding = ic.scope?.binding;
  return recordReceipt(
    receiptSink,
    {
      id,
      workspaceId,
      audit,
      purpose: context.purpose,
      ...ic.span,
      ...(ic.startedAt !== undefined && { durationMs: performance.now() - ic.startedAt }),
      operation,
      mode,
      outcome,
      ...receiptMetadata(context, e, mode, outcome),
      response,
      safeArgs: safeFor(e, args),
      ...(binding && { runId: binding.runId, automationId: binding.ruleId }),
    },
    result,
    log,
  );
}
const deniedEntry = (ic: InvokeCtx, name: string, context: JournalContext) => {
  const entry = ic.state.table.get(name);
  return append(
    ic,
    { ...context, purpose: entry?.eventPurpose },
    entry?.descriptor.name ?? "unknown",
    entry?.mode ?? "read",
    "denied",
    undefined,
    undefined,
    { kind: "denied" },
  );
};
export async function noteDenied(ic: InvokeCtx, name: string, eventId = `op-receipt:${crypto.randomUUID()}`) {
  try {
    const binding = ic.scope?.binding;
    if (binding) {
      const access = {
        workspaceId: binding.workspaceId,
        principal: { id: binding.principalId },
        revision: "unavailable",
        permissions: [],
        opaque: undefined,
        signal: AbortSignal.abort(),
      };
      await deniedEntry(ic, name, { workspaceId: binding.workspaceId, audit: auditFor(ic, access, true), eventId });
      return;
    }
    const current = ic.opt.host.current();
    if (current.principal.id && current.workspaceId)
      await deniedEntry(ic, name, { workspaceId: current.workspaceId, audit: auditFor(ic, current, true), eventId });
  } catch {
    /* An unavailable identity cannot be attributed. */
  }
}
