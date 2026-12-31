import * as A from "@madarch/contract-automation";
import * as O from "@madarch/contract-operations";
import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import { dispatchSchema, idSchema } from "./automation.operation-schemas.ts";
import { AUTO_LOC, binding, operation } from "./operations-factory.ts";
import { parseDispatch, parseId } from "./rule-input.ts";
import { reads, type ResolveEventCatalog, visibleRun } from "./rule-operations.ts";
import { ownedRule, type ResolvePermissions, type ResolveWorkflows, writes } from "./write-operations.ts";

export const automationOperations: ServiceToken<O.OperationProvider> = {
  name: "operations.provider.automation",
  version: "1.0.0",
};
export function createAutomationOperations(
  resolvePermissions: ResolvePermissions,
  workflows: ResolveWorkflows = () => [],
  eventCatalog?: ResolveEventCatalog,
): Plugin {
  return {
    manifest: {
      version: "0.1.0",
      id: "automation-operations",
      requires: [A.automationStore],
      provides: [automationOperations],
    },
    setup(ctx) {
      const store = ctx.get(A.automationStore);
      if (!store) throw new Error("Automation storage unavailable");
      ctx.provide(automationOperations, {
        ...binding,
        operations: [...reads(store, eventCatalog), ...writes(store, resolvePermissions, workflows, eventCatalog)],
      });
    },
  };
}
type CancelReceipt = { outcome: "committed"; value: { id: string } };

export const cancelAutomationRun = O.defineOperation<{ id: string }, CancelReceipt>("automation.run.cancel", (raw) => {
  if (!raw || typeof raw !== "object" || !("outcome" in raw) || raw.outcome !== "committed" || !("value" in raw)) {
    throw new Error("Invalid automation cancellation receipt");
  }
  return { outcome: raw.outcome, value: parseId(raw.value) };
});

function runOps(store: A.AutomationStore, runtime: A.AutomationRuntime): readonly O.OperationSpec[] {
  const start = async ({ id, revision, dispatch }: ReturnType<typeof parseDispatch>, context: O.OperationContext) => {
    const rule = await ownedRule(store, id, context);
    if (rule.revision !== revision) throw new Error("Automation rule changed");
    const initiator =
      context.audit && context.eventId
        ? { eventId: context.eventId, actor: context.audit.actor, via: context.audit.via }
        : undefined;
    const safeParams = context.safeArgsFor?.(rule.operation, dispatch ? dispatch.input : rule.input);
    const run = await runtime.start(rule, context.signal, dispatch, initiator, safeParams);
    return { outcome: "committed", value: visibleRun(run) };
  };
  const cancel = cancelAutomationRun.implement({
    description: "Cancel a run",
    locales: AUTO_LOC.runCancel,
    permission: "automation.write",
    mode: "write",
    inputSchema: idSchema,
    parseInput: parseId,
    async handler({ id }, context) {
      if (context.runPrincipal) throw new Error("Automation management requires direct access");
      if (!(await runtime.cancel(context.workspaceId, id, context.principal.id, context.signal)))
        throw new Error("Automation run cannot be cancelled");
      return { outcome: "committed", value: { id } };
    },
  });
  return [
    operation("automation.run.start", "Queue a run", AUTO_LOC.runStart, "write", dispatchSchema, parseDispatch, start),
    cancel,
  ];
}
export function createAutomationRunOperations(): Plugin {
  return {
    manifest: {
      version: "0.1.0",
      id: "automation-run-operations",
      requires: [O.operationRegistry, A.automationRuntime, A.automationStore],
      provides: [],
    },
    setup(ctx) {
      const registry = ctx.get(O.operationRegistry);
      const runtime = ctx.get(A.automationRuntime);
      const store = ctx.get(A.automationStore);
      if (!registry || !runtime || !store) throw new Error("Automation services unavailable");
      ctx.effect(() => registry.register({ ...binding, operations: runOps(store, runtime) }, binding));
    },
  };
}
