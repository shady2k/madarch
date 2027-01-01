import { z } from "zod";
import {
  statementKernelCalls,
  statementOperations as statements,
  type StatementInput,
} from "../test-support/statement-operations.ts";
import assert from "node:assert/strict";
import { it } from "node:test";
import type { OperationContext } from "../packages/contracts/operations/src/index.ts";
import { graph, GRAPH_EVENTS, graphRow, graphStorage } from "../packages/contracts/graph/src/index.ts";
import { defineOperation, operations } from "../packages/contracts/operations/src/index.ts";
import { entityExtensions } from "../packages/entity-runtime/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { createEntityFile, entityFile } from "../plugins/entity/file/src/index.ts";
import { createEntityStatement, entityStatement } from "../plugins/entity/statement/src/index.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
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
const detailReply = graphRow.and(
  z.object({
    entity: graphRow,
    outgoing: graphRow
      .and(
        z.object({
          id: z.string(),
          version: z.number(),
          evidence: graphRow,
        }),
      )
      .array(),
  }),
);
const recheckReply = graphRow.and(
  z.object({
    refreshedEdgeIds: z.array(z.string()),
    invalidatedIds: z.array(z.string()),
  }),
);
const recheck = defineOperation<StatementInput, z.infer<typeof recheckReply>>("statement.recheck-source", (raw) =>
  recheckReply.parse(raw),
);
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
  const registry = createOperations({ host, providers, validator: createContractValidator() });
  const plugins = [createEntityStatement(opts), createEntityFile(opts)];
  const kernel = createKernel({
    inspectExtensions: ({ name }) => (name.startsWith("entity.") ? entityExtensions : undefined),
    plugins: [sourceStorage(workspace), createGraph(), ...plugins, registry],
    grants: {
      "graph-storage-memory": { read: [], provide: [graphStorage] },
      "system.graph": { read: [graphStorage], provide: [{ ...graph, extensions: GRAPH_EVENTS }] },
      ...Object.fromEntries(
        plugins.map((plugin) => [plugin.manifest.id, { read: [graph], provide: plugin.manifest.provides }]),
      ),
      operations: { read: providers.map(({ token }) => token), provide: [operations] },
    },
  });
  await kernel.start();
  const invoke = statementKernelCalls((run) => kernel.use(operations, run));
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
async function readDetail(invoke: Fixture["invoke"], id: string) {
  return detailReply.parse(await invoke(statements.get, { id }));
}

async function setup(invoke: Fixture["invoke"]) {
  const row = (await invoke(statements.upsert, { ...draft("a"), requestId: "create" })).value.entity;
  await invoke(statements.link, {
    fromId: row.id,
    toId: source,
    relationType: "grounded-in",
    evidence,
    note: "private-note",
    requestId: "link",
  });
  const detail = await readDetail(invoke, row.id);
  const edge = detail.outgoing[0];
  assert.ok(edge);
  return { row, edge };
}
void test("recheck records a commit-only change without making the statement stale", async ({ invoke }) => {
  const { row, edge } = await setup(invoke);
  const commit = "b".repeat(40);
  const first = await invoke(recheck, {
    sourceId: source,
    requestId: "refresh",
    commitSha: commit,
    checks: [{ edgeId: edge.id, outcome: "unchanged", digest: evidence.digest }],
  });
  assert.deepEqual(first, {
    outcome: "committed",
    checked: 1,
    refreshedEdgeIds: [edge.id],
    invalidatedIds: [],
  });
  const after = await readDetail(invoke, row.id);
  assert.equal(after.entity.version, row.version);
  assert.equal(after.entity.freshness, "fresh");
  assert.equal(after.outgoing[0]?.evidence.commitSha, commit);
  const again = await invoke(recheck, {
    sourceId: source,
    requestId: "refresh-again",
    commitSha: commit,
    checks: [{ edgeId: edge.id, outcome: "unchanged", digest: evidence.digest }],
  });
  assert.deepEqual(again.refreshedEdgeIds, []);
});
async function assertInvalidInputs(invoke: Fixture["invoke"], edgeId: string) {
  await assert.rejects(invoke(recheck, { sourceId: source, requestId: "bad", checks: [{ outcome: "changed" }] }), {
    code: "statement_recheck_invalid",
  });
  await assert.rejects(
    invoke(recheck, {
      sourceId: source,
      requestId: "bad-edge",
      checks: [{ edgeId: "missing-edge", outcome: "unchanged" }],
    }),
    { code: "statement_grounded_evidence_unknown" },
  );
  await assert.rejects(
    invoke(recheck, {
      sourceId: source,
      requestId: "unknown",
      extra: true,
      checks: [{ edgeId, outcome: "unchanged" }],
    }),
    /invalid input/i,
  );
}

void test("recheck removes an explicit null digest once", async ({ invoke }) => {
  const { row, edge } = await setup(invoke);
  const input = {
    sourceId: source,
    requestId: "drop-digest",
    checks: [{ edgeId: edge.id, outcome: "unchanged", digest: null }],
  };
  const first = await invoke(recheck, input);
  assert.deepEqual(first.refreshedEdgeIds, [edge.id]);
  const after = await readDetail(invoke, row.id);
  const afterEdge = after.outgoing[0];
  assert.ok(afterEdge);
  assert.equal(afterEdge.version, edge.version + 1);
  assert.equal(Object.hasOwn(afterEdge.evidence, "digest"), false);
  const again = await invoke(recheck, {
    ...input,
    requestId: "drop-digest-again",
  });
  assert.deepEqual(again.refreshedEdgeIds, []);
  const final = await readDetail(invoke, row.id);
  assert.equal(final.outgoing[0]?.version, edge.version + 1);
});
void test("recheck invalidates a statement when its fragment changes and validates checks", async ({ invoke }) => {
  const { row, edge } = await setup(invoke);
  const change = {
    sourceId: source,
    requestId: "changed",
    commitSha: "c".repeat(40),
    checks: [{ edgeId: edge.id, outcome: "changed", reason: "Updated fragment" }],
  };
  const result = await invoke(recheck, change);
  assert.deepEqual(result.invalidatedIds, [row.id]);
  const after = await readDetail(invoke, row.id);
  assert.deepEqual(
    [after.entity.freshness, after.entity.availability, after.entity.version],
    ["stale", "changed", row.version + 1],
  );
  const again = await invoke(recheck, change);
  assert.deepEqual(again.invalidatedIds, []);
  await assertInvalidInputs(invoke, edge.id);
  const missing = await invoke(recheck, {
    sourceId: source,
    requestId: "missing",
    checks: [{ edgeId: edge.id, outcome: "missing", reason: "gone" }],
  });
  assert.deepEqual(missing.invalidatedIds, [row.id]);
  const gone = await readDetail(invoke, row.id);
  assert.deepEqual([gone.entity.freshness, gone.entity.availability], ["stale", "missing"]);
});
