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

test("list query validates relation filters before forwarding them", () => {
  const relation = { originId: "root", key: "contains", direction: "out" };
  const query = buildNodeListQuery("fixture", { relations: [{ ...relation, extra: true }] });
  assert.deepEqual(query.relations, [relation]);
  assert.equal(buildNodeListQuery("fixture", { relations: [] }).relations, undefined);
  for (const invalid of [null, { ...relation, key: " " }, { ...relation, direction: "both" }]) {
    assert.throws(() => buildNodeListQuery("fixture", { relations: [relation, invalid] }), /Invalid relation filter/);
  }
});
