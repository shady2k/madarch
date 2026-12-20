import assert from "node:assert/strict";
import { test } from "node:test";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin, ServiceToken } from "../packages/plugin-api/src/index.ts";
import { createTelemetry } from "../plugins/platform/telemetry/src/index.ts";

const token: ServiceToken<number> = { name: "sample", version: "1.0.0" };
const grants = { telemetry: { observeLogs: true, provide: [token] } };

const probe = (id: string, setup: Plugin["setup"]): Plugin => ({
  manifest: { id, requires: [], provides: [] },
  setup,
});

function failureSession() {
  const written: string[] = [];
  const failures = ["sync failure", "async failure"];
  const seen: string[] = [];
  const receive = createTelemetry((line) => {
    const { message } = JSON.parse(line) as { message: string };
    if (!failures.includes(message)) return;
    assert.ok(kernel.observability.records().some((entry) => entry.message === message));
    written.push(message);
    if (message === "sync failure") throw new Error(message);
    return Promise.reject(new Error(message));
  });
  const kernel = createKernel({
    grants: { ...grants, neighbor: { observeLogs: true }, denied: {} },
    plugins: [
      {
        ...receive,
        manifest: { ...receive.manifest, provides: [token] },
        async setup(ctx) {
          await receive.setup(ctx);
          ctx.provide(token, 1);
        },
      },
      probe("denied", (ctx) => {
        assert.equal(Object.hasOwn(ctx, "logs"), false);
      }),
      probe("neighbor", (ctx) => {
        assert.ok(ctx.logs);
        const logs = ctx.logs;
        ctx.effect(() =>
          logs.subscribe(({ message }) => {
            if (failures.includes(message)) seen.push(message);
          }),
        );
      }),
    ],
  });
  return { kernel, written, seen, failures };
}

void test("logs require a grant and subscriber failures preserve journal and delivery", async () => {
  const { kernel, written, seen, failures } = failureSession();
  await kernel.start();
  const metric = () => kernel.observability.metric("observability.subscriber_failure");
  const before = metric();
  kernel.observability.emit("sync failure");
  assert.equal(metric(), before + 1);
  kernel.observability.emit("async failure");
  await Promise.resolve();
  assert.equal(metric(), before + 2);
  kernel.observability.emit("serialization failure", { number: 1n });
  assert.equal(metric(), before + 3);
  assert.ok(kernel.observability.records().some((entry) => entry.message === "serialization failure"));
  assert.deepEqual(written, failures);
  assert.deepEqual(seen, failures);
  assert.equal(await kernel.use(token, (value) => value), 1);
  await kernel.stop();
});
