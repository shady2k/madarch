import type { AutomationRun } from "@madarch/contract-automation";
import type { PlatformEvents } from "@madarch/contract-queue";
import type { Storage } from "@madarch/contract-storage";
import { runEventPayload } from "./run-events.operation-schemas.ts";

const version = "1.0.0";
const topics = {
  started: "automation.run.started",
  finished: "automation.run.finished",
  cancelled: "automation.run.cancelled",
} as const;
const titles = {
  started: "Запуск автоматизации запущен",
  finished: "Запуск автоматизации завершён",
  cancelled: "Запуск автоматизации отменён",
} as const;

export const runEvents = Object.entries(topics).map(([key, id]) => ({
  slot: "event",
  id,
  eventVersion: version,
  payloadSchema: runEventPayload,
  triggerable: false,
  locales: {
    en: { title: `Automation run ${key}` },
    ru: { title: titles[key as keyof typeof titles] },
  },
}));

export function persistedTransition(storage: Storage, events?: PlatformEvents) {
  return async (signal: AbortSignal, sql: string, ...params: readonly unknown[]) => {
    const result = await storage.transaction(signal, async (tx, handle) => {
      const run = (await tx.query(sql, params)).rows[0]?.record as AutomationRun | undefined;
      if (run && events) {
        const { workspaceId, runId, status } = run;
        const topic =
          status === "running" ? topics.started : status === "cancelled" ? topics.cancelled : topics.finished;
        await events.stage(handle, {
          id: `${topic}:${runId}`,
          workspaceId,
          topic,
          version,
          payload: { runId, status },
        });
      }
      return run;
    });
    if (result.outcome !== "committed")
      throw new Error(`Automation storage: ${result.outcome}`, { cause: result.cause });
    return result.value;
  };
}
