import { test } from "node:test";
import assert from "node:assert/strict";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { Lifecycle, admitPlugins, freezeGrants } from "../packages/kernel/src/lifecycle.ts";
import { observability } from "../packages/kernel/src/observability.ts";
import { createTracing } from "../packages/kernel/src/tracing.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function plugin(setup: Plugin["setup"]): Plugin {
  return { manifest: { version: "0.1.0", id: "p", requires: [], provides: [] }, setup };
}
void test("stop while recovery waits for start does not run candidate", async () => {
  const entered = deferred(),
    release = deferred(),
    waiting = deferred();
  let candidate = 0;
  const kernel = createKernel({
    grants: { p: {} },
    plugins: [
      plugin(async () => {
        entered.resolve();
        await release.promise;
      }),
    ],
  });
  const starting = kernel.start();
  await entered.promise;
  const recovery = kernel.recover(
    plugin(() => {
      candidate++;
    }),
    () => {
      waiting.resolve();
      return Promise.resolve();
    },
    1,
  );
  const rejected = assert.rejects(recovery);
  await waiting.promise;
  await Promise.resolve();
  const stopping = kernel.stop();
  release.resolve();
  await Promise.all([starting, stopping, rejected]);
  assert.equal(candidate, 0);
});
void test("halt during migration keeps lifecycle inactive", async () => {
  const entered = deferred(),
    release = deferred();
  let later = 0;
  const p: Plugin = {
    ...plugin(() => {
      later++;
    }),
    migrations: [
      {
        id: "a",
        checksum: "sha-a",
        async apply() {
          entered.resolve();
          await release.promise;
        },
      },
      {
        id: "b",
        checksum: "sha-b",
        apply() {
          later++;
        },
      },
    ],
  };
  const lifecycle = new Lifecycle(createTracing(observability()));
  const starting = lifecycle.start(admitPlugins([p], freezeGrants({ p: {} })));
  await entered.promise;
  lifecycle.halt();
  release.resolve();
  await starting;
  assert.equal(later, 0);
  assert.equal(lifecycle.ready(), false);
  await lifecycle.stop();
});
function watched(signal: ReturnType<typeof deferred>, armed: ReturnType<typeof deferred>, done: () => void) {
  let subscriptions = 0;
  return createKernel({
    plugins: [plugin(() => {})],
    grants: { p: {} },
    watchdog: {
      failure: () => {
        if (++subscriptions === 1) return signal.promise;
        armed.resolve();
        return new Promise<void>(() => {});
      },
      plugin: plugin(done),
      wait: async () => {},
      limit: 1,
    },
  });
}
void test("failed manual recovery preserves overlapping watchdog signal", async () => {
  const [signal, entered, release, armed] = [deferred(), deferred(), deferred(), deferred()];
  let watchdog = 0;
  const kernel = watched(signal, armed, () => {
    watchdog++;
  });
  await kernel.start();
  const manual = kernel.recover(
    plugin(() => {
      throw new Error("fail");
    }),
    () => {
      entered.resolve();
      return release.promise;
    },
    1,
  );
  const rejected = assert.rejects(manual, /exhausted/);
  await entered.promise;
  signal.resolve();
  await Promise.resolve();
  release.resolve();
  await rejected;
  await armed.promise;
  assert.equal(watchdog, 1);
  await kernel.stop();
});
