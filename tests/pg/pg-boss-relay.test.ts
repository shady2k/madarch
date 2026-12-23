import assert from "node:assert/strict";
import { test } from "node:test";
import { queue } from "../../packages/contracts/queue/src/index.ts";
import { storage, type Storage } from "../../packages/contracts/storage/src/index.ts";
import { fixture, kernelFor } from "./queue-fixtures.ts";
import { NO_ABORT } from "./pg-helpers.ts";

async function clearRejection(store: Storage) {
  const result = await store.transaction(NO_ABORT(), async (tx) => {
    await tx.query("DROP TRIGGER IF EXISTS reject_relay ON madarch_outbox");
    await tx.query("DROP FUNCTION IF EXISTS reject_relay()");
    await tx.query("DROP SEQUENCE IF EXISTS relay_attempts");
    await tx.query("DROP TABLE IF EXISTS rejected_relay_event");
  });
  assert.equal(result.outcome, "committed");
}

async function rejectingUpdate(store: Storage, id: string) {
  const result = await store.transaction(NO_ABORT(), async (tx) => {
    await tx.query("CREATE SEQUENCE relay_attempts");
    await tx.query("CREATE TABLE rejected_relay_event (id text PRIMARY KEY)");
    await tx.query("INSERT INTO rejected_relay_event VALUES ($1)", [id]);
    await tx.query(`CREATE FUNCTION reject_relay() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF EXISTS (SELECT 1 FROM rejected_relay_event WHERE id = OLD.payload::jsonb #>> '{event,id}') THEN
          PERFORM nextval('relay_attempts');
          RAISE EXCEPTION 'fixture: reject outbox update after broker insert';
        END IF;
        RETURN NEW;
      END $$`);
    await tx.query(`CREATE TRIGGER reject_relay BEFORE UPDATE ON madarch_outbox
      FOR EACH ROW EXECUTE FUNCTION reject_relay()`);
  });
  assert.equal(result.outcome, "committed");
}

async function verifyRollback(store: Storage, id: string) {
  for (let attempt = 0; attempt < 80; attempt++) {
    const result = await store.transaction(NO_ABORT(), async (tx) => ({
      attempted: (await tx.query("SELECT is_called FROM relay_attempts")).rows[0]?.is_called,
      pending: (await tx.query("SELECT 1 FROM madarch_outbox WHERE payload::jsonb #>> '{event,id}' = $1", [id])).rows
        .length,
      jobs: (await tx.query("SELECT 1 FROM madarch_pgboss.job WHERE data #>> '{event,id}' = $1", [id])).rows.length,
    }));
    assert.equal(result.outcome, "committed");
    if (result.value.attempted) {
      assert.deepEqual(result.value, { attempted: true, pending: 1, jobs: 0 });
      return;
    }
    await Bun.sleep(50);
  }
  assert.fail("Relay never reached the final outbox update");
}

void test(
  "pg-boss insert rolls back when the outbox update fails, then retries on the same pool",
  { timeout: 12000 },
  async () => {
    const kernel = kernelFor(true);
    const delivery = fixture();
    const received = Promise.withResolvers<undefined>();
    await kernel.start();
    try {
      try {
        await kernel.use(storage, async (store) => {
          await clearRejection(store);
          await rejectingUpdate(store, delivery.event.id);
        });
        await kernel.use(queue, (broker) => broker.enqueue([delivery]));
        await kernel.use(storage, (store) => verifyRollback(store, delivery.event.id));
      } finally {
        await kernel.use(storage, clearRejection);
      }
      await kernel.use(queue, async (broker) => {
        const stop = broker.consume("events", (item) => {
          if (item.event.id === delivery.event.id) received.resolve(undefined);
          return Promise.resolve();
        });
        try {
          await received.promise;
        } finally {
          stop();
        }
      });
    } finally {
      await kernel.stop();
    }
  },
);
