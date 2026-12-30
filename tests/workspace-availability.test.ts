import assert from "node:assert/strict";
import { test } from "node:test";
import { operations, type OperationProvider, type OperationSpec } from "../packages/contracts/operations/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin, ServiceToken } from "../packages/plugin-api/src/index.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { emptySchema } from "../plugins/platform/workspace/src/workspace.operation-schemas.ts";

const token: ServiceToken<OperationProvider> = { name: "test.workspace-availability", version: "1.0.0" };
const names = ["demo.alpha", "demo.beta"];
const provider: Plugin = {
  manifest: { version: "0.1.0", id: "demo", requires: [], provides: [token] },
  setup(ctx) {
    ctx.provide(token, {
      owner: "demo",
      prefix: "demo",
      operations: names.map<OperationSpec>((name) => ({
        name,
        description: name,
        locales: { en: { title: `Operation ${name}` }, ru: { title: `Операция ${name}` } },
        scope: "workspace",
        permission: "demo.read",
        mode: "read",
        inputSchema: emptySchema,
        optionalInput: true,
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
    validator: createContractValidator(),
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
      demo: { read: [], provide: [token] },
      operations: { read: [token], provide: [operations] },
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
