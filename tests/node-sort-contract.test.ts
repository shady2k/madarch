import assert from "node:assert/strict";
import { test } from "node:test";
import {
  compareCodePoints,
  compareNodeSortTieBreaker,
  compareNodeSortValue,
  foldNodeSortCase,
  toNodeSortString,
} from "../packages/contracts/graph/src/index.ts";
import { compareNodeSort } from "../plugins/data/graph/src/node-page.ts";

void test("node sort contract normalizes values and folds case deterministically", () => {
  assert.equal(toNodeSortString("abc"), "abc");
  assert.equal(toNodeSortString(42), "42");
  assert.equal(toNodeSortString(1.0), "1");
  assert.equal(toNodeSortString(-0), "0");
  assert.equal(toNodeSortString(1e-7), "0.0000001");
  assert.equal(toNodeSortString(-1e-7), "-0.0000001");
  assert.equal(toNodeSortString(1e21), "1000000000000000000000");
  assert.equal(toNodeSortString(Number.NaN), "");
  assert.equal(toNodeSortString(true), "true");
  assert.equal(toNodeSortString(null), "");
  assert.equal(toNodeSortString(undefined), "");
  assert.equal(toNodeSortString({ a: 1 }), "");
  assert.equal(toNodeSortString([1, 2]), "");
  assert.equal(foldNodeSortCase("АБВЁXYZ"), "абвёxyz");
  assert.equal(compareNodeSortValue("А", "а"), 0);
});

void test("node sort contract orders digits before text with code-point comparison", () => {
  assert.equal(compareNodeSortValue(1e-7, "1e-7"), -1);
  assert.equal(compareNodeSortValue("2", "A"), -1);
  assert.equal(compareNodeSortValue("A", "2"), 1);
  assert.equal(compareNodeSortValue("0", "a"), -1);
  assert.equal(compareNodeSortValue("item 2", "item A"), -1);
  assert.equal(compareNodeSortValue("item 2", "item 10"), -1);

  // Leading zeros normalize equally
  assert.equal(compareNodeSortValue("0", "00"), 0);
  assert.equal(compareNodeSortValue("02", "2"), 0);

  // Case folding
  assert.equal(compareNodeSortValue("a", "A"), 0);
  assert.equal(compareNodeSortValue("a", "B"), -1);

  // Arbitrary precision integer comparison
  assert.equal(compareNodeSortValue("99999999999999999999", "100000000000000000000"), -1);

  // Empty sorts before any non-empty token
  assert.equal(compareNodeSortValue("", "0"), -1);
  assert.equal(compareNodeSortValue(null, " "), -1);

  // Code-point (UTF-8 / COLLATE "C") order
  assert.equal(compareCodePoints("B", "a"), -1);
  assert.equal(compareNodeSortTieBreaker("node:B", "node:a"), -1);
});

void test("compareNodeSort keeps id tie-breaker ascending in both directions", () => {
  const rows = [
    { id: "b", title: "A" },
    { id: "a", title: "a" },
    { id: "c", title: "2" },
    { id: "d", title: "10" },
  ];
  const asc = [...rows].sort((x, y) => compareNodeSort(x, y, { field: "title", direction: "asc" }));
  assert.deepEqual(
    asc.map((r) => r.id),
    ["c", "d", "a", "b"],
  );
  const desc = [...rows].sort((x, y) => compareNodeSort(x, y, { field: "title", direction: "desc" }));
  assert.deepEqual(
    desc.map((r) => r.id),
    ["a", "b", "d", "c"],
  );
});
