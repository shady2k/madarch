import assert from "node:assert/strict";
import { test } from "node:test";
import { operations, type OperationProvider, type OperationSpec } from "../packages/contracts/operations/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin, ServiceToken } from "../packages/plugin-api/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";

const token: ServiceToken<OperationProvider> = { name: "test.workspace-availability", version: "1.0.0" };
const names = ["demo.alpha", "demo.beta"];
const provider: Plugin = {
  manifest: { id: "demo", requires: [], provides: [token.name] },
  setup(ctx) {
    ctx.provide(token, {
      owner: "demo",
      prefix: "demo",
      operations: names.map<OperationSpec>((name) => ({
        name,
        description: name,
        scope: "workspace",
        permission: "demo.read",
        mode: "read",
        inputSchema: { parse: (input) => input },
        handler: async () => Promise.resolve("ok"),
      })),
    });
  },
};

const access = {
  principal: { id: "principal" },
  workspaceId: "workspace",
  revision: "1",
  permissions: ["demo.read"],
  opaque: undefined,
  signal: new AbortController().signal,
};

void test("operation listing takes one fresh availability snapshot per workspace", async () => {
  let reads = 0;
  let enabled = true;
  const registry = createOperations({
    host: { current: () => access, subscribe: () => () => {} },
    providers: [{ token, owner: "demo", prefix: "demo" }],
    providerAvailability(id) {
      assert.equal(id, "workspace");
      reads += 1;
      const snapshot = enabled;
      return () => snapshot;
    },
  });
  const kernel = createKernel({
    plugins: [provider, registry],
    grants: {
      demo: { read: [], provide: [token.name] },
      operations: { read: [token.name], provide: [operations.name] },
    },
  });
  await kernel.start();
  try {
    await kernel.use(operations, (ops) => {
      assert.deepEqual(ops.list(), names);
      assert.equal(reads, 1);
      enabled = false;
      assert.deepEqual(ops.list(), []);
      assert.equal(reads, 2);
    });
  } finally {
    await kernel.stop();
  }
});
