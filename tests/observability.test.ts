import { test } from "node:test";
import assert from "node:assert/strict";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";

void test("migration completes before activation and failure prevents setup", async () => {
  let applied = 0;
  let activated = 0;
  const plugin: Plugin = {
    manifest: { id: "example", requires: [], provides: [] },
    migrations: [
      {
        id: "one",
        apply: () => {
          applied++;
        },
      },
    ],
    setup: () => {
      assert.equal(applied, 1);
      activated++;
    },
  };
  const kernel = createKernel({ plugins: [plugin] });
  await kernel.start();
  await kernel.start();
  assert.equal(applied, 1);
  assert.equal(activated, 1);
  await kernel.stop();
  plugin.migrations = [
    {
      id: "fail",
      apply: () => {
        throw new Error("migration failed");
      },
    },
  ];
  const failed = createKernel({ plugins: [plugin] });
  await assert.rejects(failed.start(), /migration failed/);
  assert.equal(activated, 1);
});

void test("subscriptions follow consumer lifetime and logs redact fields", async () => {
  const kernel = createKernel();
  let events = 0;
  const context = kernel.observability;
  const consumer: Plugin = {
    manifest: { id: "consumer", requires: [], provides: [] },
    setup(ctx) {
      ctx.effect(() =>
        context.logs.subscribe((entry) => {
          assert.deepEqual(entry.fields, { password: "[REDACTED]", traceId: "t", spanId: "s" });
          events++;
        }),
      );
    },
  };
  const withConsumer = createKernel({ plugins: [consumer] });
  await withConsumer.start();
  context.logger("t", "s").log("message", { password: "visible" });
  assert.equal(events, 1);
  await withConsumer.stop();
  context.logger("t", "s").log("message", { password: "visible" });
  assert.equal(events, 1);
  context.increment("calls");
  assert.equal(context.metric("calls"), 1);
});
