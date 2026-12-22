import { test } from "node:test";
import assert from "node:assert/strict";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Disposable, PluginContext } from "../packages/plugin-api/src/index.ts";

type Kernel = ReturnType<typeof createKernel>;
const statesOf = (kernel: Kernel, plugin: string) =>
  kernel.observability
    .records()
    .flatMap(({ message, fields }) => (message === "plugin.status" && fields.plugin === plugin ? [fields.state] : []));
const source = { name: "source", version: "1.0.0" };

function dependencyFixture() {
  let provider: PluginContext | undefined;
  let remove: Disposable | undefined;
  let runs = 0;
  const kernel = createKernel({
    grants: { provider: { provide: [source] }, consumer: { read: [source] } },
    plugins: [
      {
        manifest: { id: "provider", requires: [], provides: [source] },
        setup(ctx) {
          provider = ctx;
          remove = ctx.provide(source, true);
        },
      },
      {
        manifest: { id: "consumer", requires: [source], provides: [] },
        setup() {
          runs++;
        },
      },
    ],
  });
  return { kernel, runs: () => runs, withdraw: () => remove?.(), publish: () => provider?.provide(source, true) };
}
function consumerActive(kernel: Kernel): Promise<void> {
  return new Promise<void>((resolve) => {
    const off = kernel.observability.logs.subscribe(({ message, fields }) => {
      if (message !== "plugin.status" || fields.plugin !== "consumer" || fields.state !== "active") return;
      void off();
      resolve();
    });
  });
}
void test("a consumer unloads and resumes in place when its required service returns", async () => {
  const { kernel, runs, withdraw, publish } = dependencyFixture();
  await kernel.start();
  const removal = withdraw();
  assert.ok(removal);
  assert.equal(kernel.plugins().find(({ id }) => id === "consumer")?.state, "unloading");
  await removal;
  assert.deepEqual(
    kernel.plugins().find(({ id }) => id === "consumer"),
    {
      id: "consumer",
      state: "pending",
      errors: undefined,
      missingRequires: ["source@1.0.0"],
    },
  );
  const active = consumerActive(kernel);
  assert.ok(publish());
  assert.equal(kernel.plugins().find(({ id }) => id === "consumer")?.state, "loading");
  await active;
  assert.equal(runs(), 2);
  assert.equal(kernel.health().ready, true);
  await kernel.stop();
  await kernel.stop();
  verifyResumeSequence(kernel);
});
function verifyResumeSequence(kernel: Kernel): void {
  assert.deepEqual(statesOf(kernel, "consumer"), [
    "loading",
    "active",
    "unloading",
    "pending",
    "loading",
    "active",
    "unloading",
    "disposed",
  ]);
}

void test("startup failure remains visible after rollback, including cleanup errors", async () => {
  const setupError = new Error("startup failed");
  const cleanupError = new Error("rollback failed");
  const kernel = createKernel({
    grants: { broken: {} },
    plugins: [
      {
        manifest: { id: "broken", requires: [], provides: [] },
        setup(ctx) {
          ctx.effect(() => () => {
            throw cleanupError;
          });
          throw setupError;
        },
      },
    ],
  });
  const snapshots: ReturnType<Kernel["plugins"]>[] = [];
  const off = kernel.observability.logs.subscribe(({ message, fields }) => {
    if (message === "plugin.status" && fields.state === "failed") snapshots.push(kernel.plugins());
  });
  await assert.rejects(kernel.start(), (error: unknown) => error === setupError);
  assert.deepEqual(snapshots, [
    [{ id: "broken", state: "failed", missingRequires: undefined, errors: [setupError, cleanupError] }],
  ]);
  assert.deepEqual(kernel.plugins(), [
    { id: "broken", state: "disposed", missingRequires: undefined, errors: [setupError, cleanupError] },
  ]);
  assert.deepEqual(statesOf(kernel, "broken"), ["loading", "unloading", "failed", "unloading", "disposed"]);
  await off();
  await kernel.stop();
});

void test("pending dependency does not report ready or start setup", async () => {
  let runs = 0;
  const requires = ["missing", { name: "versioned", version: "2.3.4" }];
  const kernel = createKernel({
    plugins: [
      {
        manifest: { id: "waiting", requires, provides: [] },
        setup() {
          runs++;
        },
      },
    ],
    grants: { waiting: { read: requires } },
  });
  await kernel.start();
  assert.equal(kernel.health().ready, false);
  assert.deepEqual(kernel.plugins(), [
    { id: "waiting", state: "pending", errors: undefined, missingRequires: ["missing@1.0.0", "versioned@2.3.4"] },
  ]);
  await kernel.stop();
  assert.deepEqual(kernel.plugins(), [
    { id: "waiting", state: "disposed", missingRequires: undefined, errors: undefined },
  ]);
  assert.equal(runs, 0);
});
