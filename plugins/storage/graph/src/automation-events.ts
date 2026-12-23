import type { GraphTransaction } from "@madarch/contract-graph";
import type { JsonValue, Queue } from "@madarch/contract-queue";
type Events = NonNullable<Parameters<GraphTransaction["record"]>[2]>;
const isNode = (e: Events[number]) =>
  e.topic.startsWith("entity.") && e.entityType !== undefined && (e.payload as { kind?: unknown } | undefined)?.kind === "node";
export const stageAutomationEvents = (broker: Queue, handle: symbol, events: Events) => {
  const staged = events.flatMap((e) => {
    const { id, workspaceId, topic, payload, occurredAt } = e;
    const event = { id, workspaceId, topic, payload: payload as JsonValue };
    const base = { channel: "automation" as const, notBefore: occurredAt, event };
    const auto = { ...base, subscriptionId: "automation.event" as const };
    return isNode(e) ? [auto, { ...base, subscriptionId: "translation.event" as const }] : [auto];
  });
  return broker.stage(handle, staged);
};
