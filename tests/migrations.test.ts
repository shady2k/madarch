import { test } from "node:test";
import assert from "node:assert/strict";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";

void test("migration waits for dependency, preserves order and shares start", async () => {
  const state: string[] = [];
  const token = { name: "store" };
  const consumer: Plugin = {
    manifest: { id: "consumer", requires: ["store"], provides: [] },
    migrations: [
      {
        id: "a",
        apply(ctx) {
          ctx.get<string[]>(token)?.push("a");
        },
      },
      {
        id: "b",
        apply(ctx) {
          ctx.get<string[]>(token)?.push("b");
        },
      },
    ],
    setup() {
      assert.deepEqual(state, ["a", "b"]);
    },
  };
  const missing = createKernel({ plugins: [consumer] });
  await missing.start();
  assert.deepEqual(state, []);
  assert.equal(missing.health().ready, false);
  await missing.stop();
  const provider: Plugin = {
    manifest: { id: "provider", requires: [], provides: ["store"] },
    setup(ctx) {
      ctx.provide(token, state);
    },
  };
  const kernel = createKernel({ plugins: [provider, consumer] });
  await Promise.all([kernel.start(), kernel.start()]);
  await kernel.start();
  assert.deepEqual(state, ["a", "b"]);
  await kernel.stop();
});

void test("migration failure rolls back prior effects and does not activate", async () => {
  let released = 0;
  let later = 0;
  const provider: Plugin = {
    manifest: { id: "provider", requires: [], provides: [] },
    setup(ctx) {
      ctx.effect(() => () => {
        released++;
      });
    },
  };
  const failing: Plugin = {
    manifest: { id: "fail", requires: [], provides: [] },
    migrations: [
      {
        id: "a",
        apply() {
          throw new Error("bad migration");
        },
      },
      {
        id: "b",
        apply() {
          later++;
        },
      },
    ],
    setup() {
      later++;
    },
  };
  const kernel = createKernel({ plugins: [provider, failing] });
  await assert.rejects(kernel.start(), /bad migration/);
  await assert.rejects(kernel.start(), /bad migration/);
  assert.equal(later, 0);
  assert.equal(released, 1);
  assert.equal(kernel.health().ready, false);
});

void test("invalid IDs reject before any migration", async () => {
  let count = 0;
  const plugin: Plugin = {
    manifest: { id: "p", requires: [], provides: [] },
    migrations: [
      {
        id: "x",
        apply() {
          count++;
        },
      },
      {
        id: "x",
        apply() {
          count++;
        },
      },
    ],
    setup() {
      count++;
    },
  };
  await assert.rejects(createKernel({ plugins: [plugin] }).start(), /Invalid migration IDs/);
  assert.equal(count, 0);
});
