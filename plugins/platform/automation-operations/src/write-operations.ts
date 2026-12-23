import * as A from "@madarch/contract-automation";
import * as O from "@madarch/contract-operations";
import { emptySchema, revisionSchema, ruleSchema, updateSchema } from "./automation.operation-schemas.ts";
import { operation } from "./operations-factory.ts";
import { parseEmpty, parseRevision, parseRule, parseUpdate, validateRule } from "./rule-input.ts";

export type ResolveWorkflows = (workspaceId: string) => readonly A.AutomationWorkflow[];
export type ResolvePermissions = (context: O.OperationContext) => readonly string[];
export async function ownedRule(store: A.AutomationStore, id: string, ctx: O.OperationContext): Promise<A.AutomationRule> {
  const rule = await store.getRule(ctx.workspaceId, id, ctx.signal);
  if (rule?.principalId !== ctx.principal.id) throw new Error("Automation rule not found");
  return rule;
}

async function save(store: A.AutomationStore, rule: A.AutomationRule, expected: string | null, signal: AbortSignal) {
  if (!(await store.saveRule(rule, expected, signal))) throw new Error("Automation rule changed");
  return { outcome: "committed" as const, value: rule };
}
export function updateRule(store: A.AutomationStore, resolvePermissions: ResolvePermissions): O.OperationSpec {
  return operation(
    "automation.rule.update",
    "Update an automation rule",
    { en: { title: "Update automation rule" }, ru: { title: "Обновление правила автоматизации" } },
    "write",
    updateSchema,
    parseUpdate,
    async (input, ctx) => {
      const { id, revision, ...patch } = input;
      const { input: previousInput, ...current } = await ownedRule(store, id, ctx);
      void previousInput;
      const live = new Set(resolvePermissions(ctx));
      const permissions = current.permissions.filter((permission) => live.has(permission));
      return save(store, { ...current, ...patch, permissions, revision: crypto.randomUUID() }, revision, ctx.signal);
    },
    { validate: validateRule },
  );
}
function ensureDefaults(store: A.AutomationStore, resolvePermissions: ResolvePermissions, workflows: ResolveWorkflows) {
  return operation(
    "automation.rule.ensure-defaults",
    "Install declared workspace workflows",
    { en: { title: "Install workspace workflows" }, ru: { title: "Установка процессов пространства" } },
    "write",
    emptySchema,
    parseEmpty,
    async (_, ctx) => {
      for (const { id, ...workflow } of workflows(ctx.workspaceId)) {
        const rule: A.AutomationRule = {
          ...workflow,
          ruleId: id,
          workspaceId: ctx.workspaceId,
          principalId: ctx.principal.id,
          revision: crypto.randomUUID(),
          enabled: true,
          trigger: { manual: true },
          permissions: resolvePermissions(ctx),
        };
        await store.saveRule(rule, null, ctx.signal);
      }
      return { outcome: "committed" };
    },
    { optionalInput: true },
  );
}
function deleteRule(store: A.AutomationStore): O.OperationSpec {
  return operation(
    "automation.rule.delete",
    "Delete an automation rule",
    { en: { title: "Delete automation rule" }, ru: { title: "Удаление правила автоматизации" } },
    "write",
    revisionSchema,
    parseRevision,
    async ({ id, revision }, ctx) => {
      await ownedRule(store, id, ctx);
      if (!(await store.deleteRule(ctx.workspaceId, id, revision, ctx.signal)))
        throw new Error("Automation rule changed");
      return { outcome: "committed", value: { id } };
    },
  );
}
export export function writes(
  store: A.AutomationStore,
  resolvePermissions: ResolvePermissions,
  workflows: ResolveWorkflows,
): readonly O.OperationSpec[] {
  return [
    operation(
      "automation.rule.create",
      "Create an automation rule",
      { en: { title: "Create automation rule" }, ru: { title: "Создание правила автоматизации" } },
      "write",
      ruleSchema,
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
      { validate: validateRule },
    ),
    updateRule(store, resolvePermissions),
    ensureDefaults(store, resolvePermissions, workflows),
    deleteRule(store),
  ];
}
export function createAutomationOperations(
  resolvePermissions: ResolvePermissions,
  workflows: ResolveWorkflows = () => [],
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
        operations: [...reads(store), ...writes(store, resolvePermissions, workflows)],
      });
    },
  };
}
