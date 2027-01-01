import { z } from "zod";
import { graphValue } from "../packages/contracts/graph/src/index.ts";
import { graphOperationsClient } from "../packages/contracts/graph/src/operations.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";
import { operations } from "../packages/contracts/operations/src/index.ts";
import {
  renderer,
  type ErdDocument,
  type GraphEdgeData,
  type GraphNodeData,
} from "../packages/contracts/renderer/src/index.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { createGraphOperations, graphOperations } from "../plugins/data/graph-operations/src/index.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createArchify } from "../plugins/renderer/archify/src/index.ts";
import {
  ARCHIFY_ERD_RENDERER,
  ARCHIFY_RENDERER,
  packArchifyVendor,
  unpackArchifyVendor,
} from "../plugins/renderer/archify/src/vendor.ts";
import { createLikeC4 } from "../plugins/renderer/likec4/src/index.ts";
import { createMermaid } from "../plugins/renderer/mermaid/src/index.ts";
import { createRendererRegistryPlugin } from "../plugins/renderer/registry/src/index.ts";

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
    permissions: ["graph.read", "graph.apply"],
    signal: new AbortController().signal,
  };
  return { current: () => access, subscribe: () => () => {} };
}

function makeRendererKernel(plugins: readonly Plugin[]) {
  return makeKernel([...plugins, createRendererRegistryPlugin()]);
}

const getRegistry = (kernel: ReturnType<typeof makeKernel>) => kernel.use(renderer, (reg) => reg);

void test("mermaid plugin renders flowchart, ERD, and preserves source on syntax error", async () => {
  assert.equal(renderer.name, "renderer");
  const kernel = makeRendererKernel([createMermaid()]);
  await kernel.start();
  try {
    const reg = await getRegistry(kernel);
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
  const kernel = makeRendererKernel([createLikeC4()]);
  await kernel.start();
  try {
    const reg = await getRegistry(kernel);
    const raw = await reg.render({ format: "likec4", surface: "card", source: C4_SOURCE });
    assert.equal(raw.status, "ok");
    assert.ok(raw.model && typeof raw.model === "object" && "views" in raw.model);
    const views = raw.model.views;
    assert.ok(views && typeof views === "object" && "index" in views && views.index);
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

void test("archify plugin renders architecture and ERD via upstream vendor/archify from supplied data", async () => {
  const kernel = makeRendererKernel([createArchify()]);
  await kernel.start();
  try {
    const reg = await getRegistry(kernel);
    const arch = await reg.render({
      format: "archify",
      surface: "card",
      nodes: NODES,
      edges: EDGES,
      title: "System Graph",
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

function makeGraphRendererKernel() {
  return makeRendererKernel([
    createMemoryGraphStorage(),
    createGraph(),
    createGraphOperations({
      resolveScope: (context) => ({
        graphId: context.workspaceId,
        subject: context.principal.id,
        revision: context.revision,
      }),
      onAccessChange: () => () => {},
    }),
    createOperations({
      host: makeHost(),
      validator: createContractValidator(),
      providers: [{ token: graphOperations, owner: "graph-operations", prefix: "graph" }],
    }),
    createArchify(),
  ]);
}

async function seedGraph(kernel: ReturnType<typeof makeGraphRendererKernel>): Promise<void> {
  const facts = [
    ...NODES.map((node) => ({
      kind: "node",
      value: { id: node.id, kind: node.kind, title: node.label },
    })),
    { kind: "edge", value: { id: "api-db", fromId: "api", toId: "db", relationType: "reads" } },
  ];
  const changes = facts.map((fact) => ({
    kind: "support" as const,
    value: { id: fact.value.id, fact, validFrom: "2026-01-01T00:00:00Z" },
  }));
  const outcome = await kernel.use(operations, (ops) =>
    graphOperationsClient(ops).apply({ requestId: "seed", changes }),
  );
  assert.deepEqual(outcome, { outcome: "committed" });
}

void test("renders persisted graph nodes and relations returned by the scoped graph.show operation", async () => {
  const kernel = makeGraphRendererKernel();
  await kernel.start();
  try {
    await seedGraph(kernel);
    const result = await kernel.use(operations, (ops) =>
      graphOperationsClient(ops).show({ id: "api", depth: 1, include: [] }),
    );
    assert.equal(result.status, "found");
    const { traversal } = result;
    assert.ok(traversal);
    const nodes = traversal.nodes.map(({ id, type, title }) => ({ id, kind: type, label: title }));
    const edges = traversal.edges.map(({ fromId, toId, relationType }) => ({
      from: fromId,
      to: toId,
      label: relationType,
    }));
    assert.deepEqual(nodes, NODES);
    assert.deepEqual(edges, EDGES);
    const reg = await getRegistry(kernel);
    const res = await reg.render({ format: "archify", nodes, edges });
    assert.equal(res.status, "ok");
    assert.ok(res.svg?.includes("<svg"));
    for (const label of ["API Gateway", "Primary DB", "reads"]) assert.ok(res.html?.includes(label));
  } finally {
    await kernel.stop();
  }
});

void test("disabling one renderer keeps remaining renderers working and preserves raw source", async () => {
  const kernel = makeRendererKernel([createMermaid(), createArchify()]);
  await kernel.start();
  try {
    const reg = await getRegistry(kernel);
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

void test("archify resolves relative MADARCH_ARCHIFY_VENDOR before switching child cwd", async () => {
  const previous = process.env["MADARCH_ARCHIFY_VENDOR"];
  process.env["MADARCH_ARCHIFY_VENDOR"] = "vendor/archify";
  const kernel = makeRendererKernel([createArchify()]);
  await kernel.start();
  try {
    const reg = await getRegistry(kernel);
    const arch = await reg.render({ format: "archify", nodes: NODES, edges: EDGES, title: "Relative" });
    assert.equal(arch.status, "ok", JSON.stringify(arch.diagnostics));
    assert.ok(arch.svg?.includes("<svg"));
  } finally {
    await kernel.stop();
    if (previous === undefined) {
      delete process.env["MADARCH_ARCHIFY_VENDOR"];
    } else {
      process.env["MADARCH_ARCHIFY_VENDOR"] = previous;
    }
  }
});

void test("archify vendor pack/unpack round-trips and rejects unsafe paths", () => {
  const folder = mkdtempSync(join(tmpdir(), "madarch-archify-pack-"));
  try {
    const packed = packArchifyVendor();
    const out = join(folder, "unpacked");
    unpackArchifyVendor(packed, out);
    assert.ok(existsSync(join(out, ...ARCHIFY_RENDERER)));
    assert.ok(existsSync(join(out, ...ARCHIFY_ERD_RENDERER)));
    assert.ok(readFileSync(join(out, "assets", "template.html"), "utf8").length > 0);
    assert.throws(() => {
      unpackArchifyVendor(JSON.stringify({ "../escape.txt": Buffer.from("x").toString("base64") }), out);
    }, /Invalid embedded archify path/);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

function compiledArchifyProbeSource(cwd: string): string {
  const indexPath = JSON.stringify(join(cwd, "plugins/renderer/archify/src/index.ts"));
  const kernelPath = JSON.stringify(join(cwd, "packages/kernel/src/bootstrap.ts"));
  const regPath = JSON.stringify(join(cwd, "plugins/renderer/registry/src/index.ts"));
  const contractPath = JSON.stringify(join(cwd, "packages/contracts/renderer/src/index.ts"));
  return `
    import { createKernel } from ${kernelPath};
    import { renderer } from ${contractPath};
    import { createArchify } from ${indexPath};
    import { createRendererRegistryPlugin } from ${regPath};
    const plugins = [createArchify(), createRendererRegistryPlugin()];
    const grants = Object.fromEntries(plugins.map((p) => [p.manifest.id, { read: [...p.manifest.requires, ...(p.manifest.optional ?? [])], provide: [...p.manifest.provides] }]));
    const kernel = createKernel({ plugins, grants });
    await kernel.start();
    try {
      const reg = await kernel.use(renderer, (r) => r);
      const [arch, erd] = await Promise.all([
        reg.render({ format: "archify", nodes: ${JSON.stringify(NODES)}, edges: ${JSON.stringify(EDGES)}, title: "Compiled" }),
        reg.render({ format: "archify", erd: ${JSON.stringify(ERD)} }),
      ]);
      console.log(JSON.stringify({ archStatus: arch.status, archSvg: Boolean(arch.svg?.includes("<svg")), erdStatus: erd.status, erdSvg: Boolean(erd.svg?.includes("<svg")), archDiag: arch.diagnostics, erdDiag: erd.diagnostics }));
    } finally {
      await kernel.stop();
    }
  `;
}

const compiledArchifyProbeResult = z.object({
  archStatus: z.string(),
  archSvg: z.boolean(),
  erdStatus: z.string(),
  erdSvg: z.boolean(),
  archDiag: graphValue.array(),
  erdDiag: graphValue.array(),
});

void test(
  "archify renders architecture and ERD from a compiled binary without vendor dir on disk",
  {
    timeout: 60_000,
  },
  () => {
    const folder = mkdtempSync(join(tmpdir(), "madarch-archify-bin-"));
    try {
      const entry = join(folder, "probe.ts");
      const binary = join(folder, "probe-bin");
      writeFileSync(entry, compiledArchifyProbeSource(process.cwd()));
      execFileSync(process.execPath, ["build", "--compile", entry, "--outfile", binary], {
        cwd: process.cwd(),
        stdio: "pipe",
      });
      const out = execFileSync(binary, [], {
        cwd: folder,
        env: { PATH: process.env["PATH"] ?? "", HOME: process.env["HOME"] ?? folder },
        encoding: "utf8",
        timeout: 60_000,
      });
      const result = compiledArchifyProbeResult.parse(JSON.parse(out.trim()));
      assert.equal(result.archStatus, "ok", JSON.stringify(result.archDiag));
      assert.equal(result.archSvg, true);
      assert.equal(result.erdStatus, "ok", JSON.stringify(result.erdDiag));
      assert.equal(result.erdSvg, true);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  },
);
