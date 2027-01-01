import { z } from "zod";
import type { GraphRow } from "../packages/contracts/graph/src/index.ts";
import { defineOperation } from "../packages/contracts/operations/src/index.ts";
import { fillRun } from "../test-support/fill-test-operations.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Ai, AiOpenInput } from "../packages/contracts/ai/src/index.ts";
import type { FillProducer } from "../packages/contracts/fill/src/index.ts";
import {
  operations,
  scopedOperations,
  type OperationContext,
  type OperationSpec,
  type OperationProvider,
  type Operations,
  type RuleAuthority,
  type RunPrincipal,
} from "../packages/contracts/operations/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin, ServiceToken } from "../packages/plugin-api/src/index.ts";
import { buildFillProvider } from "../plugins/platform/fill/src/operations.ts";
import { createFillService } from "../plugins/platform/fill/src/orchestrator.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { emptySchema } from "../plugins/platform/workspace/src/workspace.operation-schemas.ts";

const fixtureToken: ServiceToken<OperationProvider> = { name: "fixture.ops", version: "1.0.0" };
const fillToken: ServiceToken<OperationProvider> = { name: "fill.ops", version: "1.0.0" };
const makePrincipal = (overrides: Partial<RunPrincipal> = {}): RunPrincipal => ({
  runId: "auto-run-42",
  workspaceId: "ws-1",
  automationId: "rule-9",
  principalId: "worker-1",
  expiresAt: "2027-01-01T00:00:00.000Z",
  allowedOperations: ["fill.run", "graph.search", "fixture.read"],
  writeOperations: ["fill.run"],
  ...overrides,
});
const makeAuthority = (rp = makePrincipal(), overrides: Partial<RuleAuthority> = {}): RuleAuthority => ({
  ruleId: "rule-9",
  workspaceId: "ws-1",
  principalId: "worker-1",
  runId: "auto-run-42",
  runPrincipal: rp,
  ...overrides,
});
const makeAccess = (workspaceId: string, principalId: string, permissions: readonly string[]) => ({
  principal: { id: principalId },
  workspaceId,
  revision: "1",
  permissions,
  opaque: {},
  signal: new AbortController().signal,
});
const makeAi = (capture: (i: AiOpenInput) => void): Ai => ({
  open: (input) => {
    capture(input);
    const done = {
      runId: input.runId,
      outcome: "completed" as const,
      usage: { status: "complete" as const, totalTokens: 0 },
      finalSequence: 0,
    };
    return Promise.resolve({
      runId: input.runId,
      signal: new AbortController().signal,
      run: () => Promise.resolve(done),
      cancel: () => Promise.resolve(),
      close: () => Promise.resolve(),
    });
  },
});
const agentProducer: FillProducer = {
  id: "agent",
  name: "Agent",
  requiresAi: true,
  coverage: "full",
  produces: [],
  run: (_input, ctx) => {
    if (!ctx.runAgentSession) return Promise.reject(new Error("missing runAgentSession"));
    return ctx.runAgentSession(() =>
      Promise.resolve({
        task: { instructions: "g", initialMessage: "{}" },
        handlers: { onText: () => Promise.resolve(undefined), onStop: () => undefined },
        finish: () => ({ producerId: "agent", commitSha: "", intents: [], skippedKinds: [], problems: [] }),
      }),
    );
  },
};
const gDesc = { name: "graph.search", owner: "g", description: "s" };
const fakeReadOps: Operations = {
  list: () => [gDesc.name],
  describe: (n) => (n === gDesc.name ? gDesc : undefined),
  invoke: () => Promise.resolve({ items: [] }),
};
const makeFillOps = (onAi: (i: AiOpenInput) => void) =>
  buildFillProvider(
    createFillService({
      ops: fakeReadOps,
      producers: [agentProducer],
      lifecycle: new AbortController().signal,
      now: () => "2026-12-21T12:00:00.000Z",
      ai: makeAi(onAi),
      readTools: [{ name: "graph.search", description: "s", mode: "read" }],
    }),
  );
const fixtureRead = defineOperation<GraphRow, { ok: boolean }>("fixture.read", (raw) =>
  z.object({ ok: z.boolean() }).parse(raw),
);
const mkRead = (onRead: (c: OperationContext) => void): OperationSpec => ({
  name: fixtureRead.name,
  description: "Inspect",
  locales: { en: { title: "Inspect fixture" }, ru: { title: "Проверка фикстуры" } },
  permission: "fixture.read",
  mode: "read" as const,
  inputSchema: emptySchema,
  optionalInput: true as const,
  handler: (_i, c) => (onRead(c), Promise.resolve({ ok: true })),
});
function harness(
  onRead: (c: OperationContext) => void,
  onAi: (i: AiOpenInput) => void,
  onHost?: (a: RuleAuthority) => void,
) {
  const fixture: Plugin = {
    manifest: { version: "0.1.0", id: "fixture", requires: [], provides: [fixtureToken, fillToken] },
    setup: (ctx) =>
      void (ctx.provide(fillToken, makeFillOps(onAi)),
      ctx.provide(fixtureToken, { owner: "fixture", prefix: "fixture", operations: [mkRead(onRead)] })),
  };
  const perms = ["fixture.read", "fill.write"];
  const providers = [
    { token: fixtureToken, owner: "fixture", prefix: "fixture" },
    { token: fillToken, owner: "fill", prefix: "fill" },
  ];
  const opsPlugin = createOperations({
    validator: createContractValidator(),
    onReceipt: { append: () => undefined },
    providers,
    host: { current: () => makeAccess("ws-1", "worker-1", perms), subscribe: () => () => {} },
    ruleHost: (b) => (
      onHost?.(b),
      { current: () => makeAccess(b.workspaceId, b.principalId, perms), subscribe: () => () => {} }
    ),
  });
  return createKernel({
    plugins: [fixture, opsPlugin],
    grants: {
      fixture: { read: [], provide: [fixtureToken, fillToken] },
      operations: { read: [fixtureToken, fillToken], provide: [operations, scopedOperations] },
    },
  });
}
const invokeScoped = (
  k: ReturnType<typeof harness>,
  auth: RuleAuthority,
  perm: string,
  operation: { readonly name: string },
  input: GraphRow,
) =>
  k.use(scopedOperations, (api) =>
    api.invoke(auth, [perm], operation.name, input, new AbortController().signal, () => {}),
  );
void test("scoped invoke forwards a deeply frozen RunPrincipal copy to ruleHost and handler", async () => {
  const [allowed, writes] = [["fill.run", "graph.search", "fixture.read"], ["fill.run"]];
  const rp = makePrincipal({ allowedOperations: allowed, writeOperations: writes });
  let ruleBinding: RuleAuthority | undefined;
  let seen: RunPrincipal | undefined;
  const onRead = (ctx: OperationContext) => ((seen = ctx.runPrincipal), allowed.push("mut.r"), writes.push("mut.w"));
  const kernel = harness(
    onRead,
    () => {},
    (b) => (ruleBinding = b),
  );
  await kernel.start();
  try {
    await invokeScoped(kernel, makeAuthority(rp), "fixture.read", fixtureRead, {});
    assert.ok(seen && ruleBinding);
    assert.equal(seen, ruleBinding.runPrincipal);
    assert.notEqual(seen, rp);
    assert.notEqual(seen.allowedOperations, allowed);
    assert.notEqual(seen.writeOperations, writes);
    assert.deepEqual(seen, {
      ...rp,
      allowedOperations: ["fill.run", "graph.search", "fixture.read"],
      writeOperations: ["fill.run"],
    });
    assert.ok(
      Object.isFrozen(seen) && Object.isFrozen(seen.allowedOperations) && Object.isFrozen(seen.writeOperations),
    );
  } finally {
    await kernel.stop();
  }
});
void test("scoped fill.run forwards OperationContext.runPrincipal into ai.open()", async () => {
  const rp = makePrincipal();
  let seen: AiOpenInput | undefined;
  const kernel = harness(
    () => {},
    (input) => (seen = input),
  );
  await kernel.start();
  try {
    const input = { source: { kind: "git-repo", path: "." }, producers: ["agent"] };
    const out = (await invokeScoped(kernel, makeAuthority(rp), "fill.write", fillRun, input)) as {
      value: { runId: string };
    };
    assert.equal(out.value.runId, rp.runId);
    assert.ok(seen);
    assert.equal(seen.runId, rp.runId);
    assert.equal(seen.automationId, rp.automationId);
    assert.deepEqual(seen.principal, rp);
    assert.equal(Object.isFrozen(seen.principal), true);
  } finally {
    await kernel.stop();
  }
});
void test("scoped invoke fails closed without calling ruleHost or handler when authority disagrees with runPrincipal", async () => {
  const cases = [
    makeAuthority(makePrincipal({ runId: "other-run" })),
    makeAuthority(makePrincipal({ workspaceId: "other-ws" })),
    makeAuthority(makePrincipal({ principalId: "other-worker" })),
    makeAuthority(makePrincipal({ automationId: "other-rule" })),
    makeAuthority(makePrincipal({ expiresAt: "2020-01-01T00:00:00.000Z" })),
    makeAuthority(makePrincipal({ expiresAt: "not-a-date" })),
    makeAuthority(makePrincipal({ allowedOperations: ["*"] })),
    makeAuthority(makePrincipal(), { runId: "" }),
    { ...makeAuthority(), runPrincipal: undefined },
    { ...makeAuthority(), runPrincipal: { ...makePrincipal(), allowedOperations: "bad" } },
  ];
  let [ruleHostCalls, handlerCalls] = [0, 0];
  const kernel = harness(
    () => (handlerCalls += 1),
    () => {},
    () => (ruleHostCalls += 1),
  );
  await kernel.start();
  try {
    for (const auth of cases) {
      await assert.rejects(() => invokeScoped(kernel, auth as RuleAuthority, "fixture.read", fixtureRead, {}), {
        message: "Operation not found",
      });
    }
    assert.equal(ruleHostCalls, 0);
    assert.equal(handlerCalls, 0);
  } finally {
    await kernel.stop();
  }
});
void test("plain operations.invoke leaves OperationContext.runPrincipal undefined", async () => {
  let called = false;
  let seen: RunPrincipal | undefined = makePrincipal();
  const kernel = harness(
    (ctx) => ((called = true), (seen = ctx.runPrincipal)),
    () => {},
  );
  await kernel.start();
  try {
    await kernel.use(operations, (api) => fixtureRead.call(api, {}));
    assert.deepEqual([called, seen], [true, undefined]);
  } finally {
    await kernel.stop();
  }
});
