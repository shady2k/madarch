import type * as A from "@madarch/contract-automation";
import * as O from "@madarch/contract-operations";
import { CronExpressionParser } from "cron-parser";
import {
  emptySchema,
  idSchema,
  revisionSchema,
  ruleSchema,
  schedulePreviewSchema,
  updateSchema,
} from "./automation.operation-schemas.ts";
import { AUTO_LOC, listOp, operation } from "./operations-factory.ts";
import {
  parseEmpty,
  parseId,
  parseRevision,
  parseRule,
  parseSchedulePreview,
  parseUpdate,
  validateRule,
} from "./rule-input.ts";

export function reads(store: A.AutomationStore): readonly O.OperationSpec[] {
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
