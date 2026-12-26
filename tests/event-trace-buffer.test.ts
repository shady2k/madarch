import assert from "node:assert/strict";
import { test } from "node:test";
import { createTracing } from "../packages/kernel/src/tracing.ts";
import { observability } from "../packages/kernel/src/observability.ts";
import { TraceBuffer } from "../plugins/data/graph-operations/src/trace-buffer.ts";
import { selfTime } from "../plugins/ui/trace-tree/src/browser.tsx";

function capture(limit: number) {
  const telemetry = observability();
  const tracing = createTracing(telemetry);
  const buffer = new TraceBuffer(limit);
  telemetry.logs.subscribe((entry) => {
    buffer.observe(entry);
  });
  return { tracing, buffer };
}

void test("captures a kernel operation branch without nested receipts, payloads or free-form names", async () => {
  const { tracing, buffer } = capture(12);
  const read = await tracing.withSpan(
    "operations.invoke",
    async () => {
      const root = tracing.currentSpan();
      assert.ok(root);
      await Promise.all([
        tracing.withSpan("private value", () => Promise.resolve()),
        tracing.withSpan("operations.invoke", () => tracing.withSpan("nested private value", () => undefined), {
          plugin: "operations",
        }),
      ]);
      return () => buffer.read(root.spanId, root.traceId);
    },
    { plugin: "operations" },
  );
  const trace = read();
  assert.equal(trace.complete, true);
  assert.equal(trace.spans.length, 2);
  assert.ok(!JSON.stringify(trace).includes("private"));
  assert.equal(trace.spans.filter((span) => span.parentSpanId).length, 1);
  assert.ok(trace.spans.every((span) => span.startOffsetMs >= 0));
  assert.ok(trace.spans.some((span) => span.parentSpanId && span.span === "span"));
});

void test("keeps real child span names and safe plugin/error code but rejects unsafe identifiers", async () => {
  const { tracing, buffer } = capture(32);
  const read = await tracing.withSpan(
    "operations.invoke",
    async () => {
      const root = tracing.currentSpan();
      assert.ok(root);
      await tracing.withSpan("graph.storage.read", () => Promise.resolve(), { plugin: "graph" });
      await tracing.withSpan("unsafe name with private text", () => Promise.resolve(), {
        plugin: "bad plugin value",
      });
      await tracing
        .withSpan(
          "graph.read",
          () => Promise.reject(Object.assign(new Error("private body"), { code: "E_PRIVATE_TOKEN_VALUE_1234567890" })),
          { plugin: "graph" },
        )
        .catch(() => undefined);
      return () => buffer.read(root.spanId, root.traceId);
    },
    { plugin: "operations" },
  );
  const trace = read();
  assert.equal(trace.complete, true);
  const names = trace.spans.map((span) => span.span);
  assert.ok(names.every((name) => name.length <= 128));
  assert.ok(names.includes("graph.storage.read"));
  assert.ok(names.includes("graph.read"));
  assert.ok(!JSON.stringify(trace).includes("child.span"));
  assert.ok(!JSON.stringify(trace).includes("private"));
  assert.ok(!JSON.stringify(trace).includes("bad plugin value"));
  const readSpan = trace.spans.find((span) => span.span === "graph.read");
  assert.ok(readSpan);
  assert.equal(readSpan.plugin, "graph");
  assert.equal(readSpan.errorType, "Error");
  assert.equal(readSpan.errorCode, "E_PRIVATE_TOKEN_VALUE_1234567890");
  const unsafe = trace.spans.find((span) => span.span === "span");
  assert.ok(unsafe);
  assert.equal(unsafe.plugin, undefined);
});

void test("rejects over-long span names and error codes while keeping the fallback", async () => {
  const { tracing, buffer } = capture(32);
  const read = await tracing.withSpan(
    "operations.invoke",
    async () => {
      const root = tracing.currentSpan();
      assert.ok(root);
      await tracing.withSpan("x".repeat(200), () => Promise.resolve(), { plugin: "graph" });
      await tracing
        .withSpan(
          "graph.long",
          () => Promise.reject(Object.assign(new Error("private body"), { code: "E".repeat(200) })),
          { plugin: "graph" },
        )
        .catch(() => undefined);
      return () => buffer.read(root.spanId, root.traceId);
    },
    { plugin: "operations" },
  );
  const trace = read();
  assert.ok(trace.spans.every((span) => span.span.length <= 128));
  assert.ok(trace.spans.some((span) => span.span === "span"));
  const longCode = trace.spans.find((span) => span.span === "graph.long");
  assert.ok(longCode);
  assert.equal(longCode.errorType, "Error");
  assert.equal(longCode.errorCode, undefined);
  assert.ok(!JSON.stringify(trace).includes("E".repeat(200)));
});

void test("counts overlapping child intervals once", () => {
  const root = { spanId: "root", span: "operation", status: "ok" as const, startOffsetMs: 0, durationMs: 100 };
  assert.equal(
    selfTime(root, [
      { ...root, startOffsetMs: 10, durationMs: 50 },
      { ...root, startOffsetMs: 40, durationMs: 30 },
    ]),
    40,
  );
});
