import type { GraphTransaction } from "@madarch/contract-graph";
import type { JsonValue, Queue } from "@madarch/contract-queue";

type Events = NonNullable<Parameters<GraphTransaction["record"]>[2]>;
const isNodeEvent = (event: Events[number]): boolean => {
  if (!event.topic.startsWith("entity.") || !event.entityType) return false;
  const payload = event.payload as { kind?: unknown } | undefined;
  return payload?.kind === "node";
};
export const stageAutomationEvents = (broker: Queue, handle: symbol, events: Events) => {
  const automation = events.map(({ id, workspaceId, topic, payload, occurredAt }) => ({
    channel: "automation" as const,
    subscriptionId: "automation.event",
    notBefore: occurredAt,
    event: { id, workspaceId, topic, payload: payload as JsonValue },
  }));
  const translation = events.filter(isNodeEvent).map(({ id, workspaceId, topic, payload, occurredAt }) => ({
    channel: "automation" as const,
    subscriptionId: "translation.event",
    notBefore: occurredAt,
    event: { id, workspaceId, topic, payload: payload as JsonValue },
  }));
  return broker.stage(handle, [...automation, ...translation]);
};
