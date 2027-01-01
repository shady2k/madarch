import { graphRow, type GraphRow } from "../packages/contracts/graph/src/index.ts";
import {
  defineEntityTestOperation,
  entityCalls,
  entityDetailReply,
  entityDetailWithEdgesReply,
  entityPageWithTotalReply,
  entityWriteReply,
} from "../test-support/entity-test-operations.ts";
import { defineOperation } from "../packages/contracts/operations/src/index.ts";
import { entityExtensions, entityId } from "../packages/entity-runtime/src/index.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { write } from "../plugins/data/graph/src/write.ts";
import { createEntityTask, entityTask } from "../plugins/entity/task/src/index.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";
import { createEntitySoftwareSystem, entitySoftwareSystem } from "../plugins/entity/software-system/src/index.ts";
import { createEntityUseCase, entityUseCase } from "../plugins/entity/use-case/src/index.ts";
import { createEntityRequirement, entityRequirement } from "../plugins/entity/requirement/src/index.ts";
import { resolveScope, withOperationsApi } from "./wiki-data-operations.ts";

const useCases = [
  ["use-case", entityUseCase, createEntityUseCase({ resolveScope })],
  ["software-system", entitySoftwareSystem, createEntitySoftwareSystem({ resolveScope })],
] as const;
const fields = {
  goal: "Complete check-in",
  participants: JSON.stringify([{ id: "guest", label: "Guest", targetRef: "role:guest" }]),
};
const systemCreate = defineEntityTestOperation("software-system.create", entityWriteReply);
const systemGet = defineEntityTestOperation("software-system.get", entityDetailWithEdgesReply);
const useCaseCreate = defineEntityTestOperation("use-case.create", entityWriteReply);
const useCaseUpsert = defineEntityTestOperation("use-case.upsert", entityWriteReply);
const useCaseDelete = defineOperation<GraphRow, GraphRow>("use-case.delete", (raw) => graphRow.parse(raw));
const useCaseGet = defineEntityTestOperation("use-case.get", entityDetailWithEdgesReply.nullable());
const useCaseList = defineEntityTestOperation("use-case.list", entityPageWithTotalReply);
const useCaseLink = defineEntityTestOperation("use-case.relation.link", graphRow);
const useCaseUnlink = defineEntityTestOperation("use-case.relation.unlink", graphRow);
const requirementCreate = defineEntityTestOperation("requirement.create", entityWriteReply);
const taskCreate = defineEntityTestOperation("task.create", entityWriteReply);
const taskGet = defineEntityTestOperation("task.get", entityDetailReply.nullable());

void test("use-case.create rejects an unscoped scenario", () =>
  withOperationsApi(useCases, async (api) => {
    const invoke = entityCalls(api);
    const {
      value: {
        entity: { id: ownerId },
      },
    } = await invoke(systemCreate, { name: "Booking", requestId: "system" });
    const data = { identifier: "UC-1", name: "Check in", requestId: "create", ...fields, ownerId };
    for (const patch of [
      { ownerId: undefined },
      { goal: undefined },
      { goal: "  " },
      { participants: undefined },
      { participants: "[]" },
    ]) {
      await assert.rejects(() => invoke(useCaseCreate, { ...data, ...patch }), /Invalid input/);
    }
    const first = await invoke(useCaseCreate, data);
    const again = await invoke(useCaseCreate, data);
    assert.deepEqual(again.value.entity, first.value.entity);
    const other = await invoke(systemCreate, { name: "Travel", requestId: "other-system" });
    const scoped = await invoke(useCaseCreate, {
      ...data,
      requestId: "other-case",
      ownerId: other.value.entity.id,
    });
    assert.notEqual(scoped.value.entity.id, first.value.entity.id);
  }));

void test("legacy use-case IDs and links are preserved; scoped writes cannot fork them", async () => {
  const id = await entityId("use-case", ["UC-old", null]);
  const validFrom = "1970-01-01T00:00:00Z";
  const old = { id, entityType: "use-case", identifier: "UC-old", name: "Old", version: 1 };
  const edge = { id: "legacy-link", relationType: "refines", fromId: "before", toId: id, active: true };
  await withOperationsApi(
    useCases,
    async (api) => {
      const invoke = entityCalls(api);
      const { value } = await invoke(systemCreate, { name: "Booking", requestId: "system" });
      const input = {
        ...fields,
        ownerId: value.entity.id,
        identifier: old.identifier,
        name: old.name,
        requestId: "write",
      };
      for (const operation of [useCaseCreate, useCaseUpsert])
        await assert.rejects(() => invoke(operation, input), /Operation failed/);
      const record = await invoke(useCaseGet, { id });
      assert.ok(record);
      assert.deepEqual(record.entity, old);
      assert.deepEqual(record.incoming, [edge]);
      assert.equal((await invoke(useCaseList, {})).total, 1);
    },
    [
      { id: `node:${id}`, fact: { kind: "node", value: old }, validFrom },
      { id: `edge:${edge.id}`, fact: { kind: "edge", value: edge }, validFrom },
    ],
  );
});

function exampleContext() {
  return {
    principal: { id: exampleScope.subject },
    workspaceId: exampleScope.graphId,
    revision: exampleScope.revision,
    opaque: null,
    signal: new AbortController().signal,
  };
}
void test("use-case.delete is versioned, idempotent and hides the revoked record", () =>
  withOperationsApi(useCases, async (api) => {
    const invoke = entityCalls(api);
    const { value: system } = await invoke(systemCreate, { name: "Booking", requestId: "system" });
    const ownerId = system.entity.id;
    const { value } = await invoke(useCaseCreate, {
      ...fields,
      ownerId,
      identifier: "UC-1",
      name: "Check in",
      requestId: "create",
    });
    const { id } = value.entity;
    const input = { id, requestId: "delete", expectedVersion: 1 };
    assert.deepEqual(await invoke(useCaseDelete, input), { outcome: "committed" });
    assert.deepEqual(await invoke(useCaseDelete, input), { outcome: "committed" });
    assert.deepEqual(await invoke(useCaseDelete, { ...input, requestId: "other" }), {
      outcome: "rolled_back",
      conflict: "version",
    });
    assert.equal(await invoke(useCaseGet, { id }), null);
    assert.deepEqual((await invoke(systemGet, { id: ownerId })).incoming, []);
    assert.deepEqual(await invoke(useCaseList, {}), { items: [], total: 0 });
  }));

void test("delete rejects auxiliary fields, stale versions and both directions of live links", () =>
  withOperationsApi(useCases, async (api) => {
    const invoke = entityCalls(api);
    const { value: system } = await invoke(systemCreate, { name: "Booking", requestId: "system" });
    const ownerId = system.entity.id;
    const create = async (identifier: string) =>
      (
        await invoke(useCaseCreate, {
          ...fields,
          ownerId,
          identifier,
          name: identifier,
          requestId: identifier,
        })
      ).value.entity.id;
    const [fromId, toId] = await Promise.all([create("UC-from"), create("UC-to")]);
    const relation = { fromId, toId, relationType: "refines" };
    await invoke(useCaseLink, { ...relation, requestId: "link" });
    const input = { id: fromId, requestId: "delete", expectedVersion: 1 };
    await assert.rejects(() => invoke(useCaseDelete, { ...input, force: true }), /Invalid input/);
    await assert.rejects(() => invoke(useCaseDelete, { ...input, expectedVersion: undefined }), /Invalid input/);
    assert.deepEqual(await invoke(useCaseDelete, { ...input, expectedVersion: 2 }), {
      outcome: "rolled_back",
      conflict: "version",
    });
    for (const id of [fromId, toId])
      assert.deepEqual(await invoke(useCaseDelete, { ...input, id }), {
        outcome: "rolled_back",
        conflict: "relations",
      });
    assert.equal((await invoke(systemGet, { id: ownerId })).incoming.length, 2);
    await invoke(useCaseUnlink, { ...relation, requestId: "unlink" });
    assert.deepEqual(await invoke(useCaseDelete, input), { outcome: "committed" });
  }));

void test("delete rejects an ID belonging to a different entity type", () =>
  withOperationsApi(
    [
      ["use-case", entityUseCase, createEntityUseCase({ resolveScope })],
      ["task", entityTask, createEntityTask({ resolveScope })],
      ["requirement", entityRequirement, createEntityRequirement({ resolveScope })],
    ],
    async (api) => {
      const invoke = entityCalls(api);
      const causeId = (
        await invoke(requirementCreate, {
          requestId: "task-cause",
          identifier: "FR-TASK-CAUSE",
          statement: "Task fixture requirement",
        })
      ).value.entity.id;
      const { value } = await invoke(taskCreate, {
        causeId,
        title: "Keep this task",
        requestId: "create-task",
      });
      const { id } = value.entity;
      assert.deepEqual(await invoke(useCaseDelete, { id, requestId: "delete", expectedVersion: 1 }), {
        outcome: "rolled_back",
        conflict: "version",
      });
      assert.ok(await invoke(taskGet, { id }));
    },
  ));

void test("delete fails closed when storage cannot check relations", async () => {
  const entity = { id: "uc", entityType: "use-case", version: 1 };
  const row = { id: "node:uc", fact: { kind: "node", value: entity }, validFrom: "1970-01-01T00:00:00Z" };
  const unexpected = (): never => {
    throw new Error("Delete must not write unless relations are checked");
  };
  const apply = write({
    read: unexpected,
    async transaction(_scope, _signal, work) {
      await work({
        getByIds: () => Promise.resolve([row]),
        receipt: () => Promise.resolve(undefined),
        upsert: unexpected,
        record: unexpected,
      });
      return { outcome: "committed" };
    },
  });
  const scope = { graphId: "fixture", subject: "fixture", revision: "1" };
  assert.deepEqual(
    await apply(scope, "delete", [], new AbortController().signal, {
      id: entity.id,
      entityType: entity.entityType,
      expectedVersion: entity.version,
    }),
    { outcome: "rolled_back", conflict: "relations" },
  );
});

const exampleScope = { graphId: "fixture", subject: "fixture", revision: "1" };
void test("use-case.delete publishes a writable example and ignores edge facts with null values", async () => {
  const validFrom = "1970-01-01T00:00:00Z";
  const items = [
    {
      id: "node:entity-id-from-get",
      validFrom,
      fact: { kind: "node", value: { id: "entity-id-from-get", entityType: "use-case", version: 1 } },
    },
    { id: "edge:missing-value", validFrom, fact: { kind: "edge", value: null } },
  ];
  const plugins = [
    createMemoryGraphStorage({ graphId: exampleScope.graphId, items }),
    createGraph(),
    createEntityUseCase({ resolveScope }),
  ];
  const grants = Object.fromEntries(
    plugins.map(({ manifest }) => [manifest.id, { read: manifest.requires, provide: manifest.provides }]),
  );
  const kernel = createKernel({
    plugins,
    grants,
    inspectExtensions: ({ name }) => (name === entityUseCase.name ? entityExtensions : undefined),
  });
  await kernel.start();
  try {
    await kernel.use(entityUseCase, async (provider) => {
      const op = provider.operations.find((candidate) => candidate.name === useCaseDelete.name);
      assert.ok(op);
      assert.equal(op.permission, "use-case.write");
      assert.equal(op.mode, "write");
      assert.ok(op.inputDescription?.trim());
      createContractValidator().compile(op.inputSchema)(op.inputExample);
      assert.deepEqual(await op.handler(op.inputExample, exampleContext()), {
        outcome: "committed",
      });
    });
  } finally {
    await kernel.stop();
  }
});
