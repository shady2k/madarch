import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { FillProducer } from "../packages/contracts/fill/src/index.ts";
import { operations } from "../packages/contracts/operations/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createFill, fillOperations } from "../plugins/platform/fill/src/index.ts";
import { createFillDbSchema, fillDbSchema } from "../plugins/fill/db-schema/src/index.ts";
import { createFillMarkdown, fillMarkdown } from "../plugins/fill/markdown/src/index.ts";
import { createFillRepo, fillRepo } from "../plugins/fill/repo/src/index.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { graph, graphStorage } from "../packages/contracts/graph/src/index.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";

interface ItemRow {
  readonly kind: "node" | "edge";
  readonly value: Record<string, unknown>;
}
interface RunEnvelope {
  readonly outcome: string;
  readonly value: {
    readonly status: string;
    readonly commitSha: string;
    readonly producers: ReadonlyArray<{ readonly producerId: string; readonly status: string }>;
  };
}

function makeFixtureRepo(): { dir: string; sha: string; cleanup: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-fill-"));
  const put = (rel: string, content: string) => {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, "utf8");
  };
  put(".gitignore", "ignored.ts\n");
  put("ignored.ts", "export const secret = 1;\n");
  put("node_modules/pkg/index.js", "export const dep = 1;\n");
  put("package.json", JSON.stringify({ name: "sample-app" }));
  put("src/math.ts", "export function add(a: number, b: number): number {\n  return a + b;\n}\n");
  put("src/app.ts", 'import { add } from "./math.ts";\nexport class Calc {\n  run() { return add(1, 2); }\n}\n');
  put("README.md", "# Sample App\n\nOverview paragraph.\n");
  put("docs/adr/adr-0001.md", "---\nstatus: accepted\n---\n# ADR-0001\n\n## Context\nCtx.\n\n## Decision\nDec.\n");
  put("docs/glossary.md", "# Glossary\n\n- **Graph**: Nodes and edges.\n| Producer | Fact extractor. |\n");
  put("db/schema.sql", "CREATE TABLE items (id TEXT PRIMARY KEY);\nCREATE TEMP TABLE tmp_work (id INT);\n");
  put("db/drizzle.ts", 'export const orders = pgTable("orders", { id: text("id") });\n');
  const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { stdio: "ignore" });
  git("init");
  git("config", "user.name", "Alice Dev");
  git("config", "user.email", "alice@example.com");
  git("add", ".");
  git("commit", "-m", "fixture");
  const sha = execFileSync("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const cleanup = () => {
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { dir, sha, cleanup };
}

function makeHost() {
  const access = {
    principal: { id: "alice" },
    workspaceId: "g-fill",
    revision: "1",
    permissions: ["graph.read", "fill.read", "fill.write"],
    opaque: undefined,
    signal: new AbortController().signal,
  };
  return { current: () => access, subscribe: () => () => {} };
}

function makeKernel(opts: { readonly disableMarkdown?: boolean; readonly extra?: readonly FillProducer[] } = {}) {
  const tokens = opts.disableMarkdown ? [fillRepo, fillDbSchema] : [fillRepo, fillMarkdown, fillDbSchema];
  const plugins = [
    createMemoryGraphStorage(),
    createGraph(),
    createFillRepo(),
    ...(opts.disableMarkdown ? [] : [createFillMarkdown()]),
    createFillDbSchema(),
    createFill({ producerTokens: tokens, producers: opts.extra ?? [] }),
    createOperations({ host: makeHost(), providers: [{ token: fillOperations, owner: "fill", prefix: "fill" }] }),
  ];
  const grants = {
    "graph-storage-memory": { read: [], provide: [graphStorage.name] },
    "system.graph": { read: [graphStorage.name], provide: [graph.name] },
    "fill.repo": { read: [], provide: [fillRepo.name] },
    ...(opts.disableMarkdown ? {} : { "fill.markdown": { read: [], provide: [fillMarkdown.name] } }),
    "fill.db-schema": { read: [], provide: [fillDbSchema.name] },
    "platform.fill": { read: ["graph.v1", ...tokens.map((t) => t.name)], provide: ["fill.v1", fillOperations.name] },
    operations: { read: [fillOperations.name], provide: ["operations.v1"] },
  };
  return createKernel({ plugins, grants });
}

async function readItems(kernel: ReturnType<typeof createKernel>): Promise<ItemRow[]> {
  return kernel.use(graph, async (svc) => {
    const page = await svc.read(
      { graphId: "g-fill", subject: "alice", revision: "1" },
      { includeJustifications: true },
      new AbortController().signal,
    );
    return (page.items as readonly { readonly fact: unknown }[]).map((row) => row.fact as ItemRow);
  });
}

const strField = (obj: Record<string, unknown>, key: string): string => (typeof obj[key] === "string" ? obj[key] : "");

function assertFixtureGraph(items: readonly ItemRow[], sha: string): void {
  const nodes = items.filter((i) => i.kind === "node");
  const edges = items.filter((i) => i.kind === "edge");
  const nodeTypes = new Set(nodes.map((n) => strField(n.value, "entityType")));
  const want = [
    "repository",
    "directory",
    "file",
    "module",
    "symbol",
    "person",
    "document",
    "adr",
    "glossary-term",
    "database",
    "table",
  ];
  for (const t of want) assert.ok(nodeTypes.has(t), `missing ${t}`);
  assert.ok(!nodes.some((n) => strField(n.value, "path").includes("ignored.ts")));
  assert.ok(!nodes.some((n) => strField(n.value, "path").includes("node_modules")));
  assert.ok(!nodes.some((n) => n.value.entityType === "table" && n.value.name === "tmp_work"));
  assert.ok(nodes.some((n) => n.value.entityType === "table" && n.value.name === "items"));
  assert.ok(nodes.some((n) => n.value.entityType === "table" && n.value.name === "orders"));
  const relTypes = new Set(edges.map((e) => strField(e.value, "relationType")));
  for (const r of ["contains", "imports", "authoredBy", "documents", "defines", "code.table-database"]) {
    assert.ok(relTypes.has(r), `missing rel ${r}`);
  }
  for (const item of items) {
    assert.equal(item.value.commitSha, sha);
    assert.equal(item.value.fillMode, "deterministic");
    const ev = item.value.evidence as Record<string, unknown>;
    assert.equal(ev.commitSha, sha);
    assert.ok(typeof ev.path === "string" && typeof ev.lineStart === "number" && typeof ev.digest === "string");
  }
}

void test("fill.plan orders deterministic before gaps and skips missing producers", async () => {
  const agent: FillProducer = {
    id: "agent",
    name: "Agent",
    mode: "agent",
    coverage: "gaps",
    produces: "*",
    run: () => Promise.resolve({ producerId: "agent", commitSha: "abc", facts: [] }),
  };
  const kernel = makeKernel({ extra: [agent] });
  await kernel.start();
  try {
    const plan = (await kernel.use(operations, (ops) =>
      ops.invoke("fill.plan", { producers: ["agent", "repo", "markdown", "missing"] }),
    )) as { steps: Array<{ id: string }>; skipped: string[] };
    assert.deepEqual(
      plan.steps.map((s) => s.id),
      ["repo", "markdown", "agent"],
    );
    assert.deepEqual(plan.skipped, ["missing"]);
  } finally {
    await kernel.stop();
  }
});

void test("fill.run populates fixture repo with evidence and is idempotent on rerun", async () => {
  const fixture = makeFixtureRepo();
  const kernel = makeKernel();
  await kernel.start();
  try {
    const first = (await kernel.use(operations, (ops) =>
      ops.invoke("fill.run", { source: { kind: "git-repo", path: fixture.dir }, requestId: "run-1" }),
    )) as RunEnvelope;
    assert.equal(first.outcome, "committed");
    assert.equal(first.value.status, "completed");
    assert.equal(first.value.commitSha, fixture.sha);
    const items1 = await readItems(kernel);
    assertFixtureGraph(items1, fixture.sha);
    const second = (await kernel.use(operations, (ops) =>
      ops.invoke("fill.run", { source: { kind: "git-repo", path: fixture.dir }, requestId: "run-2" }),
    )) as RunEnvelope;
    assert.equal(second.outcome, "committed");
    assert.equal((await readItems(kernel)).length, items1.length);
    const status = (await kernel.use(operations, (ops) => ops.invoke("fill.status", {}))) as {
      runs: number;
      running: boolean;
    };
    assert.deepEqual({ runs: status.runs, running: status.running }, { runs: 2, running: false });
  } finally {
    await kernel.stop();
    fixture.cleanup();
  }
});
