import { PgBoss, type JobResult, type JobWithMetadata } from "pg-boss";
import { storage, type StorageTransaction } from "@madarch/contract-storage";
import { queue, type Delivery, type DeliveryChannel, type DeliveryHandler, type Queue } from "@madarch/contract-queue";
import type { Plugin, PluginContext } from "@madarch/plugin-api";
import { deliveryKey, validateDelivery } from "./delivery.ts";
/** @public */
export { createMemoryQueue } from "./memory.ts";

const channels = ["events", "automation"] as const;
const queueName = (channel: DeliveryChannel): string => `madarch-${channel}`;
const database = (source: StorageTransaction) => ({
  executeSql: async (statement: string, params?: unknown[]) => ({
    rows: [...(await source.query(statement, params)).rows],
  }),
});

async function deliverJob(
  ctx: PluginContext,
  job: JobWithMetadata<Delivery>,
  handler?: DeliveryHandler,
): Promise<JobResult> {
  try {
    if (!handler) throw new Error("Delivery consumer not registered");
    const signal = AbortSignal.any([ctx.signal, job.signal]);
    signal.throwIfAborted();
    await handler(job.data, signal, job.retryCount);
    return { id: job.id, status: "completed" };
  } catch (error) {
    return { id: job.id, status: "failed", output: error instanceof Error ? error : undefined };
  }
}
function startWorker(
  ctx: PluginContext,
  boss: PgBoss,
  channel: DeliveryChannel,
  handlers: Map<DeliveryChannel, DeliveryHandler>,
): void {
  ctx.effect(async () => {
    const id = await boss.work(
      queueName(channel),
      {
        pollingIntervalSeconds: 0.5,
        batchSize: 16,
        includeMetadata: true,
        burstWhenBatchFull: true,
        perJobResults: true,
      },
      async (jobs: JobWithMetadata<Delivery>[]) => {
        const results: JobResult[] = [];
        for (const job of jobs) results.push(await deliverJob(ctx, job, handlers.get(channel)));
        return results;
      },
    );
    return async () => {
      await boss.offWork(queueName(channel), { id, wait: true });
    };
  });
}

function makeQueue(ctx: PluginContext, boss: PgBoss, store: NonNullable<ReturnType<typeof resolveStorage>>): Queue {
  const handlers = new Map<DeliveryChannel, DeliveryHandler>();
  const stage: Queue["stage"] = async (transaction, deliveries) => {
    ctx.signal.throwIfAborted();
    deliveries.forEach(validateDelivery);
    await store.outbox.stage(
      transaction,
      deliveries.map((delivery) => ({
        key: deliveryKey(delivery),
        payload: JSON.stringify(delivery),
      })),
    );
  };
  const enqueue: Queue["enqueue"] = async (deliveries, signal) => {
    const combined = signal ? AbortSignal.any([ctx.signal, signal]) : ctx.signal;
    combined.throwIfAborted();
    if (!deliveries.length) return;
    const result = await store.transaction(combined, (_tx, handle) => stage(handle, deliveries));
    if (result.outcome !== "committed") throw new Error(`Outbox staging: ${result.outcome}`, { cause: result.cause });
  };
  return {
    enqueue,
    stage,
    consume(channel, handler) {
      if (handlers.has(channel)) throw new Error(`Duplicate consumer: ${channel}`);
      handlers.set(channel, handler);
      startWorker(ctx, boss, channel, handlers);
      return () => {
        if (handlers.get(channel) === handler) handlers.delete(channel);
      };
    },
  };
}

const resolveStorage = (ctx: PluginContext) => ctx.get(storage);

async function setup(ctx: PluginContext, relayEnabled: boolean): Promise<void> {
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
  for (const channel of channels)
    await boss.createQueue(queueName(channel), { retryLimit: 3, retryDelay: 1, retryBackoff: true });
  const relay = async (): Promise<number> => {
    const result = await store.transaction(ctx.signal, (tx, handle) =>
      store.outbox.relay(handle, (payloads) => forwardBatch(boss, tx, payloads)),
    );
    if (result.outcome === "committed") return result.value;
    if (!ctx.signal.aborted) ctx.log.log("Outbox relay will retry", { outcome: result.outcome });
    return 0;
  };
  ctx.provide(queue, makeQueue(ctx, boss, store));
  if (relayEnabled) ctx.effect(() => startRelay(relay));
}

async function forwardBatch(boss: PgBoss, tx: StorageTransaction, payloads: readonly string[]): Promise<void> {
  const deliveries = payloads.map((payload) => JSON.parse(payload) as Delivery);
  deliveries.forEach(validateDelivery);
  for (const channel of channels) {
    const jobs = deliveries
      .filter((delivery) => delivery.channel === channel)
      .map((delivery) => ({
        data: delivery,
        ...(delivery.notBefore ? { startAfter: delivery.notBefore } : {}),
        ...(delivery.retryLimit === undefined ? {} : { retryLimit: delivery.retryLimit }),
      }));
    if (!jobs.length) continue;
    const ids = await boss.insert(queueName(channel), jobs, { db: database(tx), returnId: true });
    if (ids?.length !== jobs.length) throw new Error("Broker did not accept delivery batch");
  }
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
export const createPgBossQueue = (relay = true): Plugin => ({
  manifest: { id: "pg-boss", requires: [storage.name], provides: [queue.name] },
  setup: (ctx) => setup(ctx, relay),
});
