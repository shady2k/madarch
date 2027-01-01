import type { PgBoss, JobResult, JobWithMetadata } from "pg-boss";
import { channels, connectBroker, postgresManifest, queueName } from "./postgres.ts";
import { queue, type Delivery, type DeliveryChannel, type DeliveryHandler, type Queue } from "@madarch/contract-queue";
import type { Plugin, PluginContext } from "@madarch/plugin-api";
import { deliveryKey, isEphemeralDelivery, validateDelivery } from "./delivery.ts";
/** @public */
export { createMemoryQueue } from "./memory.ts";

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

const entriesFor = (deliveries: readonly Delivery[]) =>
  deliveries.map((delivery) => {
    validateDelivery(delivery);
    return {
      key: deliveryKey(delivery),
      payload: JSON.stringify(delivery),
      ...(isEphemeralDelivery(delivery) ? { coalesce: true } : {}),
    };
  });

function makeQueue(ctx: PluginContext, db: ReturnType<typeof connectBroker>): Queue {
  const handlers = new Map<DeliveryChannel, DeliveryHandler>();
  const stage: Queue["stage"] = async (transaction, deliveries) => {
    ctx.signal.throwIfAborted();
    await db.stage(transaction, entriesFor(deliveries));
  };
  const enqueue: Queue["enqueue"] = async (deliveries, signal) => {
    const combined = signal ? AbortSignal.any([ctx.signal, signal]) : ctx.signal;
    combined.throwIfAborted();
    if (!deliveries.length) return;
    const result = await db.enqueue(combined, entriesFor(deliveries));
    if (result.outcome !== "committed") throw new Error(`Outbox staging: ${result.outcome}`, { cause: result.cause });
  };
  return {
    enqueue,
    stage,
    consume(channel, handler) {
      if (handlers.has(channel)) throw new Error(`Duplicate consumer: ${channel}`);
      handlers.set(channel, handler);
      startWorker(ctx, db.boss, channel, handlers);
      return () => {
        if (handlers.get(channel) === handler) handlers.delete(channel);
      };
    },
  };
}

async function setup(ctx: PluginContext, relayEnabled: boolean): Promise<void> {
  const db = connectBroker(ctx);
  const { boss } = db;
  boss.on("error", (error: Error) => {
    ctx.log.log("Queue worker error", { message: error.message });
  });
  await db.initialize();
  ctx.effect(() => () => boss.stop({ graceful: true }));
  await boss.start();
  for (const channel of channels)
    await boss.createQueue(queueName(channel), { retryLimit: 3, retryDelay: 1, retryBackoff: true });
  const relay = async (): Promise<number> => {
    const result = await db.relay(ctx.signal);
    if (result.outcome === "committed") return result.value;
    if (!ctx.signal.aborted) ctx.log.log("Outbox relay will retry", { outcome: result.outcome });
    return 0;
  };
  ctx.provide(queue, makeQueue(ctx, db));
  if (relayEnabled) ctx.effect(() => startRelay(relay));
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
  manifest: postgresManifest,
  setup: (ctx) => setup(ctx, relay),
});
