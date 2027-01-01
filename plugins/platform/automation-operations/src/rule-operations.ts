import * as A from "@madarch/contract-automation";
import * as O from "@madarch/contract-operations";
import { CronExpressionParser } from "cron-parser";
import { idSchema, schedulePreviewSchema } from "./automation.operation-schemas.ts";
import { AUTO_LOC, listOp, operation } from "./operations-factory.ts";
import { parseId, parseSchedulePreview } from "./rule-input.ts";

export type EventCatalogEntry = Readonly<{ topic: string; triggerable: boolean }>;
export type ResolveEventCatalog = () => readonly EventCatalogEntry[];

const indexEventCatalog = (eventCatalog?: ResolveEventCatalog): ReadonlyMap<string, EventCatalogEntry> | undefined =>
  eventCatalog ? new Map(eventCatalog().map((item) => [item.topic, item])) : undefined;

export function withAutostartStatus(
  rule: A.AutomationRule,
  eventCatalog?: ResolveEventCatalog,
  byTopic?: ReadonlyMap<string, EventCatalogEntry>,
): A.AutomationRule {
  if ((!eventCatalog && !byTopic) || !("topic" in rule.trigger)) return rule;
  const topic = rule.trigger.topic;
  const entry = (byTopic ?? indexEventCatalog(eventCatalog))?.get(topic);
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
function nextRun(rule: A.AutomationRule): { nextRunAt?: string } {
  if (!rule.enabled || !("cron" in rule.trigger)) return {};
  try {
    const { cron, timeZone } = rule.trigger;
    const [nextRunAt] = previewOccurrences(cron, timeZone, 1);
    return nextRunAt ? { nextRunAt } : {};
  } catch {
    return {};
  }
}
function ruleList(store: A.AutomationStore, eventCatalog?: ResolveEventCatalog) {
  return listOp(A.automationRuleListOperation.name, "List automation rules", AUTO_LOC.ruleList, async (ctx) => {
    const byTopic = indexEventCatalog(eventCatalog);
    const rules = await store.listRules(ctx.workspaceId, ctx.signal);
    return {
      items: rules.map((rule) => ({ ...withAutostartStatus(rule, eventCatalog, byTopic), ...nextRun(rule) })),
    };
  });
}
export function reads(store: A.AutomationStore, eventCatalog?: ResolveEventCatalog): readonly O.OperationSpec[] {
  return [
    ruleList(store, eventCatalog),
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
type SchedulePreviewInput = Omit<ReturnType<typeof parseSchedulePreview>, "count"> & { count?: number };
type SchedulePreviewResult = { occurrences: string[] };

function isOccurrenceList(value: Awaited<ReturnType<O.Operations["invoke"]>>): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

export const previewAutomationSchedule = O.defineOperation<SchedulePreviewInput, SchedulePreviewResult>(
  "automation.schedule.preview",
  (raw) => {
    if (!raw || typeof raw !== "object" || !("occurrences" in raw) || !isOccurrenceList(raw.occurrences)) {
      throw new Error("Invalid automation schedule preview");
    }
    return { occurrences: raw.occurrences };
  },
);

function schedulePreviewOp(): O.OperationSpec {
  return operation(
    previewAutomationSchedule.name,
    "Preview the next runs for a cron schedule and time zone",
    AUTO_LOC.schedulePreview,
    "read",
    schedulePreviewSchema,
    parseSchedulePreview,
    ({ cron, timeZone, count }): Promise<SchedulePreviewResult> =>
      Promise.resolve({ occurrences: previewOccurrences(cron, timeZone, count) }),
  );
}
