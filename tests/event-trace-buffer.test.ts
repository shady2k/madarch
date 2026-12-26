import assert from "node:assert/strict";
import { test } from "node:test";
import { createTracing } from "../packages/kernel/src/tracing.ts";
import { observability } from "../packages/kernel/src/observability.ts";
import { TraceBuffer } from "../plugins/data/graph-operations/src/trace-buffer.ts";
import { selfTime } from "../plugins/ui/trace-tree/src/browser.tsx";

void test("captures a kernel operation branch without nested receipts, payloads or free-form names", async () => {
  const telemetry = observability();
  const tracing = createTracing(telemetry);
  const buffer = new TraceBuffer(12);
  telemetry.logs.subscribe((entry) => {
    buffer.observe(entry);
  });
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
