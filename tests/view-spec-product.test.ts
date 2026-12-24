import assert from "node:assert/strict";
import type { RowsResult, ViewSpec } from "../packages/contracts/object/src/index.ts";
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
} as const satisfies ViewSpec;

type View = { ref: { id: string }; version: number; settings: ViewSpec };

function invokeAt(origin: string) {
  return async <T>(name: string, input: object): Promise<T> => {
    const result = await callApp(origin, ["invoke", name, JSON.stringify(input)]);
    assert.equal(result.status, 0, JSON.stringify(result.output));
    return result.output as T;
  };
}

async function expectInvalid(origin: string, name: string, input: object) {
  const result = await callApp(origin, ["invoke", name, JSON.stringify(input)]);
  assert.equal(result.status, 1, JSON.stringify(result.output));
}

async function checkRows(origin: string, query: string, collection: string, savedSettings: ViewSpec) {
  const invoke = invokeAt(origin);
  for (const [op, id] of [
    ["data-query.rows", query],
    ["data-collection.rows", collection],
  ] as const) {
    const rows: RowsResult = await invoke<RowsResult>(op, { id, settings: savedSettings });
    assert.equal(rows.format, "row-set");
    assert.deepEqual(rows.view?.filter, savedSettings.filter);
    await expectInvalid(origin, op, { id, settings: { filter: { ...savedSettings.filter, unexpected: true } } });
  }
}

async function checkRoundTrip(origin: string) {
  const invoke = invokeAt(origin);
  const common = { sourceOperation: "task.list", sourceKind: "task" };
  const create = async (kind: string, input: object) => {
    const { value } = await invoke<{ value: { entity: { id: string } } }>(`${kind}.create`, {
      requestId: `${kind}-create`,
      ...common,
      ...input,
    });
    return value.entity.id;
  };
  const query = await create("data-query", { slug: "query", title: "Query" });
  const collection = await create("data-collection", { slug: "collection", name: "Collection" });
  const source = { id: query, entityKind: "view.query" };
  const { view: saved } = await invoke<{ view: View }>("saved-view.save", { source, title: "Custom", settings });
  const list = () => invoke<{ views: View[] }>("saved-view.list-for-source", { source });
  const [read] = (await list()).views;
  assert.ok(read);
  assert.equal(read.ref.id, saved.ref.id);
  assert.deepEqual(read.settings, settings);
  const { view: updated } = await invoke<{ view: View }>("saved-view.save", {
    source,
    id: read.ref.id,
    title: "Custom",
    expectedVersion: read.version,
    settings: read.settings,
  });
  assert.equal(updated.version, read.version + 1);
  assert.deepEqual(updated.settings, settings);
  await expectInvalid(origin, "saved-view.save", {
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
