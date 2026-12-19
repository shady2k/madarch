import assert from "node:assert/strict";
import { test } from "node:test";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin, ServiceToken } from "../packages/plugin-api/src/index.ts";
import { operations } from "../packages/contracts/operations/src/index.ts";
import type { OperationProvider } from "../packages/contracts/operations/src/index.ts";
import {
  archifyRenderer,
  createRendererRegistry,
  likec4Renderer,
  mermaidRenderer,
  renderer,
  type ErdDocument,
  type GraphEdgeData,
  type GraphNodeData,
  type RendererRegistry,
} from "../packages/contracts/renderer/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createArchify } from "../plugins/renderer/archify/src/index.ts";
import { createLikeC4 } from "../plugins/renderer/likec4/src/index.ts";
import { createMermaid } from "../plugins/renderer/mermaid/src/index.ts";

const NODES: readonly GraphNodeData[] = [
  { id: "api", kind: "service", label: "API Gateway" },
  { id: "db", kind: "store", label: "Primary DB" },
];
const EDGES: readonly GraphEdgeData[] = [{ from: "api", to: "db", label: "reads" }];
const ERD: ErdDocument = {
  title: "Orders Schema",
  entities: [
    {
      id: "orders",
      label: "orders",
      attributes: [
        { name: "id", type: "bigint NOT NULL", key: ["pk"] },
        { name: "customer_id", type: "bigint NOT NULL", key: ["fk"], references: "customers.id" },
      ],
    },
    { id: "customers", label: "customers", attributes: [{ name: "id", type: "bigint NOT NULL", key: ["pk"] }] },
  ],
  relationships: [
    { from: "orders", to: "customers", fromCardinality: "many", toCardinality: "one", label: "fk_customer" },
  ],
};
const C4_SOURCE =
  'specification { element service } model { a = service "API" b = service "DB" a -> b "reads" } views { view index { include * } }';

function makeKernel(plugins: readonly Plugin[]) {
  const toGrant = (p: Plugin) => ({
    read: [...p.manifest.requires, ...(p.manifest.optional ?? [])],
    provide: [...p.manifest.provides],
  });
  return createKernel({ plugins, grants: Object.fromEntries(plugins.map((p) => [p.manifest.id, toGrant(p)])) });
}

function makeHost() {
  const access = {
    principal: { id: "u1" },
    workspaceId: "w1",
    revision: "r1",
    opaque: {},
    permissions: ["graph.read"],
    signal: new AbortController().signal,
  };
  return { current: () => access, subscribe: () => () => {} };
}

function makeGraphPlugin(): Plugin {
  const token: ServiceToken<{ read: () => Promise<{ items: readonly unknown[] }> }> = { name: "graph.v1" };
  return {
    manifest: { id: "mock-graph", requires: [], provides: [token.name] },
    setup(ctx) {
      ctx.provide(token, { read: () => Promise.resolve({ items: [...NODES, ...EDGES] }) });
    },
  };
}

function makeGraphOpsProvider(): { plugin: Plugin; token: ServiceToken<OperationProvider> } {
  const token: ServiceToken<OperationProvider> = { name: "provider.graph.v1" };
  const plugin: Plugin = {
    manifest: { id: "graph-ops", requires: [], provides: [token.name] },
    setup(ctx) {
      ctx.provide(token, {
        owner: "graph",
        prefix: "graph",
        operations: [
          {
            name: "graph.read",
            description: "Read graph snapshot",
            permission: "graph.read",
            inputSchema: { parse: (input: unknown) => input },
            handler: () => Promise.resolve({ nodes: NODES, edges: EDGES }),
          },
        ],
      });
    },
  };
  return { plugin, token };
}

async function resolveService<T>(
  kernel: ReturnType<typeof makeKernel>,
  token: ServiceToken<T>,
): Promise<T | undefined> {
  try {
    return await kernel.use(token, (svc) => svc);
  } catch {
    return undefined;
  }
}

async function buildRegistry(kernel: ReturnType<typeof makeKernel>): Promise<RendererRegistry> {
  const services = await Promise.all([
    resolveService(kernel, mermaidRenderer),
    resolveService(kernel, likec4Renderer),
    resolveService(kernel, archifyRenderer),
  ]);
  return createRendererRegistry(services);
}

void test("mermaid plugin renders flowchart, ERD, and preserves source on syntax error", async () => {
  assert.equal(renderer.name, "renderer.v1");
  const kernel = makeKernel([createMermaid()]);
  await kernel.start();
  try {
    const reg = await buildRegistry(kernel);
    assert.deepEqual(reg.list(), [{ id: "mermaid", category: "renderer", format: "mermaid", engine: "mermaid" }]);
    const flow = await reg.render({ format: "mermaid", surface: "markdown", nodes: NODES, edges: EDGES });
    assert.equal(flow.status, "ok");
    assert.equal(flow.surface, "markdown");
    assert.ok(flow.svg?.includes("<svg"));
    const erd = await reg.render({ format: "mermaid", surface: "card", erd: ERD });
    assert.equal(erd.status, "ok");
    assert.ok(erd.source.startsWith("erDiagram\n"));
    assert.ok(erd.svg?.includes("<svg"));
    const bad = await reg.render({ format: "mermaid", source: "flowchart LR\n  A -->" });
    assert.equal(bad.status, "error");
    assert.equal(bad.source, "flowchart LR\n  A -->");
    assert.ok(bad.diagnostics.length > 0);
  } finally {
    await kernel.stop();
  }
});

void test("likec4 plugin layouts raw DSL, graph nodes with self-edge warning, and preserves source on error", async () => {
  const kernel = makeKernel([createLikeC4()]);
  await kernel.start();
  try {
    const reg = await buildRegistry(kernel);
    const raw = await reg.render({ format: "likec4", surface: "card", source: C4_SOURCE });
    assert.equal(raw.status, "ok");
    assert.ok((raw.model as { views?: Record<string, unknown> }).views?.["index"]);
    const fromGraph = await reg.render({
      format: "likec4",
      surface: "markdown",
      nodes: NODES,
      edges: [...EDGES, { from: "api", to: "api", label: "self" }],
    });
    assert.equal(fromGraph.status, "ok");
    assert.ok(fromGraph.diagnostics.some((d) => d.code === "LIKEC4_RELATION_SKIPPED"));
    const bad = await reg.render({ format: "likec4", source: "specification { broken" });
    assert.equal(bad.status, "error");
    assert.equal(bad.source, "specification { broken");
    assert.ok(bad.diagnostics.some((d) => d.code === "LIKEC4_SYNTAX_ERROR"));
  } finally {
    await kernel.stop();
  }
});

void test("archify plugin renders architecture and ERD via upstream vendor/archify and reads graph.v1", async () => {
  const kernel = makeKernel([makeGraphPlugin(), createArchify()]);
  await kernel.start();
  try {
    const reg = await buildRegistry(kernel);
    const arch = await reg.render({
      format: "archify",
      surface: "card",
      graph: { graphId: "g1", subject: "u1", revision: "r1", title: "System Graph" },
    });
    assert.equal(arch.status, "ok");
    assert.ok(arch.html?.includes("<svg"));
    assert.ok(arch.svg?.includes("<svg"));
    assert.ok(arch.html?.includes("API Gateway"));
    const erd = await reg.render({ format: "archify", surface: "markdown", erd: ERD });
    assert.equal(erd.status, "ok");
    assert.ok(erd.html?.includes("data-erd-ui"));
    assert.ok(erd.svg?.includes("<svg"));
  } finally {
    await kernel.stop();
  }
});

void test("archify plugin reads graph over operations.v1 without pg or direct plugin imports", async () => {
  const provider = makeGraphOpsProvider();
  const ops = createOperations({
    host: makeHost(),
    providers: [{ token: provider.token, owner: "graph", prefix: "graph" }],
  });
  const kernel = makeKernel([provider.plugin, ops, createArchify()]);
  await kernel.start();
  try {
    assert.deepEqual(await kernel.use(operations, (o) => o.list()), ["graph.read"]);
    const reg = await buildRegistry(kernel);
    const res = await reg.render({
      format: "archify",
      graph: { graphId: "g1", subject: "u1", revision: "r1", operationName: "graph.read" },
    });
    assert.equal(res.status, "ok");
    assert.ok(res.svg?.includes("<svg"));
    assert.ok(res.html?.includes("Primary DB"));
  } finally {
    await kernel.stop();
  }
});

void test("disabling one renderer keeps remaining renderers working and preserves raw source", async () => {
  const kernel = makeKernel([createMermaid(), createArchify()]);
  await kernel.start();
  try {
    const reg = await buildRegistry(kernel);
    assert.equal(reg.has("mermaid"), true);
    assert.equal(reg.has("archify"), true);
    assert.equal(reg.has("likec4"), false);
    const missing = await reg.render({ format: "likec4", surface: "markdown", source: C4_SOURCE });
    assert.equal(missing.status, "unavailable");
    assert.equal(missing.source, C4_SOURCE);
    assert.equal(missing.diagnostics[0]?.code, "RENDERER_UNAVAILABLE");
    const mmd = await reg.render({ format: "mermaid", source: "flowchart LR\n  A[One] --> B[Two]" });
    assert.equal(mmd.status, "ok");
    assert.ok(mmd.svg?.includes("<svg"));
    const arch = await reg.render({ format: "archify", nodes: NODES, edges: EDGES });
    assert.equal(arch.status, "ok");
    assert.ok(arch.svg?.includes("<svg"));
  } finally {
    await kernel.stop();
  }
});
