import type { GraphRow } from "../packages/contracts/graph/src/index.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { graph } from "../packages/contracts/graph/src/index.ts";
import { operations, type OperationContext } from "../packages/contracts/operations/src/index.ts";
import { entityId } from "../packages/entity-runtime/src/identity.ts";
import { entityExtensions } from "../packages/entity-runtime/src/index.ts";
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
  const plugins = defs.map(([, , create]) => create({ resolveScope }));
  const kernel = createKernel({
    inspectExtensions: ({ name }) => (name.startsWith("entity.") ? entityExtensions : undefined),
    plugins: [harness.plugin, ...plugins, createOperations({ validator: createContractValidator(), host, providers })],
    grants: {
      "memory-graph": { read: [], provide: [graph] },
      operations: { read: providers.map(({ token }) => token), provide: [operations] },
      ...Object.fromEntries(
        plugins.map((plugin) => [plugin.manifest.id, { read: [graph], provide: plugin.manifest.provides }]),
      ),
    },
  });
  await kernel.start();
  const call = <T>(name: string, input: GraphRow) =>
    kernel.use(operations, (api) => api.invoke(name, input)) as Promise<T>;
  return { kernel, call };
}

type MsEnv = Awaited<ReturnType<typeof bootMilestone>>;
type EdgeRow = { fromId: string; relationType: string };
type MsView = { entity: { id: string; title: string; name: string; identifier?: string }; incoming: EdgeRow[] };
const relPairs = (view: MsView) => view.incoming.map((e) => [e.relationType, e.fromId]);

async function linkRule(env: MsEnv, key: string, targetId: string): Promise<string> {
  const rule = await env.call<{ value: { entity: { id: string } } }>("rule.create", {
    requestId: `rule-${key}`,
    identifier: key,
    statement: "Postgres driver only in plugins/storage/postgres",
    rationale: "ADR-0007",
    status: "active",
  });
  const ruleId = rule.value.entity.id;
  await env.call("rule.relation.link", {
    requestId: `link-${key}`,
    relationType: "partOf",
    fromId: ruleId,
    toId: targetId,
  });
  return ruleId;
}

async function seedLegacy(env: MsEnv, name: string, ruleKey: string) {
  const legacyId = await entityId("milestone", [name, null]);
  await env.kernel.use(graph, (g) =>
    g.apply(
      { graphId: "madarch", subject: "owner", revision: "1" },
      `seed-${ruleKey}`,
      [{ kind: "node", value: { id: legacyId, entityType: "milestone", name, title: name, version: 1 } }],
      new AbortController().signal,
    ),
  );
  return { legacyId, ruleId: await linkRule(env, ruleKey, legacyId) };
}

async function verifyRenameAndUpsert(env: MsEnv, id: string, ruleId: string): Promise<void> {
  await env.call("milestone.update", { requestId: "m-2", id, patch: { name: "Этап 2" } });
  await assert.rejects(() => env.call("milestone.update", { requestId: "m-bad", id, patch: { identifier: "MS-X" } }));
  await assert.rejects(() => env.call("milestone.update", { requestId: "m-empty", id, patch: { name: "   " } }));
  const res = await env.call<MsView>("milestone.resolve", { identifier: "MS-STAGE-2" });
  assert.deepEqual(
    [res.entity.id, res.entity.identifier, res.entity.name, res.entity.title],
    [id, "MS-STAGE-2", "Этап 2", "Этап 2"],
  );
  assert.deepEqual(relPairs(await env.call<MsView>("milestone.get", { id })), [["partOf", ruleId]]);
  await env.call("milestone.upsert", { requestId: "m-3", identifier: "MS-STAGE-2", name: "Stage 2 (EN)" });
  const list = await env.call<{ total: number; items: { id: string; identifier: string; name: string }[] }>(
    "milestone.list",
    {},
  );
  const archived = await env.call<typeof list>("milestone.list", { where: { status: "archived" } });
  assert.equal(archived.total, 0);
  await env.call("milestone.update", { requestId: "m-active", id, patch: { status: "active" } });
  assert.equal((await env.call<typeof list>("milestone.list", { where: { status: "active" } })).items[0]?.id, id);
  await assert.rejects(() => env.call("milestone.list", { where: { arbitrary: "active" } }), /Invalid input/);
  assert.equal(list.total, 1);
  assert.deepEqual(
    [list.items[0]?.id, list.items[0]?.identifier, list.items[0]?.name],
    [id, "MS-STAGE-2", "Stage 2 (EN)"],
  );
}

async function verifyBoundLegacy(env: MsEnv, legacyId: string, ruleId: string): Promise<void> {
  await env.call("milestone.update", {
    requestId: "bind-id",
    id: legacyId,
    patch: { identifier: "MS-STAGE-2", name: "Stage 2 (bound)" },
  });
  assert.equal((await env.call<MsView>("milestone.get", { id: legacyId })).entity.name, "Stage 2 (bound)");
  await assert.rejects(() =>
    env.call("milestone.update", { requestId: "rebind", id: legacyId, patch: { identifier: "MS-OTHER" } }),
  );
  const byId = await env.call<MsView>("milestone.resolve", { identifier: "MS-STAGE-2" });
  const byOld = await env.call<MsView>("milestone.resolve", { name: "Stage 2" });
  assert.deepEqual([byId.entity.id, byId.entity.identifier, byOld.entity.id], [legacyId, "MS-STAGE-2", legacyId]);
  await env.call("milestone.upsert", { requestId: "up-leg", identifier: "MS-STAGE-2", name: "Stage 2 (EN)" });
  await assert.rejects(() =>
    env.call("milestone.create", { requestId: "dup", identifier: "MS-STAGE-2", name: "Duplicate" }),
  );
  const list = await env.call<{ total: number; items: { id: string; identifier: string; name: string }[] }>(
    "milestone.list",
    {},
  );
  assert.equal(list.total, 1);
  assert.deepEqual(
    [list.items[0]?.id, list.items[0]?.identifier, list.items[0]?.name],
    [legacyId, "MS-STAGE-2", "Stage 2 (EN)"],
  );
  assert.deepEqual(relPairs(await env.call<MsView>("milestone.get", { id: legacyId })), [["partOf", ruleId]]);
}

void test("milestone separates immutable identifier key from mutable display name", async () => {
  const env = await bootMilestone();
  try {
    const schema = await env.call<{ key: string[]; legacyKey: string[]; titleField: string; fields: string[] }>(
      "milestone.schema",
      {},
    );
    assert.deepEqual([schema.key, schema.legacyKey, schema.titleField], [["identifier"], ["name"], "name"]);
    assert.ok(schema.fields.includes("identifier") && schema.fields.includes("name"));
    const created = await env.call<{ value: { entity: { id: string } } }>("milestone.create", {
      requestId: "m-1",
      identifier: "MS-STAGE-2",
      name: "Stage 2",
      status: "active",
    });
    const ruleId = await linkRule(env, "RULE-G3", created.value.entity.id);
    await verifyRenameAndUpsert(env, created.value.entity.id, ruleId);
  } finally {
    await env.kernel.stop();
  }
});

void test("legacy milestone resolves by old name, binds identifier, and keeps edges on upsert", async () => {
  const env = await bootMilestone();
  try {
    const { legacyId, ruleId } = await seedLegacy(env, "Stage 2", "RULE-LEG-1");
    assert.equal((await env.call<MsView>("milestone.resolve", { name: "Stage 2" })).entity.id, legacyId);
    assert.equal(await env.call("milestone.resolve", { identifier: "MS-STAGE-2" }), null);
    await assert.rejects(() =>
      env.call("milestone.upsert", { requestId: "up-early", identifier: "MS-STAGE-2", name: "Stage 2" }),
    );
    assert.equal((await env.call<{ total: number }>("milestone.list", {})).total, 1);
    await env.call("milestone.update", { requestId: "rename-early", id: legacyId, patch: { name: "Этап 2" } });
    await verifyBoundLegacy(env, legacyId, ruleId);
  } finally {
    await env.kernel.stop();
  }
});

void test("legacy milestone named MS-1 does not collide with new identifier MS-1", async () => {
  const env = await bootMilestone();
  try {
    const { legacyId, ruleId } = await seedLegacy(env, "MS-1", "RULE-COL-1");
    const created = await env.call<{ value: { entity: { id: string } } }>("milestone.create", {
      requestId: "new-ms1",
      identifier: "MS-1",
      name: "Different Milestone",
      status: "active",
    });
    const newId = created.value.entity.id;
    assert.notEqual(newId, legacyId);
    await env.call("milestone.upsert", { requestId: "up-ms1", identifier: "MS-1", name: "Different Milestone v2" });
    assert.equal((await env.call<{ total: number }>("milestone.list", {})).total, 2);
    const byOld = await env.call<MsView>("milestone.resolve", { name: "MS-1" });
    const byNew = await env.call<MsView>("milestone.resolve", { identifier: "MS-1" });
    assert.deepEqual([byOld.entity.id, byOld.entity.name], [legacyId, "MS-1"]);
    assert.deepEqual([byNew.entity.id, byNew.entity.name], [newId, "Different Milestone v2"]);
    assert.deepEqual(relPairs(await env.call<MsView>("milestone.get", { id: legacyId })), [["partOf", ruleId]]);
    assert.equal((await env.call<MsView>("milestone.get", { id: newId })).incoming.length, 0);
    await assert.rejects(() =>
      env.call("milestone.update", { requestId: "clash", id: legacyId, patch: { identifier: "MS-1" } }),
    );
    await assert.rejects(() =>
      env.call("milestone.upsert", { requestId: "hijack", identifier: "MS-OTHER", name: "MS-1" }),
    );
    await env.call("milestone.update", { requestId: "bind-old", id: legacyId, patch: { identifier: "MS-LEGACY-1" } });
    assert.equal((await env.call<MsView>("milestone.resolve", { identifier: "MS-LEGACY-1" })).entity.id, legacyId);
  } finally {
    await env.kernel.stop();
  }
});

void test("agent upsert retains an existing deterministic milestone", async () => {
  const env = await bootMilestone();
  try {
    const fields = { identifier: "MS-FILL", name: "Source milestone", status: "draft" };
    await env.call("milestone.create", { ...fields, requestId: "source", fillMode: "deterministic" });
    const before = await env.call<MsView>("milestone.resolve", { identifier: fields.identifier });
    const result = await env.call<{ outcome: string; value: { unchanged: boolean } }>("milestone.upsert", {
      ...fields,
      requestId: "agent",
      name: "Agent rewrite",
      fillMode: "agent",
    });
    assert.equal(result.outcome, "committed");
    assert.equal(result.value.unchanged, true);
    assert.deepEqual(await env.call("milestone.resolve", { identifier: fields.identifier }), before);
  } finally {
    await env.kernel.stop();
  }
});
