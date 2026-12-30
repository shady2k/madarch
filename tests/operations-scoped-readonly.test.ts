import assert from "node:assert/strict";
import { test } from "node:test";
import {
  operations,
  scopedOperations,
  type OperationProvider,
  type RuleAuthority,
} from "../packages/contracts/operations/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin, ServiceToken } from "../packages/plugin-api/src/index.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { emptySchema } from "../plugins/platform/workspace/src/workspace.operation-schemas.ts";

const token: ServiceToken<OperationProvider> = { name: "fixture.ops", version: "1.0.0" };
const noop = () => Promise.resolve("ok");
const spec = (name: string, mode: "read" | "write") => ({
  name,
  description: name,
  locales: { en: { title: `Fixture ${mode}` }, ru: { title: `Фикстура ${mode}` } },
  permission: name,
  mode,
  inputSchema: emptySchema,
  optionalInput: true as const,
  handler: noop,
});
const ops = [spec("fixture.read", "read"), spec("fixture.write", "write")];
const plugin: Plugin = {
  manifest: { version: "0.1.0", id: "fixture", requires: [], provides: [token] },
  setup: (ctx) => void ctx.provide(token, { owner: "fixture", prefix: "fixture", operations: ops }),
};
const id = "worker-1",
  perms = ["fixture.read", "fixture.write"],
  sig = new AbortController().signal;
const access = { principal: { id }, workspaceId: "ws-1", revision: "1", permissions: perms, opaque: {}, signal: sig };
const host = { current: () => access, subscribe: () => () => {} };
const rp = {
  runId: "run-1",
  workspaceId: "ws-1",
  automationId: "rule-1",
  principalId: id,
  expiresAt: "2027-01-01T00:00:00.000Z",
  allowedOperations: perms,
  writeOperations: [],
};
const auth: RuleAuthority = {
  ruleId: "rule-1",
  workspaceId: "ws-1",
  principalId: id,
  runId: "run-1",
  runPrincipal: rp,
};
void test("read-only scoped invoke accepts an empty writeOperations list", async () => {
  const kernel = createKernel({
    plugins: [
      plugin,
      createOperations({
        host,
        validator: createContractValidator(),
        ruleHost: () => host,
        providers: [{ token, owner: "fixture", prefix: "fixture" }],
      }),
    ],
    grants: {
      fixture: { provide: [token] },
      operations: { read: [token], provide: [operations, scopedOperations] },
    },
  });
  await kernel.start();
  try {
    await kernel.use(scopedOperations, async (api) => {
      const call = (p: string[], n: string) => api.invoke(auth, p, n, {}, sig, () => {});
      assert.equal(await call(["fixture.read"], "fixture.read"), "ok");
      await assert.rejects(call(["fixture.write"], "fixture.write"), { message: "Operation not found" });
    });
  } finally {
    await kernel.stop();
  }
});
