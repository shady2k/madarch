import assert from "node:assert/strict";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { test } from "node:test";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { graph, graphStorage, GRAPH_EVENTS } from "../packages/contracts/graph/src/index.ts";
import {
  operations,
  type OperationContext,
  type OperationProvider,
  type OperationSpec,
  type Operations,
  operationRegistry,
} from "../packages/contracts/operations/src/index.ts";
import type { Plugin, ServiceToken } from "../packages/plugin-api/src/index.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { createGraphOperations, graphOperations } from "../plugins/data/graph-operations/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createTranslation, translation } from "../plugins/platform/translation/src/index.ts";
import { createOwnerGraphPort } from "../plugins/platform/translation/src/owner-port.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";
import { emptySchema } from "../plugins/platform/workspace/src/workspace.operation-schemas.ts";

const taskOps: ServiceToken<OperationProvider> = { name: "task.fixture.ops", version: "1.0.0" };
const schemaOp: OperationSpec = {
  name: "task.schema",
  description: "Task schema",
  locales: { en: { title: "Task schema" }, ru: { title: "Схема задачи" } },
  permission: "task.read",
  mode: "read",
  inputSchema: emptySchema,
  optionalInput: true,
  handler: () => Promise.resolve({ translatableFields: ["title", "description"] }),
};
const taskPlugin: Plugin = {
  manifest: { version: "0.1.0", id: "task-fixture", requires: [], provides: [taskOps] },
  setup: (ctx) => {
    ctx.provide(taskOps, { owner: "task", prefix: "task", operations: [schemaOp] });
  },
};
const resolveScope = (c: OperationContext) => ({
  graphId: c.workspaceId,
  subject: c.principal.id,
  revision: c.revision,
});
function host(permissions: string[]) {
  return {
    current: () => ({
      principal: { id: "alice" },
      workspaceId: "ws",
      revision: "1",
      permissions,
      opaque: undefined,
      signal: new AbortController().signal,
    }),
    subscribe: () => () => {},
  };
}
const grants = {
  "graph-storage-memory": { read: [], provide: [graphStorage] },
  "system.graph": {
    read: [graphStorage],
    provide: [{ ...graph, extensions: GRAPH_EVENTS }],
  },
  "graph-operations": { read: [graph], provide: [graphOperations] },
  "events-operations": {
    read: [graph, operationRegistry, translation],
    provide: [],
  },
  "task-fixture": { read: [], provide: [taskOps] },
  translation: { read: [], provide: [translation] },
  operations: {
    read: [graphOperations, taskOps],
    provide: [operations, operationRegistry],
  },
};
function testKernel(h: ReturnType<typeof host>) {
  return createKernel({
    plugins: [
      createMemoryGraphStorage(),
      createGraph(),
      createGraphOperations({ resolveScope, onAccessChange: () => () => {} }),
      taskPlugin,
      createTranslation({ ai: { isEnabled: () => false, translate: () => Promise.resolve({ translations: {} }) } }),
      createGraphOperations({
        resolveScope,
        onAccessChange: () => () => {},
        mode: "events",
        translation,
        ownerPrefixes: ["task"],
      }),
      createOperations({
        validator: createContractValidator(),
        host: h,
        providers: [
          { token: graphOperations, owner: "graph-operations", prefix: "graph" },
          { token: taskOps, owner: "task", prefix: "task" },
        ],
        allowRegistration: true,
      }),
    ],
    grants,
  });
}
async function withOps<T>(
  permissions: string[],
  nodes: readonly Record<string, unknown>[],
  fn: (ops: Operations) => Promise<T>,
): Promise<T> {
  const kernel = testKernel(host(permissions));
  await kernel.start();
  try {
    if (nodes.length > 0) {
      const changes = nodes.map((value) => ({ kind: "node", value }));
      const scope = { graphId: "ws", subject: "alice", revision: "1" };
      await kernel.use(graph, (g) => g.apply(scope, "seed-1", changes, new AbortController().signal));
    }
    return await kernel.use(operations, fn);
  } finally {
    await kernel.stop();
  }
}
const TASK = { id: "t1", entityType: "task", title: "Hello", description: "World", version: 1 };
const DOC = { id: "doc1", entityType: "document", title: "Doc", version: 1 };
const field = { value: "Привет", sourceVersion: 1, sourceDigest: "a".repeat(64), status: "fresh" };
const fieldOf = (fields: Record<string, { value: string; origin: string }>, name: string) => {
  const entry = fields[name];
  assert.ok(entry, name);
  return entry;
};
const writeInput = (overrides: Record<string, unknown> = {}) => ({
  id: "t1",
  locale: "ru",
  requestId: "w1",
  expectedSourceVersion: 1,
  expectedOverlayRevision: 0,
  fields: { title: field },
  ...overrides,
});
function legacyWriteInput() {
  const { locale, ...write } = writeInput();
  return { ...write, lang: locale.toUpperCase(), fields: { title: { ...field, sourceLang: "en", lang: locale } } };
}
void test("owner translation ops register and write/read overlays through the graph owner", async () => {
  await withOps(["task.read", "task.write"], [TASK], async (ops) => {
    assert.ok(ops.list().includes("task.translation.read"));
    assert.ok(ops.list().includes("task.translation.write"));
    const write1 = (await ops.invoke("task.translation.write", legacyWriteInput())) as { outcome: string };
    assert.equal(write1.outcome, "committed");
    const read = (await ops.invoke("task.translation.read", { id: "t1", locale: "ru" })) as {
      revision: number;
      fields: Record<string, { value: string; origin: string }>;
    };
    assert.equal(read.revision, 1);
    const title = fieldOf(read.fields, "title");
    assert.equal(title.value, "Привет");
    assert.equal(title.origin, "manual");
    const write2 = (await ops.invoke(
      "task.translation.write",
      writeInput({
        requestId: "w2",
        expectedOverlayRevision: 1,
        fields: { description: { ...field, value: "Мир" } },
      }),
    )) as { outcome: string };
    assert.equal(write2.outcome, "committed");
    const read2 = (await ops.invoke("task.translation.read", { id: "t1", locale: "ru" })) as {
      revision: number;
      fields: Record<string, { origin: string }>;
    };
    assert.equal(read2.revision, 2);
    assert.equal(read2.fields["title"]?.origin, "manual");
    assert.equal(read2.fields["description"]?.origin, "manual");
    const conflict = (await ops.invoke("task.translation.write", writeInput({ requestId: "w3" }))) as {
      outcome: string;
      conflict: string;
    };
    assert.deepEqual([conflict.outcome, conflict.conflict], ["rolled_back", "overlay"]);
  });
});
void test("owner translation ops enforce entity type and live source authorization", async () => {
  await withOps(["task.read", "task.write"], [TASK, DOC], async (ops) => {
    assert.equal(await ops.invoke("task.translation.read", { id: "doc1" }), null);
    assert.equal(await ops.invoke("task.translation.read", { id: "doc1", locale: "ru" }), null);
    const foreign = (await ops.invoke("task.translation.write", writeInput({ id: "doc1", requestId: "f1" }))) as {
      outcome: string;
      conflict: string;
    };
    assert.deepEqual([foreign.outcome, foreign.conflict], ["rolled_back", "source"]);
    const staleSource = (await ops.invoke(
      "task.translation.write",
      writeInput({
        requestId: "s1",
        expectedSourceVersion: 2,
      }),
    )) as { outcome: string; conflict: string };
    assert.deepEqual([staleSource.outcome, staleSource.conflict], ["rolled_back", "source"]);
  });
});

function portFixture(ops: Operations) {
  const port = createOwnerGraphPort(() => ops);
  const ctx = { sourceLang: "en", translationLanguages: ["ru"], operations: ops };
  const entry = {
    lang: "ru",
    value: "Привет",
    sourceVersion: 1,
    sourceDigest: "b".repeat(64),
    status: "fresh" as const,
    origin: "manual" as const,
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  const input = { entityId: "t1", lang: "ru", fields: { title: entry }, requestId: "port" };
  return { port, ctx, input };
}

void test("owner graph port reads and writes through real translation operations", async () => {
  await withOps(["task.read", "task.write"], [TASK], async (ops) => {
    const { port, ctx, input } = portFixture(ops);
    const record = await port.readRecord("t1", ctx);
    assert.equal(record?.sourceVersion, 1);
    assert.deepEqual(await port.writeTranslations({ ...input, expectedRevision: 0 }, ctx), {
      applied: true,
      revision: 1,
    });
    const overlay = await port.readTranslations("t1", "ru", ctx);
    assert.ok(overlay);
    assert.equal(overlay.revision, 1);
    assert.equal(overlay.fields["title"]?.value, "Привет");
    const conflict = await port.writeTranslations({ ...input, requestId: "port-2", expectedRevision: 0 }, ctx);
    assert.equal(conflict.applied, false);
    assert.deepEqual([conflict.reason, conflict.current?.revision], ["overlay", 1]);
    const source = await port.writeTranslations(
      { ...input, requestId: "port-3", expectedRevision: 1 },
      { ...ctx, sourceVersion: 2 },
    );
    assert.equal(source.applied, false);
    assert.equal(source.reason, "source");
    assert.equal(await port.readRecord("doc1", { ...ctx, entityType: "task" }), undefined);
  });
});
