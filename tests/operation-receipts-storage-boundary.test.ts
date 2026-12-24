import assert from "node:assert/strict";
import { test } from "node:test";
import { createPostgresOperationReceipts } from "../plugins/storage/operation-receipts/src/index.ts";

void test("operation receipts require only the append-only event log", () => {
  assert.deepEqual(createPostgresOperationReceipts().manifest.requires, [{ name: "eventLog", version: "1.0.0" }]);
});
