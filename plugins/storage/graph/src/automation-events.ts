import type { GraphTransaction } from "@madarch/contract-graph";
import type { JsonValue, Queue } from "@madarch/contract-queue";

type Events = NonNullable<Parameters<GraphTransaction["record"]>[2]>;
function isPayloadObject(payload: Events[number]["payload"]): payload is object {
  return payload !== null && typeof payload === "object" && !Array.isArray(payload);
}

function hasBatchTranslationTargets(payload: Events[number]["payload"]): boolean {
  return !(isPayloadObject(payload) && "hasTranslationTargets" in payload && payload.hasTranslationTargets === false);
}

const isNodeEvent = (event: Events[number]): boolean => {
  const { payload } = event;
  if (event.topic === "graph.batch.committed") {
    return hasBatchTranslationTargets(payload);
  }
  if (!event.topic.startsWith("entity.") || !event.entityType || event.translationChanged === false) return false;
  return isPayloadObject(payload) && "kind" in payload && payload.kind === "node";
};
export const stageAutomationEvents = (
  broker: Queue,
  handle: symbol,
  events: Events,
  isRegistered?: (topic: string) => boolean,
) => {
  if (!events.length) return;
  if (!isRegistered) throw new Error("Event registry unavailable for automation staging");
  for (const entry of events) {
    if (!isRegistered(entry.topic)) throw new Error(`Unregistered event topic: ${entry.topic}`);
  }
  const toQueue = ({ id, workspaceId, topic, payload, audit }: Events[number]) => ({
    id,
    workspaceId,
    topic,
    payload: payload as JsonValue,
    ...(audit && { cause: { eventId: id, actor: audit.actor, via: audit.via } }),
  });
  const automation = events.map((entry) => ({
    channel: "automation" as const,
    subscriptionId: "automation.event",
    notBefore: entry.occurredAt,
    event: toQueue(entry),
  }));
  const translation = events.filter(isNodeEvent).map((entry) => ({
    channel: "automation" as const,
    subscriptionId: "translation.event",
    notBefore: entry.occurredAt,
    event: {
      ...toQueue(entry),
      payload: { target: entry.payload as JsonValue, fields: [...(entry.translationFields ?? [])] },
    },
  }));
  return broker.stage(handle, [...automation, ...translation]);
};
