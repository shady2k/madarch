import { test } from "node:test";
import assert from "node:assert/strict";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";
function plugin(setup: Plugin["setup"]): Plugin {
  return { manifest: { version: "0.1.0", id: "one", requires: [], provides: [] }, setup };
}
function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
void test("watchdog recovers automatically on a failure signal", async () => {
  const [failure, entered, barrier, done, next] = [deferred(), deferred(), deferred(), deferred(), deferred()];
  let subscriptions = 0;
  const kernel = createKernel({
    plugins: [plugin(() => {})],
    grants: { one: {} },
    watchdog: {
      failure: () => (++subscriptions === 1 ? failure.promise : next.promise),
      plugin: plugin(() => {
        done.resolve();
      }),
      wait: () => {
        entered.resolve();
        return barrier.promise;
      },
      limit: 2,
    },
  });
  await kernel.start();
  failure.resolve();
  await entered.promise;
  assert.equal(kernel.recovery().recovering, true);
  barrier.resolve();
  await done.promise;
  await kernel.stop();
});
void test("recovery reports active state and succeeds within budget", async () => {
  const kernel = createKernel({ plugins: [plugin(() => {})], grants: { one: {} } });
  await kernel.start();
  const barrier = deferred();
  let attempts = 0;
  const recovery = kernel.recover(
    plugin(() => {
      if (++attempts === 1) throw new Error("failed");
    }),
    () => barrier.promise,
    2,
  );
  assert.equal(kernel.recovery().recovering, true);
  barrier.resolve();
  await recovery;
  assert.equal(attempts, 2);
  assert.deepEqual(kernel.recovery(), { recovering: false, failures: 0 });
  await kernel.stop();
});
void test("recovery limits retries and exposes backoff", async () => {
  const kernel = createKernel({ plugins: [plugin(() => {})], grants: { one: {} } });
  await kernel.start();
  const delays: number[] = [];
  let tries = 0;
  await assert.rejects(
    kernel.recover(
      plugin(() => {
        tries++;
        throw new Error("failed");
      }),
      async (delay) => {
        delays.push(delay);
        await Promise.resolve();
      },
      3,
    ),
    /exhausted/,
  );
  assert.equal(tries, 3);
  assert.deepEqual(delays, [1, 2, 4]);
  assert.deepEqual(kernel.recovery(), { recovering: false, failures: 3 });
  await kernel.stop();
});
