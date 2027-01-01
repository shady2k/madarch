import { entityTestOperations } from "../test-support/entity-test-operations.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { OperationDescriptor } from "../packages/contracts/operations/src/index.ts";
import { loadQueryHrefs } from "../packages/contracts/ui/src/index.ts";

function rowOperations(owner: string, entityKind: string): readonly OperationDescriptor[] {
  const operation = { owner, entityKind, description: "" };
  return [
    { ...operation, name: `${owner}.list`, collection: { label: owner, space: "Views", columns: [] } },
    { ...operation, name: `${owner}.rows`, objectRole: "rows" },
  ];
}

const dataQuery = entityTestOperations("data-query");
const dataCollection = entityTestOperations("data-collection");

const operations = [
  ...rowOperations("data-collection", "view.collection"),
  ...rowOperations("data-query", "view.query"),
];

void test("query links use later row sources even when the first collection is empty", async () => {
  const hrefs = await loadQueryHrefs(
    operations,
    (name) =>
      Promise.resolve({
        items: name === dataQuery.list.name ? [{ id: "q-people", sourceOperation: "person.list" }] : [],
      }),
    new AbortController().signal,
  );
  assert.equal(hrefs.get("person.list"), "#object/view.query/q-people");
});

void test("a failed row collection does not hide links from another collection", async () => {
  const hrefs = await loadQueryHrefs(
    operations,
    (name) =>
      name === dataCollection.list.name
        ? Promise.reject(new Error("collection unavailable"))
        : Promise.resolve({ items: [{ id: "q-task", sourceOperation: "task.list" }] }),
    new AbortController().signal,
  );
  assert.equal(hrefs.get("task.list"), "#object/view.query/q-task");
});

void test("sidebar route resolution rejects contextual queries and missing object access", async () => {
  const [list, rows] = rowOperations("fixture", "fixture.query");
  assert.ok(list?.collection && rows);
  const collection = { ...list.collection, detail: { operation: "fixture.get", idField: "id", inputField: "id" } };
  const ops = [
    { ...list, collection },
    rows,
    { name: "fixture.schema", owner: "fixture", description: "Schema" },
    { name: "fixture.get", owner: "fixture", description: "Object" },
  ];
  const invoke = () =>
    Promise.resolve({
      items: [
        { id: "contextual", sourceOperation: "source.list", requiredParentRelation: "parent" },
        { id: "standalone", sourceOperation: "source.list" },
      ],
    });
  const signal = new AbortController().signal;
  assert.deepEqual(await loadQueryHrefs(ops.slice(0, -1), invoke, signal, true), new Map());
  assert.equal(
    (await loadQueryHrefs(ops, invoke, signal, true)).get("source.list"),
    "#object/fixture.query/standalone",
  );
});
