import { localizedEvent } from "@madarch/contract-event-log";
import en from "../locales/en.json";
import ru from "../locales/ru.json";
import {
  automationStore,
  type AutomationProgress,
  type AutomationRule,
  type AutomationRun,
  type AutomationStore,
} from "@madarch/contract-automation";
import { storage, type Storage } from "@madarch/contract-storage";
import type { Plugin } from "@madarch/plugin-api";
import { platformEvents, type PlatformEvents } from "@madarch/contract-queue";
import { persistedProgress, persistedTransition, runEvents } from "./run-events.ts";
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
function storeQueries(svc: Storage) {
  const query = async (signal: AbortSignal, statement: string, params: readonly SQL.AutomationSqlParameter[]) => {
    const result = await svc.transaction(signal, (tx) => tx.query(statement, params));
    if (result.outcome !== "committed")
      throw new Error(`Automation storage: ${result.outcome}`, { cause: result.cause });
    return result.value.rows;
  };
  const records = async <T>(signal: AbortSignal, statement: string, ...params: readonly SQL.AutomationSqlParameter[]) =>
    (await query(signal, statement, params)).map((row) => row.record as T);
  const changed = async (signal: AbortSignal, statement: string, ...params: readonly SQL.AutomationSqlParameter[]) =>
    (await query(signal, statement, params)).length > 0;
  return { records, changed };
}

function createStore(svc: Storage, events?: PlatformEvents): AutomationStore {
  const transition = persistedTransition(svc, events);
  const appendProgress = persistedProgress(svc, events);
  const { records, changed } = storeQueries(svc);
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
    createRun: (run, signal) =>
      transition(signal, SQL.createRun, run.workspaceId, run.runId, run.startedAt, JSON.stringify(run)).then(() => {}),
    queueRun: queueRun(svc),
    claimRun: (ws, id, signal) => transition(signal, SQL.claimRun, ws, id),
    cancelQueuedRun: async (ws, id, at, signal) => Boolean(await transition(signal, SQL.cancelQueuedRun, ws, id, at)),
    finishRun: async (run, signal) => Boolean(await transition(signal, SQL.finishRun, ...finishParams(run))),
    appendProgress: (ws, id, event, signal) => appendProgress(signal, SQL.appendProgress, ws, id, event),
    listProgress: (ws, id, signal) => records<AutomationProgress>(signal, SQL.listProgress, ws, id),
  };
}

const AUTOMATION_EVENTS = [localizedEvent("automation.queued", { en, ru }, false)] as const;

export function createPostgresAutomationStorage(live = false): Plugin {
  return {
    manifest: {
      version: "0.1.0",
      id: "automation-storage-postgres",
      requires: [storage, ...(live ? [platformEvents] : [])],
      provides: [{ ...automationStore, extensions: live ? [...AUTOMATION_EVENTS, ...runEvents] : AUTOMATION_EVENTS }],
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
      await svc.migrate("automation_active_topic_v1", "automation-active-topic-v1-20261228", async (tx) => {
        await tx.query(SQL.activeTopicIndex);
      });
      const events = live ? ctx.get(platformEvents) : undefined;
      if (live && !events) throw new Error("Event service unavailable");
      ctx.provide(automationStore, createStore(svc, events));
    },
  };
}

/** Read active topic interest in the producer's transaction. Rules currently match all entity types. */
export async function hasAutomationTopicInterest(
  tx: Parameters<Parameters<Storage["transaction"]>[1]>[0],
  workspaceId: string,
  topic: string,
): Promise<boolean> {
  const result = await tx.query(SQL.activeTopicInterest, [workspaceId, topic]);
  return result.rows.length > 0;
}
