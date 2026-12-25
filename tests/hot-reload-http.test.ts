import assert from "node:assert/strict";
import { test } from "node:test";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { Lifecycle, admitPlugins, freezeGrants } from "../packages/kernel/src/lifecycle.ts";
import { observability } from "../packages/kernel/src/observability.ts";
import { createTracing } from "../packages/kernel/src/tracing.ts";
import type { Plugin, ServiceToken } from "../packages/plugin-api/src/index.ts";

const slot: ServiceToken<string> = { name: "example.slot", version: "1.0.0" };
function contribution(value: string, extra?: Plugin["setup"]): Plugin {
  return {
    manifest: { version: "0.1.0", id: "contribution", requires: [], provides: [slot] },
    setup(ctx) {
      ctx.provide(slot, value);
      return extra?.(ctx);
    },
  };
}

function httpFixture() {
  const entered = Promise.withResolvers<undefined>();
  const release = Promise.withResolvers<undefined>();
  let server: Bun.Server<undefined> | undefined;
  let starts = 0;
  let stops = 0;
  const web: Plugin = {
    manifest: { version: "0.1.0", id: "fixture-web", requires: [], optional: [slot], provides: [] },
    setup(ctx) {
      ctx.effect(() => {
        starts++;
        const listener = Bun.serve({
          hostname: "127.0.0.1",
          port: server?.port ?? 0,
          async fetch(request) {
            const value = ctx.get(slot);
            if (new URL(request.url).pathname === "/hold") {
              entered.resolve(undefined);
              await release.promise;
            }
            return new Response(value);
          },
        });
        server = listener;
        return async () => {
          stops++;
          await listener.stop(true);
        };
      });
    },
  };
  return {
    web,
    server: () => server,
    entered: entered.promise,
    release: release.resolve,
    counts: () => [starts, stops],
  };
}

async function rejectedCandidate(kernel: ReturnType<typeof createKernel>): Promise<void> {
  let cleaned = 0;
  await assert.rejects(
    kernel.replace(
      contribution("bad", (ctx) => {
        ctx.effect(() => () => {
          cleaned++;
        });
        throw new Error("candidate failed");
      }),
    ),
    /candidate failed/,
  );
  assert.equal(cleaned, 1);
  const missingSlot = contribution("incompatible");
  missingSlot.manifest.provides = [];
  await assert.rejects(kernel.replace(missingSlot), /Incompatible provides/);
}

void test("hot replacement preserves the listener and in-flight HTTP request", async () => {
  const fixture = httpFixture();
  const kernel = createKernel({
    plugins: [fixture.web, contribution("v1")],
    grants: { "fixture-web": { read: [slot] }, contribution: { provide: [slot] } },
  });
  const publications: string[] = [];
  kernel.observability.logs.subscribe(({ message }) => {
    if (message === "kernel.plugins-published") publications.push(message);
  });
  await kernel.start();
  assert.equal(publications.length, 1);
  const original = fixture.server();
  assert.ok(original);
  const held = fetch(new URL("/hold", original.url));
  try {
    await fixture.entered;
    await kernel.replace(contribution("v2"));
    assert.equal(publications.length, 2);
    assert.equal(fixture.server(), original);
    assert.deepEqual(fixture.counts(), [1, 0]);
    assert.equal(await (await fetch(original.url)).text(), "v2");
    fixture.release(undefined);
    assert.equal(await (await held).text(), "v1");
    await rejectedCandidate(kernel);
    assert.equal(publications.length, 2);
    assert.equal(await (await fetch(original.url)).text(), "v2");
    await kernel.replace(contribution("v3"));
    assert.equal(await (await fetch(original.url)).text(), "v3");
    assert.deepEqual(fixture.counts(), [1, 0]);
  } finally {
    fixture.release(undefined);
    await held;
    await kernel.stop();
  }
  assert.deepEqual(fixture.counts(), [1, 1]);
});

void test("recovery reactivates a required consumer blocked by an unavailable slot", async () => {
  let setups = 0;
  const dependent: Plugin = {
    manifest: { version: "0.1.0", id: "dependent", requires: [slot], provides: [] },
    setup(ctx) {
      assert.equal(ctx.get(slot), "restored");
      setups++;
    },
  };
  const missing = { ...contribution("unused"), setup() {} };
  const kernel = createKernel({
    plugins: [dependent, missing],
    grants: { dependent: { read: [slot] }, contribution: { provide: [slot] } },
  });
  await kernel.start();
  try {
    assert.equal(kernel.health().ready, false);
    assert.equal(setups, 0);
    await kernel.recover(contribution("restored"), () => Promise.resolve(), 1);
    assert.equal(kernel.health().ready, true);
    assert.equal(setups, 1);
  } finally {
    await kernel.stop();
  }
});

void test("invalid dependency graph rejects Lifecycle.start asynchronously", async () => {
  const tracing = createTracing(observability());
  const lifecycle = new Lifecycle(tracing);
  const plugin = contribution("unused");
  plugin.manifest.requires = [slot];
  const plugins = admitPlugins([plugin], freezeGrants({ contribution: { read: [slot], provide: [slot] } }));
  try {
    await assert.rejects(lifecycle.start(plugins), /Dependency cycle/);
  } finally {
    await lifecycle.stop();
  }
});
