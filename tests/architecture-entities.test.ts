import {
  defineEntityTestOperation,
  entityDetailWithEdgesReply,
  entityTestOperations,
  type EntityCall,
} from "../test-support/entity-test-operations.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import assert from "node:assert/strict";
import { it } from "node:test";
import { presetPluginIds } from "../apps/madarch/src/entities.ts";
import { readHost } from "../apps/madarch/src/host.ts";
import { graph, graphRow, type GraphRow } from "../packages/contracts/graph/src/index.ts";
import { operations, type OperationContext } from "../packages/contracts/operations/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createEntityApiOperation, entityApiOperation } from "../plugins/entity/api-operation/src/index.ts";
import { createEntityBoundedContext, entityBoundedContext } from "../plugins/entity/bounded-context/src/index.ts";
import { createEntityContract, entityContract } from "../plugins/entity/contract/src/index.ts";
import {
  createEntityCrosscuttingConcept,
  entityCrosscuttingConcept,
} from "../plugins/entity/crosscutting-concept/src/index.ts";
import { createEntityDomain, entityDomain } from "../plugins/entity/domain/src/index.ts";
import { createEntityRepository, entityRepository } from "../plugins/entity/repository/src/index.ts";
import { createEntitySoftwareSystem, entitySoftwareSystem } from "../plugins/entity/software-system/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { TRACKER_PRESET } from "../plugins/preset/tracker/src/index.ts";
import { PRODUCT_MANAGEMENT_PRESET } from "../plugins/preset/product-management/src/index.ts";
import { createMemoryGraph, createTestHost } from "./dev-workspace-graph.ts";

const ARCH_PLUGINS = [
  ["software-system", entitySoftwareSystem, createEntitySoftwareSystem, { name: "Madarch" }, false],
  ["crosscutting-concept", entityCrosscuttingConcept, createEntityCrosscuttingConcept, { name: "Fail-closed" }, false],
  ["domain", entityDomain, createEntityDomain, { name: "Knowledge Graph", type: "core" }, false],
  ["bounded-context", entityBoundedContext, createEntityBoundedContext, { name: "Catalog" }, false],
  ["contract", entityContract, createEntityContract, { path: "openapi.yaml", title: "Graph API" }, true],
  ["api-operation", entityApiOperation, createEntityApiOperation, { name: "listUsers", httpMethod: "GET" }, true],
] as const;
const REPO_ENTRY = ["repository", entityRepository, createEntityRepository, { name: "repo" }, false] as const;

type Entry = (typeof ARCH_PLUGINS)[number] | typeof REPO_ENTRY;
const scope = (ctx: OperationContext) => ({
  graphId: ctx.workspaceId,
  revision: ctx.revision,
  subject: ctx.principal.id,
});

async function bootSubset(entries: readonly Entry[], harness = createMemoryGraph()) {
  const providers = entries.map(([prefix, token]) => ({ prefix, owner: prefix, token }));
  const perms = entries.flatMap(([p]) => [`${p}.read`, `${p}.write`]);
  const host = createTestHost("owner:arch", "arch-entities", perms);
  const grants = {
    "memory-graph": { read: [], provide: [graph] },
    operations: { read: providers.map((p) => p.token), provide: [operations] },
    ...Object.fromEntries(providers.map((p) => [`system.entity.${p.prefix}`, { read: [graph], provide: [p.token] }])),
  };
  const kernel = createKernel({
    plugins: [
      harness.plugin,
      ...entries.map(([, , fn]) => fn({ resolveScope: scope })),
      createOperations({ validator: createContractValidator(), host, providers }),
    ],
    grants,
  });
  await kernel.start();
  let seq = 0;
  const call: EntityCall = (operation, input) => kernel.use(operations, (api) => operation.call(api, input));
  const create = async (p: string, fields: GraphRow) => {
    const res = await call(entityTestOperations(p).create, {
      requestId: `c-${String(++seq)}`,
      ...fields,
    });
    assert.equal(res.outcome, "committed");
    return res.value.entity.id;
  };
  const link = (p: string, relationType: string, fromId: string, toId: string) =>
    call(entityTestOperations(p).link, {
      requestId: `l-${String(++seq)}`,
      relationType,
      fromId,
      toId,
      evidence: "test",
    });
  return { kernel, call, create, link };
}

void it("boots each of the 6 architectural entity plugins in isolation", async () => {
  for (const entry of ARCH_PLUGINS) {
    const [prefix, , , sample, needsOwner] = entry;
    const env = await bootSubset([entry]);
    try {
      const descriptors = entityTestOperations(prefix);
      const schema = await env.call(descriptors.schema, {});
      assert.equal(schema.entityType, prefix);
      assert.ok(schema.locales.en["title"] && schema.locales.ru["title"]);
      if (needsOwner) {
        assert.deepEqual((await env.call(descriptors.list, {})).items, []);
      } else {
        const id = await env.create(prefix, sample);
        const listed = await env.call(descriptors.list, {});
        assert.deepEqual(
          listed.items.map((x) => x.id),
          [id],
        );
      }
    } finally {
      await env.kernel.stop();
    }
  }
});

void it("scopes contract and api-operation identity by owner keyEdge without collisions", async () => {
  const env = await bootSubset([REPO_ENTRY, ...ARCH_PLUGINS]);
  try {
    const [repoA, repoB] = [
      await env.create("repository", { name: "repo-a" }),
      await env.create("repository", { name: "repo-b" }),
    ];
    const ctrA = await env.create("contract", { path: "openapi.yaml", title: "API A", ownerId: repoA });
    const ctrB = await env.create("contract", { path: "openapi.yaml", title: "API B", ownerId: repoB });
    assert.notEqual(ctrA, ctrB);
    await assert.rejects(() => env.create("contract", { path: "openapi.yaml", title: "Dup", ownerId: repoA }));
    await assert.rejects(() => env.create("contract", { path: "openapi.yaml", title: "Orphan" }));
    await assert.rejects(() => env.link("repository", "code.contract-repository", ctrA, repoB));

    const opA = await env.create("api-operation", { name: "listUsers", httpMethod: "GET", ownerId: ctrA });
    const opB = await env.create("api-operation", { name: "listUsers", httpMethod: "GET", ownerId: ctrB });
    assert.notEqual(opA, opB);
    await assert.rejects(() => env.create("api-operation", { name: "listUsers", httpMethod: "GET", ownerId: ctrA }));
    await assert.rejects(() => env.create("api-operation", { name: "listUsers", httpMethod: "GET" }));
    await assert.rejects(() => env.link("contract", "code.operation-contract", opA, ctrB));
  } finally {
    await env.kernel.stop();
  }
});

void it("validates domain type enum and enforces specialized relation endpoints", async () => {
  const env = await bootSubset([REPO_ENTRY, ...ARCH_PLUGINS]);
  try {
    const repo = await env.create("repository", { name: "repo" });
    const sys1 = await env.create("software-system", { name: "Madarch" });
    const sys2 = await env.create("software-system", { name: "Billing" });
    const dom1 = await env.create("domain", { name: "Knowledge Graph", type: "core" });
    const dom2 = await env.create("domain", { name: "Search", type: "supporting" });
    const bc = await env.create("bounded-context", { name: "Catalog" });
    const xcc = await env.create("crosscutting-concept", { name: "Fail-closed" });
    const ctr = await env.create("contract", { path: "openapi.yaml", title: "API", ownerId: repo });
    await assert.rejects(() => env.create("domain", { name: "Bad", type: "invalid" }));

    await env.link("software-system", "architecture.serves-domain", sys1, dom1);
    await env.link("software-system", "software-system.contains", sys1, sys2);
    await env.link("domain", "domain.contains", dom1, dom2);
    await env.link("crosscutting-concept", "appliesTo", xcc, sys1);
    await env.link("domain", "contains", dom1, bc);

    await assert.rejects(() => env.link("software-system", "architecture.serves-domain", sys1, ctr));
    await assert.rejects(() => env.link("software-system", "software-system.contains", sys1, dom1));
    await assert.rejects(() => env.link("domain", "domain.contains", dom1, bc));
    await assert.rejects(() => env.link("domain", "architecture.serves-domain", ctr, dom1));

    const systemGet = defineEntityTestOperation("software-system.get", entityDetailWithEdgesReply);
    const sysView = await env.call(systemGet, { id: sys1 });
    assert.equal(sysView.outgoing.length, 2);
    assert.equal(sysView.incoming.length, 1);
  } finally {
    await env.kernel.stop();
  }
});

void it("wires all 6 architectural types, excludes document, and derives host permissions from presets", () => {
  const ids: readonly string[] = PRODUCT_MANAGEMENT_PRESET.sections.map((s) => s.id);
  const presetPermissions = new Set<string>(PRODUCT_MANAGEMENT_PRESET.permissions);
  for (const [prefix] of ARCH_PLUGINS) {
    assert.ok(ids.includes(prefix), `missing section: ${prefix}`);
    assert.ok(presetPermissions.has(`${prefix}.read`));
    assert.ok(presetPermissions.has(`${prefix}.write`));
  }
  assert.ok(!ids.includes("document"));
  const documentPermissions = ["document.read", "document.write"];
  for (const permission of documentPermissions) assert.ok(!presetPermissions.has(permission));
  const sourceOps: readonly string[] = PRODUCT_MANAGEMENT_PRESET.views.sources.sections.map((s) => s.operation);
  const documentList = defineEntityTestOperation("document.list", graphRow);
  assert.ok(!sourceOps.includes(documentList.name));
  const catalogOps: readonly string[] = PRODUCT_MANAGEMENT_PRESET.views.catalog.areas.flatMap((a) =>
    Object.values(a.sections as Record<string, readonly string[]>).flat(),
  );
  assert.ok(!catalogOps.includes(documentList.name));

  const host = readHost({}, true);
  assert.ok(!host.current().permissions.includes("task.read"));
  for (const preset of [PRODUCT_MANAGEMENT_PRESET, TRACKER_PRESET]) {
    host.setComposition?.(() => new Set(presetPluginIds(preset.id)));
    const hostPerms = new Set(host.current().permissions);
    for (const perm of preset.permissions) assert.ok(hostPerms.has(perm), `host missing derived permission: ${perm}`);
    assert.ok(!hostPerms.has(preset.id === TRACKER_PRESET.id ? "template.read" : "tracker.read"));
    assert.ok(!hostPerms.has("document.read") && !hostPerms.has("document.write"));
  }
});
