import assert from "node:assert/strict";
import { test } from "node:test";
import { withStorage } from "./pg-helpers.ts";

void test("outbox SQL preserves rows from every statement in a broker batch", async () => {
  await withStorage("broker-batch", 1, async (store) => {
    const result = await store.outbox.execute("BEGIN; SELECT 1 AS step; SELECT 2 AS step; COMMIT");
    assert.deepEqual(result.rows, [{ step: 1 }, { step: 2 }]);
  });
});
