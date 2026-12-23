import * as A from "@madarch/contract-automation";
import * as O from "@madarch/contract-operations";
import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import {
  dispatchSchema,
  emptySchema,
  idSchema,
  revisionSchema,
  ruleSchema,
  schedulePreviewSchema,
  updateSchema,
} from "./automation.operation-schemas.ts";
import {
  parseDispatch,
  parseEmpty,
  parseId,
  parseRevision,
  parseRule,
  parseSchedulePreview,
  parseUpdate,
  validateRule,
} from "./rule-input.ts";
import { CronExpressionParser } from "cron-parser";

export const automationOperations: ServiceToken<O.OperationProvider> = {
  name: "operations.provider.automation",
  version: "1.0.0",
};

type ResolveWorkflows = (workspaceId: string) => readonly A.AutomationWorkflow[];
type ResolvePermissions = (context: O.OperationContext) => readonly string[];
const binding = { owner: "automation-operations", prefix: "automation" };
function operation<T>(
  name: string,
  description: string,
  locales: O.OperationLocales,
  mode: "read" | "write",
  inputSchema: O.OperationSpec["inputSchema"],
  parse: (input: unknown) => T,
  handler: (value: T, context: O.OperationContext) => Promise<unknown>,
  options?: Pick<O.OperationSpec, "optionalInput" | "validate">,
): O.OperationSpec {
  return {
    name,
    description,
    locales,
    mode,
    permission: `automation.${mode}`,
    inputSchema,
    ...options,
    handler: (input, context) => {
      if (mode === "write" && context.runPrincipal) throw new Error("Automation management requires direct access");
      return handler(parse(input), context);
    },
  };
}
const AUTO_LOC = {
  ruleList: { en: { title: "List automation rules" }, ru: { title: "Список правил автоматизации" } },
  ruleGet: { en: { title: "Read automation rule" }, ru: { title: "Чтение правила автоматизации" } },
  runList: { en: { title: "List automation runs" }, ru: { title: "Список запусков автоматизации" } },
  runGet: { en: { title: "Read automation run" }, ru: { title: "Чтение запуска автоматизации" } },
  runStart: { en: { title: "Start automation run" }, ru: { title: "Запуск автоматизации" } },
  runCancel: { en: { title: "Cancel automation run" }, ru: { title: "Отмена запуска автоматизации" } },
  schedulePreview: { en: { title: "Preview schedule runs" }, ru: { title: "Предпросмотр запусков по расписанию" } },
};
function listOp(
  name: string,
  description: string,
  locales: O.OperationLocales,
  run: (ctx: O.OperationContext) => Promise<unknown>,
) {
  return operation(name, description, locales, "read", emptySchema, parseEmpty, (_, ctx) => run(ctx), {
    optionalInput: true,
  });
}
function reads(store: A.AutomationStore): readonly O.OperationSpec[] {
  return [
    listOp("automation.rule.list", "List automation rules", AUTO_LOC.ruleList, async (ctx) => ({
      items: await store.listRules(ctx.workspaceId, ctx.signal),
    })),
    operation(
      "automation.rule.get",
      "Read an automation rule",
      AUTO_LOC.ruleGet,
      "read",
      idSchema,
      parseId,
      async ({ id }, ctx) => ({
        rule: (await store.getRule(ctx.workspaceId, id, ctx.signal)) ?? null,
      }),
    ),
    listOp("automation.run.list", "List automation runs", AUTO_LOC.runList, async (ctx) => ({
      items: await store.listRuns(ctx.workspaceId, ctx.signal),
    })),
    operation(
      "automation.run.get",
      "Read an automation run and its progress",
      AUTO_LOC.runGet,
      "read",
      idSchema,
      parseId,
      async ({ id }, ctx) => {
        const run = await store.getRun(ctx.workspaceId, id, ctx.signal);
        return run ? { run, progress: await store.listProgress(ctx.workspaceId, id, ctx.signal) } : { run: null };
      },
    ),
    operation(
      "automation.schedule.preview",
      "Preview the next runs for a cron schedule and time zone",
      AUTO_LOC.schedulePreview,
      "read",
      schedulePreviewSchema,
      parseSchedulePreview,
      async ({ cron, timeZone, count }) => {
        const parser = CronExpressionParser.parse(cron, { tz: timeZone, currentDate: new Date() });
        const occurrences = Array.from({ length: count }, () => parser.next().toISOString());
        return { occurrences };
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
function writes(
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
function runOps(store: A.AutomationStore, runtime: A.AutomationRuntime): readonly O.OperationSpec[] {
  const start = async ({ id, revision, dispatch }: ReturnType<typeof parseDispatch>, context: O.OperationContext) => {
    const rule = await ownedRule(store, id, context);
    if (rule.revision !== revision) throw new Error("Automation rule changed");
    return { outcome: "committed", value: await runtime.start(rule, context.signal, dispatch) };
  };
  const cancel = async ({ id }: ReturnType<typeof parseId>, context: O.OperationContext) => {
    if (!(await runtime.cancel(context.workspaceId, id, context.principal.id, context.signal)))
      throw new Error("Automation run cannot be cancelled");
    return { outcome: "committed", value: { id } };
  };
  return [
    operation("automation.run.start", "Queue a run", AUTO_LOC.runStart, "write", dispatchSchema, parseDispatch, start),
    operation("automation.run.cancel", "Cancel a run", AUTO_LOC.runCancel, "write", idSchema, parseId, cancel),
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
