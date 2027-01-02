import type { KernelValue } from "../packages/kernel/src/observability.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";

void test("redacts nested secrets and handles special values and cycles", () => {
  const kernel = createKernel();
  let fields: Readonly<Record<string, KernelValue>> = {};
  kernel.observability.logs.subscribe((entry) => {
    fields = entry.fields;
  });
  const repeated = { safe: 42, cookie: "hidden" };
  const cyclic: { repeated: typeof repeated; self?: KernelValue } = { repeated };
  cyclic.self = cyclic;
  const error = Object.assign(new Error("timeout"), { credentials: "hidden" });
  const date = new Date("2020-01-01T00:00:00Z");
  kernel.observability.logger("t", "s").log("test", {
    cyclic,
    repeated,
    error,
    date,
    nested: [{ privateKey: "hidden", passwd: "hidden", passphrase: "hidden", ok: true }],
  });
  assert.deepEqual(fields.cyclic, { repeated: { safe: 42, cookie: "[REDACTED]" }, self: "[Circular]" });
  assert.deepEqual(fields.repeated, { safe: 42, cookie: "[REDACTED]" });
  assert.deepEqual(fields.error, { name: "Error", message: "timeout", credentials: "[REDACTED]" });
  assert.deepEqual(fields.date, date);
  assert.notEqual(fields.date, date);
  assert.deepEqual(fields.nested, [
    { privateKey: "[REDACTED]", passwd: "[REDACTED]", passphrase: "[REDACTED]", ok: true },
  ]);
});

void test("duplicate subscriptions are independently disposable", () => {
  const context = createKernel().observability;
  let count = 0;
  const listener = (): void => {
    count++;
  };
  const one = context.logs.subscribe(listener);
  const two = context.logs.subscribe(listener);
  void one();
  context.logger("t", "s").log("test");
  assert.equal(count, 1);
  void two();
});

void test("subscriptions follow consumer lifetime and logs redact fields", async () => {
  const kernel = createKernel();
  let events = 0;
  const context = kernel.observability;
  const consumer: Plugin = {
    manifest: { version: "0.1.0", id: "consumer", requires: [], provides: [] },
    setup(ctx) {
      ctx.effect(() =>
        context.logs.subscribe((entry) => {
          assert.deepEqual(entry.fields, { password: "[REDACTED]", traceId: "t", spanId: "s" });
          events++;
        }),
      );
    },
  };
  const withConsumer = createKernel({ plugins: [consumer], grants: { consumer: {} } });
  await withConsumer.start();
  context.logger("t", "s").log("message", { password: "visible" });
  assert.equal(events, 1);
  await withConsumer.stop();
  context.logger("t", "s").log("message", { password: "visible" });
  assert.equal(events, 1);
  context.increment("calls");
  assert.equal(context.metric("calls"), 1);
});
