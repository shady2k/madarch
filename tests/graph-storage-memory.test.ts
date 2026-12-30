import assert from "node:assert/strict";
import { test } from "node:test";
import { graph, graphStorage, GRAPH_EVENTS, type GraphStorage } from "../packages/contracts/graph/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";
import { verifyGraphStorageContract } from "./graph-storage-suite.ts";

const MEMORY_GRANTS = {
  "graph-storage-memory": { read: [], provide: [graphStorage] },
  "system.graph": { read: [graphStorage], provide: [{ ...graph, extensions: GRAPH_EVENTS }] },
} as const;

void test("graph-storage-memory satisfies the shared graphStorage contract", async () => {
  await verifyGraphStorageContract(
    () =>
      createKernel({
        plugins: [createMemoryGraphStorage(), createGraph()],
        grants: MEMORY_GRANTS,
      }),
    "mem",
  );
});

void test("graph-storage-memory exposes seeded items scoped by graphId", async () => {
  const kernel = createKernel({
    plugins: [
      createMemoryGraphStorage({
        graphId: "seed-g1",
        items: [{ id: "node:n1", fact: { kind: "node", value: { id: "n1" } }, validFrom: "2026-01-01T00:00:00Z" }],
      }),
      createGraph(),
    ],
    grants: MEMORY_GRANTS,
  });
  await kernel.start();
  try {
    await kernel.use(graph, async (svc) => {
      const hit = await svc.read(
        { graphId: "seed-g1", subject: "alice", revision: "1" },
        { asOf: "2026-02-01T00:00:00Z" },
        new AbortController().signal,
      );
      const miss = await svc.read(
        { graphId: "seed-g2", subject: "alice", revision: "1" },
        { asOf: "2026-02-01T00:00:00Z" },
        new AbortController().signal,
      );
      assert.equal(hit.items.length, 1);
      assert.equal(miss.items.length, 0);
    });
  } finally {
    await kernel.stop();
  }
});

void test("graph-storage-memory paginates idPrefix with cursor and preserves asOf filtering", async () => {
  const kernel = createKernel({
    plugins: [
      createMemoryGraphStorage({
        graphId: "mem-prefix",
        items: [
          { id: "node:03", fact: { kind: "node", value: { id: "03" } }, validFrom: "2026-01-01T00:00:00Z" },
          {
            id: "node:01",
            fact: { kind: "node", value: { id: "01" } },
            validFrom: "2026-01-01T00:00:00Z",
            revokedAt: "2026-05-01T00:00:00Z",
          },
          { id: "node:04", fact: { kind: "node", value: { id: "04" } }, validFrom: "2026-01-01T00:00:00Z" },
          { id: "node:02", fact: { kind: "node", value: { id: "02" } }, validFrom: "2026-01-01T00:00:00Z" },
          { id: "other:01", fact: { kind: "node", value: { id: "o1" } }, validFrom: "2026-01-01T00:00:00Z" },
        ],
      }),
      createGraph(),
    ],
    grants: MEMORY_GRANTS,
  });
  await kernel.start();
  try {
    await kernel.use(graph, async (svc) => {
      const sc = { graphId: "mem-prefix", subject: "alice", revision: "1" };
      const p1 = await svc.read(
        sc,
        { idPrefix: "node:", limit: 1, asOf: "2026-06-01T00:00:00Z", includeJustifications: true },
        new AbortController().signal,
      );
      assert.deepEqual(
        p1.items.map((item) => (item as { id: string }).id),
        ["node:02"],
      );
      assert.ok(p1.cursor);

      const p2 = await svc.read(
        sc,
        { idPrefix: "node:", limit: 1, cursor: p1.cursor, asOf: "2026-06-01T00:00:00Z", includeJustifications: true },
        new AbortController().signal,
      );
      assert.deepEqual(
        p2.items.map((item) => (item as { id: string }).id),
        ["node:03"],
      );
      assert.ok(p2.cursor);

      const p3 = await svc.read(
        sc,
        { idPrefix: "node:", limit: 1, cursor: p2.cursor, asOf: "2026-06-01T00:00:00Z", includeJustifications: true },
        new AbortController().signal,
      );
      assert.deepEqual(
        p3.items.map((item) => (item as { id: string }).id),
        ["node:04"],
      );
      assert.equal(p3.cursor, undefined);

      const beforeRevoke = await svc.read(
        sc,
        { idPrefix: "node:", limit: 1, asOf: "2026-02-01T00:00:00Z", includeJustifications: true },
        new AbortController().signal,
      );
      assert.deepEqual(
        beforeRevoke.items.map((item) => (item as { id: string }).id),
        ["node:01"],
      );
    });
  } finally {
    await kernel.stop();
  }
});

void test("graph-storage-memory filters idPrefix visibility before limit in a single storage call", async () => {
  const items = Array.from({ length: 100 }, (_, i) => {
    const n = String(i + 1).padStart(4, "0");
    return {
      id: `revoked:${n}`,
      fact: { kind: "node", value: { id: n } },
      validFrom: "2026-01-01T00:00:00Z",
      ...(i === 0 ? {} : { revokedAt: "2026-05-01T00:00:00Z" }),
    };
  });
  let calls = 0;
  const innerPlugin = createMemoryGraphStorage({ graphId: "mem-revoked", items });
  const countingPlugin = {
    ...innerPlugin,
    setup(ctx: Parameters<typeof innerPlugin.setup>[0]) {
      return innerPlugin.setup({
        ...ctx,
        provide(token, value, forConsumer) {
          if (token === graphStorage) {
            const store = value as GraphStorage & {
              getByIdPrefix?: (
                sc: Parameters<GraphStorage["read"]>[0],
                prefix: string,
                sig: AbortSignal,
                page?: { readonly limit: number; readonly afterId?: string; readonly at?: number },
              ) => ReturnType<GraphStorage["read"]>;
            };
            const getPrefix = store.getByIdPrefix;
            if (getPrefix) {
              const wrapped: typeof store = {
                ...store,
                getByIdPrefix: (sc, prefix, sig, page) => {
                  calls++;
                  return getPrefix(sc, prefix, sig, page);
                },
              };
              return ctx.provide(token, wrapped as typeof value, forConsumer);
            }
          }
          return ctx.provide(token, value, forConsumer);
        },
      });
    },
  };
  const kernel = createKernel({
    plugins: [countingPlugin, createGraph()],
    grants: MEMORY_GRANTS,
  });
  await kernel.start();
  try {
    await kernel.use(graph, async (svc) => {
      const sc = { graphId: "mem-revoked", subject: "alice", revision: "1" };
      const page = await svc.read(
        sc,
        { idPrefix: "revoked:", limit: 1, asOf: "2026-06-01T00:00:00Z", includeJustifications: true },
        new AbortController().signal,
      );
      assert.deepEqual(
        page.items.map((item) => (item as { id: string }).id),
        ["revoked:0001"],
      );
      assert.equal(page.cursor, undefined);
      assert.equal(calls, 1, `Expected 1 getByIdPrefix call, got ${calls}`);
    });
  } finally {
    await kernel.stop();
  }
});
