import { eventLog, eventLogAppended, type EventLogListener } from "@madarch/contract-event-log";
import type { PlatformEvent } from "@madarch/contract-queue";
import type { PluginContext, ServiceConsumer } from "@madarch/plugin-api";

type Stage = (event: PlatformEvent, transaction: symbol) => Promise<void>;

export function eventPublisher(ctx: PluginContext): ServiceConsumer {
  return {
    callerId: "events",
    extensions: [eventLogAppended],
    signal: ctx.signal,
    state: () => (ctx.signal.aborted ? "revoked" : "published"),
    event: (topic) =>
      topic === eventLogAppended.id ? { owner: "events", eventVersion: eventLogAppended.eventVersion } : undefined,
  };
}

export function bridgeEventLog(ctx: PluginContext, stage: Stage): void {
  const log = ctx.get(eventLog);
  if (!log) return;
  const listener: EventLogListener = async (entries, transaction) => {
    const workspaces = new Set(entries.map(({ workspaceId }) => workspaceId));
    for (const workspaceId of workspaces) {
      await stage(
        {
          id: `${eventLogAppended.id}:${workspaceId}:${crypto.randomUUID()}`,
          topic: eventLogAppended.id,
          version: eventLogAppended.eventVersion,
          workspaceId,
          payload: {},
        },
        transaction,
      );
    }
  };
  ctx.effect(() => log.subscribe(listener));
}
