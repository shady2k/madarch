import { entityDetailWithEdgesReply } from "../test-support/entity-test-operations.ts";
import type { EntityCall } from "../test-support/entity-test-operations.ts";
import { entityRegressionCalls, entityRegressionOps } from "../test-support/entity-regression-operations.ts";
import assert from "node:assert/strict";
import { it } from "node:test";
import { graph, GRAPH_EVENTS } from "../packages/contracts/graph/src/index.ts";
import { operations, type OperationContext } from "../packages/contracts/operations/src/index.ts";
import { enrichEdgeLabel, entityExtensions, type Edge } from "../packages/entity-runtime/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createEntityFile, entityFile } from "../plugins/entity/file/src/index.ts";
import { createEntityRepository, entityRepository } from "../plugins/entity/repository/src/index.ts";
import { createEntitySymbol, entitySymbol } from "../plugins/entity/symbol/src/index.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createMemoryGraph, createTestHost } from "./dev-workspace-graph.ts";

const resolveScope = (ctx: OperationContext) => ({
  graphId: ctx.workspaceId,
  subject: ctx.principal.id,
  revision: ctx.revision,
});

void it("enrichEdgeLabel uses title, falls back to name, and preserves explicit label", () => {
  const base: Edge = { id: "e1", relationType: "grounded-in", fromId: "a", toId: "b", active: true };
  assert.equal(enrichEdgeLabel(base, { id: "b", title: "SourceStep", name: "other" })["label"], "SourceStep");
  assert.equal(enrichEdgeLabel(base, { id: "b", title: "  ", name: "fallback-name" })["label"], "fallback-name");
  assert.equal(enrichEdgeLabel({ ...base, label: "explicit" }, { id: "b", title: "SourceStep" })["label"], "explicit");
  assert.equal(enrichEdgeLabel(base, undefined), base);
  assert.equal(enrichEdgeLabel(base, { id: "b" }), base);
});

async function bootSymbolFile() {
  const opts = { resolveScope };
  const host = createTestHost("alice", "rel-labels", [
    "repository.read",
    "repository.write",
    "symbol.read",
    "symbol.write",
    "file.read",
    "file.write",
  ]);
  const entities = [createEntityRepository(opts), createEntitySymbol(opts), createEntityFile(opts)];
  const providers = [entityRepository, entitySymbol, entityFile].map((token) => ({
    token,
    owner: token.name.slice(7),
    prefix: token.name.slice(7),
  }));
  const kernel = createKernel({
    inspectExtensions: ({ name }) => (name.startsWith("entity.") ? entityExtensions : undefined),
    plugins: [
      createMemoryGraph().plugin,
      ...entities,
      createOperations({ host, providers, validator: createContractValidator() }),
    ],
    grants: {
      "memory-graph": { read: [], provide: [{ ...graph, extensions: GRAPH_EVENTS }] },
      ...Object.fromEntries(
        entities.map((plugin) => [plugin.manifest.id, { read: [graph], provide: plugin.manifest.provides }]),
      ),
      operations: { read: providers.map(({ token }) => token), provide: [operations] },
    },
  });
  await kernel.start();
  const call = entityRegressionCalls(kernel);
  return { kernel, call };
}

async function seedSymbolFile(call: EntityCall) {
  const repo = await call(entityRegressionOps.create("repository.create"), {
    name: "madarch",
    requestId: "r-repo",
  });
  const file = await call(entityRegressionOps.create("file.create"), {
    path: "src/source-step.ts",
    ownerId: repo.value.entity.id,
    requestId: "r-file",
  });
  const sym = await call(entityRegressionOps.create("symbol.create"), {
    name: "SourceStep",
    ownerId: file.value.entity.id,
    requestId: "r-sym",
  });
  return { fileId: file.value.entity.id, symId: sym.value.entity.id };
}

async function getSymbolAs(kernel: ReturnType<typeof createKernel>, symId: string, types: readonly string[]) {
  return kernel.use(entitySymbol, async (provider) => {
    const getOp = provider.operations.find((op) => op.name === entityRegressionOps.detail("symbol.get").name);
    assert.ok(getOp);
    const ctx = {
      principal: { id: "alice", types },
      workspaceId: "rel-labels",
      revision: "r1",
      opaque: undefined,
      signal: new AbortController().signal,
    };
    return entityDetailWithEdgesReply.parse(await getOp.handler({ id: symId }, ctx));
  });
}

void it("entity-runtime get enriches outgoing and incoming edges with peer titles and respects principal types", async () => {
  const { kernel, call } = await bootSymbolFile();
  try {
    const { fileId, symId } = await seedSymbolFile(call);
    assert.equal(
      (await call(entityRegressionOps.detail("symbol.get"), { id: symId })).outgoing[0]?.label,
      "src/source-step.ts",
    );
    assert.equal((await call(entityRegressionOps.detail("file.get"), { id: fileId })).incoming[0]?.label, "SourceStep");
    assert.deepEqual((await getSymbolAs(kernel, symId, ["symbol"])).outgoing, []);
  } finally {
    await kernel.stop();
  }
});

void it("entity-runtime get reuses nodes loaded by principal type filtering instead of re-reading peers", async () => {
  const { kernel, call } = await bootSymbolFile();
  try {
    const { fileId, symId } = await seedSymbolFile(call);
    const { detail, peerReads } = await kernel.use(graph, async (g) => {
      const origRead = g.read.bind(g);
      let count = 0;
      g.read = async (scope, query, signal) => {
        if (query.ids?.includes(`node:${fileId}`)) count++;
        return origRead(scope, query, signal);
      };
      try {
        return { detail: await getSymbolAs(kernel, symId, ["symbol", "file"]), peerReads: count };
      } finally {
        g.read = origRead;
      }
    });
    assert.equal(detail.outgoing[0]?.label, "src/source-step.ts");
    assert.equal(peerReads, 1);
  } finally {
    await kernel.stop();
  }
});
