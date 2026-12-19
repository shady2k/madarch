import { test } from "node:test";
import assert from "node:assert/strict";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";

function plugin(id: string, setup: Plugin["setup"]): Plugin {
  return { manifest: { id, requires: [], provides: [] }, setup };
}
function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

void test("empty kernel is live but not ready", async () => {
  const kernel = createKernel();
  await kernel.start();
  assert.deepEqual(kernel.health(), { live: true, ready: false });
  await kernel.stop();
  assert.equal(kernel.health().live, false);
});
void test("stop during setup waits for cleanup", async () => {
  const gate = deferred();
  let cleaned = 0;
  const kernel = createKernel({
    plugins: [
      plugin("a", async (ctx) => {
        ctx.effect(() => () => {
          cleaned++;
        });
        await gate.promise;
      }),
    ],
  });
  const start = kernel.start();
  const stop = kernel.stop();
  gate.resolve();
  await Promise.all([start, stop]);
  assert.equal(cleaned, 1);
});
void test("startup error releases already registered effects", async () => {
  let cleaned = 0;
  const kernel = createKernel({
    plugins: [
      plugin("a", (ctx) => {
        ctx.effect(() => () => {
          cleaned++;
        });
        throw new Error("failure");
      }),
    ],
  });
  await assert.rejects(kernel.start(), /failure/);
  assert.equal(cleaned, 1);
});
void test("undeclared service is rejected", async () => {
  const kernel = createKernel({
    plugins: [
      plugin("a", (ctx) => {
        ctx.get({ name: "missing" });
      }),
    ],
  });
  await assert.rejects(kernel.start(), /Undeclared read service/);
});

void test("concurrent disposal waits for one asynchronous cleanup", async () => {
  const gate = deferred();
  let calls = 0;
  let dispose: (() => void | Promise<void>) | undefined;
  const kernel = createKernel({
    plugins: [
      plugin("a", (ctx) => {
        dispose = ctx.effect(() => async () => {
          calls++;
          await gate.promise;
        });
      }),
    ],
  });
  await kernel.start();
  assert.ok(dispose);
  const first = dispose();
  const second = dispose();
  const stop = kernel.stop();
  assert.equal(calls, 1);
  gate.resolve();
  await Promise.all([first, second, stop]);
  assert.equal(calls, 1);
});

void test("cleanup failure does not skip other resources", async () => {
  let cleaned = 0;
  const kernel = createKernel({
    plugins: [
      plugin("a", (ctx) => {
        ctx.effect(() => () => {
          cleaned++;
        });
        ctx.effect(() => () => {
          throw new Error("cleanup failed");
        });
      }),
    ],
  });
  await kernel.start();
  await kernel.stop();
  assert.equal(cleaned, 1);
});
