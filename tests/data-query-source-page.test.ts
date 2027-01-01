import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeSourcePage } from "../plugins/entity/data-query/src/eval.ts";

void test("data query keeps the page total and omits non-JSON cells and non-row items", () => {
  const nested = { labels: ["active", null], visible: true };
  assert.deepEqual(
    decodeSourcePage({
      items: [{ id: "one", nested, invalid: Number.NaN, absent: undefined }, null, ["not a row"]],
      total: 18,
    }),
    { rows: [{ id: "one", nested }], total: 18 },
  );
});

void test("data query accepts a bare row list and falls back to its decoded count", () => {
  const rows = [{ id: "one" }, { id: "two" }];
  assert.deepEqual(decodeSourcePage(rows), { rows, total: 2 });
  assert.deepEqual(decodeSourcePage({ items: rows, total: "2" }), { rows, total: 2 });
  assert.deepEqual(decodeSourcePage({ items: false, total: 7 }), { rows: [], total: 7 });
  assert.deepEqual(decodeSourcePage(null), { rows: [], total: 0 });
});
