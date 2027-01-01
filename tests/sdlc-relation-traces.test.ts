import { z } from "zod";
import { defineEntityTestOperation } from "../test-support/entity-test-operations.ts";
import { type GraphRow } from "../packages/contracts/graph/src/index.ts";
import { entityRegressionCalls, entityRegressionOps } from "../test-support/entity-regression-operations.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import assert from "node:assert/strict";
import { it } from "node:test";
import { graph, GRAPH_EVENTS } from "../packages/contracts/graph/src/index.ts";
import { operations, type OperationContext } from "../packages/contracts/operations/src/index.ts";
import { entityExtensions } from "../packages/entity-runtime/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createEntityDeployment, entityDeployment } from "../plugins/entity/deployment/src/index.ts";
import { createEntityRequirement, entityRequirement } from "../plugins/entity/requirement/src/index.ts";
import { createEntityTask, entityTask } from "../plugins/entity/task/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createMemoryGraph, createTestHost } from "./dev-workspace-graph.ts";

const entities = [
  { prefix: "deployment", token: entityDeployment, create: createEntityDeployment },
  { prefix: "requirement", token: entityRequirement, create: createEntityRequirement },
  { prefix: "task", token: entityTask, create: createEntityTask },
];
const resolveScope = (ctx: OperationContext) => ({
  graphId: ctx.workspaceId,
  subject: ctx.principal.id,
  revision: ctx.revision,
});

const schemaReply = (name: string) =>
  defineEntityTestOperation(name, z.object({ relations: z.object({ in: z.array(z.string()) }) }));

async function boot() {
  const host = createTestHost(
    "alice",
    "graph-rel-rules",
    entities.flatMap(({ prefix }) => [`${prefix}.read`, `${prefix}.write`]),
  );
  const providers = entities.map(({ prefix, token }) => ({ token, owner: prefix, prefix }));
  const plugins = entities.map(({ create }) => create({ resolveScope }));
  const kernel = createKernel({
    inspectExtensions: ({ name }) => (name.startsWith("entity.") ? entityExtensions : undefined),
    plugins: [
      createMemoryGraph().plugin,
      ...plugins,
      createOperations({ validator: createContractValidator(), host, providers }),
    ],
    grants: {
      "memory-graph": { read: [], provide: [{ ...graph, extensions: GRAPH_EVENTS }] },
      operations: { read: providers.map(({ token }) => token), provide: [operations] },
      ...Object.fromEntries(
        plugins.map((plugin) => [plugin.manifest.id, { read: [graph], provide: plugin.manifest.provides }]),
      ),
    },
  });
  await kernel.start();
  return { kernel, ...api(kernel) };
}

function api(kernel: ReturnType<typeof createKernel>) {
  let seq = 0;
  const requestId = () => `r-${String(++seq)}`;
  const call = entityRegressionCalls(kernel);
  const create = async (prefix: string, body: GraphRow) => {
    const res = await call(entityRegressionOps.writeEntity(`${prefix}.create`), {
      requestId: requestId(),
      ...body,
    });
    assert.equal(res.outcome, "committed");
    assert.ok(res.value);
    return res.value.entity.id;
  };
  const relation = (verb: "link" | "unlink") => (prefix: string, relationType: string, fromId: string, toId: string) =>
    call(entityRegressionOps.relation(`${prefix}.relation.${verb}`), {
      requestId: requestId(),
      relationType,
      fromId,
      toId,
    });
  return { call, create, link: relation("link"), unlink: relation("unlink") };
}

async function assertRequirementTrace(): Promise<void> {
  const env = await boot();
  try {
    const task = await env.create("task", { id: "tsk-trace", title: "Add export" });
    const requirement = await env.create("requirement", { identifier: "REQ-1", statement: "Support export" });
    const schema = await env.call(schemaReply("requirement.schema"), {});
    assert.ok(schema.relations.in.includes("implements"));
    const link = await env.link("task", "implements", task, requirement);
    assert.ok(link.value);
    const retry = await env.link("requirement", "implements", task, requirement);
    assert.equal(retry.value?.unchanged, true);
    const from = await env.call(entityRegressionOps.detail("task.get"), { id: task });
    const to = await env.call(entityRegressionOps.detail("requirement.get"), { id: requirement });
    assert.deepEqual(from.outgoing, [link.value.relation]);
    assert.deepEqual(to.incoming, [{ ...link.value.relation, label: "Add export" }]);
    assert.equal((await env.unlink("requirement", "implements", task, requirement)).value?.relation.active, false);
    assert.deepEqual((await env.call(entityRegressionOps.detail("task.get"), { id: task })).outgoing, []);
  } finally {
    await env.kernel.stop();
  }
}

async function assertDeploymentTrace(): Promise<void> {
  const env = await boot();
  const legacy = { releaseVersion: "1.2.3", commitSha: "a1b2c3", deployedAt: "2026-12-20T05:00:00.000Z" };
  try {
    const deployment = await env.create("deployment", legacy);
    const targets = [
      ["deploysRelease", "release"],
      ["deploysCommit", "commit"],
    ] as const;
    const scope = { graphId: "graph-rel-rules", subject: "alice", revision: "1" };
    const changes = targets.map(([, type]) => ({ kind: "node", value: { id: `${type}-1`, entityType: type } }));
    await env.kernel.use(graph, (api) => api.apply(scope, "seed-artifacts", changes, new AbortController().signal));
    for (const [relation, type] of targets) {
      const other = type === "release" ? "commit-1" : "release-1";
      const id = `${type}-1`;
      assert.equal((await env.link("deployment", relation, deployment, id)).outcome, "committed");
      await assert.rejects(() => env.link("deployment", relation, deployment, other), /Operation failed/);
      await assert.rejects(() => env.link("deployment", relation, id, deployment), /Operation failed/);
    }
    const detail = await env.call(entityRegressionOps.detail("deployment.get"), {
      id: deployment,
    });
    assert.deepEqual(detail.outgoing.map(({ toId }) => toId).sort(), ["commit-1", "release-1"]);
    const { releaseVersion, commitSha } = detail.entity;
    assert.deepEqual(
      { releaseVersion, commitSha },
      { releaseVersion: legacy.releaseVersion, commitSha: legacy.commitSha },
    );
  } finally {
    await env.kernel.stop();
  }
}

void it("reads the same implements edge from a task and its requirement", assertRequirementTrace);
void it("links deployments to typed release and commit targets without replacing legacy fields", assertDeploymentTrace);
