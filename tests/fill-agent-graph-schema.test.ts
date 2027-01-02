import { graphRow } from "../packages/contracts/graph/src/index.ts";
import { defineEntityTestOperation } from "../test-support/entity-test-operations.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import {
  GRAPH_DEFAULT_LIMIT,
  GRAPH_EVENTS,
  graph,
  graphStorage,
  type GraphStorage,
  type GraphTransaction,
  type Justification,
} from "../packages/contracts/graph/src/index.ts";
import { operations, type OperationContext } from "../packages/contracts/operations/src/index.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { createGraphOperations, graphOperations } from "../plugins/data/graph-operations/src/index.ts";
import { createFillAgent, fillAgent } from "../plugins/fill/agent/src/index.ts";

const T0 = "2026-01-01T00:00:00.000Z";

function createPagedMemoryStorage(rows: Map<string, Justification>): GraphStorage {
  return {
    transaction(_scope, _signal, work) {
      const tx: GraphTransaction = {
        getByIds: (ids) =>
          Promise.resolve(
            ids.flatMap((id) => {
              const row = rows.get(id);
              return row ? [row] : [];
            }),
          ),
        upsert: (items) => {
          for (const item of items) rows.set(item.id, item);
          return Promise.resolve();
        },
        receipt: () => Promise.resolve(undefined),
        record: () => Promise.resolve(),
      };
      return work(tx).then(() => ({ outcome: "committed" as const }));
    },
    read: () => Promise.resolve([...rows.values()]),
  };
}

function makeHost() {
  const listeners = new Set<() => void>();
  const ctrl = new AbortController();
  return {
    current: () => ({
      principal: { id: "alice" },
      workspaceId: "ws-1",
      revision: "1",
      permissions: ["graph.read", "graph.apply"],
      opaque: undefined,
      signal: ctrl.signal,
    }),
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

function seedStatements(total: number): Map<string, Justification> {
  const rows = new Map<string, Justification>();
  for (let i = 0; i < total; i++) {
    const id = `statement-${String(i)}`;
    rows.set(`node:${id}`, {
      id: `node:${id}`,
      validFrom: T0,
      fact: { kind: "node", value: { id, entityType: "doc.statement", title: `Statement ${String(i)}` } },
    });
  }
  return rows;
}

function makeFillKernel(total: number) {
  const rows = seedStatements(total);
  const host = makeHost();
  const storagePlugin = {
    manifest: { version: "0.1.0", id: "paged-memory", requires: [], provides: [graphStorage] },
    setup(ctx: Parameters<ReturnType<typeof createGraph>["setup"]>[0]) {
      ctx.provide(graphStorage, createPagedMemoryStorage(rows));
    },
  };
  return createKernel({
    grants: {
      "paged-memory": { read: [], provide: [graphStorage] },
      "system.graph": { read: [graphStorage], provide: [{ ...graph, extensions: GRAPH_EVENTS }] },
      "graph-operations": { read: [graph], provide: [graphOperations] },
      operations: { read: [graphOperations], provide: [operations] },
      "fill.agent": { read: [], provide: [fillAgent] },
    },
    plugins: [
      storagePlugin,
      createGraph(),
      createGraphOperations({
        resolveScope: (c: OperationContext) => ({
          graphId: c.workspaceId,
          subject: c.principal.id,
          revision: c.revision,
        }),
        onAccessChange: (listener) => host.subscribe(listener),
      }),
      createOperations({
        host,
        validator: createContractValidator(),
        providers: [{ token: graphOperations, owner: "graph-operations", prefix: "graph" }],
      }),
      createFillAgent(),
    ],
  });
}

const fillInput = {
  requestId: "req-1",
  scope: { graphId: "ws-1", subject: "alice", revision: "1" },
  source: { kind: "git-repo" as const, path: "/repo" },
  kinds: ["doc.statement"],
};

void test("fill.agent reads graph.schema across paginated snapshots without Operation failed", async () => {
  const total = GRAPH_DEFAULT_LIMIT + 25;
  const kernel = makeFillKernel(total);
  await kernel.start();
  try {
    const ops = await kernel.use(operations, (svc) => svc);
    const producer = await kernel.use(fillAgent, (svc) => svc);
    let initialMessage = "";
    const batch = await producer.run(fillInput, {
      signal: new AbortController().signal,
      now: () => T0,
      availableKinds: new Set(["doc.statement"]),
      runAgentSession: async (create) => {
        const session = await create({
          schemas: [["doc.statement", "statement", { kind: "doc.statement", prefix: "statement" }]],
          contentLanguage: "en",
          input: fillInput,
          allowedKinds: new Set(["doc.statement"]),
          now: () => T0,
          readTool: (name, args, signal) => ops.invoke(name, args, signal),
          signal: new AbortController().signal,
        });
        initialMessage = session.task.initialMessage;
        return session.finish();
      },
    });
    assert.deepEqual(batch.problems, []);
    assert.match(initialMessage, new RegExp(`"count":${String(total)}`));
  } finally {
    await kernel.stop();
  }
});

const boomRead = defineEntityTestOperation("boom.read", graphRow);

function makeBoomKernel() {
  const host = makeHost();
  const providerToken = { name: "boom.ops", version: "1.0.0" };
  const boomPlugin = {
    manifest: { version: "0.1.0", id: "boom", requires: [], provides: [providerToken] },
    setup(ctx: Parameters<ReturnType<typeof createGraph>["setup"]>[0]) {
      ctx.provide(providerToken, {
        owner: "boom",
        prefix: "boom",
        operations: [
          {
            name: boomRead.name,
            description: "Fails internally",
            locales: { en: { title: "Failing read" }, ru: { title: "Ошибочное чтение" } },
            permission: "graph.read",
            mode: "read",
            inputSchema: { type: "object", additionalProperties: false },
            handler: () => Promise.reject(new Error("Incomplete graph snapshot")),
          },
        ],
      });
    },
  };
  return createKernel({
    grants: {
      boom: { read: [], provide: [providerToken] },
      operations: { read: [providerToken], provide: [operations] },
    },
    plugins: [
      boomPlugin,
      createOperations({
        host,
        validator: createContractValidator(),
        providers: [{ token: providerToken, owner: "boom", prefix: "boom" }],
      }),
    ],
  });
}

void test("operations logs internal handler errors while keeping Operation failed external message", async () => {
  const kernel = makeBoomKernel();
  await kernel.start();
  try {
    await kernel.use(operations, async (ops) => {
      await assert.rejects(() => boomRead.call(ops, {}), /^Error: Operation failed$/);
      const entry = kernel.observability.records().find((item) => item.message === "operation.handler failed");
      assert.ok(entry, "expected operation.handler failed log entry");
      assert.equal(entry.fields.operation, "boom.read");
      assert.equal(entry.fields.error, "Incomplete graph snapshot");
    });
  } finally {
    await kernel.stop();
  }
});
