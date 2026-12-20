import { PgBoss } from "pg-boss";
import { storage, type StorageTransaction } from "@madarch/contract-storage";
import { queue, type Delivery, type DeliveryHandler, type Queue } from "@madarch/contract-queue";
import type { Plugin, PluginContext } from "@madarch/plugin-api";
import { deliveryKey, validateDelivery } from "./delivery.ts";
/** @public */
export { createMemoryQueue } from "./memory.ts";

const name = "madarch-delivery";
const database = (source: StorageTransaction) => ({
  executeSql: async (statement: string, params?: unknown[]) => ({
    rows: [...(await source.query(statement, params)).rows],
  }),
});

function startWorker(ctx: PluginContext, boss: PgBoss, handlers: Map<string, DeliveryHandler>): void {
  ctx.effect(async () => {
    await boss.work<Delivery>(
      name,
      { pollingIntervalSeconds: 0.5, batchSize: 1, includeMetadata: true },
      async (jobs) => {
        for (const job of jobs) {
          const handler = handlers.get(job.data.channel);
          if (!handler) throw new Error("Delivery consumer not registered");
          const signal = AbortSignal.any([ctx.signal, job.signal]);
          signal.throwIfAborted();
          await handler(job.data, signal, job.retryCount);
        }
      },
    );
    return () => {
      handlers.clear();
    };
  });
}

function makeQueue(ctx: PluginContext, boss: PgBoss, store: NonNullable<ReturnType<typeof resolveStorage>>): Queue {
  const handlers = new Map<string, DeliveryHandler>();
  const enqueue: Queue["enqueue"] = async (deliveries, signal) => {
    deliveries.forEach(validateDelivery);
    const combined = signal ? AbortSignal.any([ctx.signal, signal]) : ctx.signal;
    const result = await store.transaction(combined, async (tx) => {
      for (const delivery of deliveries)
        await store.outbox.stage(tx, {
          key: deliveryKey(delivery),
          payload: JSON.stringify(delivery),
        });
    });
    if (result.outcome !== "committed") throw new Error(`Outbox staging: ${result.outcome}`, { cause: result.cause });
  };
  startWorker(ctx, boss, handlers);
  return {
    enqueue,
    consume(channel, handler) {
      if (handlers.has(channel)) throw new Error(`Duplicate consumer: ${channel}`);
      handlers.set(channel, handler);
      return () => {
        if (handlers.get(channel) === handler) handlers.delete(channel);
      };
    },
  };
}

const resolveStorage = (ctx: PluginContext) => ctx.get(storage);

async function setup(ctx: PluginContext): Promise<void> {
  const store = resolveStorage(ctx);
  if (!store) throw new Error("Missing storage service");
  const boss = new PgBoss({
    schema: "madarch_pgboss",
    backend: "postgres",
    schedule: false,
    reindex: false,
    persistQueueStats: false,
    db: database({ query: (statement, params) => store.outbox.execute(statement, params) }),
  });
  boss.on("error", (error: Error) => {
    ctx.log.log("Queue worker error", { message: error.message });
  });
  await store.outbox.initialize();
  ctx.effect(() => () => boss.stop({ graceful: true }));
  await boss.start();
  await boss.createQueue(name, { retryLimit: 3, retryDelay: 1, retryBackoff: true });
  const relay = async (): Promise<number> => {
    const result = await store.transaction(ctx.signal, (tx) =>
      store.outbox.relay(tx, async (payload) => {
        const delivery = JSON.parse(payload) as Delivery;
        const startAfter = delivery.notBefore ? new Date(delivery.notBefore) : undefined;
        const id = await boss.send(name, delivery, {
          db: database(tx),
          ...(startAfter ? { startAfter } : {}),
          ...(delivery.retryLimit !== undefined ? { retryLimit: delivery.retryLimit } : {}),
        });
        if (!id) throw new Error("Broker did not accept delivery");
      }),
    );
    if (result.outcome === "committed") return result.value;
    if (!ctx.signal.aborted) ctx.log.log("Outbox relay will retry", { outcome: result.outcome });
    return 0;
  };
  ctx.provide(queue, makeQueue(ctx, boss, store));
  ctx.effect(() => startRelay(relay));
}

function startRelay(forward: () => Promise<number>): () => Promise<void> {
  let timer: ReturnType<typeof setTimeout>;
  let pending = Promise.resolve();
  let stopped = false;
  const tick = () => {
    pending = forward().then((count) => {
      if (!stopped) timer = setTimeout(tick, count ? 0 : 250);
    });
  };
  tick();
  return async () => {
    stopped = true;
    clearTimeout(timer);
    await pending;
  };
}

/** @public */
export const createPgBossQueue = (): Plugin => ({
  manifest: { id: "pg-boss", requires: [storage.name], provides: [queue.name] },
  setup,
});
