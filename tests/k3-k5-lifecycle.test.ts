import { test } from "node:test";
import assert from "node:assert/strict";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { manifestChecksum } from "../packages/kernel/src/capabilities.ts";
import type { Disposable, Plugin, ServiceToken } from "../packages/plugin-api/src/index.ts";

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const svcTok: ServiceToken<{ run(): Promise<string> }> = { name: "svc", version: "1.0.0" };
const extraTok: ServiceToken<{ ok(): boolean }> = { name: "extra", version: "1.0.0" };

void test("migration checksum mismatch on replace rejects before side effects and preserves active generation", async () => {
  let applied = 0;
  let setups = 0;
  const make = (tag: string, checksum: string): Plugin => ({
    manifest: { id: "p", requires: [], provides: [svcTok.name] },
    migrations: [{ id: "m1", checksum, apply: () => void applied++ }],
    setup(ctx) {
      setups++;
      ctx.provide(svcTok, { run: () => Promise.resolve(tag) });
    },
  });
  const kernel = createKernel({ plugins: [make("v1", "sha-1")], grants: { p: { provide: [svcTok.name] } } });
  await kernel.start();
  await assert.rejects(kernel.replace(make("v2", "sha-2")), /Incompatible migrations/);
  assert.deepEqual({ applied, setups }, { applied: 1, setups: 1 });
  assert.equal(await kernel.use(svcTok, (s) => s.run()), "v1");
  await assert.rejects(kernel.replace(make("v3", "   ")), /Invalid migration checksum/);
  await kernel.stop();
});

function manifestPlugin(description: string, onSetup: () => void): Plugin {
  return {
    manifest: { id: "p", requires: [], provides: [svcTok.name], description },
    setup(ctx) {
      onSetup();
      ctx.provide(svcTok, { run: () => Promise.resolve(description) });
    },
  };
}

void test("manifest checksum pinned in grants rejects mismatched replacement and post-admit mutation", async () => {
  let badSetup = 0;
  const base = manifestPlugin("v1", () => {});
  const pinned = manifestChecksum(base.manifest);
  const kernel = createKernel({ plugins: [base], grants: { p: { provide: [svcTok.name], checksum: pinned } } });
  await kernel.start();
  await assert.rejects(
    kernel.replace(
      manifestPlugin("v2", () => {
        badSetup++;
      }),
    ),
    /Manifest checksum mismatch/,
  );
  assert.equal(badSetup, 0);
  assert.equal(await kernel.use(svcTok, (s) => s.run()), "v1");
  const mutable = manifestPlugin("v1", () => {
    badSetup++;
  });
  await assert.rejects(
    kernel.recover(
      mutable,
      async () => {
        mutable.manifest.description = "tampered";
        await Promise.resolve();
      },
      1,
    ),
    /Recovery attempts exhausted/,
  );
  assert.equal(badSetup, 0);
  await kernel.stop();
});

function drainPlugin(
  version: string,
  signals: AbortSignal[],
  entered: ReturnType<typeof deferred>,
  release: ReturnType<typeof deferred>,
): Plugin {
  return {
    manifest: { id: "p", requires: [], provides: [svcTok.name] },
    setup(ctx) {
      signals.push(ctx.signal);
      ctx.provide(svcTok, {
        async run() {
          entered.resolve();
          await release.promise;
          return `${version}:${String(ctx.signal.aborted)}`;
        },
      });
    },
  };
}

function abortablePlugin(entered: ReturnType<typeof deferred>): Plugin {
  return {
    manifest: { id: "p", requires: [], provides: [svcTok.name] },
    setup(ctx) {
      ctx.provide(svcTok, {
        run: () =>
          new Promise<string>((_resolve, reject) => {
            entered.resolve();
            ctx.signal.addEventListener("abort", () => {
              reject(new Error("aborted on stop"));
            });
          }),
      });
    },
  };
}

void test("replace drains active calls before aborting old signal while stop aborts in-flight call via signal", async () => {
  const [entered, release, stopWait] = [deferred(), deferred(), deferred()];
  const signals: AbortSignal[] = [];
  const kernel = createKernel({
    plugins: [drainPlugin("v1", signals, entered, release)],
    grants: { p: { provide: [svcTok.name] } },
  });
  await kernel.start();
  const inFlight = kernel.use(svcTok, (s) => s.run());
  await entered.promise;
  const replacing = kernel.replace(drainPlugin("v2", signals, deferred(), deferred()));
  await Promise.resolve();
  assert.equal(signals.at(0)?.aborted, false);
  release.resolve();
  assert.equal(await inFlight, "v1:false");
  await replacing;
  assert.equal(signals.at(0)?.aborted, true);
  assert.equal(signals.at(1)?.aborted, false);
  await kernel.replace(abortablePlugin(stopWait));
  const cancelled = kernel.use(svcTok, (s) => s.run());
  await stopWait.promise;
  const stopping = kernel.stop();
  await assert.rejects(cancelled, /aborted on stop/);
  await stopping;
});

void test("health.ready enforces required host services with exact reason and preserves empty start", async () => {
  const empty = createKernel({ requiredServices: [svcTok.name] });
  await empty.start();
  assert.deepEqual(empty.health(), { live: true, ready: false, reason: "Missing required services: svc" });
  await empty.stop();
  let dropSvc: Disposable | undefined;
  const p1: Plugin = {
    manifest: { id: "p1", requires: [], provides: [svcTok.name] },
    setup(ctx) {
      dropSvc = ctx.provide(svcTok, { run: () => Promise.resolve("ok") });
    },
  };
  const p2: Plugin = {
    manifest: { id: "p2", requires: [], provides: [extraTok.name] },
    setup(ctx) {
      ctx.provide(extraTok, { ok: () => true });
    },
  };
  const grants = { p1: { provide: [svcTok.name] }, p2: { provide: [extraTok.name] } };
  const partial = createKernel({ plugins: [p1], grants, requiredServices: [svcTok.name, extraTok.name] });
  await partial.start();
  assert.deepEqual(partial.health(), { live: true, ready: false, reason: "Missing required services: extra" });
  await partial.stop();
  const full = createKernel({ plugins: [p1, p2], grants, requiredServices: [svcTok.name, extraTok.name] });
  await full.start();
  assert.deepEqual(full.health(), { live: true, ready: true });
  assert.ok(dropSvc);
  await dropSvc();
  assert.deepEqual(full.health(), { live: true, ready: false, reason: "Missing required services: svc" });
  await full.stop();
});

void test("stop after v2 publication aborts retiring v1 request waiting on ctx.signal", async () => {
  const [entered, v2Ready] = [deferred(), deferred()];
  const v2: Plugin = {
    manifest: { id: "p", requires: [], provides: [svcTok.name] },
    setup(ctx) {
      ctx.provide(svcTok, { run: () => Promise.resolve("v2") });
      v2Ready.resolve();
    },
  };
  const kernel = createKernel({
    plugins: [abortablePlugin(entered)],
    grants: { p: { provide: [svcTok.name] } },
  });
  await kernel.start();
  const inFlight = kernel.use(svcTok, (s) => s.run());
  await entered.promise;
  const replacing = kernel.replace(v2);
  await v2Ready.promise;
  await new Promise<void>((resolve) => {
    setImmediate(resolve);
  });
  assert.equal(await kernel.use(svcTok, (s) => s.run()), "v2");
  const stopping = kernel.stop();
  await assert.rejects(inFlight, /aborted on stop/);
  await Promise.all([replacing, stopping]);
});

void test("replace rejects when another admitted plugin manifest was mutated after admission", async () => {
  let aSetups = 0;
  let bSetups = 0;
  const a: Plugin = {
    manifest: { id: "a", requires: [], provides: [svcTok.name], description: "clean" },
    setup(ctx) {
      aSetups++;
      ctx.provide(svcTok, { run: () => Promise.resolve("a") });
    },
  };
  const makeB = (tag: string): Plugin => ({
    manifest: { id: "b", requires: [], provides: [extraTok.name], description: tag },
    setup(ctx) {
      bSetups++;
      ctx.provide(extraTok, { ok: () => true });
    },
  });
  const kernel = createKernel({
    plugins: [a, makeB("b1")],
    grants: { a: { provide: [svcTok.name] }, b: { provide: [extraTok.name] } },
  });
  await kernel.start();
  a.manifest.description = "tampered";
  await assert.rejects(kernel.replace(makeB("b2")), /Manifest checksum mismatch: a/);
  assert.deepEqual({ aSetups, bSetups }, { aSetups: 1, bSetups: 1 });
  assert.equal(await kernel.use(svcTok, (s) => s.run()), "a");
  await kernel.stop();
});
