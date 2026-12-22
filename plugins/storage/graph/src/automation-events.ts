import type { GraphTransaction } from "@madarch/contract-graph";
import type { JsonValue, Queue } from "@madarch/contract-queue";

type Events = NonNullable<Parameters<GraphTransaction["record"]>[2]>;
export const stageAutomationEvents = (broker: Queue, tx: object, events: Events) =>
  broker.stage(
    tx,
    events.map(({ id, workspaceId, topic, payload, occurredAt }) => ({
      channel: "automation",
      subscriptionId: "automation.event",
      notBefore: occurredAt,
      event: { id, workspaceId, topic, payload: payload as JsonValue },
    })),
  );
