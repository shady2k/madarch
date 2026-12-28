import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { graph, type Graph } from "../packages/contracts/graph/src/index.ts";
import { operations, type OperationContext, type Operations } from "../packages/contracts/operations/src/index.ts";
import { entityExtensions, safeApply } from "../packages/entity-runtime/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";
import { createGraphOperations, graphOperations } from "../plugins/data/graph-operations/src/index.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { createEntityUseCase, entityUseCase } from "../plugins/entity/use-case/src/index.ts";
import { agentGuide } from "../plugins/interface/cli/src/guide.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";
import { createTestHost } from "./dev-workspace-graph.ts";

const scope = { graphId: "ws-alx-5677", subject: "local", revision: "1" };
const signal = () => new AbortController().signal;
const resolveScope = (context: OperationContext) => ({
  graphId: context.workspaceId,
  subject: context.principal.id,
  revision: context.revision,
  ...(context.audit && { audit: context.audit }),
});
const makeKernel = (plugins: readonly Plugin[]) =>
  createKernel({
    plugins: [...plugins],
    grants: Object.fromEntries(
      plugins.map(({ manifest }) => [manifest.id, { read: manifest.requires, provide: manifest.provides }]),
    ),
    inspectExtensions: ({ name }) => (name.startsWith("entity.") ? entityExtensions : undefined),
  });

async function assertRevokedRecreate(g: Graph) {
  const created = await safeApply(
    g,
    scope,
    "create-uc-001",
    [{ kind: "node", value: { id: "UC-001", entityType: "use-case", version: 1, title: "First" } }],
    signal(),
  );
  assert.equal(created.outcome, "committed");
  const revoked = await safeApply(
    g,
    scope,
    "revoke-uc-001",
    [{ kind: "revoke", value: { id: "node:UC-001", revokedAt: "2026-01-01T00:00:00.000Z" } }],
    signal(),
  );
  assert.equal(revoked.outcome, "committed");
  const recreated = await safeApply(
    g,
    scope,
    "recreate-uc-001",
    [{ kind: "node", value: { id: "UC-001", entityType: "use-case", version: 1, title: "Second" } }],
    signal(),
  );
  assert.equal(recreated.outcome, "rolled_back");
  assert.equal(recreated.reason, "revoked_node");
  const gap = recreated.gaps?.[0];
  assert.ok(gap);
  assert.equal(gap.code, "revoked_node");
  assert.equal(gap.entityId, "node:UC-001");
  assert.match(gap.fix, /new ID/i);
}

async function assertEdgeBlocked(g: Graph) {
  const res = await safeApply(
    g,
    scope,
    "bad-edge",
    [
      { kind: "node", value: { id: "A", entityType: "use-case", version: 1 } },
      { kind: "node", value: { id: "B", entityType: "use-case", version: 1 } },
      { kind: "edge", value: { id: "e1", fromId: "A", toId: "B", relationType: "forbidden", active: true } },
    ],
    signal(),
  );
  assert.equal(res.outcome, "rolled_back");
  assert.equal(res.reason, "edge_blocked");
  const gap = res.gaps?.[0];
  assert.ok(gap);
  assert.equal(gap.code, "edge_blocked");
  assert.equal(gap.entityId, "edge:e1");
  assert.match(gap.fix, /forbidden/);
}

type GapView = { code: string; entityId: string; fix: string };
type SingleView = { outcome: string; gaps?: GapView[] };
type BatchView = { outcome: string; failure?: { index: number; operation: string; code: string; gaps?: GapView[] } };

async function assertClientRefusals(ops: Operations, revision: string, via: "cli" | "mcp") {
  const client = ops.forClient?.({
    grantId: `grant-${via}`,
    via,
    principalId: "owner",
    workspaceId: scope.graphId,
    revision,
    actions: ["read", "create", "update"],
    types: ["*"],
    live: () => true,
  });
  assert.ok(client);
  const input = {
    requestId: `single-${via}`,
    ownerId: "sys-1",
    identifier: `UC-${via.toUpperCase()}`,
    name: "Unbacked use case",
    goal: "Check rollback diagnostics",
    participants: '[{"id":"p1","label":"User"}]',
  };
  const single = (await client.invoke("use-case.create", input)) as SingleView;
  assert.equal(single.outcome, "rolled_back");
  assert.equal(single.gaps?.[0]?.code, "unverified_evidence");
  assert.match(single.gaps[0].fix, /graph\.apply-evidence/);
  const batch = (await client.invoke("graph.apply-evidence", {
    writes: [
      { operation: "use-case.create", input: { ...input, requestId: `batch-${via}`, identifier: `UC-B-${via}` } },
    ],
  })) as BatchView;
  assert.equal(batch.outcome, "rolled_back");
  assert.ok(batch.failure);
  assert.equal(batch.failure.index, 0);
  assert.equal(batch.failure.operation, "use-case.create");
  assert.equal(batch.failure.code, "rolled_back");
  const bGap = batch.failure.gaps?.[0];
  assert.ok(bGap);
  assert.equal(bGap.code, "unverified_evidence");
  assert.match(bGap.fix, /graph\.apply-evidence/);
}

async function runClientKernel() {
  const host = createTestHost("owner", scope.graphId, ["graph.read", "graph.write", "use-case.read", "use-case.write"]);
  const sysItem = {
    id: "node:sys-1",
    validFrom: "2026-01-01T00:00:00.000Z",
    fact: { kind: "node", ownerCreated: true, value: { id: "sys-1", entityType: "software-system", version: 1 } },
  };
  const k = makeKernel([
    createMemoryGraphStorage({ graphId: scope.graphId, items: [sysItem] }),
    createGraph(() => true),
    createGraphOperations({
      resolveScope,
      onAccessChange: host.subscribe,
      atomicWrites: true,
      ownerPrefixes: ["use-case"],
    }),
    createEntityUseCase({ resolveScope }),
    createOperations({
      host,
      validator: createContractValidator(),
      providers: [
        { prefix: "graph", token: graphOperations, owner: "graph-operations" },
        { prefix: "use-case", token: entityUseCase, owner: "use-case" },
      ],
    }),
  ]);
  await k.start();
  try {
    await k.use(operations, async (ops) => {
      for (const via of ["cli", "mcp"] as const) await assertClientRefusals(ops, host.current().revision, via);
    });
  } finally {
    await k.stop();
  }
}

void describe("ALX-5677 rollback diagnostics and agent-guide", () => {
  void it("documents graph.apply-evidence, step order, statement reuse, and example in agent-guide", () => {
    assert.match(agentGuide, /graph\.apply-evidence/);
    assert.match(agentGuide, /statement\s*->\s*grounded-in\s*->\s*entities\/relations/);
    assert.match(agentGuide, /reuse an already confirmed statement/i);
    assert.match(agentGuide, /madarch invoke graph\.apply-evidence/);
  });

  void it("returns typed revoked_node reason and gap when recreating a revoked node", async () => {
    const k = makeKernel([createMemoryGraphStorage({ graphId: scope.graphId, items: [] }), createGraph(() => true)]);
    await k.start();
    try {
      await k.use(graph, assertRevokedRecreate);
    } finally {
      await k.stop();
    }
  });

  void it("returns typed edge_blocked reason and gap when edge policy rejects a relation", async () => {
    const k = makeKernel([
      createMemoryGraphStorage({ graphId: scope.graphId, items: [] }),
      createGraph((type) => type !== "forbidden"),
    ]);
    await k.start();
    try {
      await k.use(graph, assertEdgeBlocked);
    } finally {
      await k.stop();
    }
  });

  void it("exposes gaps for single refusal and failure.index/operation for graph.apply-evidence", runClientKernel);
});
