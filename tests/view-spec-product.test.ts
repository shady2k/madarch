import { z } from "zod";
import { graphRow, type GraphRow } from "../packages/contracts/graph/src/index.ts";
import { defineEntityTestOperation, entityTestOperations } from "../test-support/entity-test-operations.ts";
import type { Operations } from "../packages/contracts/operations/src/index.ts";
import assert from "node:assert/strict";
import type { ViewSpec } from "../packages/contracts/object/src/index.ts";
import { callApp, withAppServer } from "../test-support/app-server.ts";
import { serveTest } from "./cli-timeout.ts";

const workspace = {
  id: "view-spec-contract",
  plugins: ["graph", "product-management", "task", "data-collection", "data-query", "saved-view"],
};
const access = {
  principal: { id: "contract-test" },
  workspaceId: workspace.id,
  revision: "1",
  permissions: ["task", "data-collection", "data-query", "saved-view"].flatMap((kind) => [
    `${kind}.read`,
    `${kind}.write`,
  ]),
};
const env = { MADARCH_GRAPH: "memory", MADARCH_CONTRACT_MODE: "strict", MADARCH_HOST_ACCESS: JSON.stringify(access) };
const settings = {
  filter: { op: "and", items: [{ op: "neq", field: "status", value: { "custom\nkey": [null, { enabled: true }] } }] },
} satisfies ViewSpec;

const rowsReply = z.object({ format: z.literal("row-set"), view: graphRow.optional() });
const view = graphRow.and(z.object({ ref: z.object({ id: z.string() }), version: z.number(), settings: graphRow }));
const queryRows = defineEntityTestOperation("data-query.rows", rowsReply);
const collectionRows = defineEntityTestOperation("data-collection.rows", rowsReply);
const viewSave = defineEntityTestOperation("saved-view.save", z.object({ view }));
const viewList = defineEntityTestOperation("saved-view.list-for-source", z.object({ views: view.array() }));

function cliOperations(origin: string): Pick<Operations, "invoke"> {
  return {
    invoke: async (name, input) => {
      const result = await callApp(origin, ["invoke", name, JSON.stringify(input)]);
      assert.equal(result.status, 0, JSON.stringify(result.output));
      return result.output;
    },
  };
}

async function expectInvalid(origin: string, name: string, input: object) {
  const result = await callApp(origin, ["invoke", name, JSON.stringify(input)]);
  assert.equal(result.status, 1, JSON.stringify(result.output));
}

async function checkRows(origin: string, query: string, collection: string, savedSettings: GraphRow) {
  const ops = cliOperations(origin);
  for (const [op, id] of [
    [queryRows, query],
    [collectionRows, collection],
  ] as const) {
    const rows = await op.call(ops, { id, settings: savedSettings });
    assert.equal(rows.format, "row-set");
    assert.deepEqual(rows.view?.filter, savedSettings.filter);
    await expectInvalid(origin, op.name, {
      id,
      settings: { filter: { ...graphRow.parse(savedSettings.filter), unexpected: true } },
    });
  }
}

async function checkRoundTrip(origin: string) {
  const ops = cliOperations(origin);
  const common = { sourceOperation: "task.list", sourceKind: "task" };
  const create = async (kind: string, input: GraphRow) => {
    const { value } = await entityTestOperations(kind).create.call(ops, {
      requestId: `${kind}-create`,
      ...common,
      ...input,
    });
    return value.entity.id;
  };
  const query = await create("data-query", { slug: "query", title: "Query" });
  const collection = await create("data-collection", { slug: "collection", name: "Collection" });
  const source = { id: query, entityKind: "view.query" };
  const { view: saved } = await viewSave.call(ops, { source, title: "Custom", settings });
  const list = () => viewList.call(ops, { source });
  const [read] = (await list()).views;
  assert.ok(read);
  assert.equal(read.ref.id, saved.ref.id);
  assert.deepEqual(read.settings, settings);
  const { view: updated } = await viewSave.call(ops, {
    source,
    id: read.ref.id,
    title: "Custom",
    expectedVersion: read.version,
    settings: read.settings,
  });
  assert.equal(updated.version, read.version + 1);
  assert.deepEqual(updated.settings, settings);
  await expectInvalid(origin, viewSave.name, {
    source,
    id: read.ref.id,
    title: "Should not be saved",
    settings: { ...read.settings, unexpected: true },
  });
  assert.deepEqual((await list()).views, [updated]);
  await checkRows(origin, query, collection, read.settings);
}

serveTest(
  "compiled product preserves nested view settings across save, list, resave and both rows operations",
  async () => {
    await withAppServer(env, ({ origin }) => checkRoundTrip(origin), { compiled: true, workspace });
  },
);
