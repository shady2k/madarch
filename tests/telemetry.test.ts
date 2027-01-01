import { z } from "zod";
import { graphRow } from "../packages/contracts/graph/src/index.ts";
import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { Lifecycle } from "../packages/kernel/src/lifecycle.ts";
import type { Plugin, PluginContext, ServiceToken } from "../packages/plugin-api/src/index.ts";
import { createTelemetry } from "../plugins/platform/telemetry/src/index.ts";

const token: ServiceToken<number> = { name: "sample", version: "1.0.0" };
const grants = { telemetry: { observeLogs: true, provide: [token] } };

function barrier() {
  const { promise, resolve } = Promise.withResolvers<undefined>();
  return {
    promise,
    resolve: () => {
      resolve(undefined);
    },
  };
}

function hold(t: TestContext) {
  const entered = barrier();
  const release = barrier();
  t.after(release.resolve);
  return { entered, release };
}

function sink(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "madarch-telemetry-"));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const path = join(dir, "events.jsonl");
  writeFileSync(path, "");
  return {
    write: (line: string) => {
      appendFileSync(path, line);
    },
    read: () => {
      const lines = readFileSync(path, "utf8").split("\n");
      assert.equal(lines.pop(), "");
      return lines.map((line) => z.object({ message: z.string(), fields: graphRow }).parse(JSON.parse(line)));
    },
  };
}

function generation(
  write: Parameters<typeof createTelemetry>[0],
  start: (ctx: PluginContext) => void | Promise<void>,
  cleanup: () => void = () => {},
): Plugin {
  const telemetry = createTelemetry(write);
  return {
    manifest: { ...telemetry.manifest, provides: [token] },
    async setup(ctx) {
      await telemetry.setup(ctx);
      ctx.effect(() => cleanup);
      await start(ctx);
    },
  };
}

function publication(t: TestContext) {
  const published = barrier();
  const original = Object.getOwnPropertyDescriptor(Lifecycle.prototype, "ready")?.value as (this: Lifecycle) => boolean;
  t.mock.method(Lifecycle.prototype, "ready", function (this: Lifecycle) {
    const ready = original.call(this);
    if (ready && this.get(token) === 2) queueMicrotask(published.resolve);
    return ready;
  });
  return published.promise;
}

void test("first startup keeps an unready generation mounted and quiet", async (t) => {
  const output = sink(t);
  const setup = hold(t);
  let cleaned = 0;
  const kernel = createKernel({
    grants,
    plugins: [
      generation(
        output.write,
        async () => {
          setup.entered.resolve();
          await setup.release.promise;
        },
        () => {
          cleaned++;
        },
      ),
    ],
  });
  const starting = kernel.start();
  await setup.entered.promise;
  kernel.observability.emit("before startup settles");
  setup.release.resolve();
  await starting;
  try {
    assert.equal(kernel.health().ready, false);
    assert.equal(cleaned, 0);
    kernel.observability.emit("startup settled unready");
    assert.deepEqual(output.read(), []);
  } finally {
    await kernel.stop();
  }
  assert.equal(cleaned, 1);
});

async function pin(t: TestContext, kernel: ReturnType<typeof createKernel>, onRelease: () => void) {
  const gate = hold(t);
  const result = kernel.use(token, async (value) => {
    gate.entered.resolve();
    await gate.release.promise;
    onRelease();
    return value;
  });
  await gate.entered.promise;
  return { release: gate.release.resolve, result };
}

const provide =
  (value: number): Plugin["setup"] =>
  (ctx) => {
    ctx.provide(token, value);
  };

async function replacingGeneration(t: TestContext) {
  const old = sink(t);
  const next = sink(t);
  const candidate = hold(t);
  const published = publication(t);
  const cleaned: number[] = [];
  const cleanup = (value: number) => () => {
    cleaned.push(value);
  };
  const kernel = createKernel({ grants, plugins: [generation(old.write, provide(1), cleanup(1))] });
  function record(message: string): void {
    kernel.observability.emit(message, { token: "private-test-value" });
  }
  await kernel.start();
  const pinned = await pin(t, kernel, () => {
    record("marker\nafter publication");
  });
  const replacing = kernel.replace(
    generation(
      next.write,
      async (ctx) => {
        ctx.provide(token, 2);
        candidate.entered.resolve();
        await candidate.release.promise;
      },
      cleanup(2),
    ),
  );
  return { old, next, candidate, published, cleaned, kernel, record, pinned, replacing };
}

void test("only the published generation exports through replacement, drain and stop", async (t) => {
  const { old, next, candidate, published, cleaned, kernel, record, pinned, replacing } = await replacingGeneration(t);
  await candidate.entered.promise;
  record("marker while preparing");
  candidate.release.resolve();
  await published;
  assert.equal(await kernel.use(token, (value) => value), 2);
  assert.deepEqual(cleaned, []);
  pinned.release();
  assert.equal(await pinned.result, 1);
  await replacing;
  assert.deepEqual(cleaned, [1]);
  record("marker after drain");
  const live = await pin(t, kernel, () => {
    record("marker after stop");
  });
  const stopping = kernel.stop();
  assert.deepEqual(cleaned, [1]);
  live.release();
  await live.result;
  await stopping;
  assert.deepEqual(cleaned, [1, 2]);
  const markers = (output: ReturnType<typeof sink>) =>
    output.read().filter(({ message }) => message.startsWith("marker"));
  assert.deepEqual(markers(old), [{ message: "marker while preparing", fields: { token: "[REDACTED]" } }]);
  assert.deepEqual(markers(next), [
    { message: "marker\nafter publication", fields: { token: "[REDACTED]" } },
    { message: "marker after drain", fields: { token: "[REDACTED]" } },
  ]);
});

function assertRejectedExport(output: ReturnType<typeof sink>): void {
  const records = output.read();
  const transitions = records.filter(({ message }) => message === "plugin.status");
  assert.ok(transitions.every(({ fields }) => fields.plugin === "telemetry"));
  assert.deepEqual(
    transitions.map(({ fields }) => fields.state),
    ["loading", "unloading", "failed", "unloading", "disposed"],
  );
  assert.deepEqual(
    records.filter(({ message }) => message !== "plugin.status").map(({ message }) => message),
    ["during failed setup", "after failed setup"],
  );
}

void test("rejected candidate cleans up and the original exporter keeps serving", async (t) => {
  const original = sink(t);
  const rejected = sink(t);
  const setup = hold(t);
  let cleaned = 0;
  const kernel = createKernel({
    grants,
    plugins: [generation(original.write, provide(1))],
  });
  await kernel.start();
  const replacement = kernel.replace(
    generation(
      rejected.write,
      async () => {
        setup.entered.resolve();
        await setup.release.promise;
        throw new Error("candidate rejected");
      },
      () => {
        cleaned++;
      },
    ),
  );
  const failure = assert.rejects(replacement, /candidate rejected/);
  await setup.entered.promise;
  kernel.observability.emit("during failed setup");
  setup.release.resolve();
  await failure;
  kernel.observability.emit("after failed setup");
  assertRejectedExport(original);
  assert.deepEqual(rejected.read(), []);
  assert.equal(cleaned, 1);
  assert.equal(await kernel.use(token, (value) => value), 1);
  await kernel.stop();
});
