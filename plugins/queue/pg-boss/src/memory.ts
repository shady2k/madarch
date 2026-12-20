import type { Delivery, DeliveryHandler, Queue } from "@madarch/contract-queue";
import { deliveryKey, validateDelivery } from "./delivery.ts";

const unsupportedStage = (): Promise<never> =>
  Promise.reject(new Error("Memory queue does not support storage transactions"));

const due = (delivery: Delivery, now: number): boolean => !delivery.notBefore || Date.parse(delivery.notBefore) <= now;

/** @public */
export function createMemoryQueue() {
  const pending = new Map<string, { delivery: Delivery; attempt: number }>();
  const seen = new Set<string>();
  const handlers = new Map<string, DeliveryHandler>();
  const queue: Queue = {
    enqueue(deliveries, signal) {
      deliveries.forEach(validateDelivery);
      signal?.throwIfAborted();
      for (const delivery of structuredClone(deliveries)) {
        const key = deliveryKey(delivery);
        if (seen.has(key)) continue;
        seen.add(key);
        pending.set(key, { delivery, attempt: 0 });
      }
      return Promise.resolve();
    },
    stage: unsupportedStage,
    consume(channel, handler) {
      if (handlers.has(channel)) throw new Error(`Duplicate consumer: ${channel}`);
      handlers.set(channel, handler);
      return () => {
        if (handlers.get(channel) === handler) handlers.delete(channel);
      };
    },
  };
  const drain = async (now = Date.now()) => {
    for (const [key, entry] of [...pending]) {
      const { delivery, attempt } = entry;
      const handler = handlers.get(delivery.channel);
      if (!handler || !due(delivery, now)) continue;
      pending.delete(key);
      try {
        await handler(delivery, new AbortController().signal, attempt);
      } catch {
        if (attempt < (delivery.retryLimit ?? 3)) pending.set(key, { delivery, attempt: attempt + 1 });
      }
    }
  };
  return { queue, drain };
}
