import { fixture, kernelFor, publisher } from "./queue-fixtures.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  queue,
  type Delivery,
  type PlatformEvents,
  type PlatformEvent,
} from "../../packages/contracts/queue/src/index.ts";
import { storage, type Storage } from "../../packages/contracts/storage/src/index.ts";
import { NO_ABORT, gate, withStorage } from "./pg-helpers.ts";

async function rejectInvalidHandle(store: Storage, handle: symbol) {
  await assert.rejects(store.outbox.stage(handle, []), /live transaction/);
  await assert.rejects(
    store.outbox.relay(handle, () => Promise.resolve()),
    /live transaction/,
  );
  await assert.rejects(store.eventLog?.append(handle, []) ?? Promise.resolve(), /live transaction/);
}

void test("staging accepts only an active handle issued by the same storage service", async () => {
  await withStorage("handle-owner", 1, async (owner) => {
    await withStorage("handle-foreign", 1, async (foreign) => {
      const tx = await owner.transaction(NO_ABORT(), async (sql, handle) => {
        assert.equal(typeof handle, "symbol");
        await owner.outbox.stage(handle, []);
        await rejectInvalidHandle(owner, Symbol());
        await rejectInvalidHandle(owner, sql as unknown as symbol);
        await rejectInvalidHandle(foreign, handle);
        return handle;
      });
      assert.equal(tx.outcome, "committed");
      await rejectInvalidHandle(owner, tx.value);
    });
  });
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
      const saved = await store.transaction(NO_ABORT(), (_tx, handle) =>
        store.outbox.stage(handle, [{ key, payload: JSON.stringify(delivery) }]),
      );
      assert.equal(saved.outcome, "committed");
      const relay = await store.transaction(NO_ABORT(), (_tx, handle) =>
        store.outbox.relay(handle, () => {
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

async function stageChanges(store: Storage, events: Pick<PlatformEvents, "stage">, base: PlatformEvent): Promise<void> {
  const ids = [base.id, `${base.id}:rollback`];
  await store.transaction(NO_ABORT(), (tx) =>
    tx.query("CREATE TABLE IF NOT EXISTS queue_atomic_fixture (id text PRIMARY KEY)"),
  );
  const change = (id: string, rollback: boolean) =>
    store.transaction(NO_ABORT(), async (tx, handle) => {
      assert.equal(typeof handle, "symbol");
      await tx.query("INSERT INTO queue_atomic_fixture VALUES ($1)", [id]);
      await events.stage(handle, { ...base, id });
      if (rollback) throw new Error("Rollback domain write and event");
    });
  assert.equal((await change(`${base.id}:rollback`, true)).outcome, "rolled_back");
  assert.equal((await change(base.id, false)).outcome, "committed");
  const expectedKeys = ids.map((id) => JSON.stringify([base.workspaceId, id, base.id, "events"]));
  const actual = await store.transaction(NO_ABORT(), async (tx) => ({
    domain: (await tx.query("SELECT id FROM queue_atomic_fixture WHERE id = ANY($1::text[])", [ids])).rows,
    outbox: (await tx.query("SELECT key FROM madarch_outbox WHERE key = ANY($1::text[])", [expectedKeys])).rows,
  }));
  assert.deepEqual(actual, {
    outcome: "committed",
    value: { domain: [{ id: base.id }], outbox: [{ key: expectedKeys[0] }] },
  });
  await assert.rejects(events.stage(Symbol(), base), /live transaction/);
}

void test(
  "event staging shares the domain transaction and a committed event is delivered after restart",
  { timeout: 20000 },
  async () => {
    const base = fixture().event;
    const sub = { id: base.id, workspaceId: base.workspaceId, topic: base.topic };
    const kernel = kernelFor(true, (events) => {
      events.subscribe(sub, () => Promise.reject(new Error("Receiver unavailable before restart")));
    });
    try {
      await kernel.start();
      await kernel.use(publisher, (events) => kernel.use(storage, (store) => stageChanges(store, events, base)));
    } finally {
      await kernel.stop();
    }
    const received = Promise.withResolvers<string>();
    const restarted = kernelFor(true, (events) => {
      events.subscribe(sub, (event) => {
        received.resolve(event.id);
        return Promise.resolve();
      });
    });
    try {
      await restarted.start();
      assert.equal(await received.promise, base.id);
    } finally {
      await restarted.stop();
    }
  },
);

void test("a blocked automation worker does not delay events in another workspace", { timeout: 15000 }, async () => {
  const kernel = kernelFor(true);
  const entered = gate();
  const unblock = gate();
  const observed = gate();
  const task = { ...fixture(), channel: "automation" as const };
  const notification = fixture();
  await kernel.start();
  try {
    await kernel.use(queue, async (broker) => {
      const offAutomation = broker.consume("automation", async () => {
        entered.resolve();
        await unblock.promise;
      });
      const offEvents = broker.consume("events", async (received) => {
        assert.deepEqual(received, { ...notification, event: { ...notification.event, workspaceId: "beta" } });
        observed.resolve();
        await Promise.resolve();
      });
      try {
        await broker.enqueue([task]);
        await entered.promise;
        await broker.enqueue([{ ...notification, event: { ...notification.event, workspaceId: "beta" } }]);
        await observed.promise;
      } finally {
        unblock.resolve();
        offEvents();
        offAutomation();
      }
    });
  } finally {
    await kernel.stop();
  }
});

void test(
  "outbox stamps delivered_at, prunes stale delivered rows and keeps recent keys for dedup",
  { timeout: 15000 },
  async () => {
    const staleKey = `stale:${crypto.randomUUID()}`;
    const delivery = fixture();
    const recentKey = JSON.stringify([
      delivery.event.workspaceId,
      delivery.event.id,
      delivery.subscriptionId,
      delivery.channel,
    ]);
    const kernel = kernelFor(false);
    await kernel.start();
    try {
      await kernel.use(storage, async (store) => {
        await store.outbox.initialize();
        await seedOutboxRows(store, staleKey, recentKey, delivery);
        const relayed = await store.transaction(NO_ABORT(), (_tx, handle) =>
          store.outbox.relay(handle, () => Promise.resolve()),
        );
        assert.equal(relayed.outcome, "committed");
        const check = await store.transaction(NO_ABORT(), async (tx) => ({
          stale: (await tx.query("SELECT 1 FROM madarch_outbox WHERE key = $1", [staleKey])).rows.length,
          recent: (await tx.query("SELECT payload, delivered_at FROM madarch_outbox WHERE key = $1", [recentKey]))
            .rows[0],
        }));
        assert.equal(check.outcome, "committed");
        assert.equal(check.value.stale, 0);
        assert.ok(check.value.recent && check.value.recent.payload === null && check.value.recent.delivered_at);
      });
    } finally {
      await kernel.stop();
    }
  },
);

async function seedOutboxRows(store: Storage, staleKey: string, recentKey: string, delivery: Delivery) {
  await store.transaction(NO_ABORT(), async (tx, handle) => {
    await tx.query("INSERT INTO madarch_outbox (key, payload, delivered_at) VALUES ($1, NULL, now() - interval '2 days')", [
      staleKey,
    ]);
    await store.outbox.stage(handle, [{ key: recentKey, payload: JSON.stringify(delivery) }]);
  });
}
