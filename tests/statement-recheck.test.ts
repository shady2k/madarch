import assert from "node:assert/strict";
import { it } from "node:test";
import type { OperationContext } from "../packages/contracts/operations/src/index.ts";
import { graph, graphStorage } from "../packages/contracts/graph/src/index.ts";
import { operations } from "../packages/contracts/operations/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { createEntityFile, entityFile } from "../plugins/entity/file/src/index.ts";
import { createEntityStatement, entityStatement } from "../plugins/entity/statement/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";
import { createTestHost } from "./dev-workspace-graph.ts";

const FULL = ["statement.read", "statement.write", "file.read"];
const source = "file-private-composition";
const path = "private/composition.ts";
const opts = {
  resolveScope: ({ workspaceId, principal, revision }: OperationContext) => ({
    graphId: workspaceId,
    subject: principal.id,
    revision,
  }),
};
const evidence = {
  source: "private-source",
  path,
  lineStart: 1,
  lineEnd: 96,
  commitSha: "a".repeat(40),
  digest: "private-digest",
};
const draft = (name: string) => ({
  name,
  page: "home",
  order: 1,
  text: "Plugins are registered",
  language: "en",
  author: "fixture",
  authorKind: "agent",
  availability: "available",
  support: "supported",
  acceptance: "proposed",
  freshness: "fresh",
});
type Row = ReturnType<typeof draft> & { id: string; version: number };
type EdgeRow = { id: string; version: number; evidence: { commitSha: string; digest: string } };
type Detail = { entity: Row; outgoing: EdgeRow[] };
const sourceStorage = (graphId: string) =>
  createMemoryGraphStorage({
    graphId,
    items: [source].map((id) => ({
      id: `node:${id}`,
      validFrom: "2026-01-01",
      fact: { kind: "node", value: { id, path, entityType: "file" } },
    })),
  });
async function boot() {
  const workspace = "recheck-test";
  const host = createTestHost("fixture", workspace, FULL);
  const providers = [entityStatement, entityFile].map((token) => ({
    token,
    owner: token.name.slice(7),
    prefix: token.name.slice(7),
  }));
  const registry = createOperations({ host, providers });
  const kernel = createKernel({
    plugins: [sourceStorage(workspace), createGraph(), createEntityStatement(opts), createEntityFile(opts), registry],
    grants: {
      "graph-storage-memory": { read: [], provide: [graphStorage.name] },
      "system.graph": { read: [graphStorage.name], provide: [graph.name] },
      "system.entity.statement": { read: [graph.name], provide: [entityStatement.name] },
      "system.entity.file": { read: [graph.name], provide: [entityFile.name] },
      operations: { read: providers.map(({ token }) => token.name), provide: [operations.name] },
    },
  });
  await kernel.start();
  const invoke = <T>(name: string, input: unknown): Promise<T> =>
    kernel.use(operations, (o) => o.invoke(name, input)) as Promise<T>;
  return { kernel, invoke };
}
type Fixture = Awaited<ReturnType<typeof boot>>;
const test = (name: string, run: (f: Fixture) => Promise<void>) =>
  it(name, async () => {
    const f = await boot();
    try {
      await run(f);
    } finally {
      await f.kernel.stop();
    }
  });
async function setup(invoke: Fixture["invoke"]) {
  const row = (await invoke<{ value: { entity: Row } }>("statement.upsert", { ...draft("a"), requestId: "create" }))
    .value.entity;
  await invoke("statement.relation.link", {
    fromId: row.id,
    toId: source,
    relationType: "grounded-in",
    evidence,
    note: "private-note",
    requestId: "link",
  });
  const detail = await invoke<Detail>("statement.get", { id: row.id });
  const edge = detail.outgoing[0];
  assert.ok(edge);
  return { row, edge };
}
void test("recheck records a commit-only change without making the statement stale", async ({ invoke }) => {
  const { row, edge } = await setup(invoke);
  const commit = "b".repeat(40);
  const first = await invoke<{ outcome: string; refreshedEdgeIds: string[]; invalidatedIds: string[] }>(
    "statement.recheck-source",
    {
      sourceId: source,
      requestId: "refresh",
      commitSha: commit,
      checks: [{ edgeId: edge.id, outcome: "unchanged", digest: evidence.digest }],
    },
  );
  assert.deepEqual(first, {
    outcome: "committed",
    checked: 1,
    refreshedEdgeIds: [edge.id],
    invalidatedIds: [],
  });
  const after = await invoke<Detail>("statement.get", { id: row.id });
  assert.equal(after.entity.version, row.version);
  assert.equal(after.entity.freshness, "fresh");
  assert.equal(after.outgoing[0]?.evidence.commitSha, commit);
  const again = await invoke<{ refreshedEdgeIds: string[] }>("statement.recheck-source", {
    sourceId: source,
    requestId: "refresh-again",
    commitSha: commit,
    checks: [{ edgeId: edge.id, outcome: "unchanged", digest: evidence.digest }],
  });
  assert.deepEqual(again.refreshedEdgeIds, []);
});
async function assertInvalidInputs(invoke: Fixture["invoke"], edgeId: string) {
  await assert.rejects(
    invoke("statement.recheck-source", { sourceId: source, requestId: "bad", checks: [{ outcome: "changed" }] }),
    /operation failed/i,
  );
  await assert.rejects(
    invoke("statement.recheck-source", {
      sourceId: source,
      requestId: "bad-edge",
      checks: [{ edgeId: "missing-edge", outcome: "unchanged" }],
    }),
    /operation failed/i,
  );
  await assert.rejects(
    invoke("statement.recheck-source", {
      sourceId: source,
      requestId: "unknown",
      extra: true,
      checks: [{ edgeId, outcome: "unchanged" }],
    }),
    /invalid input/i,
  );
}

void test("recheck invalidates a statement when its fragment changes and validates checks", async ({ invoke }) => {
  const { row, edge } = await setup(invoke);
  const change = {
    sourceId: source,
    requestId: "changed",
    commitSha: "c".repeat(40),
    checks: [{ edgeId: edge.id, outcome: "changed", reason: "Updated fragment" }],
  };
  const result = await invoke<{ invalidatedIds: string[] }>("statement.recheck-source", change);
  assert.deepEqual(result.invalidatedIds, [row.id]);
  const after = await invoke<Detail>("statement.get", { id: row.id });
  assert.deepEqual(
    [after.entity.freshness, after.entity.availability, after.entity.version],
    ["stale", "changed", row.version + 1],
  );
  const again = await invoke<{ invalidatedIds: string[] }>("statement.recheck-source", change);
  assert.deepEqual(again.invalidatedIds, []);
  await assertInvalidInputs(invoke, edge.id);
  const missing = await invoke<{ invalidatedIds: string[] }>("statement.recheck-source", {
    sourceId: source,
    requestId: "missing",
    checks: [{ edgeId: edge.id, outcome: "missing", reason: "gone" }],
  });
  assert.deepEqual(missing.invalidatedIds, [row.id]);
  const gone = await invoke<Detail>("statement.get", { id: row.id });
  assert.deepEqual([gone.entity.freshness, gone.entity.availability], ["stale", "missing"]);
});
