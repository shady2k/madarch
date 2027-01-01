import * as A from "@madarch/contract-automation";
import * as O from "@madarch/contract-operations";
import { emptySchema, revisionSchema, ruleSchema, updateSchema } from "./automation.operation-schemas.ts";
import { operation } from "./operations-factory.ts";
import { committedId, committedValue, type Committed } from "./receipts.ts";
import { parseEmpty, parseRevision, parseRule, parseUpdate, validateRule } from "./rule-input.ts";
import type { ResolveEventCatalog } from "./rule-operations.ts";

export type ResolveWorkflows = (workspaceId: string) => readonly A.AutomationWorkflow[];
export type ResolvePermissions = (context: O.OperationContext) => readonly string[];
function assertTriggerRegistered(trigger: A.AutomationRule["trigger"], eventCatalog?: ResolveEventCatalog): void {
  if (!eventCatalog || !("topic" in trigger)) return;
  const entry = eventCatalog().find((item) => item.topic === trigger.topic);
  if (!entry) throw new Error(`Unregistered event topic: ${trigger.topic}`);
  if (!entry.triggerable) throw new Error(`Event topic is not triggerable: ${trigger.topic}`);
}
export async function ownedRule(
  store: A.AutomationStore,
  id: string,
  ctx: O.OperationContext,
): Promise<A.AutomationRule> {
  const rule = await store.getRule(ctx.workspaceId, id, ctx.signal);
  if (rule?.principalId !== ctx.principal.id) throw new Error("Automation rule not found");
  return rule;
}

async function save(store: A.AutomationStore, rule: A.AutomationRule, expected: string | null, signal: AbortSignal) {
  if (!(await store.saveRule(rule, expected, signal))) throw new Error("Automation rule changed");
  return { outcome: "committed" as const, value: rule };
}
const validateUpdate: NonNullable<O.OperationSpec["validate"]> = (raw) => {
  const update = parseUpdate(raw);
  return !("name" in update) || validateRule(update);
};
function updateRule(
  store: A.AutomationStore,
  resolvePermissions: ResolvePermissions,
  eventCatalog?: ResolveEventCatalog,
): O.OperationSpec {
  return operation(
    "automation.rule.update",
    "Update an automation rule",
    { en: { title: "Update automation rule" }, ru: { title: "Обновление правила автоматизации" } },
    "write",
    updateSchema,
    parseUpdate,
    async (input, ctx) => {
      const { id, revision, ...patch } = input;
      const current = await ownedRule(store, id, ctx);
      const live = new Set(resolvePermissions(ctx));
      const permissions = current.permissions.filter((permission) => live.has(permission));
      if (!("name" in patch)) {
        const next: A.AutomationRule = {
          ...current,
          enabled: patch.enabled,
          permissions,
          revision: crypto.randomUUID(),
        };
        return save(store, next, revision, ctx.signal);
      }
      assertTriggerRegistered(patch.trigger, eventCatalog);
      const { input: previousInput, ...rest } = current;
      void previousInput;
      return save(store, { ...rest, ...patch, permissions, revision: crypto.randomUUID() }, revision, ctx.signal);
    },
    { validate: validateUpdate },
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
    { optionalInput: true, eventPurpose: "system-initialization" },
  );
}
export const deleteAutomationRule = O.defineOperation<ReturnType<typeof parseRevision>, Committed<{ id: string }>>(
  "automation.rule.delete",
  committedId,
);

function deleteRule(store: A.AutomationStore): O.OperationSpec {
  return operation(
    deleteAutomationRule.name,
    "Delete an automation rule",
    { en: { title: "Delete automation rule" }, ru: { title: "Удаление правила автоматизации" } },
    "write",
    revisionSchema,
    parseRevision,
    async ({ id, revision }, ctx): Promise<Committed<{ id: string }>> => {
      await ownedRule(store, id, ctx);
      if (!(await store.deleteRule(ctx.workspaceId, id, revision, ctx.signal)))
        throw new Error("Automation rule changed");
      return { outcome: "committed", value: { id } };
    },
  );
}
export const createAutomationRule = O.defineOperation<
  ReturnType<typeof parseRule>,
  Committed<Pick<A.AutomationRule, "ruleId" | "revision">>
>("automation.rule.create", (raw) => {
  const value = committedValue(raw);
  if (value && typeof value === "object" && "ruleId" in value && "revision" in value) {
    const { id: ruleId, revision } = parseRevision({ id: value.ruleId, revision: value.revision });
    return { outcome: "committed", value: { ruleId, revision } };
  }
  throw new Error("Invalid automation rule receipt");
});

export function writes(
  store: A.AutomationStore,
  resolvePermissions: ResolvePermissions,
  workflows: ResolveWorkflows,
  eventCatalog?: ResolveEventCatalog,
): readonly O.OperationSpec[] {
  return [
    operation(
      createAutomationRule.name,
      "Create an automation rule",
      { en: { title: "Create automation rule" }, ru: { title: "Создание правила автоматизации" } },
      "write",
      ruleSchema,
      parseRule,
      (input, ctx) => {
        assertTriggerRegistered(input.trigger, eventCatalog);
        return save(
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
        );
      },
      { validate: validateRule },
    ),
    updateRule(store, resolvePermissions, eventCatalog),
    ensureDefaults(store, resolvePermissions, workflows),
    deleteRule(store),
  ];
}
