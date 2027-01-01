import assert from "node:assert/strict";
import { test } from "bun:test";
import { buildNodeListQuery } from "../packages/entity-runtime/src/list-query.ts";

test("list query forwards only the declared sort fields", () => {
  const query = buildNodeListQuery("fixture", { sort: { field: "title", direction: "desc", extra: true } });
  assert.deepEqual(query.sort, { field: "title", direction: "desc" });
  for (const sort of [null, [], { field: " ", direction: "asc" }, { field: "title", direction: "other" }]) {
    assert.equal(buildNodeListQuery("fixture", { sort }).sort, undefined);
  }
});

test("list query keeps existing pagination bounds and fallbacks", () => {
  const capped = buildNodeListQuery("fixture", { offset: 100001, limit: 900 });
  assert.equal(capped.offset, 100001);
  assert.equal(capped.limit, 500);
  const fallback = buildNodeListQuery("fixture", { offset: -1, limit: 0.5 });
  assert.equal(fallback.offset, 0);
  assert.equal(fallback.limit, 100);
});
