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
void test("watchdog registers once and re-arms after each successful recovery", async () => {
  const signals = [deferred(), deferred(), deferred()];
  const armed = [deferred(), deferred(), deferred()];
  let count = 0;
  let replacements = 0;
  const kernel = createKernel({
    plugins: [plugin(() => {})],
    grants: { one: {} },
    watchdog: {
      failure: () => {
        const index = count++;
        armed[index]?.resolve();
        return signals[index]?.promise ?? new Promise<void>(() => {});
      },
      plugin: plugin(() => {
        replacements++;
      }),
      wait: async () => {},
      limit: 2,
    },
  });
  await Promise.all([kernel.start(), kernel.start()]);
  assert.equal(count, 1);
  signals[0]?.resolve();
  await armed[1]?.promise;
  signals[1]?.resolve();
  await armed[2]?.promise;
  assert.equal(replacements, 2);
  assert.equal(count, 3);
  await kernel.stop();
  signals[2]?.resolve();
});
void test("a fresh recovery has its own budget, including limits above five", async () => {
  const kernel = createKernel({ plugins: [plugin(() => {})], grants: { one: {} } });
  await kernel.start();
  const broken = plugin(() => {
    throw new Error("failed");
  });
  await assert.rejects(
    kernel.recover(broken, async () => {}, 2),
    /exhausted/,
  );
  let tries = 0;
  await kernel.recover(
    plugin(() => {
      if (++tries < 6) throw new Error("failed");
    }),
    async () => {},
    6,
  );
  assert.equal(tries, 6);
  assert.deepEqual(kernel.recovery(), { recovering: false, failures: 0 });
  await kernel.stop();
});
void test("stop during backoff prevents replacement and additional backoff", async () => {
  const entered = deferred();
  const release = deferred();
  let waits = 0;
  let replacements = 0;
  const kernel = createKernel({ plugins: [plugin(() => {})], grants: { one: {} } });
  await kernel.start();
  const run = kernel.recover(
    plugin(() => {
      replacements++;
    }),
    () => {
      waits++;
      entered.resolve();
      return release.promise;
    },
    2,
  );
  await entered.promise;
  await kernel.stop();
  release.resolve();
  await assert.rejects(run, /stopped/);
  assert.equal(waits, 1);
  assert.equal(replacements, 0);
  assert.deepEqual(kernel.recovery(), { recovering: false, failures: 0 });
});
