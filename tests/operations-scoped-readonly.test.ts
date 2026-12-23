import assert from "node:assert/strict";
import { test } from "node:test";
import {
  operations,
  scopedOperations,
  type OperationProvider,
  type RuleAuthority,
  type RunPrincipal,
} from "../packages/contracts/operations/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin, ServiceToken } from "../packages/plugin-api/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";

const token: ServiceToken<OperationProvider> = { name: "fixture.ops", version: "1.0.0" };
const noop = () => Promise.resolve("ok");
const plugin: Plugin = {
  manifest: { id: "fixture", requires: [], provides: [token.name] },
  setup: (ctx) => {
    const schema = { parse: (i: unknown) => i };
    const read = { name: "fixture.read", description: "r", permission: "fixture.read", mode: "read" as const };
    const write = { name: "fixture.write", description: "w", permission: "fixture.write", mode: "write" as const };
    ctx.provide(token, {
      owner: "fixture",
      prefix: "fixture",
      operations: [
        { ...read, inputSchema: schema, handler: noop },
        { ...write, inputSchema: schema, handler: noop },
      ],
    });
  },
};
const access = {
  principal: { id: "worker-1" },
  workspaceId: "ws-1",
  revision: "1",
  permissions: ["fixture.read", "fixture.write"],
  opaque: {},
  signal: new AbortController().signal,
};
const host = { current: () => access, subscribe: () => () => {} };
const rp: RunPrincipal = {
  runId: "run-1",
  workspaceId: "ws-1",
  automationId: "rule-1",
  principalId: "worker-1",
  expiresAt: "2027-01-01T00:00:00.000Z",
  allowedOperations: ["fixture.read", "fixture.write"],
  writeOperations: [],
};
const auth: RuleAuthority = {
  ruleId: "rule-1",
  workspaceId: "ws-1",
  principalId: "worker-1",
  runId: "run-1",
  runPrincipal: rp,
};
void test("read-only scoped invoke accepts an empty writeOperations list", async () => {
  const kernel = createKernel({
    plugins: [
      plugin,
      createOperations({ host, ruleHost: () => host, providers: [{ token, owner: "fixture", prefix: "fixture" }] }),
    ],
    grants: {
      fixture: { provide: [token.name] },
      operations: { read: [token.name], provide: [operations.name, scopedOperations.name] },
    },
  });
  await kernel.start();
  try {
    await kernel.use(scopedOperations, async (api) => {
      const sig = new AbortController().signal;
      assert.equal(await api.invoke(auth, ["fixture.read"], "fixture.read", {}, sig, () => {}), "ok");
      await assert.rejects(
        api.invoke(auth, ["fixture.write"], "fixture.write", {}, sig, () => {}),
        {
          message: "Operation not found",
        },
      );
    });
  } finally {
    await kernel.stop();
  }
});
