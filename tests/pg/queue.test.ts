import assert from "node:assert/strict";
import { test } from "node:test";
import { createKernel } from "../../packages/kernel/src/bootstrap.ts";
import { queue, type Delivery } from "../../packages/contracts/queue/src/index.ts";
import { storage } from "../../packages/contracts/storage/src/index.ts";
import { createPostgres } from "../../plugins/storage/postgres/src/index.ts";
import { createPgBossQueue } from "../../plugins/queue/pg-boss/src/index.ts";
import { NO_ABORT, PG_URL } from "./pg-helpers.ts";

const fixture = (): Delivery => ({
  event: { id: crypto.randomUUID(), topic: "change", workspaceId: "alpha", payload: null },
  channel: "fixture",
  subscriptionId: "consumer",
});
const kernelFor = (worker: boolean) =>
  createKernel({
    plugins: [createPostgres({ connectionString: PG_URL, max: 1 }), ...(worker ? [createPgBossQueue()] : [])],
    grants: {
      postgres: { read: [], provide: [storage.name] },
      "pg-boss": { read: [storage.name], provide: [queue.name] },
    },
  });

async function stageAndFail(delivery: Delivery): Promise<void> {
  const kernel = kernelFor(false);
  await kernel.start();
  try {
    await kernel.use(storage, async (store) => {
      await store.outbox.initialize();
      const key = JSON.stringify([
        delivery.event.workspaceId,
        delivery.event.id,
        delivery.subscriptionId,
        delivery.channel,
      ]);
      const saved = await store.transaction(NO_ABORT(), (tx) =>
        store.outbox.stage(tx, { key, payload: JSON.stringify(delivery) }),
      );
      assert.equal(saved.outcome, "committed");
      const relay = await store.transaction(NO_ABORT(), (tx) =>
        store.outbox.relay(tx, () => {
          throw new Error("Injected failure after staging and before delivery");
        }),
      );
      assert.equal(relay.outcome, "rolled_back");
    });
  } finally {
    await kernel.stop();
  }
}

void test(
  "outbox survives relay failure and restart; duplicate emits stage one job that retries on handler failure",
  { timeout: 15000 },
  async () => {
    const delivery = fixture();
    await stageAndFail(delivery);
    const kernel = kernelFor(true);
    const finished = Promise.withResolvers<undefined>();
    const attempts: number[] = [];
    await kernel.start();
    try {
      await kernel.use(queue, async (broker) => {
        const stop = broker.consume(delivery.channel, async (received, _signal, attempt) => {
          assert.deepEqual(received, delivery);
          attempts.push(attempt);
          if (attempt === 0) throw new Error("Transient delivery failure");
          finished.resolve(undefined);
          await Promise.resolve();
        });
        try {
          await broker.enqueue([delivery, delivery]);
          await finished.promise;
          await broker.enqueue([delivery]);
        } finally {
          stop();
        }
      });
      assert.deepEqual(attempts, [0, 1]);
    } finally {
      await kernel.stop();
    }
  },
);
