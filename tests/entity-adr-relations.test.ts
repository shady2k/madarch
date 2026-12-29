import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { entityExtensions, entityId } from "../packages/entity-runtime/src/index.ts";
import { allowsEntityRelation } from "../apps/madarch/src/entities.ts";
import { operations } from "../packages/contracts/operations/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { createEntityDocument, entityDocument } from "../plugins/entity/document/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";
import { createTestHost } from "./dev-workspace-graph.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createEntityAdr, entityAdr } from "../plugins/entity/adr/src/index.ts";
import { createEntityMilestone, entityMilestone } from "../plugins/entity/milestone/src/index.ts";
import { resolveScope, withOperations } from "./wiki-data-operations.ts";

const providers = [
  ["adr", entityAdr, createEntityAdr({ resolveScope })],
  ["milestone", entityMilestone, createEntityMilestone({ resolveScope })],
] as const;
type Invoke = Parameters<Parameters<typeof withOperations>[1]>[0];
type Link = { relationType: string; fromId: string; toId: string };
type Detail = { incoming: Link[]; outgoing: Link[] };
const committed = { outcome: "committed" };

async function targets(invoke: Invoke) {
  const create = async (prefix: string, data: Record<string, unknown>) => {
    const { value } = await invoke<{ value: { entity: { id: string } } }>(`${prefix}.create`, {
      ...data,
      requestId: crypto.randomUUID(),
    });
    return value.entity.id;
  };
  const adr = (title: string) => create("adr", { title, context: "A choice is needed", decision: title });
  return {
    newer: await adr("New decision"),
    older: await adr("Old decision"),
    milestone: await create("milestone", { identifier: "MS-1", name: "Release" }),
  };
}

void test("ADR operation returns 25 filtered and ordered records with an exact total", () => {
  const items = Array.from({ length: 1200 }, (_, n) => {
    const id = `adr-${String(n).padStart(4, "0")}`;
    return {
      id: `node:${id}`,
      validFrom: "2020-01-01T00:00:00Z",
      fact: { kind: "node", value: { id, entityType: "adr", version: 1, tags: n % 2 ? ["match"] : [] } },
    };
  });
  return withOperations(
    providers,
    async (invoke) => {
      const start = performance.now();
      const result = await invoke<{ items: { id: string }[]; total: number }>("adr.list", {
        tag: "match",
        offset: 100,
        limit: 25,
      });
      const elapsed = performance.now() - start;
      console.info(`adr.list: ${elapsed.toFixed(2)} ms (25 of 600 matching rows)`);
      assert.equal(result.total, 600);
      assert.equal(result.items.length, 25);
      assert.equal(result.items[0]?.id, "adr-0201");
      assert.equal(result.items[24]?.id, "adr-0249");
    },
    items,
  );
});

void test("an ADR links to a milestone and supersedes an older ADR", () =>
  withOperations(providers, async (invoke) => {
    const { newer, older, milestone } = await targets(invoke);
    const partOf = { relationType: "partOf", fromId: newer, toId: milestone };
    const supersedes = { relationType: "supersedes", fromId: newer, toId: older };
    for (const link of [partOf, supersedes]) {
      const result = await invoke<{ outcome: string }>("adr.relation.link", { ...link, requestId: link.relationType });
      assert.equal(result.outcome, "committed");
    }
    assert.deepEqual(
      (await invoke<Detail>("adr.get", { id: newer })).outgoing.map((edge) => edge.relationType).sort(),
      ["partOf", "supersedes"],
    );
    assert.equal((await invoke<Detail>("adr.get", { id: older })).incoming[0]?.fromId, newer);
    assert.equal((await invoke<Detail>("milestone.get", { id: milestone })).incoming[0]?.fromId, newer);
    const deletion = { id: older, expectedVersion: 1 };
    assert.deepEqual(await invoke("adr.delete", { ...deletion, requestId: "attempt" }), {
      outcome: "rolled_back",
      conflict: "relations",
    });
    await invoke("milestone.relation.unlink", { ...partOf, requestId: "detach" });
    await invoke("adr.relation.unlink", { ...supersedes, requestId: "unlink" });
    assert.deepEqual((await invoke<Detail>("adr.get", { id: newer })).outgoing, []);
    assert.deepEqual(await invoke("adr.delete", { ...deletion, requestId: "delete" }), committed);
  }));

void test("ADR relations reject the wrong kinds, reversed partOf and self-links", () =>
  withOperations(providers, async (invoke) => {
    const { newer, older, milestone } = await targets(invoke);
    for (const [relationType, fromId, toId] of [
      ["partOf", newer, older],
      ["partOf", milestone, newer],
      ["supersedes", newer, milestone],
      ["supersedes", milestone, older],
      ["supersedes", newer, newer],
    ]) {
      await assert.rejects(
        () => invoke("adr.relation.link", { relationType, fromId, toId, requestId: crypto.randomUUID() }),
        /Operation failed/,
      );
    }
  }));

const legacy = { relationType: "partOf", fromId: "adr-old", toId: "doc-old" };
async function withLegacyRelation(run: (invoke: Invoke) => Promise<void>) {
  const id = await entityId("rel", [legacy.relationType, legacy.fromId, legacy.toId]);
  const nodes = [
    ["adr", legacy.fromId],
    ["document", legacy.toId],
  ] as const;
  const facts = nodes.map(([entityType, id]) => ({
    id: `node:${id}`,
    fact: { kind: "node", value: { id, entityType, version: 1 } },
  }));
  const edge = { id: `edge:${id}`, fact: { kind: "edge", value: { ...legacy, id, active: true, version: 1 } } };
  const storage = createMemoryGraphStorage({
    graphId: "wiki-data",
    items: [...facts, edge].map((row) => ({ ...row, validFrom: "1970-01-01T00:00:00.000Z" })),
  });
  const bindings = [...providers, ["document", entityDocument, createEntityDocument({ resolveScope })] as const];
  const host = createTestHost(
    "alice",
    "wiki-data",
    bindings.flatMap(([kind]) => [`${kind}.read`, `${kind}.write`]),
  );
  const registry = createOperations({
    validator: createContractValidator(),
    host,
    providers: bindings.map(([prefix, token]) => ({ prefix, token, owner: prefix })),
  });
  const plugins = [storage, createGraph(allowsEntityRelation), ...bindings.map(([, , plugin]) => plugin), registry];
  const grants = Object.fromEntries(
    plugins.map(({ manifest }) => [manifest.id, { read: manifest.requires, provide: manifest.provides }]),
  );
  const kernel = createKernel({ plugins, grants, inspectExtensions: inspectEntity });
  await kernel.start();
  try {
    await run(
      <T>(name: string, input: unknown) => kernel.use(operations, (api) => api.invoke(name, input)) as Promise<T>,
    );
  } finally {
    await kernel.stop();
  }
}

void test("new invalid ADR links are rejected from the document side; the old link can be removed from ADR", () =>
  withLegacyRelation(async (invoke) => {
    const input = { id: legacy.fromId, expectedVersion: 1 };
    const detail = await invoke<Detail>("adr.get", { id: legacy.fromId });
    assert.equal(detail.outgoing[0]?.toId, legacy.toId);
    assert.deepEqual(await invoke("adr.delete", { ...input, requestId: "blocked" }), {
      outcome: "rolled_back",
      conflict: "relations",
    });
    assert.equal(
      (await invoke<{ outcome: string }>("adr.relation.unlink", { ...legacy, requestId: "detach" })).outcome,
      "committed",
    );
    const { newer, milestone } = await targets(invoke);
    const wrongTarget = { ...legacy, fromId: newer, requestId: "wrong-target" };
    assertEdgeBlocked(await invoke("document.relation.link", wrongTarget));
    assertEdgeBlocked(
      await invoke("document.relation.link", {
        ...wrongTarget,
        fromId: legacy.toId,
        toId: newer,
        requestId: "reverse",
      }),
    );
    assert.equal(
      (
        await invoke<{ outcome: string }>("milestone.relation.link", {
          ...wrongTarget,
          toId: milestone,
          requestId: "valid",
        })
      ).outcome,
      "committed",
    );
    assert.deepEqual(await invoke("adr.delete", { ...input, requestId: "delete" }), committed);
  }));

function assertEdgeBlocked(raw: unknown) {
  const res = raw as { outcome: string; reason?: string; gaps?: { code: string }[] };
  assert.equal(res.outcome, "rolled_back");
  assert.equal(res.reason, "edge_blocked");
  assert.equal(res.gaps?.[0]?.code, "edge_blocked");
}
const inspectEntity = ({ name }: { name: string }) => (name.startsWith("entity.") ? entityExtensions : undefined);
