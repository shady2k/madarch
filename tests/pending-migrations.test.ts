import { test } from "node:test";
import assert from "node:assert/strict";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";

function plugins(calls: string[]): Plugin[] {
  const provider: Plugin = {
    manifest: { version: "0.1.0", id: "p", requires: [], provides: [{ name: "source", version: "1.0.0" }] },
    migrations: [
      {
        id: "a",
        checksum: "sha-a",
        apply() {
          calls.push("a");
        },
      },
    ],
    setup() {},
  };
  const consumer: Plugin = {
    manifest: { version: "0.1.0", id: "c", requires: [{ name: "source", version: "1.0.0" }], provides: [] },
    migrations: [
      {
        id: "b",
        checksum: "sha-b",
        apply() {
          calls.push("b");
        },
      },
    ],
    setup() {},
  };
  return [provider, consumer];
}
void test("recovery applies migrations that were blocked on an absent service", async () => {
  const token = { name: "source", version: "1.0.0" };
  const calls: string[] = [];
  const [provider, consumer] = plugins(calls);
  assert.ok(provider);
  assert.ok(consumer);
  const kernel = createKernel({
    plugins: [provider, consumer],
    grants: {
      p: { provide: [{ name: "source", version: "1.0.0" }] },
      c: { read: [{ name: "source", version: "1.0.0" }] },
    },
  });
  await kernel.start();
  assert.equal(kernel.health().ready, false);
  assert.deepEqual(calls, ["a"]);
  await kernel.recover(
    {
      ...provider,
      setup(ctx) {
        ctx.provide(token, true);
      },
    },
    async () => {},
    1,
  );
  assert.equal(kernel.health().ready, true);
  assert.deepEqual(calls, ["a", "b"]);
  await kernel.stop();
});
