import { test } from "node:test";
import assert from "node:assert/strict";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { Lifecycle, admitPlugin, admitPlugins, freezeGrants } from "../packages/kernel/src/lifecycle.ts";
import { Composition } from "../packages/kernel/src/composition.ts";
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
function watcher(signals: ReturnType<typeof deferred>[], armed: ReturnType<typeof deferred>[], count: () => void) {
  let subscriptions = 0;
  return createKernel({
    plugins: [plugin(() => {})],
    grants: { p: {} },
    watchdog: {
      failure: () => {
        const index = subscriptions++;
        armed[index]?.resolve();
        return signals[index]?.promise ?? new Promise<void>(() => {});
      },
      plugin: plugin(count),
      wait: async () => {},
      limit: 1,
    },
  });
}
function blockedWait(entered: ReturnType<typeof deferred>, release: ReturnType<typeof deferred>): () => Promise<void> {
  return () => {
    entered.resolve();
    return release.promise;
  };
}
function failing(): void {
  throw new Error("fail");
}
void test("watch survives a second manual recovery racing the first failure", async () => {
  const signals = [deferred(), deferred(), deferred()];
  const armed = [deferred(), deferred(), deferred()];
  const [waitA, releaseA, enteredB, releaseB] = [deferred(), deferred(), deferred(), deferred()];
  let calls = 0;
  const kernel = watcher(signals, armed, () => {
    calls++;
  });
  await kernel.start();
  const a = kernel.recover(plugin(failing), blockedWait(waitA, releaseA), 1);
  const b = a.catch(async () =>
    kernel.recover(
      plugin(() => {}),
      blockedWait(enteredB, releaseB),
      1,
    ),
  );
  await waitA.promise;
  signals[0]?.resolve();
  await Promise.resolve();
  releaseA.resolve();
  await enteredB.promise;
  releaseB.resolve();
  await b;
  await armed[1]?.promise;
  signals[1]?.resolve();
  await armed[2]?.promise;
  assert.equal(calls, 1);
  assert.deepEqual(kernel.recovery(), { recovering: false, failures: 0 });
  await kernel.stop();
  signals[2]?.resolve();
});
const sourceToken = { name: "source", version: "1.0.0" };
function migrationPlugins(entered: () => void, release: Promise<void>, restore: (f: () => void) => void): Plugin[] {
  const token = sourceToken;
  return [
    {
      manifest: { version: "0.1.0", id: "provider", requires: [], provides: [sourceToken] },
      setup(ctx) {
        restore(() => {
          ctx.provide(token, true);
        });
      },
    },
    {
      manifest: { version: "0.1.0", id: "consumer", requires: [sourceToken], provides: [] },
      migrations: [
        {
          id: "b",
          checksum: "sha-b",
          async apply() {
            entered();
            await release;
          },
        },
      ],
      setup() {},
    },
  ];
}
const migrationGrants = {
  provider: { provide: [sourceToken] },
  consumer: { read: [sourceToken] },
};
void test("old and candidate generations share in-flight migration", async () => {
  const [entered, release] = [deferred(), deferred()];
  let restore = () => {},
    calls = 0;
  const [provider, consumer] = migrationPlugins(
    () => {
      calls++;
      entered.resolve();
    },
    release.promise,
    (f) => {
      restore = f;
    },
  );
  assert.ok(provider && consumer);
  const kernel = createKernel({
    plugins: [provider, consumer],
    grants: migrationGrants,
  });
  await kernel.start();
  const run = kernel.recover(
    {
      ...provider,
      setup(ctx) {
        ctx.provide(sourceToken, true);
      },
    },
    async () => {},
    1,
  );
  await entered.promise;
  restore();
  for (let i = 0; i < 20; i++) await Promise.resolve();
  assert.equal(calls, 1);
  release.resolve();
  await run;
  assert.equal(calls, 1);
  await kernel.stop();
});
void test("halt prevents settle from visiting later fibers", async () => {
  const composition = new Composition(createTracing(observability()));
  const g = freezeGrants({ p: {}, second: {} });
  await composition.start(
    admitPlugin(
      plugin(() => {}),
      g,
    ),
  );
  await composition.start(
    admitPlugin({ ...plugin(() => {}), manifest: { version: "0.1.0", id: "second", requires: [], provides: [] } }, g),
  );
  const [first, second] = [...composition["fibers"].values()];
  assert.ok(first && second);
  const entered = deferred(),
    release = deferred();
  let visits = 0;
  const awaitFirst = first.fiber.await.bind(first.fiber);
  const awaitSecond = second.fiber.await.bind(second.fiber);
  Object.defineProperty(first.fiber, "await", {
    value: async () => {
      entered.resolve();
      await release.promise;
      return awaitFirst();
    },
  });
  Object.defineProperty(second.fiber, "await", {
    value: () => {
      visits++;
      return awaitSecond();
    },
  });
  const settling = composition.settle();
  await entered.promise;
  composition.halt();
  release.resolve();
  await settling;
  assert.equal(visits, 0);
  await composition.stop();
});
void test("failed migration can be retried", async () => {
  for (const asyncFailure of [false, true]) {
    let calls = 0;
    const base: Plugin = {
      ...plugin(() => {}),
      migrations: [
        {
          id: "a",
          checksum: "sha-a",
          apply() {
            calls++;
            if (calls === 1) {
              if (asyncFailure) return Promise.reject(new Error("migration failed"));
              throw new Error("migration failed");
            }
            return undefined;
          },
        },
      ],
    };
    const applied = new Map<string, Map<string, Promise<void>>>();
    const admitted = admitPlugins([base], freezeGrants({ p: {} }));
    const tracing = createTracing(observability());
    const first = new Lifecycle(tracing);
    await assert.rejects(first.start(admitted, applied), /migration failed/);
    await first.stop();
    const second = new Lifecycle(tracing);
    await second.start(admitted, applied);
    assert.equal(calls, 2);
    await second.stop();
  }
});
