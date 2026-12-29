import assert from "node:assert/strict";
import { test } from "node:test";
import { formatEventJson, formatNestedJson } from "../plugins/page/logs/src/json-format.ts";
import { receiptResponseDetail } from "../plugins/page/logs/src/messages.ts";

void test("formatNestedJson expands valid JSON object and array strings inside safeArgs", () => {
  const input = {
    operation: "archify.preview",
    args: {
      source: JSON.stringify({ schema_version: 1, title: "Demo", nodes: [{ id: "a" }] }),
      tags: JSON.stringify(["one", "two"]),
      broken: "{not-json",
      scalar: "42",
      plain: "hello world",
    },
  };
  const out = formatNestedJson(input) as {
    args: { source: unknown; tags: unknown; broken: string; scalar: string; plain: string };
  };
  assert.deepEqual(out.args.source, { schema_version: 1, title: "Demo", nodes: [{ id: "a" }] });
  assert.deepEqual(out.args.tags, ["one", "two"]);
  assert.equal(out.args.broken, "{not-json");
  assert.equal(out.args.scalar, "42");
  assert.equal(out.args.plain, "hello world");

  const formatted = formatEventJson(input);
  assert.equal(formatted.hasExpanded, true);
  assert.match(formatted.formatted, /"schema_version": 1/);
  assert.doesNotMatch(formatted.formatted, /\\"schema_version\\"/);
  assert.match(formatted.raw, /\\"schema_version\\"/);
});

void test("receiptResponseDetail extracts label, code, and message for failed receipts", () => {
  const detail = receiptResponseDetail({
    topic: "operation.receipt",
    payload: {
      outcome: "failed",
      response: {
        kind: "internal",
        code: "E_RENDER",
        message: "Archify renderer failed: component-label-overflow",
      },
    },
  });
  assert.ok(detail);
  assert.equal(detail.code, "E_RENDER");
  assert.equal(detail.message, "Archify renderer failed: component-label-overflow");
  assert.ok(detail.label);
});
