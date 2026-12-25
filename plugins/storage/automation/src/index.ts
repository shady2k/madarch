import {
  automationStore,
  type AutomationProgress,
  type AutomationRule,
  type AutomationRun,
  type AutomationStore,
} from "@madarch/contract-automation";
import { storage, type Storage } from "@madarch/contract-storage";
import type { Plugin } from "@madarch/plugin-api";
import * as SQL from "./statements.ts";

function queueRun(svc: Storage): AutomationStore["queueRun"] {
  return async (run, stage, signal, triggeredAt) => {
    const result = await svc.transaction(signal, async (tx, handle) => {
      const rule = await tx.query(SQL.lockRuleRevision, [
        run.workspaceId,
        run.ruleId,
        run.ruleRevision,
        triggeredAt ?? null,
      ]);
      if (rule.rows.length !== 1) return false;
      if (
        !(await tx.query(SQL.createRun, [run.workspaceId, run.runId, run.startedAt, JSON.stringify(run)])).rows.length
      )
        return true;
      if (run.audit)
        await svc.eventLog?.append(handle, [
          {
            id: `automation-queued:${run.runId}`,
            workspaceId: run.workspaceId,
            topic: "automation.queued",
            entityType: "automation.run",
            entityId: run.runId,
            summary: run.name,
            audit: run.audit,
            payload: {
              ruleId: run.ruleId,
              ruleRevision: run.ruleRevision,
              trigger: run.trigger,
              safeParams: run.safeParams,
            },
            occurredAt: run.queuedAt ?? run.startedAt,
          },
        ]);
      await stage(handle);
      return true;
    });
    if (result.outcome !== "committed") throw new Error(`Automation queue: ${result.outcome}`, { cause: result.cause });
    return result.value;
  };
}

function finishParams(run: Parameters<AutomationStore["finishRun"]>[0]) {
  return [
    run.workspaceId,
    run.runId,
    run.finishedAt,
    run.status,
    run.error ?? null,
    JSON.stringify(run.summary ?? null),
  ];
}
function createStore(svc: Storage): AutomationStore {
  const query = async (signal: AbortSignal, statement: string, params: readonly unknown[]) => {
    const result = await svc.transaction(signal, (tx) => tx.query(statement, params));
    if (result.outcome !== "committed")
      throw new Error(`Automation storage: ${result.outcome}`, { cause: result.cause });
    return result.value.rows;
  };
  const records = async <T>(signal: AbortSignal, statement: string, ...params: readonly unknown[]) =>
    (await query(signal, statement, params)).map((row) => row.record as T);
  const changed = async (signal: AbortSignal, statement: string, ...params: readonly unknown[]) =>
    (await query(signal, statement, params)).length > 0;
  return {
    schedules: (ws, signal) =>
      records<Awaited<ReturnType<AutomationStore["schedules"]>>[number]>(signal, SQL.schedules, ws),
    cancelRunningRun: (ws, id, signal) => changed(signal, SQL.cancelRunning, ws, id),
    listRules: (ws, signal) => records<AutomationRule>(signal, SQL.listRules, ws),
    getRule: async (ws, id, signal) => (await records<AutomationRule>(signal, SQL.getRule, ws, id))[0],
    saveRule: (rule, expected, signal) => {
      const params = [rule.workspaceId, rule.ruleId, rule.revision, JSON.stringify(rule)];
      return expected === null
        ? changed(signal, SQL.insertRule, ...params)
        : changed(signal, SQL.updateRule, ...params, expected);
    },
    deleteRule: (ws, id, revision, signal) => changed(signal, SQL.deleteRule, ws, id, revision),
    listRuns: (ws, signal) => records<AutomationRun>(signal, SQL.listRuns, ws),
    getRun: async (ws, id, signal) => (await records<AutomationRun>(signal, SQL.getRun, ws, id))[0],
    async createRun(run, signal) {
      await query(signal, SQL.createRun, [run.workspaceId, run.runId, run.startedAt, JSON.stringify(run)]);
    },
    queueRun: queueRun(svc),
    claimRun: async (ws, id, signal) => (await records<AutomationRun>(signal, SQL.claimRun, ws, id))[0],
    cancelQueuedRun: (ws, id, at, signal) => changed(signal, SQL.cancelQueuedRun, ws, id, at),
    finishRun: (run, signal) => changed(signal, SQL.finishRun, ...finishParams(run)),
    appendProgress: (ws, id, event, signal) =>
      changed(signal, SQL.appendProgress, ws, id, event.sequence, JSON.stringify(event)),
    listProgress: (ws, id, signal) => records<AutomationProgress>(signal, SQL.listProgress, ws, id),
  };
}

const AUTOMATION_EVENTS = [
  {
    slot: "event",
    id: "automation.queued",
    description: "An automation run was queued for execution",
    triggerable: false,
    locales: {
      en: { title: "Run queued", description: "An automation run was queued for execution" },
      ru: { title: "Запуск поставлен в очередь" },
    },
  },
] as const;

export function createPostgresAutomationStorage(): Plugin {
  return {
    manifest: {
      version: "0.1.0",
      id: "automation-storage-postgres",
      requires: [storage],
      provides: [{ ...automationStore, extensions: AUTOMATION_EVENTS }],
    },
    async setup(ctx) {
      const svc = ctx.get(storage);
      if (!svc) throw new Error("Storage service unavailable");
      await svc.migrate("automation_storage_v1", "automation-storage-v1-20261221", async (tx) => {
        for (const statement of SQL.migration) await tx.query(statement);
      });
      await svc.migrate("automation_triggers_v1", "automation-triggers-v1-20261221", async (tx) => {
        await tx.query(SQL.triggerMigration);
      });
      ctx.provide(automationStore, createStore(svc));
    },
  };
}
