import type * as A from "@madarch/contract-automation";
import * as O from "@madarch/contract-operations";
import { CronExpressionParser } from "cron-parser";
import { idSchema, schedulePreviewSchema } from "./automation.operation-schemas.ts";
import { AUTO_LOC, listOp, operation } from "./operations-factory.ts";
import { parseId, parseSchedulePreview } from "./rule-input.ts";

export type EventCatalogEntry = Readonly<{ topic: string; triggerable: boolean }>;
export type ResolveEventCatalog = () => readonly EventCatalogEntry[];

export function withAutostartStatus(rule: A.AutomationRule, eventCatalog?: ResolveEventCatalog): A.AutomationRule {
  if (!eventCatalog || !("topic" in rule.trigger)) return rule;
  const topic = rule.trigger.topic;
  const entry = eventCatalog().find((item) => item.topic === topic);
  if (!entry)
    return {
      ...rule,
      autostartBlocked: true,
      autostartBlockedReason: `Event topic "${topic}" is not registered`,
    };
  if (!entry.triggerable)
    return {
      ...rule,
      autostartBlocked: true,
      autostartBlockedReason: `Event topic "${topic}" is not triggerable`,
    };
  return rule;
}

export function visibleRun({ audit, trigger, safeParams: _safeParams, ...run }: A.AutomationRun) {
  void _safeParams;
  return {
    ...run,
    ...(audit && { audit: { actor: audit.actor, via: audit.via } }),
    ...(trigger?.kind === "schedule" && { trigger }),
  };
}
export function reads(store: A.AutomationStore, eventCatalog?: ResolveEventCatalog): readonly O.OperationSpec[] {
  return [
    listOp("automation.rule.list", "List automation rules", AUTO_LOC.ruleList, async (ctx) => ({
      items: (await store.listRules(ctx.workspaceId, ctx.signal)).map((rule) => withAutostartStatus(rule, eventCatalog)),
    })),
    operation(
      "automation.rule.get",
      "Read an automation rule",
      AUTO_LOC.ruleGet,
      "read",
      idSchema,
      parseId,
      async ({ id }, ctx) => {
        const rule = await store.getRule(ctx.workspaceId, id, ctx.signal);
        return { rule: rule ? withAutostartStatus(rule, eventCatalog) : null };
      },
    ),
    listOp("automation.run.list", "List automation runs", AUTO_LOC.runList, async (ctx) => ({
      items: (await store.listRuns(ctx.workspaceId, ctx.signal)).map(visibleRun),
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
        return run
          ? { run: visibleRun(run), progress: await store.listProgress(ctx.workspaceId, id, ctx.signal) }
          : { run: null };
      },
    ),
    schedulePreviewOp(),
  ];
}
function previewOccurrences(cron: string, timeZone: string, count: number): string[] {
  const parser = CronExpressionParser.parse(cron, { tz: timeZone, currentDate: new Date() });
  return Array.from({ length: count }, () => parser.next().toISOString()).filter(
    (item): item is string => item !== null,
  );
}
function schedulePreviewOp(): O.OperationSpec {
  return operation(
    "automation.schedule.preview",
    "Preview the next runs for a cron schedule and time zone",
    AUTO_LOC.schedulePreview,
    "read",
    schedulePreviewSchema,
    parseSchedulePreview,
    ({ cron, timeZone, count }) => Promise.resolve({ occurrences: previewOccurrences(cron, timeZone, count) }),
  );
}
