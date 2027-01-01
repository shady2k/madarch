import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { installLocalization, localization, type Localization } from "../packages/contracts/i18n/src/index.ts";
import type { JsonValue } from "../packages/contracts/object/src/index.ts";
import { redactAuditValue } from "../packages/operation-scope/src/redact.ts";
import { formatEventJson } from "../plugins/page/logs/src/json-format.ts";
import { receiptResponseDetail } from "../plugins/page/logs/src/messages.ts";

void test("formatEventJson expands valid JSON object and array strings inside safeArgs", () => {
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
  const formatted = formatEventJson(JSON.stringify(input, null, 2));
  assert.equal(formatted.hasExpanded, true);
  assert.match(formatted.formatted, /"schema_version": 1/);
  assert.doesNotMatch(formatted.formatted, /\\"schema_version\\"/);
  assert.match(formatted.raw, /\\"schema_version\\"/);
  assert.match(formatted.formatted, /"tags": \[\n\s+"one",\n\s+"two"\n\s+\]/);
  assert.match(formatted.formatted, /"broken": "\{not-json"/);
  assert.match(formatted.formatted, /"scalar": "42"/);
  assert.match(formatted.formatted, /"plain": "hello world"/);
});

void test("formatEventJson handles deeply nested, padded, malformed, and primitive JSON strings", () => {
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
  const formatted = formatEventJson(JSON.stringify(input, null, 2));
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

void test("formatEventJson preserves prototype-named keys as data without polluting prototypes", () => {
  const protoPayload = JSON.parse('{"constructor":"demo","prototype":true,"__proto__":null}') as Record<
    string,
    JsonValue
  >;
  const protoOut = formatEventJson(JSON.stringify(protoPayload, null, 2));
  assert.equal(protoOut.formatted, JSON.stringify(protoPayload, null, 2));
  assert.equal(protoOut.raw, JSON.stringify(protoPayload, null, 2));
  assert.equal(protoOut.hasExpanded, false);

  const nestedWithProto = {
    ok: true,
    list: [JSON.parse('{"constructor":"item","__proto__":{"polluted":true}}')],
    nested: '{"constructor":"demo","prototype":true,"__proto__":null}',
  };
  const expanded = formatEventJson(JSON.stringify(nestedWithProto, null, 2));
  assert.equal(expanded.hasExpanded, true);
  assert.equal(expanded.raw, JSON.stringify(nestedWithProto, null, 2));
  const reparsed = JSON.parse(expanded.formatted) as {
    ok: boolean;
    list: Record<string, JsonValue>[];
    nested: Record<string, JsonValue>;
  };
  assert.equal(reparsed.ok, true);
  assert.equal(reparsed.nested["constructor"], "demo");
  assert.equal(reparsed.nested["prototype"], true);
  assert.equal(Object.hasOwn(reparsed.nested, "__proto__"), true);
  assert.equal(Object.getOwnPropertyDescriptor(reparsed.nested, "__proto__")?.value, null);
  assert.equal(reparsed.list[0]?.["constructor"], "item");
  assert.ok(reparsed.list[0]);
  assert.equal(Object.hasOwn(reparsed.list[0], "__proto__"), true);
  assert.equal("polluted" in {}, false);
});

void test("formatEventJson caps nested string and container depth without stack overflow or quadratic growth", () => {
  const plainOut = formatEventJson(JSON.stringify({ operation: "op.get", args: { id: "abc", count: 2 } }, null, 2));
  assert.equal(plainOut.hasExpanded, false);
  assert.equal(plainOut.formatted, plainOut.raw);

  let deepStrings = JSON.stringify({ leaf: true });
  for (let i = 0; i < 20; i++) deepStrings = JSON.stringify({ wrap: deepStrings });
  const deepStringOut = formatEventJson(JSON.stringify({ args: { deepStrings } }, null, 2));
  assert.equal(deepStringOut.hasExpanded, true);
  assert.equal(deepStringOut.raw, JSON.stringify({ args: { deepStrings } }, null, 2));

  const deepArrays = "[".repeat(5000) + "]".repeat(5000);
  const deepObjects = '{"a":'.repeat(5000) + "1" + "}".repeat(5000);
  const containerInput = { args: { deepArrays, deepObjects } };
  const containerOut = formatEventJson(JSON.stringify(containerInput, null, 2));
  assert.equal(containerOut.hasExpanded, false);
  assert.equal(containerOut.formatted, containerOut.raw);
  assert.equal(containerOut.raw, JSON.stringify(containerInput, null, 2));
});

void test("receipt write through redactAuditValue to formatEventJson preserves large integers and redacts secrets", () => {
  const input = {
    source:
      '{"meta":{"record_id":9007199254740993,"neg":-9007199254740993,"big":123456789012345678901234567890,"dec":1.50},"api_key":"sk-12345678901234567890","note":"Bearer abcdef1234567890"}',
  };
  const redacted = redactAuditValue(input);
  const ui = formatEventJson(JSON.stringify(redacted, null, 2));
  assert.equal(ui.hasExpanded, true);
  assert.match(ui.formatted, /"record_id": 9007199254740993/);
  assert.doesNotMatch(ui.formatted, /9007199254740992/);
  assert.match(ui.formatted, /"neg": -9007199254740993/);
  assert.match(ui.formatted, /"big": 123456789012345678901234567890/);
  assert.match(ui.formatted, /"dec": 1\.50/);
  assert.match(ui.raw, /9007199254740993/);
  assert.doesNotMatch(ui.raw, /9007199254740992/);
  assert.doesNotMatch(ui.formatted, /sk-12345678901234567890/);
  assert.doesNotMatch(ui.raw, /sk-12345678901234567890/);
  assert.doesNotMatch(ui.formatted, /abcdef1234567890/);
  assert.match(ui.formatted, /"api_key": "\[REDACTED\]"/);
});

const makeLocale = (language: string): Localization => ({
  language: () => language,
  languages: () => [language],
  select: () => undefined,
  subscribe: () => () => undefined,
  translate: (_namespace, dicts, key) => dicts[language]?.[key] ?? dicts.en?.[key] ?? key,
});

const archifyReceipt = (message: string) => ({
  topic: "operation.receipt",
  payload: { outcome: "failed", response: { kind: "internal", code: "render_failed", message } },
});

void test("receiptResponseDetail localizes known Archify diagnostics in ru and en", () => {
  const previous = localization();
  try {
    installLocalization(makeLocale("ru"));
    assert.equal(
      receiptResponseDetail(archifyReceipt("Component label does not fit inside its box"))?.message,
      "Подпись компонента не помещается в блок",
    );
    assert.equal(
      receiptResponseDetail(archifyReceipt("Archify rendering failed"))?.message,
      "Не удалось отрендерить диаграмму Archify",
    );
    installLocalization(makeLocale("en"));
    const enDetail = receiptResponseDetail(archifyReceipt("Component label does not fit inside its box"));
    assert.ok(enDetail);
    assert.equal(enDetail.code, "render_failed");
    assert.equal(enDetail.message, "Component label does not fit inside its box");
  } finally {
    installLocalization(previous);
  }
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
      nested:
        '{"id":9007199254740993,"neg":-9007199254740993,"big":123456789012345678901234567890,"dec":1.50,"sci":1e+30,"ids":[9007199254740993,9007199254740995]}',
      deep: JSON.stringify({ inner: '{"exact":9007199254740993}' }),
    },
  };
  const out = formatEventJson(JSON.stringify(input, null, 2));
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

void test("formatEventJson skips expanding nested JSON strings when JSON.rawJSON is unavailable", () => {
  const input = {
    operation: "records.sync",
    args: {
      nested: '{"id":9007199254740993,"name":"alpha"}',
    },
  };
  const rawJsonDesc = Object.getOwnPropertyDescriptor(JSON, "rawJSON");
  Object.defineProperty(JSON, "rawJSON", { value: undefined, configurable: true, writable: true });
  try {
    const out = formatEventJson(JSON.stringify(input, null, 2));
    assert.equal(out.hasExpanded, false);
    assert.equal(out.raw, JSON.stringify(input, null, 2));
    assert.equal(out.formatted, out.raw);
    assert.match(out.formatted, /9007199254740993/);
    assert.doesNotMatch(out.formatted, /9007199254740992/);
  } finally {
    if (rawJsonDesc) Object.defineProperty(JSON, "rawJSON", rawJsonDesc);
  }
});

void test("formatEventJson preserves numbers in the outer JSON source while expanding nested strings", () => {
  const raw = String.raw`{"exact":9007199254740993,"nested":"{\"a\":1}"}`;
  const result = formatEventJson(raw);
  assert.equal(result.raw, raw);
  assert.match(result.formatted, /"exact": 9007199254740993/);
  assert.match(result.formatted, /"nested": \{/);
  assert.deepEqual(formatEventJson("not JSON"), { formatted: "not JSON", raw: "not JSON", hasExpanded: false });
});
