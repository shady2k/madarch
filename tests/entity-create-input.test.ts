import assert from "node:assert/strict";
import { test } from "bun:test";
import { unpackCreate } from "../packages/entity-runtime/src/input-schema.ts";

test("create input checks request and optional entity identifiers without replacing the payload", () => {
  const data = { requestId: "request-1", id: "node-1", name: "Fixture" };
  assert.deepEqual(unpackCreate(data), { requestId: "request-1", id: "node-1", data });
  assert.equal(unpackCreate(data).data, data);
  assert.equal(unpackCreate({ requestId: "request-2" }).id, undefined);
  for (const input of [{}, { requestId: 1 }, { requestId: " " }, { requestId: "ok", id: null }, null, []]) {
    assert.throws(() => unpackCreate(input), /Expected (object|string)/);
  }
});

test("create input checks nested JSON fields without replacing optional properties", () => {
  const data = { requestId: " request-1 ", evidence: { source: "fixture", lines: [2, 3] }, title: undefined };
  assert.equal(unpackCreate(data).requestId, data.requestId);
  assert.equal(unpackCreate(data).data, data);
  assert.throws(() => unpackCreate({ ...data, evidence: { source: new Date(0) } }), /JSON fields/);
});
