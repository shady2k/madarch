import { platformEvents, queue, type PlatformEvents, type Queue, type Subscription } from "@madarch/contract-queue";
import type { Disposable, Plugin } from "@madarch/plugin-api";

const channel = "events" as const;
const key = (workspaceId: string, id: string): string => JSON.stringify([workspaceId, id]);
type Listener = { subscription: Subscription; handler: Parameters<PlatformEvents["subscribe"]>[1] };

/** @public */
export function createEventService(broker: Queue, onStop?: (stop: Disposable) => void): PlatformEvents {
  const listeners = new Map<string, Listener>();
  const stop = broker.consume(channel, async ({ event, subscriptionId }, signal) => {
    const entry = listeners.get(key(event.workspaceId, subscriptionId));
    if (entry?.subscription.topic !== event.topic) throw new Error("Event subscription not available");
    await entry.handler(event, signal);
  });
  onStop?.(stop);
  const deliveriesFor = (event: Parameters<PlatformEvents["emit"]>[0]) => {
    if (!event.id || !event.workspaceId || !event.topic) throw new Error("Incomplete event identity");
    const targets = [...listeners.values()].filter(
      ({ subscription }) => subscription.workspaceId === event.workspaceId && subscription.topic === event.topic,
    );
    return targets.map(({ subscription }) => ({ channel, event, subscriptionId: subscription.id }));
  };
  return {
    emit(event, signal) {
      return broker.enqueue(deliveriesFor(event), signal);
    },
    stage(transaction, event) {
      return broker.stage(transaction, deliveriesFor(event));
    },
    subscribe(subscription, handler) {
      const { id, workspaceId, topic } = subscription;
      if (!id || !workspaceId || !topic) throw new Error("Incomplete subscription identity");
      const binding = key(workspaceId, id);
      if (listeners.has(binding)) throw new Error("Duplicate event subscription");
      const entry = { subscription: { id, workspaceId, topic }, handler };
      listeners.set(binding, entry);
      return () => {
        if (listeners.get(binding) === entry) listeners.delete(binding);
      };
    },
  };
}

/** @public */
export const createEvents = (): Plugin => ({
  manifest: { version: "0.1.0", id: "events", requires: [queue], provides: [platformEvents] },
  setup(ctx) {
    const broker = ctx.get(queue);
    if (!broker) throw new Error("Missing queue service");
    ctx.provide(
      platformEvents,
      createEventService(broker, (stop) => {
        ctx.effect(() => stop);
      }),
    );
  },
});
