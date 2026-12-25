import assert from "node:assert/strict";
import { test } from "node:test";
import { type PlatformEvents, type PlatformEvent } from "../../packages/contracts/queue/src/index.ts";
import { storage, type Storage } from "../../packages/contracts/storage/src/index.ts";
import { NO_ABORT, gate } from "./pg-helpers.ts";
import { fixture, kernelFor, publisher } from "./queue-fixtures.ts";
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
async function countFanout(
  store: Storage,
  events: Pick<PlatformEvents, "emit">,
  event: PlatformEvent,
  entered: ReturnType<typeof gate>,
  release: ReturnType<typeof gate>,
): Promise<void> {
  const before = await snapshot(store);
  try {
    await events.emit(event);
    await entered.promise;
    const counts = async () => (await snapshot(store)).map((n, i) => n - (before[i] ?? 0));
    let delta = await counts();
    // The delivery callback can run before the relay connection flushes its statistics.
    const deadline = performance.now() + 3000;
    while (delta.includes(0) && performance.now() < deadline) {
      await Bun.sleep(50);
      delta = await counts();
    }
    assert.deepEqual(delta, [1, 1, 1]);
    await store.transaction(NO_ABORT(), (tx) =>
      tx.query("DELETE FROM madarch_pgboss.job WHERE name = $1 AND data->'event'->>'id' = $2 AND state = 'created'", [
        "madarch-events",
        event.id,
      ]),
    );
  } finally {
    release.resolve();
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
    const event = fixture().event;
    const entered = gate(),
      release = gate();
    const kernel = kernelFor(true, (events) => {
      for (let i = 0; i < 100; i++) {
        events.subscribe({ workspaceId: event.workspaceId, topic: event.topic, id: String(i) }, async () => {
          entered.resolve();
          await release.promise;
        });
      }
    });
    await kernel.start();
    try {
      await kernel.use(storage, (store) =>
        kernel.use(publisher, (events) => countFanout(store, events, event, entered, release)),
      );
    } finally {
      await kernel.stop();
    }
  },
);
