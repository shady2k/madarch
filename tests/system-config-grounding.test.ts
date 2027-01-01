import assert from "node:assert/strict";
import { test } from "bun:test";
import { graph, graphStorage, GRAPH_EVENTS, type Scope } from "../packages/contracts/graph/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";

function makeScope(overrides: Partial<NonNullable<Scope["audit"]>> = {}): Scope {
  return {
    graphId: "ws-sys",
    revision: "1",
    subject: "local",
    audit: {
      actor: { kind: "system", id: "local", name: "Local owner" },
      via: "system",
      effectivePrincipal: { id: "local", revision: "1", scope: { permissions: ["data-query.write"] } },
      ...overrides,
    },
  };
}

function queryNode(id: string) {
  return {
    kind: "node" as const,
    value: {
      id,
      entityType: "data-query",
      slug: "workspace:requirement",
      title: "Requirements",
      sourceOperation: "requirement.list",
      sourceKind: "doc.requirement",
      version: 1,
    },
  };
}

async function bootGraph() {
  const kernel = createKernel({
    plugins: [
      createMemoryGraphStorage(),
      createGraph(undefined, (node) => ({
        systemConfig: node["entityType"] === "data-query",
        groundingBlocks: [{ field: "description", kind: "field" }],
        referenceFields: [],
        requiredReferenceFields: [],
        requiredRelations: [],
        registeredTarget: () => true,
        published: true,
      })),
    ],
    grants: {
      "graph-storage-memory": { read: [], provide: [graphStorage] },
      "system.graph": { read: [graphStorage], provide: [{ ...graph, extensions: GRAPH_EVENTS }] },
    },
  });
  await kernel.start();
  return kernel;
}

test("systemConfig node with groundingBlocks commits under internal system scope and rejects external automated or non-systemConfig writes", async () => {
  const kernel = await bootGraph();
  const signal = new AbortController().signal;
  try {
    const internal = await kernel.use(graph, (api) =>
      api.apply(makeScope(), "r-internal", [queryNode("data-query-sys")], signal),
    );
    assert.equal(internal.outcome, "committed");

    const cliScope = makeScope({ via: "cli" });
    const cli = await kernel.use(graph, (api) => api.apply(cliScope, "r-cli", [queryNode("data-query-cli")], signal));
    assert.equal(cli.outcome, "rolled_back");
    assert.equal(cli.gaps?.[0]?.code, "unverified_evidence");

    const delegatedScope = makeScope({ runId: "run-1" });
    const delegated = await kernel.use(graph, (api) =>
      api.apply(delegatedScope, "r-delegated", [queryNode("data-query-delegated")], signal),
    );
    assert.equal(delegated.outcome, "rolled_back");
    assert.equal(delegated.gaps?.[0]?.code, "unverified_evidence");

    const regular = await kernel.use(graph, (api) =>
      api.apply(
        makeScope(),
        "r-regular",
        [{ kind: "node", value: { id: "req-1", entityType: "requirement", title: "FR-1", version: 1 } }],
        signal,
      ),
    );
    assert.equal(regular.outcome, "rolled_back");
    assert.equal(regular.gaps?.[0]?.code, "unverified_evidence");
  } finally {
    await kernel.stop();
  }
});
