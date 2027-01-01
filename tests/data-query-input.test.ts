import assert from "node:assert/strict";
import { test } from "node:test";
import {
  normalizeRowsInput,
  rowSetRequest,
  readStoredFilter,
  readStoredSort,
} from "../packages/entity-runtime/src/index.ts";

void test("query input normalizes pagination without changing relation scope", () => {
  const relationScope = { origin: { entityKind: "view.parent", id: " parent " }, key: "contains", direction: "out" };
  const input = rowSetRequest.parse({
    id: " query ",
    search: " term ",
    limit: 1000,
    offset: -1,
    contextRef: { id: " parent ", entityKind: " view.parent " },
    relationScope,
  });
  assert.deepEqual(normalizeRowsInput(input), {
    id: "query",
    search: "term",
    limit: 200,
    offset: 0,
    contextRef: { id: "parent", entityKind: "view.parent" },
    relationScope,
  });
  assert.deepEqual(normalizeRowsInput(rowSetRequest.parse({ id: "query" })), {
    id: "query",
    search: "",
    limit: 50,
    offset: 0,
  });
});

void test("query input rejects malformed nested settings and ignores malformed stored JSON", () => {
  assert.equal(rowSetRequest.safeParse({ id: "query", settings: { sort: { direction: "asc" } } }).success, false);
  assert.equal(readStoredFilter("{"), undefined);
  assert.equal(readStoredSort('{"field":"name","direction":"invalid"}'), undefined);
  assert.deepEqual(readStoredFilter('{"op":"eq","field":"status","value":"active"}'), {
    op: "eq",
    field: "status",
    value: "active",
  });
  assert.deepEqual(readStoredSort('{"field":"name","direction":"desc"}'), { field: "name", direction: "desc" });
});
