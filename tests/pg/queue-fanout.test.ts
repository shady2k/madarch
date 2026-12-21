import assert from "node:assert/strict";
import { test } from "node:test";
import { platformEvents, type PlatformEvents, type PlatformEvent } from "../../packages/contracts/queue/src/index.ts";
import { storage, type Storage } from "../../packages/contracts/storage/src/index.ts";
import { NO_ABORT, gate } from "./pg-helpers.ts";
import { fixture, kernelFor } from "./queue-fixtures.ts";
const patterns = [
  "INSERT INTO madarch_outbox (key, payload)",
  "UPDATE madarch_outbox SET payload",
  "INSERT INTO madarch_pgboss.job",
];
async function snapshot(store: Storage): Promise<number[]> {
  const result = await store.transaction(NO_ABORT(), (tx) =>
    tx.query("SELECT query, calls::int AS calls FROM pg_stat_statements WHERE query LIKE ANY($1::text[])", [
      patterns.map((prefix) => `%${prefix}%`),
    ]),
  );
  assert.equal(result.outcome, "committed");
  return patterns.map((prefix) =>
    result.value.rows
      .filter(({ query }) => String(query).includes(prefix))
      .reduce((sum, { calls }) => sum + Number(calls), 0),
  );
}
async function countFanout(store: Storage, events: PlatformEvents, event: PlatformEvent): Promise<void> {
  const before = await snapshot(store);
  const entered = gate(),
    release = gate();
  const removers = Array.from({ length: 100 }, (_, i) =>
    events.subscribe({ workspaceId: event.workspaceId, topic: event.topic, id: String(i) }, async () => {
      entered.resolve();
      await release.promise;
    }),
  );
  try {
    await events.emit(event);
    await entered.promise;
    const after = await snapshot(store);
    assert.deepEqual(
      after.map((n, i) => n - (before[i] ?? 0)),
      [1, 1, 1],
    );
    await store.transaction(NO_ABORT(), (tx) =>
      tx.query("DELETE FROM madarch_pgboss.job WHERE name = $1 AND data->'event'->>'id' = $2 AND state = 'created'", [
        "madarch-events",
        event.id,
      ]),
    );
  } finally {
    release.resolve();
    for (const off of removers) off();
  }
}
void test(
  "100 subscribers require one outbox insert, one broker insert and one acknowledgement",
  { timeout: 15000 },
  async (t) => {
    if (process.env.MADARCH_TEST_PG_STATS !== "1") {
      t.skip("Run with pg_stat_statements enabled and MADARCH_TEST_PG_STATS=1");
      return;
    }
    const kernel = kernelFor(true, true);
    await kernel.start();
    try {
      await kernel.use(storage, (store) =>
        kernel.use(platformEvents, (events) => countFanout(store, events, fixture().event)),
      );
    } finally {
      await kernel.stop();
    }
  },
);
