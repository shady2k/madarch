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

void test(
  "outbox idle relay prunes stale rows even when no pending deliveries exist",
  { timeout: 15000 },
  async () => {
    const staleKey = `idle-stale:${crypto.randomUUID()}`;
    const kernel = kernelFor(false);
    await kernel.start();
    try {
      await kernel.use(storage, async (store) => {
        await store.outbox.initialize();
        await store.transaction(NO_ABORT(), (tx) =>
          tx.query(
            "INSERT INTO madarch_outbox (key, payload, delivered_at) VALUES ($1, NULL, now() - interval '2 days')",
            [staleKey],
          ),
        );
        const idle = await store.transaction(NO_ABORT(), (_tx, handle) =>
          store.outbox.relay(handle, () => {
            throw new Error("should not deliver when idle");
          }),
        );
        assert.equal(idle.outcome, "committed");
        assert.equal(idle.value, 0);
        const check = await store.transaction(
          NO_ABORT(),
          async (tx) => (await tx.query("SELECT 1 FROM madarch_outbox WHERE key = $1", [staleKey])).rows.length,
        );
        assert.equal(check.outcome, "committed");
        assert.equal(check.value, 0);
      });
    } finally {
      await kernel.stop();
    }
  },
);

void test(
  "outbox migration backfills delivered_at for legacy rows with payload IS NULL",
  { timeout: 15000 },
  async () => {
    const legacyKey = `legacy-null:${crypto.randomUUID()}`;
    const kernel = kernelFor(false);
    await kernel.start();
    try {
      await kernel.use(storage, async (store) => {
        await store.outbox.initialize();
        await store.transaction(NO_ABORT(), (tx) =>
          tx.query("INSERT INTO madarch_outbox (key, payload, delivered_at) VALUES ($1, NULL, NULL)", [legacyKey]),
        );
        const { outboxDeliveredMigration } = await import("../../plugins/storage/postgres/src/outbox.ts");
        await store.transaction(NO_ABORT(), (tx) => tx.query(outboxDeliveredMigration));
        const check = await store.transaction(
          NO_ABORT(),
          async (tx) =>
            (await tx.query("SELECT delivered_at FROM madarch_outbox WHERE key = $1", [legacyKey])).rows[0],
        );
        assert.equal(check.outcome, "committed");
        assert.ok(check.value?.delivered_at, "expected delivered_at to be backfilled");
      });
    } finally {
      await kernel.stop();
    }
  },
);

async function queryBurstCounts(store: Storage, ws: string) {
  const res = await store.transaction(NO_ABORT(), async (tx) => {
    const outboxRows = (
      await tx.query("SELECT count(*)::int AS cnt FROM madarch_outbox WHERE key LIKE $1", [`["${ws}",%`])
    ).rows[0];
    const jobRows = (
      await tx.query(
        "SELECT count(*)::int AS cnt, count(*) FILTER (WHERE state = 'failed')::int AS failed FROM madarch_pgboss.job WHERE name = 'madarch-events' AND data->'event'->>'workspaceId' = $1",
        [ws],
      )
    ).rows[0];
    return {
      outbox: Number(outboxRows?.cnt ?? 0),
      jobs: Number(jobRows?.cnt ?? 0),
      failed: Number(jobRows?.failed ?? 0),
    };
  });
  assert.equal(res.outcome, "committed");
  return res.value;
}

void test(
  "ephemeral deliveries coalesce while pending, delete on relay, and never drop a follow-up in the same second",
  { timeout: 20000 },
  async () => {
    const ws = `burst-${crypto.randomUUID()}`;
    const received: string[] = [];
    const kernel = kernelFor(true, (events) => {
      events.subscribe({ id: "sse:change", workspaceId: ws, topic: "change", ephemeral: true }, (event) => {
        received.push(event.id);
        return Promise.resolve();
      });
    });
    await kernel.start();
    try {
      const deliveries: Delivery[] = Array.from({ length: 50 }, (_, i) => ({
        channel: "events",
        subscriptionId: "ephemeral:sse:change",
        event: { id: `burst-${String(i)}`, topic: "change", workspaceId: ws, payload: null },
      }));
      await kernel.use(queue, (broker) => broker.enqueue(deliveries, NO_ABORT()));
      // Wait for relay + consumer to deliver the first coalesced batch
      await waitUntil(() => received.length >= 1, 5000);
      // Immediately enqueue a final event in the same wall-clock second
      const finalEvent: Delivery = {
        channel: "events",
        subscriptionId: "ephemeral:sse:change",
        event: { id: "burst-final", topic: "change", workspaceId: ws, payload: null },
      };
      await kernel.use(queue, (broker) => broker.enqueue([finalEvent], NO_ABORT()));
      await waitUntil(() => received.includes("burst-final"), 5000);
      const counts = await kernel.use(storage, (store) => queryBurstCounts(store, ws));
      assert.equal(counts.outbox, 0, `expected 0 remaining ephemeral outbox rows, got ${String(counts.outbox)}`);
      assert.ok(counts.jobs <= 4, `expected <= 4 pg-boss jobs, got ${String(counts.jobs)}`);
      assert.equal(counts.failed, 0, "expected 0 failed pg-boss jobs");
      assert.ok(received.includes("burst-final"), `expected final event delivered, got ${JSON.stringify(received)}`);
    } finally {
      await kernel.stop();
    }
  },
);

async function waitUntil(predicate: () => boolean, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(`Timed out after ${String(timeoutMs)}ms`);
    await Bun.sleep(50);
  }
}

async function queryJobState(store: Storage, subscriptionId: string) {
  const res = await store.transaction(
    NO_ABORT(),
    async (tx) =>
      (
        await tx.query(
          "SELECT state, output::text AS output FROM madarch_pgboss.job WHERE name = 'madarch-events' AND data->>'subscriptionId' = $1",
          [subscriptionId],
        )
      ).rows[0],
  );
  assert.equal(res.outcome, "committed");
  return res.value;
}

void test(
  "legacy UUID SSE job on event.log.appended completes without Event subscription not available",
  { timeout: 15000 },
  async () => {
    const ws = `legacy-${crypto.randomUUID()}`;
    const legacySubId = crypto.randomUUID();
    const kernel = kernelFor(true, () => {});
    await kernel.start();
    try {
      const delivery: Delivery = {
        channel: "events",
        subscriptionId: legacySubId,
        event: {
          id: `event.log.appended:${ws}:${crypto.randomUUID()}`,
          topic: "event.log.appended",
          workspaceId: ws,
          version: "1.0.0",
          payload: {},
        },
      };
      await kernel.use(queue, (broker) => broker.enqueue([delivery], NO_ABORT()));
      await Bun.sleep(1500);
      const row = await kernel.use(storage, (store) => queryJobState(store, legacySubId));
      assert.equal(
        row?.state,
        "completed",
        `expected completed, got ${String(row?.state)} (${String(row?.output)})`,
      );
    } finally {
      await kernel.stop();
    }
  },
);
