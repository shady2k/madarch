import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { entityExtensions, entityId } from "../packages/entity-runtime/src/index.ts";
import { allowsEntityRelation } from "../apps/madarch/src/entities.ts";
import { z } from "zod";
import { graphRow, type GraphRow } from "../packages/contracts/graph/src/index.ts";
import { defineOperation, operations } from "../packages/contracts/operations/src/index.ts";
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
import {
  entityDetailReply,
  entityPageReply,
  entityWriteReply,
  type EntityCall,
} from "../test-support/entity-test-operations.ts";
import { resolveScope, withOperationsApi } from "./wiki-data-operations.ts";

const providers = [
  ["adr", entityAdr, createEntityAdr({ resolveScope })],
  ["milestone", entityMilestone, createEntityMilestone({ resolveScope })],
] as const;
const pageReply = entityPageReply.and(z.object({ total: z.number() }));
const detailReply = entityDetailReply.and(z.object({ incoming: graphRow.array(), outgoing: graphRow.array() }));

const createAdr = defineOperation<GraphRow, z.infer<typeof entityWriteReply>>("adr.create", (raw) =>
  entityWriteReply.parse(raw),
);
const createMilestone = defineOperation<GraphRow, z.infer<typeof entityWriteReply>>("milestone.create", (raw) =>
  entityWriteReply.parse(raw),
);
const listAdr = defineOperation<GraphRow, z.infer<typeof pageReply>>("adr.list", (raw) => pageReply.parse(raw));
const getAdr = defineOperation<GraphRow, z.infer<typeof detailReply>>("adr.get", (raw) => detailReply.parse(raw));
const getMilestone = defineOperation<GraphRow, z.infer<typeof detailReply>>("milestone.get", (raw) =>
  detailReply.parse(raw),
);
const linkAdr = defineOperation<GraphRow, z.infer<typeof graphRow>>("adr.relation.link", (raw) => graphRow.parse(raw));
const unlinkAdr = defineOperation<GraphRow, z.infer<typeof graphRow>>("adr.relation.unlink", (raw) =>
  graphRow.parse(raw),
);
const deleteAdr = defineOperation<GraphRow, z.infer<typeof graphRow>>("adr.delete", (raw) => graphRow.parse(raw));
const unlinkMilestone = defineOperation<GraphRow, z.infer<typeof graphRow>>("milestone.relation.unlink", (raw) =>
  graphRow.parse(raw),
);
const linkMilestone = defineOperation<GraphRow, z.infer<typeof graphRow>>("milestone.relation.link", (raw) =>
  graphRow.parse(raw),
);
const linkDocument = defineOperation<GraphRow, z.infer<typeof graphRow>>("document.relation.link", (raw) =>
  graphRow.parse(raw),
);
const committed = { outcome: "committed" };

async function targets(invoke: EntityCall) {
  const create = async (operation: typeof createAdr, data: GraphRow) => {
    const { value } = await invoke(operation, { ...data, requestId: crypto.randomUUID() });
    return value.entity.id;
  };
  const adr = (title: string) => create(createAdr, { title, context: "A choice is needed", decision: title });
  return {
    newer: await adr("New decision"),
    older: await adr("Old decision"),
    milestone: await create(createMilestone, { identifier: "MS-1", name: "Release" }),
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
  return withOperationsApi(
    providers,
    async (api) => {
      const invoke: EntityCall = (operation, input) => operation.call(api, input);
      const start = performance.now();
      const result = await invoke(listAdr, {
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
  withOperationsApi(providers, async (api) => {
    const invoke: EntityCall = (operation, input) => operation.call(api, input);
    const { newer, older, milestone } = await targets(invoke);
    const partOf = { relationType: "partOf", fromId: newer, toId: milestone };
    const supersedes = { relationType: "supersedes", fromId: newer, toId: older };
    for (const link of [partOf, supersedes]) {
      const result = await invoke(linkAdr, { ...link, requestId: link.relationType });
      assert.equal(result.outcome, "committed");
    }
    assert.deepEqual((await invoke(getAdr, { id: newer })).outgoing.map((edge) => edge.relationType).sort(), [
      "partOf",
      "supersedes",
    ]);
    assert.equal((await invoke(getAdr, { id: older })).incoming[0]?.fromId, newer);
    assert.equal((await invoke(getMilestone, { id: milestone })).incoming[0]?.fromId, newer);
    const deletion = { id: older, expectedVersion: 1 };
    assert.deepEqual(await invoke(deleteAdr, { ...deletion, requestId: "attempt" }), {
      outcome: "rolled_back",
      conflict: "relations",
    });
    await invoke(unlinkMilestone, { ...partOf, requestId: "detach" });
    await invoke(unlinkAdr, { ...supersedes, requestId: "unlink" });
    assert.deepEqual((await invoke(getAdr, { id: newer })).outgoing, []);
    assert.deepEqual(await invoke(deleteAdr, { ...deletion, requestId: "delete" }), committed);
  }));

void test("ADR relations reject the wrong kinds, reversed partOf and self-links", () =>
  withOperationsApi(providers, async (api) => {
    const invoke: EntityCall = (operation, input) => operation.call(api, input);
    const { newer, older, milestone } = await targets(invoke);
    for (const [relationType, fromId, toId] of [
      ["partOf", newer, older],
      ["partOf", milestone, newer],
      ["supersedes", newer, milestone],
      ["supersedes", milestone, older],
      ["supersedes", newer, newer],
    ]) {
      await assert.rejects(
        () => invoke(linkAdr, { relationType, fromId, toId, requestId: crypto.randomUUID() }),
        /Operation failed/,
      );
    }
  }));

const legacy = { relationType: "partOf", fromId: "adr-old", toId: "doc-old" };
async function withLegacyRelation(run: (invoke: EntityCall) => Promise<void>) {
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
    await run((operation, input) => kernel.use(operations, (api) => operation.call(api, input)));
  } finally {
    await kernel.stop();
  }
}

void test("new invalid ADR links are rejected from the document side; the old link can be removed from ADR", () =>
  withLegacyRelation(async (invoke) => {
    const input = { id: legacy.fromId, expectedVersion: 1 };
    const detail = await invoke(getAdr, { id: legacy.fromId });
    assert.equal(detail.outgoing[0]?.toId, legacy.toId);
    assert.deepEqual(await invoke(deleteAdr, { ...input, requestId: "blocked" }), {
      outcome: "rolled_back",
      conflict: "relations",
    });
    assert.equal((await invoke(unlinkAdr, { ...legacy, requestId: "detach" })).outcome, "committed");
    const { newer, milestone } = await targets(invoke);
    const wrongTarget = { ...legacy, fromId: newer, requestId: "wrong-target" };
    assertEdgeBlocked(await invoke(linkDocument, wrongTarget));
    assertEdgeBlocked(
      await invoke(linkDocument, {
        ...wrongTarget,
        fromId: legacy.toId,
        toId: newer,
        requestId: "reverse",
      }),
    );
    assert.equal(
      (
        await invoke(linkMilestone, {
          ...wrongTarget,
          toId: milestone,
          requestId: "valid",
        })
      ).outcome,
      "committed",
    );
    assert.deepEqual(await invoke(deleteAdr, { ...input, requestId: "delete" }), committed);
  }));

function assertEdgeBlocked(res: GraphRow) {
  assert.equal(res.outcome, "rolled_back");
  assert.equal(res.reason, "edge_blocked");
  assert.equal(graphRow.array().parse(res.gaps)[0]?.code, "edge_blocked");
}
const inspectEntity = ({ name }: { name: string }) => (name.startsWith("entity.") ? entityExtensions : undefined);
