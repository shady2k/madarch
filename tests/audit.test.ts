import { test } from "node:test";
import assert from "node:assert/strict";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Disposable, Plugin } from "../packages/plugin-api/src/index.ts";

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const out = { name: "out", version: "1.0.0" };
const pcGrants = {
  p: { provide: [{ name: "out", version: "1.0.0" }] },
  c: { read: [{ name: "out", version: "1.0.0" }] },
};
function provider(value: string): Plugin {
  return {
    manifest: { version: "0.1.0", id: "p", requires: [], provides: [{ name: "out", version: "1.0.0" }] },
    setup(ctx) {
      ctx.provide(out, value);
    },
  };
}
void test("missing promised service cannot replace a working generation", async () => {
  const broken: Plugin = { ...provider("v2"), setup() {} };
  const empty = createKernel({ plugins: [broken], grants: { p: { provide: [{ name: "out", version: "1.0.0" }] } } });
  await empty.start();
  assert.equal(empty.health().ready, false);
  await empty.stop();
  const kernel = createKernel({
    plugins: [provider("v1")],
    grants: { p: { provide: [{ name: "out", version: "1.0.0" }] } },
  });
  await kernel.start();
  await assert.rejects(kernel.replace(broken), /Candidate is not ready/);
  assert.equal(await kernel.use(out, (value) => value), "v1");
  await kernel.stop();
});

function watchOverlap(p: Plugin, signals: ReturnType<typeof deferred>[], subscribed: () => void, setup: () => void) {
  let index = 0;
  return createKernel({
    plugins: [p],
    grants: { p: { provide: [{ name: "out", version: "1.0.0" }] } },
    watchdog: {
      failure: () => {
        subscribed();
        return signals[index++]?.promise ?? new Promise<void>(() => {});
      },
      plugin: {
        ...p,
        setup(ctx) {
          setup();
          ctx.provide(out, "ok");
        },
      },
      wait: async () => {},
      limit: 1,
    },
  });
}
async function overlap(): Promise<void> {
  const [first, second, third] = [deferred(), deferred(), deferred()];
  const [entered, release, armed2, armed3] = [deferred(), deferred(), deferred(), deferred()];
  let setups = 0;
  const armed = [deferred(), armed2, armed3];
  let subscriptions = 0;
  const p = provider("ok");
  const kernel = watchOverlap(
    p,
    [first, second, third],
    () => {
      armed[subscriptions++]?.resolve();
    },
    () => {
      setups++;
    },
  );
  await kernel.start();
  const manual = kernel.recover(
    p,
    () => {
      entered.resolve();
      return release.promise;
    },
    1,
  );
  await entered.promise;
  first.resolve();
  release.resolve();
  await manual;
  await armed2.promise;
  second.resolve();
  await armed3.promise;
  assert.equal(setups, 1);
  await kernel.stop();
}

function migratingProvider(migrate: () => void, save: (dispose: Disposable) => void): Plugin {
  return {
    manifest: { version: "0.1.0", id: "p", requires: [], provides: [{ name: "out", version: "1.0.0" }] },
    migrations: [{ id: "a", checksum: "sha-a", apply: migrate }],
    setup(ctx) {
      save(ctx.provide(out, true));
    },
  };
}
function migratingConsumer(migrate: () => void): Plugin {
  return {
    manifest: { version: "0.1.0", id: "c", requires: [{ name: "out", version: "1.0.0" }], provides: [] },
    migrations: [{ id: "b", checksum: "sha-b", apply: migrate }],
    setup() {},
  };
}
function readyProvider(p: Plugin, done: () => void): Plugin {
  return {
    ...p,
    setup(ctx) {
      ctx.provide(out, true);
      done();
    },
  };
}
async function lostService(): Promise<void> {
  const [signal, next, completed, armed] = [deferred(), deferred(), deferred(), deferred()];
  let remove: Disposable = () => {},
    subscriptions = 0,
    a = 0,
    b = 0;
  const p = migratingProvider(
    () => {
      a++;
    },
    (dispose) => {
      remove = dispose;
    },
  );
  const consumer = migratingConsumer(() => {
    b++;
  });
  const kernel = createKernel({
    plugins: [p, consumer],
    grants: pcGrants,
    watchdog: {
      failure: () => {
        if (++subscriptions === 1) return signal.promise;
        armed.resolve();
        return next.promise;
      },
      plugin: readyProvider(p, completed.resolve),
      wait: async () => {},
      limit: 1,
    },
  });
  await kernel.start();
  await remove();
  assert.equal(kernel.health().ready, false);
  signal.resolve();
  await Promise.all([completed.promise, armed.promise]);
  assert.equal(kernel.health().ready, true);
  assert.deepEqual([a, b], [1, 1]);
  await kernel.stop();
}

function cleanupPlugin(clean: () => void): Plugin {
  return {
    manifest: { version: "0.1.0", id: "base", requires: [], provides: [] },
    setup(ctx) {
      ctx.effect(() => clean);
    },
  };
}
function slowMigration(
  entered: ReturnType<typeof deferred>,
  release: ReturnType<typeof deferred>,
  later: () => void,
): Plugin {
  return {
    manifest: { version: "0.1.0", id: "p", requires: [], provides: [] },
    migrations: [
      {
        id: "a",
        checksum: "sha-a",
        async apply() {
          entered.resolve();
          await release.promise;
        },
      },
      { id: "b", checksum: "sha-b", apply: later },
    ],
    setup: later,
  };
}
async function stopMigration(): Promise<void> {
  const entered = deferred(),
    release = deferred();
  let later = 0,
    cleaned = 0;
  const base = cleanupPlugin(() => {
    cleaned++;
  });
  const p = slowMigration(entered, release, () => {
    later++;
  });
  const kernel = createKernel({ plugins: [base, p], grants: { base: {}, p: {} } });
  const start = kernel.start();
  await entered.promise;
  const stop = kernel.stop();
  release.resolve();
  await Promise.all([start, stop]);
  assert.equal(later, 0);
  assert.equal(cleaned, 1);
  assert.equal(kernel.health().ready, false);
}

void test("watch survives overlap", overlap);
void test("watchdog restores lost service", lostService);
void test("stop interrupts migrations", stopMigration);
