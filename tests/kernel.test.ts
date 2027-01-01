import { test } from "node:test";
import assert from "node:assert/strict";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin, PluginContext, Disposable } from "../packages/plugin-api/src/index.ts";
import { Composition } from "../packages/kernel/src/composition.ts";
import { admitPlugin, freezeGrants } from "../packages/kernel/src/lifecycle.ts";
import { observability } from "../packages/kernel/src/observability.ts";
import { createTracing } from "../packages/kernel/src/tracing.ts";

const allow = (ps: readonly Plugin[]) =>
  Object.fromEntries(
    ps.map(({ manifest: m }) => [m.id, { read: [...m.requires, ...(m.optional ?? [])], provide: m.provides }]),
  );
function plugin(id: string, setup: Plugin["setup"]): Plugin {
  return { manifest: { version: "0.1.0", id, requires: [], provides: [] }, setup };
}
function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
void test("composition rejects duplicate plugin IDs", async () => {
  const composition = new Composition(createTracing(observability()));
  const g = freezeGrants({ one: {} });
  const one = () =>
    admitPlugin(
      plugin("one", () => {}),
      g,
    );
  await composition.start(one());
  await assert.rejects(composition.start(one()), /Duplicate plugin ID/);
  await composition.stop();
});

void test("effect registration fails during dependency unload", async () => {
  const composition = new Composition(createTracing(observability()));
  const gate = deferred();
  let context: PluginContext | undefined;
  let remove: Disposable | undefined;
  const provider = plugin("provider", (ctx) => {
    remove = ctx.provide({ name: "service", version: "1.0.0" }, true);
  });
  provider.manifest.provides = [{ name: "service", version: "1.0.0" }];
  const consumer = plugin("consumer", (ctx) => {
    context = ctx;
    ctx.effect(() => async () => {
      await gate.promise;
    });
  });
  consumer.manifest.requires = [{ name: "service", version: "1.0.0" }];
  const g = freezeGrants({
    provider: { provide: [{ name: "service", version: "1.0.0" }] },
    consumer: { read: [{ name: "service", version: "1.0.0" }] },
  });
  await composition.start(admitPlugin(provider, g));
  await composition.start(admitPlugin(consumer, g));
  assert.ok(remove);
  assert.ok(context);
  const active = context;
  const removal = remove();
  assert.throws(() => active.effect(() => () => {}), /inactive context/);
  gate.resolve();
  await removal;
  await composition.stop();
});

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
  const entered = deferred();
  const kernel = createKernel({
    grants: { a: {} },
    plugins: [
      plugin("a", async (ctx) => {
        entered.resolve();
        ctx.effect(() => () => {
          cleaned++;
        });
        await gate.promise;
      }),
    ],
  });
  const start = kernel.start();
  await entered.promise;
  let stopped = false;
  const stop = kernel.stop().then(() => {
    stopped = true;
  });
  await Promise.resolve();
  assert.equal(stopped, false);
  assert.equal(cleaned, 0);
  gate.resolve();
  await Promise.all([start, stop]);
  assert.equal(cleaned, 1);
});
void test("startup error releases already registered effects", async () => {
  let cleaned = 0;
  const kernel = createKernel({
    grants: { a: {} },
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
void test("declared service token succeeds while undeclared or missing token is rejected", async () => {
  const okTok = { name: "ok", version: "1.0.0" };
  let seen = 0;
  const prov = plugin("p", (ctx) => {
    ctx.provide(okTok, 42);
  });
  prov.manifest.provides = [{ name: "ok", version: "1.0.0" }];
  const cons = plugin("c", (ctx) => {
    seen = ctx.get<number>(okTok) ?? 0;
  });
  cons.manifest.requires = [{ name: "ok", version: "1.0.0" }];
  const good = createKernel({ plugins: [prov, cons], grants: allow([prov, cons]) });
  await good.start();
  assert.equal(seen, 42);
  assert.equal(await good.use<number, number>(okTok, (v) => v), 42);
  await assert.rejects(
    good.use({ name: "wrong", version: "1.0.0" }, (v) => v),
    /Missing service: wrong/,
  );
  await good.stop();
  const bad = createKernel({
    plugins: [plugin("a", (ctx) => void ctx.get({ name: "wrong", version: "1.0.0" }))],
    grants: { a: {} },
  });
  await assert.rejects(bad.start(), /Undeclared read service: wrong/);
});

void test("concurrent disposal waits for one asynchronous cleanup", async () => {
  const gate = deferred();
  let calls = 0;
  let dispose: (() => void | Promise<void>) | undefined;
  const kernel = createKernel({
    grants: { a: {} },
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
  let stopped = false;
  const stop = kernel.stop().then(() => {
    stopped = true;
  });
  await Promise.resolve();
  assert.equal(stopped, false);
  assert.equal(calls, 1);
  gate.resolve();
  await Promise.all([first, second, stop]);
  assert.equal(calls, 1);
});

void test("disposal during effect setup waits for its cleanup", async () => {
  const gate = deferred();
  const entered = deferred();
  let cleaned = 0;
  let dispose: Disposable | undefined;
  const kernel = createKernel({
    grants: { a: {} },
    plugins: [
      plugin("a", (ctx) => {
        dispose = ctx.effect(async () => {
          entered.resolve();
          await gate.promise;
          return () => {
            cleaned++;
          };
        });
      }),
    ],
  });
  await kernel.start();
  await entered.promise;
  assert.ok(dispose);
  let finished = false;
  const disposal = Promise.resolve(dispose()).then(() => {
    finished = true;
  });
  await Promise.resolve();
  assert.equal(finished, false);
  gate.resolve();
  await disposal;
  await kernel.stop();
  assert.equal(cleaned, 1);
});

void test("cleanup failure does not skip other resources", async () => {
  let cleaned = 0;
  const kernel = createKernel({
    grants: { a: {} },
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

void test("admission rejects a startup set before any plugin setup", async () => {
  let setups = 0;
  const one = plugin("one", () => {
    setups++;
  });
  const kernel = createKernel({
    plugins: [one],
    grants: allow([one]),
    admissionValidators: [
      (ids) => {
        if (ids.includes("one") && !ids.includes("two")) throw new Error("Missing companion");
      },
    ],
  });
  try {
    await assert.rejects(kernel.start(), /Missing companion/);
    assert.equal(setups, 0);
  } finally {
    await kernel.stop();
  }
});

void test("kernel rejects an invalid selection without retiring the live set", async () => {
  const one = plugin("one", () => {});
  const two = plugin("two", () => {});
  const kernel = createKernel({
    plugins: [one, two],
    grants: allow([one, two]),
    admissionValidators: [
      (ids) => {
        if (ids.includes("one") && !ids.includes("two")) throw new Error("Missing companion");
      },
    ],
  });
  try {
    await kernel.start();
    assert.throws(() => {
      kernel.validateSelection(["one"]);
    }, /Missing companion/);
    assert.equal(kernel.health().ready, true);
  } finally {
    await kernel.stop();
  }
});
