import * as A from "@madarch/contract-automation";
import * as O from "@madarch/contract-operations";
import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import { emptySchema, idSchema, revisionSchema } from "./automation.operation-schemas.ts";
import { parseEmpty, parseId, parseRevision, parseRule, parseUpdate } from "./rule-input.ts";

export const automationOperations: ServiceToken<O.OperationProvider> = {
  name: "operations.provider.automation",
  version: "1.0.0",
};

type ResolvePermissions = (context: O.OperationContext) => readonly string[];
const binding = { owner: "automation-operations", prefix: "automation" };
function operation<T>(
  name: string,
  description: string,
  mode: "read" | "write",
  inputSchema: O.OperationSpec["inputSchema"],
  parse: (input: unknown) => T,
  handler: (value: T, context: O.OperationContext) => Promise<unknown>,
): O.OperationSpec {
  const isDeclarative = !("parse" in inputSchema);
  return {
    name,
    description,
    mode,
    permission: `automation.${mode}`,
    inputSchema,
    handler: (input, context) => {
      if (mode === "write" && context.runPrincipal) throw new Error("Automation management requires direct access");
      return handler(isDeclarative ? parse(input) : (input as T), context);
    },
  };
}
function reads(store: A.AutomationStore): readonly O.OperationSpec[] {
  return [
    operation("automation.rule.list", "List automation rules", "read", emptySchema, parseEmpty, async (_, ctx) => ({
      items: await store.listRules(ctx.workspaceId, ctx.signal),
    })),
    operation("automation.rule.get", "Read an automation rule", "read", idSchema, parseId, async ({ id }, ctx) => ({
      rule: (await store.getRule(ctx.workspaceId, id, ctx.signal)) ?? null,
    })),
    operation("automation.run.list", "List automation runs", "read", emptySchema, parseEmpty, async (_, ctx) => ({
      items: await store.listRuns(ctx.workspaceId, ctx.signal),
    })),
    operation(
      "automation.run.get",
      "Read an automation run and its progress",
      "read",
      idSchema,
      parseId,
      async ({ id }, ctx) => {
        const run = await store.getRun(ctx.workspaceId, id, ctx.signal);
        return run ? { run, progress: await store.listProgress(ctx.workspaceId, id, ctx.signal) } : { run: null };
      },
    ),
  ];
}

async function ownedRule(store: A.AutomationStore, id: string, ctx: O.OperationContext): Promise<A.AutomationRule> {
  const rule = await store.getRule(ctx.workspaceId, id, ctx.signal);
  if (rule?.principalId !== ctx.principal.id) throw new Error("Automation rule not found");
  return rule;
}

async function save(store: A.AutomationStore, rule: A.AutomationRule, expected: string | null, signal: AbortSignal) {
  if (!(await store.saveRule(rule, expected, signal))) throw new Error("Automation rule changed");
  return { outcome: "committed" as const, value: rule };
}
function updateRule(store: A.AutomationStore, resolvePermissions: ResolvePermissions): O.OperationSpec {
  return operation(
    "automation.rule.update",
    "Update an automation rule",
    "write",
    { parse: parseUpdate },
    parseUpdate,
    async (input, ctx) => {
      const { id, revision, ...patch } = input;
      const { input: previousInput, ...current } = await ownedRule(store, id, ctx);
      void previousInput;
      const live = new Set(resolvePermissions(ctx));
      const permissions = current.permissions.filter((permission) => live.has(permission));
      return save(store, { ...current, ...patch, permissions, revision: crypto.randomUUID() }, revision, ctx.signal);
    },
  );
}
function writes(store: A.AutomationStore, resolvePermissions: ResolvePermissions): readonly O.OperationSpec[] {
  return [
    operation(
      "automation.rule.create",
      "Create an automation rule",
      "write",
      { parse: parseRule },
      parseRule,
      (input, ctx) =>
        save(
          store,
          {
            ...input,
            workspaceId: ctx.workspaceId,
            principalId: ctx.principal.id,
            ruleId: crypto.randomUUID(),
            revision: crypto.randomUUID(),
            permissions: resolvePermissions(ctx),
          },
          null,
          ctx.signal,
        ),
    ),
    updateRule(store, resolvePermissions),
    operation(
      "automation.rule.delete",
      "Delete an automation rule",
      "write",
      revisionSchema,
      parseRevision,
      async ({ id, revision }, ctx) => {
        await ownedRule(store, id, ctx);
        if (!(await store.deleteRule(ctx.workspaceId, id, revision, ctx.signal)))
          throw new Error("Automation rule changed");
        return { outcome: "committed", value: { id } };
      },
    ),
  ];
}
export function createAutomationOperations(resolvePermissions: ResolvePermissions): Plugin {
  return {
    manifest: {
      id: "automation-operations",
      requires: [A.automationStore.name],
      provides: [automationOperations.name],
    },
    setup(ctx) {
      const store = ctx.get(A.automationStore);
      if (!store) throw new Error("Automation storage unavailable");
      ctx.provide(automationOperations, {
        ...binding,
        operations: [...reads(store), ...writes(store, resolvePermissions)],
      });
    },
  };
}
export function createAutomationRunOperations(): Plugin {
  return {
    manifest: {
      id: "automation-run-operations",
      requires: [O.operationRegistry.name, A.automationRuntime.name, A.automationStore.name],
      provides: [],
    },
    setup(ctx) {
      const registry = ctx.get(O.operationRegistry);
      const runtime = ctx.get(A.automationRuntime);
      const store = ctx.get(A.automationStore);
      if (!registry || !runtime || !store) throw new Error("Automation services unavailable");
      const start = async ({ id, revision }: ReturnType<typeof parseRevision>, context: O.OperationContext) => {
        const rule = await ownedRule(store, id, context);
        if (rule.revision !== revision) throw new Error("Automation rule changed");
        return { outcome: "committed", value: await runtime.start(rule, context.signal) };
      };
      const cancel = async ({ id }: ReturnType<typeof parseId>, context: O.OperationContext) => {
        if (!(await runtime.cancel(context.workspaceId, id, context.principal.id, context.signal)))
          throw new Error("Automation run cannot be cancelled");
        return { outcome: "committed", value: { id } };
      };
      const operations = [
        operation("automation.run.start", "Queue a run", "write", revisionSchema, parseRevision, start),
        operation("automation.run.cancel", "Cancel a run", "write", idSchema, parseId, cancel),
      ];
      ctx.effect(() => registry.register({ ...binding, operations }, binding));
    },
  };
}
