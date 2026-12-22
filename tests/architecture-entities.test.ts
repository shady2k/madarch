import assert from "node:assert/strict";
import { it } from "node:test";
import { graph } from "../packages/contracts/graph/src/index.ts";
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
import { createEntitySoftwareSystem, entitySoftwareSystem } from "../plugins/entity/software-system/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { PRODUCT_MANAGEMENT_PRESET } from "../plugins/preset/product-management/src/index.ts";
import { createMemoryGraph, createTestHost } from "./dev-workspace-graph.ts";

const ARCH_PLUGINS = [
  ["software-system", entitySoftwareSystem, createEntitySoftwareSystem, { name: "Madarch" }],
  ["crosscutting-concept", entityCrosscuttingConcept, createEntityCrosscuttingConcept, { name: "Fail-closed" }],
  ["domain", entityDomain, createEntityDomain, { name: "Knowledge Graph", type: "core" }],
  ["bounded-context", entityBoundedContext, createEntityBoundedContext, { name: "Catalog" }],
  ["contract", entityContract, createEntityContract, { path: "openapi.yaml", title: "Graph API", format: "OpenAPI" }],
  ["api-operation", entityApiOperation, createEntityApiOperation, { name: "graph.read", httpMethod: "POST" }],
] as const;

type Entry = (typeof ARCH_PLUGINS)[number];
const scope = (ctx: OperationContext) => ({
  graphId: ctx.workspaceId,
  revision: ctx.revision,
  subject: ctx.principal.id,
});

function requireId(ids: Readonly<Record<string, string>>, key: string): string {
  const id = ids[key];
  assert.ok(id, `missing id for ${key}`);
  return id;
}

async function bootSubset(entries: readonly Entry[], harness = createMemoryGraph()) {
  const providers = entries.map(([prefix, token]) => ({ prefix, owner: prefix, token }));
  const perms = entries.flatMap(([p]) => [`${p}.read`, `${p}.write`]);
  const host = createTestHost("owner:arch", "arch-entities", perms);
  const grants = {
    "memory-graph": { read: [], provide: [graph.name] },
    operations: { read: providers.map((p) => p.token.name), provide: [operations.name] },
    ...Object.fromEntries(
      providers.map((p) => [`system.entity.${p.prefix}`, { read: [graph.name], provide: [p.token.name] }]),
    ),
  };
  const kernel = createKernel({
    plugins: [
      harness.plugin,
      ...entries.map(([, , fn]) => fn({ resolveScope: scope })),
      createOperations({ host, providers }),
    ],
    grants,
  });
  await kernel.start();
  const call = <T>(name: string, input: unknown) =>
    kernel.use(operations, (api) => api.invoke(name, input)) as Promise<T>;
  return { kernel, call };
}

async function verifyIsolated(entry: Entry): Promise<void> {
  const [prefix, , , sample] = entry;
  const env = await bootSubset([entry]);
  try {
    const schema = await env.call<{
      entityType: string;
      locales: { en: Record<string, string>; ru: Record<string, string> };
    }>(`${prefix}.schema`, {});
    assert.equal(schema.entityType, prefix);
    assert.ok(schema.locales.en["title"] && schema.locales.ru["title"]);
    const created = await env.call<{ outcome: string; value: { entity: { id: string } } }>(`${prefix}.create`, {
      requestId: `iso-${prefix}`,
      ...sample,
    });
    assert.equal(created.outcome, "committed");
    const listed = await env.call<{ items: Array<{ id: string }> }>(`${prefix}.list`, {});
    assert.equal(listed.items.length, 1);
    assert.equal(listed.items[0]?.id, created.value.entity.id);
  } finally {
    await env.kernel.stop();
  }
}

void it("boots each of the 6 architectural entity plugins in isolation", async () => {
  for (const entry of ARCH_PLUGINS) await verifyIsolated(entry);
});

void it("validates domain type enum and links architectural entities across layers", async () => {
  const env = await bootSubset(ARCH_PLUGINS);
  let seq = 0;
  const create = async (p: string, fields: object) => {
    const res = await env.call<{ outcome: string; value: { entity: { id: string } } }>(`${p}.create`, {
      requestId: `c-${String(++seq)}`,
      ...fields,
    });
    assert.equal(res.outcome, "committed");
    return res.value.entity.id;
  };
  const link = (p: string, relationType: string, fromId: string, toId: string) =>
    env.call(`${p}.relation.link`, { requestId: `l-${String(++seq)}`, relationType, fromId, toId, evidence: "test" });
  try {
    const ids: Record<string, string> = {};
    for (const [prefix, , , sample] of ARCH_PLUGINS) ids[prefix] = await create(prefix, sample);
    await assert.rejects(() => create("domain", { name: "Bad", type: "invalid" }));
    const sysId = requireId(ids, "software-system");
    await link("software-system", "architecture.serves-domain", sysId, requireId(ids, "domain"));
    await link("crosscutting-concept", "appliesTo", requireId(ids, "crosscutting-concept"), sysId);
    await link("domain", "contains", requireId(ids, "domain"), requireId(ids, "bounded-context"));
    await link("contract", "contains", requireId(ids, "contract"), requireId(ids, "api-operation"));
    const sysView = await env.call<{
      outgoing: Array<{ relationType: string }>;
      incoming: Array<{ relationType: string }>;
    }>("software-system.get", { id: sysId });
    assert.equal(sysView.outgoing.length, 1);
    assert.equal(sysView.incoming.length, 1);
  } finally {
    await env.kernel.stop();
  }
});

void it("wires all 6 architectural types into product-management and excludes document everywhere", () => {
  const ids: readonly string[] = PRODUCT_MANAGEMENT_PRESET.sections.map((s) => s.id);
  for (const [prefix] of ARCH_PLUGINS) {
    assert.ok(ids.includes(prefix), `missing section: ${prefix}`);
    assert.ok(PRODUCT_MANAGEMENT_PRESET.permissions.includes(`${prefix}.read`));
    assert.ok(PRODUCT_MANAGEMENT_PRESET.permissions.includes(`${prefix}.write`));
  }
  assert.ok(!ids.includes("document"));
  assert.ok(!PRODUCT_MANAGEMENT_PRESET.permissions.includes("document.read"));
  assert.ok(!PRODUCT_MANAGEMENT_PRESET.permissions.includes("document.write"));
  const sourceOps: readonly string[] = PRODUCT_MANAGEMENT_PRESET.views.sources.sections.map((s) => s.operation);
  assert.ok(!sourceOps.includes("document.list"));
  const catalogOps: readonly string[] = PRODUCT_MANAGEMENT_PRESET.views.catalog.areas.flatMap((a) =>
    Object.values(a.sections as Record<string, readonly string[]>).flat(),
  );
  assert.ok(!catalogOps.includes("document.list"));
});
