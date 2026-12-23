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

const operations = [
  ...rowOperations("data-collection", "view.collection"),
  ...rowOperations("data-query", "view.query"),
];

void test("query links use later row sources even when the first collection is empty", async () => {
  const hrefs = await loadQueryHrefs(
    operations,
    (name) =>
      Promise.resolve({
        items: name === "data-query.list" ? [{ id: "q-people", sourceOperation: "person.list" }] : [],
      }),
    new AbortController().signal,
  );
  assert.equal(hrefs.get("person.list"), "#object/view.query/q-people");
});

void test("a failed row collection does not hide links from another collection", async () => {
  const hrefs = await loadQueryHrefs(
    operations,
    (name) =>
      name === "data-collection.list"
        ? Promise.reject(new Error("collection unavailable"))
        : Promise.resolve({ items: [{ id: "q-task", sourceOperation: "task.list" }] }),
    new AbortController().signal,
  );
  assert.equal(hrefs.get("task.list"), "#object/view.query/q-task");
});
