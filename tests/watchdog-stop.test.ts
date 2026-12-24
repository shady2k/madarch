import { test } from "node:test";
import assert from "node:assert/strict";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function plugin(setup: Plugin["setup"]): Plugin {
  return { manifest: { version: "0.1.0", id: "one", requires: [], provides: [] }, setup };
}
void test("stopping during replacement does not count a failure or wait again", async () => {
  const entered = deferred();
  const release = deferred();
  let waits = 0;
  const kernel = createKernel({ plugins: [plugin(() => {})], grants: { one: {} } });
  await kernel.start();
  const recovery = kernel.recover(
    plugin(async () => {
      entered.resolve();
      await release.promise;
      throw new Error("candidate failed");
    }),
    async () => {
      waits++;
      await Promise.resolve();
    },
    3,
  );
  const result = assert.rejects(recovery);
  await entered.promise;
  const stopped = kernel.stop();
  release.resolve();
  await Promise.all([result, stopped]);
  assert.equal(waits, 1);
  assert.deepEqual(kernel.recovery(), { recovering: false, failures: 0 });
});
void test("stop during startup never subscribes watchdog", async () => {
  const entered = deferred();
  const release = deferred();
  let watches = 0;
  const kernel = createKernel({
    grants: { one: {} },
    plugins: [
      plugin(async () => {
        entered.resolve();
        await release.promise;
      }),
    ],
    watchdog: {
      failure: () => {
        watches++;
        return new Promise<void>(() => {});
      },
      plugin: plugin(() => {}),
      wait: async () => {},
      limit: 1,
    },
  });
  const starting = kernel.start();
  await entered.promise;
  const stopping = kernel.stop();
  release.resolve();
  await Promise.allSettled([starting, stopping]);
  assert.equal(watches, 0);
});
