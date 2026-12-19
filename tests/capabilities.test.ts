import { test } from "node:test";
import assert from "node:assert/strict";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin, PluginContext, ServiceToken } from "../packages/plugin-api/src/index.ts";

const storageToken: ServiceToken<string> = { name: "storage.v1" };
const graphToken: ServiceToken<string> = { name: "graph.v1" };
const opsToken: ServiceToken<string> = { name: "operations.v1" };
interface Counters {
  apply: number;
  setup: number;
}
function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
async function waitForError(read: () => { error?: unknown }): Promise<unknown> {
  for (let i = 0; i < 64 && read().error === undefined; i++) await Promise.resolve();
  return read().error;
}
function makePlugin(
  id: string,
  spec: { requires?: string[]; optional?: string[]; provides?: string[] },
  counts: Counters,
  onSetup?: (ctx: PluginContext) => void,
): Plugin {
  return {
    manifest: {
      id,
      requires: spec.requires ?? [],
      ...(spec.optional ? { optional: spec.optional } : {}),
      provides: spec.provides ?? [],
    },
    migrations: [
      {
        id: `${id}-m1`,
        checksum: `sha-${id}-m1`,
        apply() {
          counts.apply++;
        },
      },
    ],
    setup(ctx) {
      counts.setup++;
      onSetup?.(ctx);
    },
  };
}
function baseStack(opsValue: string) {
  const counts: Counters = { apply: 0, setup: 0 };
  const pg = makePlugin("postgres", { provides: [storageToken.name] }, counts, (ctx) => {
    ctx.provide(storageToken, "pg");
  });
  const tg = makePlugin("typegraph", { requires: [storageToken.name], provides: [graphToken.name] }, counts, (ctx) => {
    ctx.provide(graphToken, `${ctx.get(storageToken) ?? ""}:tg`);
  });
  const ops = makePlugin("operations", { requires: [graphToken.name], provides: [opsToken.name] }, counts, (ctx) => {
    ctx.provide(opsToken, `${ctx.get(graphToken) ?? ""}:${opsValue}`);
  });
  const grants = {
    postgres: { provide: [storageToken.name] },
    typegraph: { read: [storageToken.name], provide: [graphToken.name] },
    operations: { read: [graphToken.name], provide: [opsToken.name] },
  };
  return { pg, tg, ops, grants, counts };
}
void test("start rejects unknown plugin, unauthorized requires/optional/provides, and prototype keys before apply/setup", async () => {
  const cases: Array<{
    id: string;
    spec: { requires?: string[]; optional?: string[]; provides?: string[] };
    re: RegExp;
  }> = [
    { id: "rogue", spec: { provides: [opsToken.name] }, re: /Unauthorized plugin: rogue/ },
    { id: "operations", spec: { requires: [storageToken.name] }, re: /Unauthorized read service: storage\.v1/ },
    { id: "operations", spec: { optional: [storageToken.name] }, re: /Unauthorized read service: storage\.v1/ },
    { id: "operations", spec: { provides: [storageToken.name] }, re: /Unauthorized provide service: storage\.v1/ },
    { id: "__proto__", spec: {}, re: /Unauthorized plugin: __proto__/ },
    { id: "constructor", spec: {}, re: /Unauthorized plugin: constructor/ },
    { id: "toString", spec: {}, re: /Unauthorized plugin: toString/ },
    { id: "inherited", spec: {}, re: /Unauthorized plugin: inherited/ },
  ];
  const proto = { inherited: { read: [storageToken.name], provide: [storageToken.name] } };
  const grants = Object.assign(Object.create(proto) as Record<string, { read?: string[]; provide?: string[] }>, {
    operations: { read: [graphToken.name], provide: [opsToken.name] },
    constructor: { read: [storageToken.name], provide: [storageToken.name] },
    toString: { read: [storageToken.name], provide: [storageToken.name] },
  });
  Object.defineProperty(grants, "__proto__", { value: { provide: [storageToken.name] }, enumerable: true });
  for (const item of cases) {
    const counts: Counters = { apply: 0, setup: 0 };
    const kernel = createKernel({ plugins: [makePlugin(item.id, item.spec, counts)], grants });
    await assert.rejects(kernel.start(), item.re);
    assert.deepEqual(counts, { apply: 0, setup: 0 });
    assert.deepEqual(kernel.health(), { live: true, ready: false });
    await kernel.stop();
  }
});
void test("replace rejects unauthorized plugin before apply/setup while old generation continues serving", async () => {
  const { pg, tg, ops, grants } = baseStack("v1");
  const kernel = createKernel({ plugins: [pg, tg, ops], grants });
  await kernel.start();
  const badCases = [
    {
      id: "operations",
      spec: { requires: [graphToken.name, storageToken.name], provides: [opsToken.name] },
      re: /Unauthorized read service: storage\.v1/,
    },
    {
      id: "operations",
      spec: { requires: [graphToken.name], optional: [storageToken.name], provides: [opsToken.name] },
      re: /Unauthorized read service: storage\.v1/,
    },
    {
      id: "operations",
      spec: { requires: [graphToken.name], provides: [opsToken.name, storageToken.name] },
      re: /Unauthorized provide service: storage\.v1/,
    },
    { id: "unknown", spec: { provides: [opsToken.name] }, re: /Unauthorized plugin: unknown/ },
  ];
  for (const item of badCases) {
    const counts: Counters = { apply: 0, setup: 0 };
    await assert.rejects(kernel.replace(makePlugin(item.id, item.spec, counts)), item.re);
    assert.deepEqual(counts, { apply: 0, setup: 0 });
    assert.equal(kernel.health().ready, true);
    assert.equal(await kernel.use(opsToken, (svc) => svc), "pg:tg:v1");
  }
  await kernel.stop();
});
void test("recover and watchdog terminate on unauthorized candidate without retry while old generation serves", async () => {
  const { pg, tg, ops, grants } = baseStack("v1");
  const badCounts: Counters = { apply: 0, setup: 0 };
  const reqs = [graphToken.name, storageToken.name];
  const badOps = makePlugin("operations", { requires: reqs, provides: [opsToken.name] }, badCounts);
  const failure = deferred();
  let waits = 0;
  const mutatingWait = () => {
    waits++;
    reqs.splice(1);
    return Promise.resolve();
  };
  const kernel = createKernel({
    plugins: [pg, tg, ops],
    grants,
    watchdog: { failure: () => failure.promise, plugin: badOps, wait: mutatingWait, limit: 2 },
  });
  await kernel.start();
  await assert.rejects(kernel.recover(badOps, mutatingWait, 2), /Unauthorized read service: storage\.v1/);
  assert.deepEqual(kernel.recovery(), { recovering: false, failures: 0 });
  failure.resolve();
  const watchErr = await waitForError(() => kernel.recovery());
  assert.ok(watchErr instanceof Error);
  assert.match(watchErr.message, /Unauthorized read service: storage\.v1/);
  assert.equal(waits, 0);
  assert.equal(kernel.recovery().recovering, false);
  assert.deepEqual(badCounts, { apply: 0, setup: 0 });
  assert.equal(kernel.health().ready, true);
  assert.equal(await kernel.use(opsToken, (svc) => svc), "pg:tg:v1");
  await kernel.stop();
});
void test("refusal skips unapplied migration in a compatible plan", async () => {
  const { pg, grants } = baseStack("v1");
  const [tgCounts, opsCounts, badCounts]: [Counters, Counters, Counters] = [
    { apply: 0, setup: 0 },
    { apply: 0, setup: 0 },
    { apply: 0, setup: 0 },
  ];
  const pendingTg = makePlugin("typegraph", { requires: [storageToken.name], provides: [graphToken.name] }, tgCounts);
  const ops = makePlugin("operations", { requires: [graphToken.name], provides: [opsToken.name] }, opsCounts);
  const kernel = createKernel({ plugins: [pg, pendingTg, ops], grants });
  await kernel.start();
  assert.equal(kernel.health().ready, false);
  assert.deepEqual(opsCounts, { apply: 0, setup: 0 });
  const badOps = makePlugin("operations", { requires: [storageToken.name], provides: [opsToken.name] }, badCounts);
  await assert.rejects(
    kernel.recover(badOps, () => Promise.resolve(), 2),
    /Unauthorized read service: storage\.v1/,
  );
  assert.deepEqual(badCounts, { apply: 0, setup: 0 });
  assert.deepEqual(opsCounts, { apply: 0, setup: 0 });
  await kernel.stop();
});
void test("mutating grants or plugin.manifest after creation, start, or failed replace does not widen capabilities", async () => {
  const { pg, tg } = baseStack("v1");
  const mutableGrants: Record<string, { read?: string[]; provide?: string[] }> = {
    postgres: { provide: [storageToken.name] },
    typegraph: { read: [storageToken.name], provide: [graphToken.name] },
    operations: { read: [graphToken.name], provide: [opsToken.name] },
  };
  let capturedCtx: PluginContext | undefined;
  const [reqs, opts, provs] = [[graphToken.name], [] as string[], [opsToken.name]];
  const ops: Plugin = {
    manifest: { id: "operations", requires: reqs, optional: opts, provides: provs },
    setup(ctx) {
      capturedCtx = ctx;
      ctx.provide(opsToken, `${ctx.get(graphToken) ?? ""}:v1`);
    },
  };
  const kernel = createKernel({ plugins: [pg, tg, ops], grants: mutableGrants });
  mutableGrants.operations?.read?.push(storageToken.name);
  mutableGrants.operations?.provide?.push(storageToken.name);
  mutableGrants.rogue = { provide: [storageToken.name] };
  await kernel.start();
  reqs.push(storageToken.name);
  opts.push(storageToken.name);
  provs.push(storageToken.name);
  ops.manifest.id = "postgres";
  assert.throws(() => capturedCtx?.get(storageToken), /Undeclared read service: storage\.v1/);
  assert.throws(() => capturedCtx?.provide(storageToken, "hijack"), /Undeclared provide service: storage\.v1/);
  const badCounts: Counters = { apply: 0, setup: 0 };
  const bad = makePlugin("operations", { requires: [storageToken.name], provides: [opsToken.name] }, badCounts);
  await assert.rejects(kernel.replace(bad), /Unauthorized read service: storage\.v1/);
  assert.deepEqual(badCounts, { apply: 0, setup: 0 });
  (bad.manifest.requires as string[]).length = 0;
  assert.throws(() => capturedCtx?.get(storageToken), /Undeclared read service: storage\.v1/);
  assert.equal(kernel.health().ready, true);
  assert.equal(await kernel.use(opsToken, (svc) => svc), "pg:tg:v1");
  await kernel.stop();
});

void test("non-empty plugins without grants fail closed while empty kernel starts cleanly", async () => {
  const empty = createKernel();
  await empty.start();
  assert.deepEqual(empty.health(), { live: true, ready: false });
  await empty.stop();
  const counts: Counters = { apply: 0, setup: 0 };
  const kernel = createKernel({ plugins: [makePlugin("postgres", { provides: [storageToken.name] }, counts)] });
  await assert.rejects(kernel.start(), /Missing host grants/);
  assert.deepEqual(counts, { apply: 0, setup: 0 });
  assert.deepEqual(kernel.health(), { live: true, ready: false });
  await kernel.stop();
});
