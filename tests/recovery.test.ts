import { test } from "node:test";
import assert from "node:assert/strict";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";

function plugin(setup: Plugin["setup"]): Plugin {
  return { manifest: { id: "one", requires: [], provides: [] }, setup };
}
void test("watchdog recovers automatically on a failure signal", async () => {
  let fail = () => {};
  const failure = new Promise<void>((resolve) => {
    fail = resolve;
  });
  let waitEntered = () => {};
  const entered = new Promise<void>((resolve) => {
    waitEntered = resolve;
  });
  let resume = () => {};
  const barrier = new Promise<void>((resolve) => {
    resume = resolve;
  });
  let restarted = () => {};
  const done = new Promise<void>((resolve) => {
    restarted = resolve;
  });
  const kernel = createKernel({
    plugins: [plugin(() => {})],
    watchdog: {
      failure,
      plugin: plugin(() => {
        restarted();
      }),
      wait: () => {
        waitEntered();
        return barrier;
      },
      limit: 2,
    },
  });
  await kernel.start();
  fail();
  await entered;
  assert.equal(kernel.recovery().recovering, true);
  resume();
  await done;
  await kernel.stop();
});
void test("recovery reports active state and succeeds within budget", async () => {
  const kernel = createKernel({ plugins: [plugin(() => {})] });
  await kernel.start();
  let release = () => {};
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  let attempts = 0;
  const recovery = kernel.recover(
    plugin(() => {
      if (++attempts === 1) throw new Error("failed");
    }),
    () => barrier,
    2,
  );
  assert.equal(kernel.recovery().recovering, true);
  release();
  await recovery;
  assert.equal(attempts, 2);
  assert.deepEqual(kernel.recovery(), { recovering: false, failures: 0 });
  await kernel.stop();
});
void test("recovery limits retries and exposes backoff", async () => {
  const kernel = createKernel({ plugins: [plugin(() => {})] });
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
