import { PgBoss, type Db } from "pg-boss";
import { storage, type OutboxEntry, type StorageTransaction } from "@madarch/contract-storage";
import { queue, type Delivery, type DeliveryChannel } from "@madarch/contract-queue";
import { ephemeralCoalesceKey, isEphemeralDelivery, validateDelivery } from "./delivery.ts";
import type { Plugin, PluginContext } from "@madarch/plugin-api";

export const channels = ["events", "automation"] as const;
export const queueName = (channel: DeliveryChannel): string => `madarch-${channel}`;
export const postgresManifest: Plugin["manifest"] = {
  version: "0.1.0",
  id: "pg-boss",
  requires: [storage],
  provides: [queue],
};

type SqlValue = NonNullable<Parameters<StorageTransaction["query"]>[1]>[number];

function isSqlValue(value: unknown): value is SqlValue {
  if (value == null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return true;
  }
  if (isSqlSpecialValue(value)) return true;
  if (Array.isArray(value)) return value.every(isSqlValue);
  return isSqlRecord(value);
}

function isSqlSpecialValue(value: unknown): value is bigint | Date | Uint8Array {
  return typeof value === "bigint" || value instanceof Date || value instanceof Uint8Array;
}

function isSqlRecord(value: unknown): value is Readonly<Record<string, SqlValue>> {
  if (typeof value !== "object" || value === null) return false;
  const prototype: object | null = Reflect.getPrototypeOf(value);
  return (prototype === null || prototype === Object.prototype) && Object.values(value).every(isSqlValue);
}

const database = (execute: StorageTransaction["query"]): Db => ({
  executeSql: async (statement, params) => {
    if (params && !params.every(isSqlValue)) throw new TypeError("Unsupported pg-boss SQL parameter");
    return { rows: [...(await execute(statement, params)).rows] };
  },
});

export function connectBroker(ctx: PluginContext) {
  const store = ctx.get(storage);
  if (!store) throw new Error("Missing storage service");
  const boss = new PgBoss({
    schema: "madarch_pgboss",
    backend: "postgres",
    schedule: false,
    reindex: false,
    persistQueueStats: false,
    db: database((statement, params) => store.outbox.execute(statement, params)),
  });
  return {
    boss,
    initialize: () => store.outbox.initialize(),
    stage: (transaction: symbol, entries: readonly OutboxEntry[]) => store.outbox.stage(transaction, entries),
    enqueue: (signal: AbortSignal, entries: readonly OutboxEntry[]) =>
      store.transaction(signal, (_tx, handle) => store.outbox.stage(handle, entries)),
    relay: (signal: AbortSignal) =>
      store.transaction(signal, (tx, handle) =>
        store.outbox.relay(handle, (payloads) =>
          forwardBatch(
            boss,
            database((statement, params) => tx.query(statement, params)),
            payloads,
          ),
        ),
      ),
  };
}

function collapseEphemeral(deliveries: readonly Delivery[]): Delivery[] {
  const seen = new Set<string>();
  const collapsed: Delivery[] = [];
  for (const delivery of deliveries) {
    if (isEphemeralDelivery(delivery)) {
      const key = ephemeralCoalesceKey(delivery);
      if (seen.has(key)) continue;
      seen.add(key);
    }
    collapsed.push(delivery);
  }
  return collapsed;
}

async function forwardBatch(boss: PgBoss, db: Db, payloads: readonly string[]): Promise<void> {
  const deliveries = payloads.map((payload) => JSON.parse(payload) as Delivery);
  deliveries.forEach(validateDelivery);
  const batched = collapseEphemeral(deliveries);
  for (const channel of channels) {
    const jobs = batched
      .filter((delivery) => delivery.channel === channel)
      .map((delivery) => ({
        data: delivery,
        ...(delivery.notBefore ? { startAfter: delivery.notBefore } : {}),
        ...(delivery.retryLimit === undefined ? {} : { retryLimit: delivery.retryLimit }),
      }));
    if (!jobs.length) continue;
    const ids = await boss.insert(queueName(channel), jobs, { db, returnId: true });
    if (ids?.length !== jobs.length) throw new Error("Broker did not accept delivery batch");
  }
}
