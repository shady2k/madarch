import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin, PluginContext, ServiceToken } from "../packages/plugin-api/src/index.ts";
import { createTelemetry } from "../plugins/platform/telemetry/src/index.ts";

const token: ServiceToken<number> = { name: "sample", version: "1.0.0" };
const serializationFailure = "serialization failure";
const grants = { telemetry: { observeLogs: true, provide: [token] } };

const probe = (id: string, setup: Plugin["setup"]): Plugin => ({
  manifest: { version: "0.1.0", id, requires: [], provides: [] },
  setup,
});

function failureSession(t: TestContext) {
  const written: string[] = [];
  const failures = ["sync failure", "async failure"];
  const seen: string[] = [];
  const write = t.mock.fn((line: string) => {
    const { message } = JSON.parse(line) as { message: string };
    if (!failures.includes(message)) return;
    assert.ok(kernel.observability.records().some((entry) => entry.message === message));
    written.push(message);
    if (message === "sync failure") throw new Error(message);
    return Promise.reject(new Error(message));
  });
  const receive = createTelemetry(write);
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
            if (failures.includes(message) || message === serializationFailure) seen.push(message);
          }),
        );
      }),
    ],
  });
  return { kernel, written, seen, failures, write };
}

void test("logs require a grant and subscriber failures preserve journal and delivery", async (t) => {
  const { kernel, written, seen, failures, write } = failureSession(t);
  await kernel.start();
  const metric = () => kernel.observability.metric("observability.subscriber_failure");
  const before = metric();
  kernel.observability.emit("sync failure");
  assert.equal(metric(), before + 1);
  kernel.observability.emit("async failure");
  await Promise.resolve();
  assert.equal(metric(), before + 2);
  const callsBeforeSerialization = write.mock.callCount();
  kernel.observability.emit(serializationFailure, { number: 1n });
  assert.equal(write.mock.callCount(), callsBeforeSerialization);
  assert.equal(metric(), before + 3);
  assert.ok(kernel.observability.records().some((entry) => entry.message === serializationFailure));
  assert.deepEqual(written, failures);
  assert.deepEqual(seen, [...failures, serializationFailure]);
  assert.equal(await kernel.use(token, (value) => value), 1);
  await kernel.stop();
});

void test("telemetry hands its subscription disposer to the plugin effect", async (t) => {
  const dispose = t.mock.fn(() => {});
  const subscribe = t.mock.fn(() => dispose);
  const effect = t.mock.fn<PluginContext["effect"]>(() => () => {});
  const context: PluginContext = {
    get: () => undefined,
    provide: () => () => {},
    effect,
    signal: new AbortController().signal,
    log: { log() {} },
    withSpan: async (_name, fn) => fn(),
    logs: { subscribe },
  };

  await createTelemetry(() => {}).setup(context);
  assert.equal(effect.mock.callCount(), 1);
  const [call] = effect.mock.calls;
  assert.ok(call);
  const release = await call.arguments[0]();
  assert.equal(subscribe.mock.callCount(), 1);
  assert.equal(release, dispose);
  assert.equal(dispose.mock.callCount(), 0);
  release();
  assert.equal(dispose.mock.callCount(), 1);
});
