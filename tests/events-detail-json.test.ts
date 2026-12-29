import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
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
  assert.deepEqual(JSON.parse(JSON.stringify(out.args.source)), {
    schema_version: 1,
    title: "Demo",
    nodes: [{ id: "a" }],
  });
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

void test("formatNestedJson handles deeply nested, padded, malformed, and primitive JSON strings", () => {
  const inner = JSON.stringify({ level: 3, escaped: 'a"b', unicode: "привет" });
  const mid = JSON.stringify({ level: 2, inner, arr: [JSON.stringify({ x: 1 }), "plain", 5] });
  const input = {
    args: {
      outer: `  ${mid}  `,
      emptyObj: "{}",
      emptyArr: "[]",
      malformedObj: "{not-json",
      malformedArr: "[1,2",
      primNum: "42",
      primBool: "true",
      primNull: "null",
      primStr: JSON.stringify("hello"),
    },
  };
  const formatted = formatEventJson(input);
  assert.equal(formatted.hasExpanded, true);
  assert.equal(formatted.raw, JSON.stringify(input, null, 2));
  assert.match(formatted.formatted, /"level": 3/);
  assert.match(formatted.formatted, /"unicode": "привет"/);
  assert.match(formatted.formatted, /"x": 1/);
  assert.match(formatted.formatted, /"primNum": "42"/);
  assert.match(formatted.formatted, /"primBool": "true"/);
  assert.match(formatted.formatted, /"primNull": "null"/);
  assert.match(formatted.formatted, /"malformedObj": "\{not-json"/);
  assert.match(formatted.formatted, /"malformedArr": "\[1,2"/);
});

void test("formatNestedJson preserves prototype-named keys as data without polluting prototypes", () => {
  const protoPayload = JSON.parse(`{"constructor":"demo","prototype":true,"__proto__":null}`) as Record<
    string,
    unknown
  >;
  const protoOut = formatEventJson(protoPayload);
  assert.equal(protoOut.formatted, JSON.stringify(protoPayload, null, 2));
  assert.equal(protoOut.raw, JSON.stringify(protoPayload, null, 2));
  assert.equal(protoOut.hasExpanded, false);

  const nestedWithProto = {
    ok: true,
    list: [JSON.parse(`{"constructor":"item","__proto__":{"polluted":true}}`)],
    nested: `{"constructor":"demo","prototype":true,"__proto__":null}`,
  };
  const expanded = formatEventJson(nestedWithProto);
  assert.equal(expanded.hasExpanded, true);
  assert.equal(expanded.raw, JSON.stringify(nestedWithProto, null, 2));
  const reparsed = JSON.parse(expanded.formatted) as {
    ok: boolean;
    list: Record<string, unknown>[];
    nested: Record<string, unknown>;
  };
  assert.equal(reparsed.ok, true);
  assert.equal(reparsed.nested["constructor"], "demo");
  assert.equal(reparsed.nested["prototype"], true);
  assert.equal(Object.hasOwn(reparsed.nested, "__proto__"), true);
  assert.equal(Object.getOwnPropertyDescriptor(reparsed.nested, "__proto__")?.value, null);
  assert.equal(reparsed.list[0]?.["constructor"], "item");
  assert.ok(reparsed.list[0]);
  assert.equal(Object.hasOwn(reparsed.list[0], "__proto__"), true);
  assert.equal(({} as Record<string, unknown>).polluted, undefined);

  const cleaned = formatNestedJson(nestedWithProto) as { nested: Record<string, unknown> };
  assert.equal(Object.getPrototypeOf(cleaned.nested), null);
  assert.ok(["__proto__", "constructor", "prototype"].every((k) => Object.hasOwn(cleaned.nested, k)));
});

void test("formatNestedJson caps recursion depth and preserves raw", () => {
  const plainOut = formatEventJson({ operation: "op.get", args: { id: "abc", count: 2 } });
  assert.equal(plainOut.hasExpanded, false);
  assert.equal(plainOut.formatted, plainOut.raw);
  let deep = JSON.stringify({ leaf: true });
  for (let i = 0; i < 20; i++) deep = JSON.stringify({ wrap: deep });
  const deepOut = formatEventJson({ args: { deep } });
  assert.equal(deepOut.hasExpanded, true);
  assert.equal(deepOut.raw, JSON.stringify({ args: { deep } }, null, 2));
});

void test("receiptResponseDetail extracts label, code, and message for failed receipts", () => {
  const detail = receiptResponseDetail({
    topic: "operation.receipt",
    payload: {
      outcome: "failed",
      response: { kind: "internal", code: "E_RENDER", message: "Archify renderer failed: component-label-overflow" },
    },
  });
  assert.ok(detail);
  assert.equal(detail.code, "E_RENDER");
  assert.equal(detail.message, "Archify renderer failed: component-label-overflow");
  assert.ok(detail.label);
});

void test("receiptResponseDetail handles all receipt response kinds and ignores non-receipt or blank fields", () => {
  const kinds = ["aborted", "validation", "denied", "internal", "object", "array", "value", "empty"] as const;
  for (const kind of kinds) {
    const detail = receiptResponseDetail({
      topic: "operation.receipt",
      payload: { outcome: "failed", response: { kind, code: "   ", message: "" } },
    });
    assert.ok(detail, `expected detail for kind=${kind}`);
    assert.ok(detail.label, `expected label for kind=${kind}`);
    assert.equal(detail.code, undefined);
    assert.equal(detail.message, undefined);
  }
  assert.equal(
    receiptResponseDetail({ topic: "other.topic", payload: { response: { kind: "internal", message: "x" } } }),
    undefined,
  );
  assert.equal(
    receiptResponseDetail({ topic: "operation.receipt", payload: { response: { kind: "unknown" } } }),
    undefined,
  );
});

void test("event-detail locale keys exist in both en.json and ru.json", () => {
  const base = resolve("plugins/page/logs");
  const source = readFileSync(resolve(base, "src/event-detail.tsx"), "utf8");
  const en = JSON.parse(readFileSync(resolve(base, "locales/en.json"), "utf8")) as Record<string, string>;
  const ru = JSON.parse(readFileSync(resolve(base, "locales/ru.json"), "utf8")) as Record<string, string>;
  const keys = new Set([...source.matchAll(/\bt\("([^"]+)"\)/g)].map((m) => m[1] ?? "").filter(Boolean));
  assert.ok(keys.has("error-code"), "expected event-detail.tsx to use error-code key");
  for (const key of keys) {
    assert.ok(typeof en[key] === "string" && en[key].trim().length > 0, `missing en.json key: ${key}`);
    assert.ok(typeof ru[key] === "string" && ru[key].trim().length > 0, `missing ru.json key: ${key}`);
  }
});

void test("formatEventJson preserves out-of-range numeric literals and raw source verbatim", () => {
  const input = {
    operation: "records.sync",
    args: {
      nested: `{"id":9007199254740993,"neg":-9007199254740993,"big":123456789012345678901234567890,"dec":1.50,"sci":1e+30,"ids":[9007199254740993,9007199254740995]}`,
      deep: JSON.stringify({ inner: `{"exact":9007199254740993}` }),
    },
  };
  const out = formatEventJson(input);
  assert.equal(out.hasExpanded, true);
  assert.equal(out.raw, JSON.stringify(input, null, 2));
  assert.match(out.formatted, /"id": 9007199254740993/);
  assert.doesNotMatch(out.formatted, /9007199254740992/);
  assert.match(out.formatted, /"neg": -9007199254740993/);
  assert.match(out.formatted, /"big": 123456789012345678901234567890/);
  assert.match(out.formatted, /"dec": 1\.50/);
  assert.match(out.formatted, /"sci": 1e\+30/);
  assert.match(out.formatted, /9007199254740995/);
  assert.match(out.formatted, /"exact": 9007199254740993/);
});
