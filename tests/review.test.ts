import { test } from "node:test";
import assert from "node:assert/strict";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { Composition } from "../packages/kernel/src/composition.ts";
import type { Plugin, Disposable } from "../packages/plugin-api/src/index.ts";

function plugin(id: string, setup: Plugin["setup"]): Plugin {
  return { manifest: { id, requires: [], provides: [] }, setup };
}
function deferred() {
  let resolve = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

void test("failed instance can be replaced", async () => {
  const composition = new Composition();
  await assert.rejects(
    composition.start(
      plugin("a", () => {
        throw Error("failure");
      }),
    ),
    /failure/,
  );
  await composition.start(plugin("a", () => {}));
  assert.equal(composition.ready(), true);
  await composition.stop();
});

void test("dependent startup settles and propagates errors", async () => {
  const provider = plugin("provider", (ctx) => {
    ctx.provide({ name: "service" }, true);
  });
  provider.manifest.provides = ["service"];
  const consumer = plugin("consumer", () => {});
  consumer.manifest.requires = ["service"];
  const kernel = createKernel({ plugins: [consumer, provider] });
  await kernel.start();
  assert.equal(kernel.health().ready, true);
  const stopping = kernel.stop();
  assert.equal(kernel.health().ready, false);
  await stopping;
  const bad = plugin("bad", () => {
    throw Error("consumer failure");
  });
  bad.manifest.requires = ["service"];
  const failed = createKernel({ plugins: [bad, provider] });
  await assert.rejects(failed.start(), /consumer failure/);
  await failed.stop();
});

void test("owner initiated cleanup is awaited externally", async () => {
  const entered = deferred();
  const gate = deferred();
  let remove: Disposable | undefined;
  let calls = 0;
  const kernel = createKernel({
    plugins: [
      plugin("a", (ctx) => {
        remove = ctx.effect(() => async () => {
          calls++;
          entered.resolve();
          await gate.promise;
        });
      }),
    ],
  });
  await kernel.start();
  const stop = kernel.stop();
  await entered.promise;
  assert.ok(remove);
  let finished = false;
  const external = Promise.resolve(remove()).then(() => {
    finished = true;
  });
  await Promise.resolve();
  assert.equal(finished, false);
  gate.resolve();
  await Promise.all([stop, external]);
  assert.equal(calls, 1);
});

void test("repeated service disposal waits for dependent cleanup", async () => {
  const gate = deferred();
  const entered = deferred();
  let remove: Disposable | undefined;
  const provider = plugin("provider", (ctx) => {
    remove = ctx.provide({ name: "service" }, true);
  });
  provider.manifest.provides = ["service"];
  const consumer = plugin("consumer", (ctx) => {
    ctx.effect(() => async () => {
      entered.resolve();
      await gate.promise;
    });
  });
  consumer.manifest.requires = ["service"];
  const kernel = createKernel({ plugins: [provider, consumer] });
  await kernel.start();
  assert.ok(remove);
  const first = remove();
  await entered.promise;
  let finished = false;
  const second = Promise.resolve(remove()).then(() => {
    finished = true;
  });
  await Promise.resolve();
  assert.equal(finished, false);
  gate.resolve();
  await Promise.all([first, second]);
  await kernel.stop();
});

void test("undeclared provision is rejected", async () => {
  const kernel = createKernel({
    plugins: [
      plugin("a", (ctx) => {
        ctx.provide({ name: "x" }, true);
      }),
    ],
  });
  await assert.rejects(kernel.start(), /Undeclared provide service/);
  await kernel.stop();
});
