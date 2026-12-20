import assert from "node:assert/strict";
import { test } from "node:test";
import { graph } from "../packages/contracts/graph/src/index.ts";
import { operations, type OperationContext } from "../packages/contracts/operations/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createEntityMilestone, entityMilestone } from "../plugins/entity/milestone/src/index.ts";
import { createEntityRule, entityRule } from "../plugins/entity/rule/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createMemoryGraph, createTestHost } from "./dev-workspace-graph.ts";

const resolveScope = (context: OperationContext) => ({
  graphId: context.workspaceId,
  revision: context.revision,
  subject: context.principal.id,
});

async function bootMilestone() {
  const harness = createMemoryGraph();
  const defs = [
    ["milestone", entityMilestone, createEntityMilestone],
    ["rule", entityRule, createEntityRule],
  ] as const;
  const providers = defs.map(([prefix, token]) => ({ prefix, owner: prefix, token }));
  const host = createTestHost("owner", "madarch", ["milestone.read", "milestone.write", "rule.read", "rule.write"]);
  const kernel = createKernel({
    plugins: [
      harness.plugin,
      ...defs.map(([, , create]) => create({ resolveScope })),
      createOperations({ host, providers }),
    ],
    grants: {
      "memory-graph": { read: [], provide: [graph.name] },
      operations: { read: providers.map(({ token }) => token.name), provide: [operations.name] },
      "system.entity.milestone": { read: [graph.name], provide: [entityMilestone.name] },
      "system.entity.rule": { read: [graph.name], provide: [entityRule.name] },
    },
  });
  await kernel.start();
  const call = <T>(name: string, input: unknown) =>
    kernel.use(operations, (api) => api.invoke(name, input)) as Promise<T>;
  return { kernel, call };
}

type MsEnv = Awaited<ReturnType<typeof bootMilestone>>;

async function createLinkedMilestone(env: MsEnv): Promise<{ id: string; ruleId: string }> {
  const created = await env.call<{ value: { entity: { id: string } } }>("milestone.create", {
    requestId: "m-1",
    identifier: "MS-STAGE-2",
    name: "Stage 2",
    status: "active",
  });
  const rule = await env.call<{ value: { entity: { id: string } } }>("rule.create", {
    requestId: "r-1",
    identifier: "RULE-G3",
    statement: "Postgres driver only in plugins/storage/postgres",
    rationale: "ADR-0007",
    status: "active",
  });
  const [id, ruleId] = [created.value.entity.id, rule.value.entity.id];
  await env.call("rule.relation.link", { requestId: "l-1", relationType: "partOf", fromId: ruleId, toId: id });
  return { id, ruleId };
}

async function verifyRenameAndUpsert(env: MsEnv, id: string, ruleId: string): Promise<void> {
  await env.call("milestone.update", { requestId: "m-2", id, patch: { name: "Этап 2" } });
  await assert.rejects(() => env.call("milestone.update", { requestId: "m-bad", id, patch: { identifier: "MS-X" } }));
  await assert.rejects(() => env.call("milestone.update", { requestId: "m-empty", id, patch: { name: "   " } }));
  const resolved = await env.call<{ entity: { id: string; title: string; name: string; identifier: string } }>(
    "milestone.resolve",
    { identifier: "MS-STAGE-2" },
  );
  assert.deepEqual(
    [resolved.entity.id, resolved.entity.identifier, resolved.entity.name, resolved.entity.title],
    [id, "MS-STAGE-2", "Этап 2", "Этап 2"],
  );
  const view = await env.call<{ incoming: { fromId: string; relationType: string }[] }>("milestone.get", { id });
  assert.deepEqual(
    view.incoming.map((e) => [e.relationType, e.fromId]),
    [["partOf", ruleId]],
  );
  await env.call("milestone.upsert", { requestId: "m-3", identifier: "MS-STAGE-2", name: "Stage 2 (EN)" });
  const list = await env.call<{ total: number; items: { id: string; name: string }[] }>("milestone.list", {});
  assert.equal(list.total, 1);
  assert.deepEqual([list.items[0]?.id, list.items[0]?.name], [id, "Stage 2 (EN)"]);
}

void test("milestone separates immutable identifier key from mutable display name", async () => {
  const env = await bootMilestone();
  try {
    const schema = await env.call<{ key: string[]; titleField: string; fields: string[] }>("milestone.schema", {});
    assert.deepEqual(schema.key, ["identifier"]);
    assert.equal(schema.titleField, "name");
    assert.ok(schema.fields.includes("identifier") && schema.fields.includes("name"));
    await assert.rejects(() => env.call("milestone.create", { requestId: "m-no-id", name: "No key" }));
    const { id, ruleId } = await createLinkedMilestone(env);
    await verifyRenameAndUpsert(env, id, ruleId);
  } finally {
    await env.kernel.stop();
  }
});

void test("legacy milestone without identifier can rename without changing id", async () => {
  const env = await bootMilestone();
  try {
    const legacyId = "milestone-legacy-id";
    await env.kernel.use(graph, (g) =>
      g.apply(
        { graphId: "madarch", subject: "owner", revision: "1" },
        "seed-legacy",
        [
          {
            kind: "node",
            value: { id: legacyId, entityType: "milestone", name: "Old Name", title: "Old Name", version: 1 },
          },
        ],
        new AbortController().signal,
      ),
    );
    await env.call("milestone.update", { requestId: "rename-legacy", id: legacyId, patch: { name: "New Name" } });
    const view = await env.call<{ entity: { id: string; name: string; title: string } }>("milestone.get", {
      id: legacyId,
    });
    assert.deepEqual([view.entity.id, view.entity.name, view.entity.title], [legacyId, "New Name", "New Name"]);
    const list = await env.call<{ total: number }>("milestone.list", {});
    assert.equal(list.total, 1);
  } finally {
    await env.kernel.stop();
  }
});
