import { test } from "node:test";
import assert from "node:assert/strict";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { Composition } from "../packages/kernel/src/composition.ts";
import { admitPlugin, freezeGrants } from "../packages/kernel/src/lifecycle.ts";
import { observability } from "../packages/kernel/src/observability.ts";
import { createTracing } from "../packages/kernel/src/tracing.ts";
import type { Plugin, PluginContext, Disposable } from "../packages/plugin-api/src/index.ts";

const allow = (ps: readonly Plugin[]) =>
  Object.fromEntries(
    ps.map(({ manifest: m }) => [m.id, { read: [...m.requires, ...(m.optional ?? [])], provide: m.provides }]),
  );
function plugin(id: string, setup: Plugin["setup"]): Plugin {
  return { manifest: { version: "0.1.0", id, requires: [], provides: [] }, setup };
}
function deferred() {
  let resolve = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

void test("failed instance can be replaced", async () => {
  const composition = new Composition(createTracing(observability()));
  const failure = new Error("startup failed");
  const cleanup = new Error("rollback failed");
  const g = freezeGrants({ a: {} });
  await assert.rejects(
    composition.start(
      admitPlugin(
        plugin("a", (ctx) => {
          ctx.effect(() => () => {
            throw cleanup;
          });
          throw failure;
        }),
        g,
      ),
    ),
    (error: unknown) => error === failure,
  );
  assert.deepEqual(composition.plugins(), [
    { id: "a", state: "disposed", missingRequires: undefined, errors: [failure, cleanup] },
  ]);
  await composition.start(
    admitPlugin(
      plugin("a", () => {}),
      g,
    ),
  );
  assert.equal(composition.ready(), true);
  assert.deepEqual(composition.plugins(), [
    { id: "a", state: "active", missingRequires: undefined, errors: undefined },
  ]);
  await composition.stop();
});

void test("dependent startup settles and propagates errors", async () => {
  const provider = plugin("provider", (ctx) => {
    ctx.provide({ name: "service", version: "1.0.0" }, true);
  });
  provider.manifest.provides = [{ name: "service", version: "1.0.0" }];
  const consumer = plugin("consumer", () => {});
  consumer.manifest.requires = [{ name: "service", version: "1.0.0" }];
  const kernel = createKernel({ plugins: [consumer, provider], grants: allow([consumer, provider]) });
  await kernel.start();
  assert.equal(kernel.health().ready, true);
  const stopping = kernel.stop();
  assert.equal(kernel.health().ready, false);
  await stopping;
  const bad = plugin("bad", () => {
    throw Error("consumer failure");
  });
  bad.manifest.requires = [{ name: "service", version: "1.0.0" }];
  const failed = createKernel({ plugins: [bad, provider], grants: allow([bad, provider]) });
  await assert.rejects(failed.start(), /consumer failure/);
  await failed.stop();
});

void test("owner initiated cleanup is awaited externally", async () => {
  const entered = deferred();
  const gate = deferred();
  let remove: Disposable | undefined;
  let calls = 0;
  const kernel = createKernel({
    grants: {
      a: { provide: [{ name: "service", version: "1.0.0" }] },
      b: { read: [{ name: "service", version: "1.0.0" }] },
    },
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
    remove = ctx.provide({ name: "service", version: "1.0.0" }, true);
  });
  provider.manifest.provides = [{ name: "service", version: "1.0.0" }];
  const consumer = plugin("consumer", (ctx) => {
    ctx.effect(() => async () => {
      entered.resolve();
      await gate.promise;
    });
  });
  consumer.manifest.requires = [{ name: "service", version: "1.0.0" }];
  const kernel = createKernel({ plugins: [provider, consumer], grants: allow([provider, consumer]) });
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
    grants: {
      a: { provide: [{ name: "service", version: "1.0.0" }] },
      b: { read: [{ name: "service", version: "1.0.0" }] },
    },
    plugins: [
      plugin("a", (ctx) => {
        ctx.provide({ name: "x", version: "1.0.0" }, true);
      }),
    ],
  });
  await assert.rejects(kernel.start(), /Undeclared provide service/);
  await kernel.stop();
});
function reverseChain(cSetup: (ctx: PluginContext) => void | Promise<void>) {
  const entered = { a: deferred(), b: deferred(), c: deferred() };
  const gate = { a: deferred(), b: deferred() };
  const a = plugin("a", async (ctx) => {
    entered.a.resolve();
    await gate.a.promise;
    ctx.provide({ name: "svcA", version: "1.0.0" }, true);
  });
  a.manifest.provides = [{ name: "svcA", version: "1.0.0" }];
  const b = plugin("b", async (ctx) => {
    entered.b.resolve();
    await gate.b.promise;
    ctx.provide({ name: "svcB", version: "1.0.0" }, true);
  });
  b.manifest.requires = [{ name: "svcA", version: "1.0.0" }];
  b.manifest.provides = [{ name: "svcB", version: "1.0.0" }];
  const c = plugin("c", async (ctx) => {
    entered.c.resolve();
    await cSetup(ctx);
  });
  c.manifest.requires = [{ name: "svcB", version: "1.0.0" }];
  return { kernel: createKernel({ plugins: [c, b, a], grants: allow([c, b, a]) }), entered, gate };
}
void test("async reverse dependency chain settles before start", async () => {
  let cRan = false;
  const { kernel, entered, gate } = reverseChain(() => void (cRan = true));
  const start = kernel.start();
  await entered.a.promise;
  gate.a.resolve();
  await entered.b.promise;
  gate.b.resolve();
  await entered.c.promise;
  await start;
  assert.equal(cRan, true);
  assert.equal(kernel.health().ready, true);
  await kernel.stop();
});
void test("async reverse dependency chain propagates setup error and rolls back", async () => {
  const gateC = deferred();
  let cleaned = 0;
  const { kernel, entered, gate } = reverseChain(async (ctx) => {
    ctx.effect(() => () => {
      cleaned++;
    });
    await gateC.promise;
    throw new Error("c-boom");
  });
  const start = kernel.start();
  await entered.a.promise;
  gate.a.resolve();
  await entered.b.promise;
  gate.b.resolve();
  await entered.c.promise;
  gateC.resolve();
  await assert.rejects(start, /c-boom/);
  assert.equal(cleaned, 1);
  await kernel.stop();
});
