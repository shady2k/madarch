import type { KernelValue } from "../packages/kernel/src/observability.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin, ServiceToken } from "../packages/plugin-api/src/index.ts";

type StorageSvc = { load(graphId: string): Promise<string>; ping(graphId: string): string };
type GraphSvc = { read(graphId: string): Promise<string> };
type OpsSvc = { run(graphId: string): Promise<string> };
type Rec = { message: string; fields: Readonly<Record<string, KernelValue>> };

const storageTok: ServiceToken<StorageSvc> = { name: "storage", version: "1.0.0" };
const graphTok: ServiceToken<GraphSvc> = { name: "graph", version: "1.0.0" };
const opsTok: ServiceToken<OpsSvc> = { name: "operations", version: "1.0.0" };

function maybeFreeze<T extends object>(value: T, frozen: boolean): T {
  return frozen ? Object.freeze(value) : value;
}

function storagePlugin(frozen = false): Plugin {
  return {
    manifest: { version: "0.1.0", id: "storage", requires: [], provides: [storageTok] },
    setup(ctx) {
      ctx.provide(
        storageTok,
        maybeFreeze(
          {
            async load(graphId: string) {
              await Promise.resolve();
              return `stored:${graphId}`;
            },
            ping(graphId: string) {
              if (graphId === "fail-sync") throw new Error("sync failure postgres://u:topsecret@h/db");
              return `pong:${graphId}`;
            },
          },
          frozen,
        ),
      );
    },
  };
}

function graphPlugin(frozen = false): Plugin {
  return {
    manifest: { version: "0.1.0", id: "graph", requires: [storageTok], provides: [graphTok] },
    setup(ctx) {
      const store = ctx.get(storageTok);
      if (!store) throw new Error("missing storage");
      ctx.provide(
        graphTok,
        maybeFreeze(
          {
            async read(graphId: string) {
              if (graphId === "fail-async") throw new Error("async failure token=verysecret");
              return `graph(${await store.load(graphId)})`;
            },
          },
          frozen,
        ),
      );
    },
  };
}

function opsPlugin(frozen = false): Plugin {
  return {
    manifest: { version: "0.1.0", id: "operations", requires: [graphTok], provides: [opsTok] },
    setup(ctx) {
      const graph = ctx.get(graphTok);
      if (!graph) throw new Error("missing graph");
      ctx.provide(
        opsTok,
        maybeFreeze(
          {
            async run(graphId: string) {
              return `ops[${await graph.read(graphId)}]`;
            },
          },
          frozen,
        ),
      );
    },
  };
}

function buildSilentStack(frozen = false) {
  return {
    plugins: [storagePlugin(frozen), graphPlugin(frozen), opsPlugin(frozen)],
    grants: {
      storage: { provide: [storageTok] },
      graph: { read: [storageTok], provide: [graphTok] },
      operations: { read: [graphTok], provide: [opsTok] },
    },
  };
}

function assertSpanTree(records: readonly Rec[], expectedOrder: readonly string[]): void {
  const starts = records.filter((r) => r.message === "span.start");
  const ends = records.filter((r) => r.message === "span.end");
  assert.deepEqual(
    starts.map((r) => r.fields.span),
    expectedOrder,
  );
  assert.equal(ends.length, expectedOrder.length);
  const traceId = starts[0]?.fields.traceId;
  assert.equal(typeof traceId, "string");
  for (let i = 0; i < starts.length; i++) {
    const cur = starts[i];
    assert.ok(cur);
    assert.equal(cur.fields.traceId, traceId);
    if (i > 0) assert.equal(cur.fields.parentSpanId, starts[i - 1]?.fields.spanId);
    const matching = ends.filter((e) => e.fields.spanId === cur.fields.spanId);
    assert.equal(matching.length, 1);
    const end = matching[0];
    assert.ok(end);
    assert.equal(end.fields.status, "ok");
    assert.equal(typeof end.fields.durationMs, "number");
    assert.ok((end.fields.durationMs as number) >= 0);
  }
}

void test("auto-traces silent chain via saved ctx.get refs and isolates sync/async subscriber failures", async () => {
  const kernel = createKernel(buildSilentStack());
  await kernel.start();
  let writeBeforeNotify = true;
  const seen: Rec[] = [];
  kernel.observability.logs.subscribe(() => {
    throw new Error("sync subscriber boom");
  });
  kernel.observability.logs.subscribe(async () => {
    await Promise.resolve();
    throw new Error("async subscriber boom");
  });
  kernel.observability.logs.subscribe((entry) => {
    const journal = kernel.observability.records();
    if (!journal.some((r) => r.message === entry.message && r.fields.spanId === entry.fields.spanId)) {
      writeBeforeNotify = false;
    }
    seen.push(entry);
  });
  const result = await kernel.use(opsTok, (ops) => ops.run("g-1"));
  assert.equal(result, "ops[graph(stored:g-1)]");
  for (let i = 0; i < 4; i++) await Promise.resolve();
  assert.equal(writeBeforeNotify, true);
  assertSpanTree(seen, ["use:operations", "operations.run", "graph.read", "storage.load"]);
  assert.equal(kernel.observability.metric("observability.subscriber_failure"), seen.length * 2);
  await kernel.stop();
});

void test("records sync and async errors on wrapped services without altering thrown error", async () => {
  const kernel = createKernel(buildSilentStack());
  await kernel.start();
  const seen: Rec[] = [];
  kernel.observability.logs.subscribe((entry) => {
    seen.push(entry);
  });
  assert.equal(await kernel.use(storageTok, (s) => s.ping("g-ok")), "pong:g-ok");
  await assert.rejects(
    kernel.use(storageTok, (s) => s.ping("fail-sync")),
    /sync failure/,
  );
  await assert.rejects(
    kernel.use(opsTok, (o) => o.run("fail-async")),
    /async failure/,
  );
  const hasErr = (span: string) =>
    seen.some((r) => r.message === "span.end" && r.fields.span === span && r.fields.status === "error");
  assert.equal(hasErr("storage.ping"), true);
  assert.equal(hasErr("graph.read"), true);
  const serialized = JSON.stringify(seen);
  assert.equal(serialized.includes("topsecret"), false);
  assert.equal(serialized.includes("verysecret"), false);
  await kernel.stop();
});

void test("auto-traces frozen services through saved ctx.get refs without skipping spans", async () => {
  const kernel = createKernel(buildSilentStack(true));
  await kernel.start();
  const seen: Rec[] = [];
  kernel.observability.logs.subscribe((entry) => {
    seen.push(entry);
  });
  const result = await kernel.use(opsTok, (ops) => ops.run("g-frozen"));
  assert.equal(result, "ops[graph(stored:g-frozen)]");
  assertSpanTree(seen, ["use:operations", "operations.run", "graph.read", "storage.load"]);
  await kernel.stop();
});

function loggingPlugin(tok: ServiceToken<{ work(): Promise<string> }>): Plugin {
  return {
    manifest: { version: "0.1.0", id: "worker", requires: [], provides: [tok] },
    migrations: [
      {
        id: "m1",
        checksum: "sha-m1",
        async apply(ctx) {
          await ctx.withSpan("mig.step", () => {
            ctx.log.log("mig.done", { secret: "hidden", ok: true });
          });
        },
      },
    ],
    setup(ctx) {
      ctx.provide(tok, {
        async work() {
          return ctx.withSpan("inner.step", () => {
            ctx.log.log("work.log", { graphId: "g-42" });
            return "done";
          });
        },
      });
    },
  };
}

void test("ctx.log and ctx.withSpan attach traceId/spanId in setup, service calls, and migrations", async () => {
  const tok: ServiceToken<{ work(): Promise<string> }> = { name: "svc", version: "1.0.0" };
  const kernel = createKernel({ plugins: [loggingPlugin(tok)], grants: { worker: { provide: [tok] } } });
  await kernel.start();
  assert.equal(await kernel.use(tok, (s) => s.work()), "done");
  const recs = kernel.observability.records();
  const migLog = recs.find((r) => r.message === "mig.done");
  assert.ok(migLog);
  assert.equal(migLog.fields.secret, "[REDACTED]");
  assert.equal(migLog.fields.plugin, "worker");
  assert.notEqual(migLog.fields.traceId, "none");
  const workLog = recs.find((r) => r.message === "work.log");
  const innerSpan = recs.find((r) => r.message === "span.start" && r.fields.span === "inner.step");
  const svcSpan = recs.find((r) => r.message === "span.start" && r.fields.span === "svc.work");
  assert.ok(workLog && innerSpan && svcSpan);
  assert.equal(workLog.fields.traceId, svcSpan.fields.traceId);
  assert.equal(workLog.fields.spanId, innerSpan.fields.spanId);
  assert.equal(innerSpan.fields.parentSpanId, svcSpan.fields.spanId);
  await kernel.stop();
});
