import assert from "node:assert/strict";
import { test } from "bun:test";
import { integer, parseOwner, type KeyEdge } from "../packages/entity-runtime/src/schema.ts";

const keyEdge: KeyEdge = { role: "container", relationType: "partOf", side: "from", target: "service" };

test("owner input preserves omission, authorization and nonblank identifiers", () => {
  assert.equal(parseOwner({}, undefined), undefined);
  assert.equal(parseOwner({ keyEdge }, undefined), undefined);
  assert.equal(parseOwner({ keyEdge }, " svc-1 "), " svc-1 ");
  assert.throws(() => parseOwner({}, null), /Unexpected ownerId/);
  assert.throws(() => parseOwner({ keyEdge }, null), /Expected string/);
  assert.throws(() => parseOwner({ keyEdge }, "  "), /Expected string/);
});

test("integer input preserves defaults, inclusive bounds and the field-specific error", () => {
  assert.equal(integer(undefined, 100, 1, 500), 100);
  assert.equal(integer(undefined, 0, 1, Number.MAX_SAFE_INTEGER, "expectedVersion"), 0);
  assert.equal(integer(1, 100, 1, 500), 1);
  assert.equal(integer(500, 100, 1, 500), 500);
  assert.equal(integer(Number.MAX_SAFE_INTEGER, 0, 1, Number.MAX_SAFE_INTEGER), Number.MAX_SAFE_INTEGER);
  for (const input of [null, "1", 1.5, 0, 501, Number.NaN]) {
    assert.throws(() => integer(input, 100, 1, 500), /Invalid pagination/);
  }
  assert.throws(() => integer(0, 0, 1, Number.MAX_SAFE_INTEGER, "expectedVersion"), /Invalid expectedVersion/);
});

test("integer input rejects unsafe integers even if the configured range would include them", () => {
  assert.throws(() => integer(Number.MAX_SAFE_INTEGER + 1, 0, 0, Number.MAX_VALUE), /Invalid pagination/);
});
