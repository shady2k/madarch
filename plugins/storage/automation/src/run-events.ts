import type { AutomationProgress, AutomationRun } from "@madarch/contract-automation";
import type { PlatformEvents } from "@madarch/contract-queue";
import type { Storage } from "@madarch/contract-storage";
import { progressEventPayload, runEventPayload } from "./run-events.operation-schemas.ts";
import type { AutomationSqlParameter } from "./statements.ts";

const version = "1.0.0";
const topics = {
  started: "automation.run.started",
  finished: "automation.run.finished",
  cancelled: "automation.run.cancelled",
} as const;
const progressTopic = "automation.run.progress";
const titles = {
  started: "Запуск автоматизации запущен",
  finished: "Запуск автоматизации завершён",
  cancelled: "Запуск автоматизации отменён",
} as const;

export const runEvents = [
  ...Object.entries(topics).map(([key, id]) => ({
    slot: "event",
    id,
    eventVersion: version,
    payloadSchema: runEventPayload,
    triggerable: false,
    locales: {
      en: { title: `Automation run ${key}` },
      ru: { title: titles[key as keyof typeof titles] },
    },
  })),
  {
    slot: "event",
    id: progressTopic,
    eventVersion: version,
    payloadSchema: progressEventPayload,
    triggerable: false,
    locales: {
      en: { title: "Automation run progress" },
      ru: { title: "Ход запуска автоматизации" },
    },
  },
];

async function journalTransition(
  storage: Storage,
  events: PlatformEvents | undefined,
  handle: symbol,
  run: AutomationRun,
) {
  const { workspaceId, runId, status } = run;
  const topic = status === "running" ? topics.started : status === "cancelled" ? topics.cancelled : topics.finished;
  const id = `${topic}:${runId}`;
  if (run.audit)
    await storage.eventLog?.append(handle, [
      {
        id,
        workspaceId,
        topic,
        entityType: "automation.run",
        entityId: runId,
        summary: run.name,
        audit: run.audit,
        payload: { runId, ruleId: run.ruleId, status },
        occurredAt: run.finishedAt ?? run.startedAt,
      },
    ]);
  await events?.stage(handle, {
    id,
    workspaceId,
    topic,
    version,
    coalesceKey: runId,
    payload: { runId, status },
  });
}

export function persistedTransition(storage: Storage, events?: PlatformEvents) {
  return async (signal: AbortSignal, sql: string, ...params: readonly AutomationSqlParameter[]) => {
    const result = await storage.transaction(signal, async (tx, handle) => {
      const run = (await tx.query(sql, params)).rows[0]?.record as AutomationRun | undefined;
      if (run && run.status !== "queued") await journalTransition(storage, events, handle, run);
      return run;
    });
    if (result.outcome !== "committed")
      throw new Error(`Automation storage: ${result.outcome}`, { cause: result.cause });
    return result.value;
  };
}

export function persistedProgress(storage: Storage, events?: PlatformEvents) {
  return async (
    signal: AbortSignal,
    sql: string,
    workspaceId: string,
    runId: string,
    event: AutomationProgress,
  ): Promise<boolean> => {
    const result = await storage.transaction(signal, async (tx, handle) => {
      const inserted =
        (await tx.query(sql, [workspaceId, runId, event.sequence, JSON.stringify(event)])).rows.length > 0;
      if (inserted && events) {
        await events.stage(handle, {
          id: `${progressTopic}:${runId}:${String(event.sequence)}`,
          workspaceId,
          topic: progressTopic,
          version,
          coalesceKey: runId,
          payload: { runId, sequence: event.sequence },
        });
      }
      return inserted;
    });
    if (result.outcome !== "committed")
      throw new Error(`Automation storage: ${result.outcome}`, { cause: result.cause });
    return result.value;
  };
}
