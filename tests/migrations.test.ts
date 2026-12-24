import { test } from "node:test";
import assert from "node:assert/strict";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin, PluginContext, Disposable } from "../packages/plugin-api/src/index.ts";

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const grants = {
  provider: {
    provide: [
      { name: "store", version: "1.0.0" },
      { name: "service", version: "1.0.0" },
    ],
  },
  consumer: {
    read: [
      { name: "store", version: "1.0.0" },
      { name: "service", version: "1.0.0" },
    ],
  },
  fail: {},
  p: {},
};
void test("migration waits for dependency, preserves order and shares start", async () => {
  const state: string[] = [];
  const token = { name: "store", version: "1.0.0" };
  const consumer: Plugin = {
    manifest: { version: "0.1.0", id: "consumer", requires: [{ name: "store", version: "1.0.0" }], provides: [] },
    migrations: [
      { id: "a", checksum: "sha-a", apply: (ctx) => void ctx.get<string[]>(token)?.push("a") },
      { id: "b", checksum: "sha-b", apply: (ctx) => void ctx.get<string[]>(token)?.push("b") },
    ],
    setup() {
      assert.deepEqual(state, ["a", "b"]);
    },
  };
  const missing = createKernel({ plugins: [consumer], grants });
  await missing.start();
  assert.deepEqual(state, []);
  assert.equal(missing.health().ready, false);
  await missing.stop();
  const provider: Plugin = {
    manifest: { version: "0.1.0", id: "provider", requires: [], provides: [{ name: "store", version: "1.0.0" }] },
    setup(ctx) {
      ctx.provide(token, state);
    },
  };
  const kernel = createKernel({ plugins: [provider, consumer], grants });
  await Promise.all([kernel.start(), kernel.start()]);
  assert.deepEqual(state, ["a", "b"]);
  assert.equal(kernel.health().ready, true);
  await kernel.stop();
});

void test("restoring a dependency reactivates without rerunning migrations", async () => {
  const token = { name: "service", version: "1.0.0" };
  let providerContext: PluginContext | undefined;
  let remove: Disposable | undefined;
  const counts = { migrations: 0, setups: 0 };
  const reactivated = deferred();
  const provider: Plugin = {
    manifest: { version: "0.1.0", id: "provider", requires: [], provides: [{ name: "service", version: "1.0.0" }] },
    setup(ctx) {
      providerContext = ctx;
      remove = ctx.provide(token, true);
    },
  };
  const consumer: Plugin = {
    manifest: { version: "0.1.0", id: "consumer", requires: [{ name: "service", version: "1.0.0" }], provides: [] },
    migrations: [
      {
        id: "a",
        checksum: "sha-a",
        apply() {
          counts.migrations++;
        },
      },
    ],
    setup() {
      counts.setups++;
      if (counts.setups === 2) reactivated.resolve();
    },
  };
  const kernel = createKernel({ plugins: [provider, consumer], grants });
  await kernel.start();
  assert.ok(remove && providerContext);
  await remove();
  providerContext.provide(token, true);
  await reactivated.promise;
  assert.equal(counts.setups, 2);
  assert.equal(counts.migrations, 1);
  await kernel.stop();
});

void test("migration failure rolls back prior effects and does not activate", async () => {
  let released = 0;
  let later = 0;
  const provider: Plugin = {
    manifest: { version: "0.1.0", id: "provider", requires: [], provides: [] },
    setup(ctx) {
      ctx.effect(() => () => {
        released++;
      });
    },
  };
  const failing: Plugin = {
    manifest: { version: "0.1.0", id: "fail", requires: [], provides: [] },
    migrations: [
      {
        id: "a",
        checksum: "sha-a",
        apply() {
          throw new Error("bad migration");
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
    setup() {
      later++;
    },
  };
  const kernel = createKernel({ plugins: [provider, failing], grants });
  await assert.rejects(kernel.start(), /bad migration/);
  await assert.rejects(kernel.start(), /bad migration/);
  assert.equal(later, 0);
  assert.equal(released, 1);
  assert.equal(kernel.health().ready, false);
});

void test("invalid IDs reject before any migration", async () => {
  let count = 0;
  const plugin: Plugin = {
    manifest: { version: "0.1.0", id: "p", requires: [], provides: [] },
    migrations: [
      {
        id: "x",
        checksum: "sha-x1",
        apply() {
          count++;
        },
      },
      {
        id: "x",
        checksum: "sha-x2",
        apply() {
          count++;
        },
      },
    ],
    setup() {
      count++;
    },
  };
  await assert.rejects(createKernel({ plugins: [plugin], grants }).start(), /Invalid migration IDs/);
  assert.equal(count, 0);
  plugin.migrations = [
    {
      id: "   ",
      checksum: "sha-blank",
      apply() {
        count++;
      },
    },
  ];
  await assert.rejects(createKernel({ plugins: [plugin], grants }).start(), /Invalid migration IDs/);
  assert.equal(count, 0);
});
